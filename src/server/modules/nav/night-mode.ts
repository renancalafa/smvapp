import "server-only";
import { matchClockHasStarted, type KickoffTimestamps } from "@/domain/match/kickoff";
import {
  nightNavItem,
  resolveNightNavMode,
  type NightModeSession,
  type NightNavMode,
} from "@/domain/nav/night-mode";
import { db } from "@/server/db";
import { officialDrawSelect, toNightModeDraw } from "@/server/modules/draws/official-teams";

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
 * - sorteio decidido e materialização de times nas sessões vivas
 */
export async function getNightNavMode(groupId: string, now = new Date()): Promise<NightNavMode> {
  const [activeSessions, latestFinished] = await Promise.all([
    db.gameSession.findMany({
      where: {
        groupId,
        status: { in: ["SCHEDULED", "OPEN", "LOCKED", "IN_PROGRESS"] },
      },
      select: {
        ...sessionSelect,
        draws: {
          where: { invalidatedAt: null, status: "DECIDED" },
          select: officialDrawSelect,
        },
      },
    }),
    db.gameSession.findFirst({
      where: { groupId, status: "FINISHED" },
      orderBy: [{ finishedAt: "desc" }, { id: "asc" }],
      select: sessionSelect,
    }),
  ]);

  const sessions: NightModeSession[] = activeSessions.map(toModeSession);
  if (latestFinished) {
    sessions.push(toModeSession(latestFinished));
  }

  const modeDraws = activeSessions.flatMap((session) => session.draws.map(toNightModeDraw));

  return resolveNightNavMode(sessions, modeDraws, now.getTime());
}
