import "server-only";
import { computeMuralClosesAt } from "@/domain/mural/deadline";
import type { Prisma } from "@/generated/prisma/client";
import type { LockedSession } from "@/server/modules/sessions/engine";

type Tx = Prisma.TransactionClient;

function formatSessionDay(session: Pick<LockedSession, "scheduledFor" | "group">): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: session.group.timezone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(session.scheduledFor);
}

/**
 * Abre o mural uma vez (freeze de opened/closes). Reentradas não movem muralClosesAt.
 * Enfileira MURAL_OPENED para PRESENT com dedupeKey (skipDuplicates).
 */
export async function openMuralForFinishedSession(
  tx: Tx,
  session: LockedSession,
  finishedAt: Date,
): Promise<{ openedNow: boolean; muralOpenedAt: Date; muralClosesAt: Date }> {
  const alreadyOpen = session.muralOpenedAt != null && session.muralClosesAt != null;
  let muralOpenedAt = session.muralOpenedAt;
  let muralClosesAt = session.muralClosesAt;

  if (!alreadyOpen) {
    muralOpenedAt = finishedAt;
    muralClosesAt = computeMuralClosesAt(finishedAt, session.group.timezone);
    await tx.gameSession.update({
      where: { id: session.id },
      data: { muralOpenedAt, muralClosesAt },
    });
    session.muralOpenedAt = muralOpenedAt;
    session.muralClosesAt = muralClosesAt;
  }

  await queueMuralOpenedNotifications(tx, session, muralClosesAt!);
  return {
    openedNow: !alreadyOpen,
    muralOpenedAt: muralOpenedAt!,
    muralClosesAt: muralClosesAt!,
  };
}

/** Outbox; envio fica para o dispatcher pós-commit. */
export async function queueMuralOpenedNotifications(
  tx: Tx,
  session: Pick<LockedSession, "id" | "groupId" | "scheduledFor" | "group">,
  muralClosesAt: Date,
): Promise<void> {
  const present = await tx.sessionRegistration.findMany({
    where: {
      gameSessionId: session.id,
      status: "PARTICIPANT",
      attendance: "PRESENT",
      member: { user: { disabledAt: null } },
    },
    select: { member: { select: { userId: true } } },
  });
  if (present.length === 0) return;

  const dayLabel = formatSessionDay(session);
  const closesLabel = new Intl.DateTimeFormat("pt-BR", {
    timeZone: session.group.timezone,
    weekday: "long",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(muralClosesAt);

  await tx.notification.createMany({
    data: present.map((row) => ({
      groupId: session.groupId,
      recipientUserId: row.member.userId,
      type: "MURAL_OPENED" as const,
      title: "Mural das Lamentações aberto",
      body: `A pelada de ${dayLabel} entrou no mural. Publique até ${closesLabel}.`,
      data: { url: `/mural?sessionId=${session.id}`, gameSessionId: session.id },
      dedupeKey: `MURAL_OPENED:${session.id}:${row.member.userId}`,
    })),
    skipDuplicates: true,
  });
}
