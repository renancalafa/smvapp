import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  darkAlertWarn,
  darkCardPad,
  darkEmpty,
  darkLinkCard,
  darkMuted,
  darkTitle,
} from "@/lib/ui/dark-surfaces";
import { shellBackLink, shellSubtext } from "@/lib/ui/shell-text";
import { requireAdmin } from "@/server/auth/dal";
import { db } from "@/server/db";
import { getLiveBoard } from "@/server/modules/matches/queries";
import { isUuid } from "@/server/modules/members/validation";
import { syncSessionsForRead } from "@/server/modules/sessions/sync";
import {
  extraordinaryLabel,
  formatSessionTitle,
  formatTime,
} from "../../../../sessions/format";
import { LiveControls } from "./live-controls";
import { EndSessionForm } from "./end-session-form";

export const metadata: Metadata = { title: "Operar partidas" };
export const dynamic = "force-dynamic";

/**
 * Controles de partida da sessão específica (ADMIN).
 * Independente do Ao Vivo global (/live), que só foca sessões live-eligible
 * (já iniciadas ou com cronômetro ligado) — evita vazamento de sessões futuras.
 */
export default async function AdminSessionLivePage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const viewer = await requireAdmin();
  const { sessionId } = await params;
  if (!isUuid(sessionId)) notFound();

  await syncSessionsForRead(viewer.group.id);
  const now = new Date();

  const session = await db.gameSession.findFirst({
    where: { id: sessionId, groupId: viewer.group.id },
    select: {
      id: true,
      status: true,
      origin: true,
      startsAt: true,
      endsAt: true,
      venueName: true,
      finishedAt: true,
    },
  });
  if (!session) notFound();

  const timeZone = viewer.group.timezone;
  const kind = extraordinaryLabel(session.origin);
  const closed = session.status === "FINISHED" || session.status === "CANCELLED";
  const beforeStart = now < session.startsAt;

  const decidedDraw = closed
    ? null
    : await db.draw.findFirst({
        where: {
          gameSessionId: session.id,
          status: "DECIDED",
          invalidatedAt: null,
          winningOptionId: { not: null },
        },
        select: { id: true },
      });

  const board =
    !closed && decidedDraw ? await getLiveBoard(viewer.group.id, session.id, now) : null;

  return (
    <section className="flex flex-col gap-4 text-smv-cream">
      <div>
        <Link href={`/admin/sessions/${session.id}`} className={shellBackLink}>
          ‹ Sessão
        </Link>
        <h1 className={darkTitle}>Operar partidas</h1>
        <p className={`capitalize ${shellSubtext}`}>
          {formatSessionTitle(session.startsAt, timeZone)}
          {" · "}
          {formatTime(session.startsAt, timeZone)} às {formatTime(session.endsAt, timeZone)}
          {session.venueName ? ` · ${session.venueName}` : ""}
          {kind ? ` · ${kind}` : ""}
        </p>
      </div>

      {closed && (
        <div className={darkEmpty}>
          <p className="text-base font-medium text-smv-cream">
            {session.status === "CANCELLED" ? "Sessão cancelada." : "Sessão encerrada."}
          </p>
          <p className={`mt-1 ${darkMuted}`}>
            Controles de partida não estão disponíveis. O placar público segue o Ao Vivo/Rodada da
            navegação; o histórico fica em Histórico.
          </p>
          <Link href="/historico" className={`${darkLinkCard} mt-3`}>
            <span className="font-medium text-white">Ir para Histórico</span>
            <span aria-hidden="true" className="text-white/40">
              ›
            </span>
          </Link>
        </div>
      )}

      {!closed && !decidedDraw && (
        <div className={darkEmpty}>
          <p className="text-base font-medium text-smv-cream">Sorteio oficial ainda não decidido.</p>
          <p className={`mt-1 ${darkMuted}`}>
            Finalize a votação / escolha a opção vencedora antes de operar partidas.
          </p>
          <Link href={`/admin/sessions/${session.id}/draw`} className={`${darkLinkCard} mt-3`}>
            <span className="font-medium text-white">Ir para sorteio e votação</span>
            <span aria-hidden="true" className="text-white/40">
              ›
            </span>
          </Link>
        </div>
      )}

      {!closed && decidedDraw && board && (
        <>
          {beforeStart && (
            <p className={darkAlertWarn}>
              Horário marcado ainda não começou ({formatTime(session.startsAt, timeZone)}). Controles
              desta sessão estão liberados para o Admin operar o treino; o Ao Vivo público da barra só
              aparece depois do início (ou após o primeiro apito).
            </p>
          )}
          <div className={darkCardPad}>
            <p className={darkMuted}>
              Placar, cronômetro e eventos desta sessão — independente de outras peladas futuras.
            </p>
          </div>
          <LiveControls key={board.sessionId} board={board} />
          <EndSessionForm sessionId={session.id} />
        </>
      )}
    </section>
  );
}
