import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { Viewer } from "@/server/auth/dal";
import { writeAuditLog } from "@/server/audit";
import { UserFacingError } from "@/server/errors";
import { withLockedSession } from "@/server/modules/sessions/service";

type Tx = Prisma.TransactionClient;

/**
 * Revoga scouts ativos dos userIds nesta sessão (SYSTEM se actorUserId null).
 * Idempotente: ignora quem já está revogado. Não mexe em lineup/match.
 */
export async function revokeActiveSessionScoutsForUsers(
  tx: Tx,
  input: {
    groupId: string;
    gameSessionId: string;
    userIds: readonly string[];
    reason: string;
    actorUserId?: string | null;
    now?: Date;
  },
): Promise<number> {
  const unique = [...new Set(input.userIds.filter(Boolean))];
  if (unique.length === 0) return 0;
  const now = input.now ?? new Date();

  const active = await tx.sessionScout.findMany({
    where: {
      gameSessionId: input.gameSessionId,
      userId: { in: unique },
      revokedAt: null,
    },
    select: {
      id: true,
      userId: true,
      user: { select: { username: true, name: true } },
    },
  });
  if (active.length === 0) return 0;

  for (const row of active) {
    await tx.sessionScout.update({
      where: { id: row.id },
      data: {
        revokedAt: now,
        revokedByUserId: input.actorUserId ?? null,
      },
    });
    await writeAuditLog(tx, {
      groupId: input.groupId,
      actorUserId: input.actorUserId ?? null,
      action: "SESSION_SCOUT_REVOKED",
      entityType: "SessionScout",
      entityId: row.id,
      gameSessionId: input.gameSessionId,
      before: {
        userId: row.userId,
        username: row.user.username,
        name: row.user.name,
        revokedAt: null,
      },
      after: {
        userId: row.userId,
        revokedAt: now.toISOString(),
      },
      reason: input.reason,
    });
  }
  return active.length;
}

async function assignOneScoutInTx(
  tx: Tx,
  session: { id: string },
  viewer: Viewer,
  userId: string,
  options: { allowAlreadyActive: boolean },
): Promise<{ id: string; alreadyActive: boolean }> {
  const member = await tx.groupMember.findUnique({
    where: { groupId_userId: { groupId: viewer.group.id, userId } },
    select: {
      id: true,
      status: true,
      user: { select: { id: true, name: true, username: true, disabledAt: true } },
    },
  });
  if (!member || member.status !== "ACTIVE" || member.user.disabledAt) {
    throw new UserFacingError("Escolha um membro ativo do grupo.");
  }

  const participant = await tx.sessionRegistration.findFirst({
    where: {
      gameSessionId: session.id,
      memberId: member.id,
      status: "PARTICIPANT",
    },
    select: { id: true },
  });
  if (!participant) {
    throw new UserFacingError("Só participantes confirmados desta sessão podem ser scouts.");
  }

  const existing = await tx.sessionScout.findFirst({
    where: { gameSessionId: session.id, userId, revokedAt: null },
    select: { id: true },
  });
  if (existing) {
    if (options.allowAlreadyActive) return { id: existing.id, alreadyActive: true };
    throw new UserFacingError("Este usuário já é scout ativo nesta sessão.");
  }

  const row = await tx.sessionScout.create({
    data: {
      gameSessionId: session.id,
      userId,
      assignedByUserId: viewer.user.id,
    },
    select: { id: true },
  });

  await writeAuditLog(tx, {
    groupId: viewer.group.id,
    actorUserId: viewer.user.id,
    action: "SESSION_SCOUT_ASSIGNED",
    entityType: "SessionScout",
    entityId: row.id,
    gameSessionId: session.id,
    after: {
      userId,
      username: member.user.username,
      name: member.user.name,
    },
  });

  return { id: row.id, alreadyActive: false };
}

export async function assignSessionScout(
  viewer: Viewer,
  sessionId: string,
  userId: string,
): Promise<{ id: string }> {
  if (viewer.member.role !== "ADMIN") {
    throw new UserFacingError("Só administradores gerenciam scouts da sessão.");
  }

  return withLockedSession(viewer.group.id, sessionId, async (tx, session) => {
    if (session.status === "FINISHED" || session.status === "CANCELLED") {
      throw new UserFacingError("Não é possível atribuir scout a sessão encerrada ou cancelada.");
    }
    const row = await assignOneScoutInTx(tx, session, viewer, userId, { allowAlreadyActive: false });
    return { id: row.id };
  });
}

/**
 * Atribui vários scouts na mesma trava de sessão (atômico).
 * IDs duplicados na lista são deduplicados; quem já é scout ativo é ignorado.
 */
export async function assignSessionScouts(
  viewer: Viewer,
  sessionId: string,
  userIds: string[],
): Promise<{ assigned: number; skippedDuplicates: number; ids: string[] }> {
  if (viewer.member.role !== "ADMIN") {
    throw new UserFacingError("Só administradores gerenciam scouts da sessão.");
  }
  const unique = [...new Set(userIds.map((id) => id.trim()).filter(Boolean))];
  if (unique.length === 0) {
    throw new UserFacingError("Selecione ao menos um jogador.");
  }

  return withLockedSession(viewer.group.id, sessionId, async (tx, session) => {
    if (session.status === "FINISHED" || session.status === "CANCELLED") {
      throw new UserFacingError("Não é possível atribuir scout a sessão encerrada ou cancelada.");
    }

    let assigned = 0;
    let skippedDuplicates = 0;
    const ids: string[] = [];
    for (const userId of unique) {
      const row = await assignOneScoutInTx(tx, session, viewer, userId, { allowAlreadyActive: true });
      if (row.alreadyActive) {
        skippedDuplicates += 1;
        continue;
      }
      assigned += 1;
      ids.push(row.id);
    }
    if (assigned === 0 && skippedDuplicates > 0) {
      throw new UserFacingError("Os jogadores selecionados já são scouts ativos nesta sessão.");
    }
    return { assigned, skippedDuplicates, ids };
  });
}

export async function revokeSessionScout(
  viewer: Viewer,
  sessionId: string,
  sessionScoutId: string,
): Promise<void> {
  if (viewer.member.role !== "ADMIN") {
    throw new UserFacingError("Só administradores gerenciam scouts da sessão.");
  }

  await withLockedSession(viewer.group.id, sessionId, async (tx, session, now) => {
    const row = await tx.sessionScout.findFirst({
      where: { id: sessionScoutId, gameSessionId: session.id },
      select: {
        id: true,
        userId: true,
        revokedAt: true,
        user: { select: { username: true, name: true } },
      },
    });
    if (!row) throw new UserFacingError("Atribuição de scout não encontrada.");
    if (row.revokedAt) throw new UserFacingError("Este scout já foi revogado.");

    await tx.sessionScout.update({
      where: { id: row.id },
      data: {
        revokedAt: now,
        revokedByUserId: viewer.user.id,
      },
    });

    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "SESSION_SCOUT_REVOKED",
      entityType: "SessionScout",
      entityId: row.id,
      gameSessionId: session.id,
      before: {
        userId: row.userId,
        username: row.user.username,
        name: row.user.name,
        revokedAt: null,
      },
      after: {
        userId: row.userId,
        revokedAt: now.toISOString(),
      },
      reason: "Revogado pelo administrador",
    });
  });
}
