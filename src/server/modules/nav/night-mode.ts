import "server-only";
import { matchClockHasStarted, type KickoffTimestamps } from "@/domain/match/kickoff";
import {
  nightNavItem,
  resolveNightNavMode,
  type NightModeDraw,
  type NightModeSession,
  type NightNavMode,
} from "@/domain/nav/night-mode";
import { db } from "@/server/db";

export type { NightNavMode };
export { nightNavItem };

const sessionSelect = {
  id: true,
  status: true,
  startsAt: true,
  endsAt: true,
  maxExtraMinutes: true,
  finishedAt: true,
  matches: {
    where: { status: "IN_PROGRESS" as const },
    select: {
      status: true,
      startedAt: true,
      pausedAt: true,
      pausedTotalMs: true,
    },
  },
} as const;

function toModeSession(session: {
  id: string;
  status: NightModeSession["status"];
  startsAt: Date;
  endsAt: Date;
  maxExtraMinutes: number;
  finishedAt: Date | null;
  matches: Array<{
    status: KickoffTimestamps["status"];
    startedAt: Date;
    pausedAt: Date | null;
    pausedTotalMs: number;
  }>;
}): NightModeSession {
  return {
    id: session.id,
    status: session.status,
    startsAtMs: session.startsAt.getTime(),
    endsAtMs: session.endsAt.getTime(),
    maxExtraMinutes: session.maxExtraMinutes,
    finishedAtMs: session.finishedAt?.getTime() ?? null,
    hasActiveMatch: session.matches.some((match) => matchClockHasStarted(match)),
  };
}

/**
 * Carrega só o necessário para Rodada ↔ Ao Vivo:
 * - sessões vivas (não FINISHED/CANCELLED)
 * - a FINISHED mais recente (para recap)
 * - draws de sessões não canceladas
 * Sem mudar a lógica de resolveNightNavMode.
 */
export async function getNightNavMode(groupId: string, now = new Date()): Promise<NightNavMode> {
  const [activeSessions, latestFinished, draws] = await Promise.all([
    db.gameSession.findMany({
      where: {
        groupId,
        status: { in: ["SCHEDULED", "OPEN", "LOCKED", "IN_PROGRESS"] },
      },
      select: sessionSelect,
    }),
    db.gameSession.findFirst({
      where: { groupId, status: "FINISHED" },
      orderBy: [{ finishedAt: "desc" }, { id: "asc" }],
      select: sessionSelect,
    }),
    db.draw.findMany({
      where: {
        gameSession: {
          groupId,
          status: { not: "CANCELLED" },
        },
      },
      select: {
        gameSessionId: true,
        status: true,
        winningOptionId: true,
        invalidatedAt: true,
      },
    }),
  ]);

  const sessions: NightModeSession[] = activeSessions.map(toModeSession);
  if (latestFinished) {
    sessions.push(toModeSession(latestFinished));
  }

  const modeDraws: NightModeDraw[] = draws.map((draw) => ({
    gameSessionId: draw.gameSessionId,
    status: draw.status,
    winningOptionId: draw.winningOptionId,
    invalidatedAtMs: draw.invalidatedAt?.getTime() ?? null,
  }));

  return resolveNightNavMode(sessions, modeDraws, now.getTime());
}
