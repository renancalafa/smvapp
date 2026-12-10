// Modo exclusivo Rodada ↔ Ao Vivo a partir de estado persistido + janela de jogo.

import { decideInProgressSpectatorFocus } from "@/domain/live/spectator-focus";

export type NightSessionStatus =
  | "SCHEDULED"
  | "OPEN"
  | "LOCKED"
  | "IN_PROGRESS"
  | "FINISHED"
  | "CANCELLED";

export type NightDrawStatus = "PRE_VOTING" | "VOTING" | "DECIDED" | "TIED" | "INVALIDATED";

export type NightModeSession = {
  id: string;
  status: NightSessionStatus;
  startsAtMs: number;
  endsAtMs: number;
  maxExtraMinutes: number;
  finishedAtMs: number | null;
  /** Partida com cronômetro já ligado (não basta aguardar apito / sugestão). */
  hasActiveMatch: boolean;
};

export type NightModeDraw = {
  gameSessionId: string;
  /** Ausente ou null = sem sorteio ativo. */
  invalidatedAtMs: number | null;
  status: NightDrawStatus;
  winningOptionId: string | null;
  hasMaterializedTeams: boolean;
};

export type NightNavMode =
  | { kind: "rodada"; finishedSessionId: string | null }
  | { kind: "ao_vivo"; liveSessionId: string };

export function isActiveDecidedDraw(
  draw: Pick<NightModeDraw, "status" | "winningOptionId" | "invalidatedAtMs"> | null | undefined,
): boolean {
  if (!draw) return false;
  if (draw.invalidatedAtMs != null) return false;
  return draw.status === "DECIDED" && draw.winningOptionId != null;
}

export function hasOfficialTeams(draw: NightModeDraw | null | undefined): boolean {
  return isActiveDecidedDraw(draw) && draw?.hasMaterializedTeams === true;
}

/** Times oficiais habilitam Ao Vivo antes da janela; partidas ativas mantêm o foco após o limite. */
export function isLiveEligibleSession(
  session: NightModeSession,
  draw: NightModeDraw | null | undefined,
  nowMs: number,
): boolean {
  if (session.status === "FINISHED" || session.status === "CANCELLED") return false;
  if (!hasOfficialTeams(draw)) return false;
  return (
    decideInProgressSpectatorFocus({
      nowMs,
      endsAtMs: session.endsAtMs,
      maxExtraMinutes: session.maxExtraMinutes,
      hasActiveMatch: session.hasActiveMatch,
    }) === "live"
  );
}

/** Preserva o foco atual. Na preparação, escolhe a próxima sessão com times oficiais. */
export function selectLiveNightSession(
  sessions: ReadonlyArray<NightModeSession>,
  drawsBySessionId: ReadonlyMap<string, NightModeDraw>,
  nowMs: number,
): NightModeSession | null {
  const hasCurrentSession = sessions.some((session) =>
    session.status !== "FINISHED" &&
    session.status !== "CANCELLED" &&
    (session.hasActiveMatch || (
      session.startsAtMs <= nowMs && decideInProgressSpectatorFocus({ ...session, nowMs }) === "live"
    )),
  );
  const eligible = sessions
    .filter((session) =>
      (!hasCurrentSession || session.startsAtMs <= nowMs || session.hasActiveMatch) &&
      isLiveEligibleSession(session, drawsBySessionId.get(session.id), nowMs),
    )
    .sort((a, b) => {
      const aUpcoming = a.startsAtMs > nowMs && !a.hasActiveMatch;
      const bUpcoming = b.startsAtMs > nowMs && !b.hasActiveMatch;
      if (aUpcoming !== bUpcoming) return Number(aUpcoming) - Number(bUpcoming);
      const byStart = aUpcoming ? a.startsAtMs - b.startsAtMs : b.startsAtMs - a.startsAtMs;
      return byStart || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
  return eligible[0] ?? null;
}

/** Campos mínimos para escolher o recap da Rodada (sem janela de jogo). */
export type NightFinishedSession = Pick<NightModeSession, "id" | "status" | "finishedAtMs">;

/** Sessão oficialmente encerrada mais recente por finishedAt; empate por id. */
export function selectLatestFinishedSession(
  sessions: ReadonlyArray<NightFinishedSession>,
): NightFinishedSession | null {
  const finished = sessions
    .filter((session) => session.status === "FINISHED" && session.finishedAtMs != null)
    .sort(
      (a, b) =>
        (b.finishedAtMs ?? 0) - (a.finishedAtMs ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  return finished[0] ?? null;
}

/**
 * Resolve o item exclusivo da navegação.
 * - Ao Vivo: times oficiais em sessão não terminal, antes do limite de jogo
 *   ou com partida ativa além desse limite.
 * - Caso contrário: Rodada (último FINISHED ou vazio).
 */
export function resolveNightNavMode(
  sessions: ReadonlyArray<NightModeSession>,
  draws: ReadonlyArray<NightModeDraw>,
  nowMs: number,
): NightNavMode {
  const drawsBySessionId = new Map<string, NightModeDraw>();
  for (const draw of draws) {
    // Preferir o registro ativo (invalidatedAt null); invalidado só se não houver ativo.
    const previous = drawsBySessionId.get(draw.gameSessionId);
    if (!previous || (previous.invalidatedAtMs != null && draw.invalidatedAtMs == null)) {
      drawsBySessionId.set(draw.gameSessionId, draw);
    }
  }

  const live = selectLiveNightSession(sessions, drawsBySessionId, nowMs);
  if (live) return { kind: "ao_vivo", liveSessionId: live.id };

  const finished = selectLatestFinishedSession(sessions);
  return { kind: "rodada", finishedSessionId: finished?.id ?? null };
}

export function nightNavItem(mode: NightNavMode): { href: "/rodada" | "/live"; label: "Rodada" | "Ao Vivo" } {
  if (mode.kind === "ao_vivo") return { href: "/live", label: "Ao Vivo" };
  return { href: "/rodada", label: "Rodada" };
}
