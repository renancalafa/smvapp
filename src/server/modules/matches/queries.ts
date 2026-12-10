import "server-only";
import { replacementWinner, type Replacement } from "@/domain/match/replacements";
import { readMatchReplacements } from "./replacements";
import { matchClockHasStarted } from "@/domain/match/kickoff";
import {
  scoreFromEvents,
  softFirstMatchHint,
  suggestMatchupAfterHistory,
  type QueueTeam,
} from "@/domain/match/queue";
import { resolveTeamDisplay } from "@/domain/team/colors";
import { db } from "@/server/db";
import { buildMatchView, type MatchView } from "./view";

export type { MatchView };

export type TeamSummary = {
  id: string;
  name: string;
  color: string | null;
  initialQueuePosition: number | null;
  kind: "REGULAR" | "BIRTHDAY" | "ROTATION_POOL";
  structuralVacancies?: number;
};

export type TeamRosterPlayer = {
  memberId: string;
  teamId: string;
  name: string;
  nickname: string | null;
  role: "FIELD" | "GOALKEEPER";
};

/** Participantes da sessão para escolha de substituto (empréstimo incluso). */
export type SessionParticipantOption = {
  memberId: string;
  name: string;
  nickname: string | null;
  homeTeamId: string | null;
  homeTeamName: string | null;
  eligible: boolean;
};

export type LiveBoard = {
  sessionId: string;
  matchDurationSec: number;
  teamCount: 3 | 4 | null;
  teams: TeamSummary[];
  /** Escalação atual por SessionTeam (para placar pré-apito sem Match). */
  rostersByTeamId: Record<string, TeamRosterPlayer[]>;
  /** PARTICIPANT da sessão (candidatos a entrar na partida). */
  participants: SessionParticipantOption[];
  current: MatchView | null;
  /** Sugestão Rei da Mesa (null na 1ª partida; o ADMIN escolhe livremente). */
  suggested: { teamAId: string; teamBId: string; waitingTeamIds: string[] } | null;
  /** Hint fraco 1×2 só quando ainda não há partidas (não obrigatório). */
  softHint: { teamAId: string; teamBId: string } | null;
  nextSequence: number;
  priorReplacements: Replacement[];
  previousWinnerId: string | null;
  history: {
    id: string;
    sequence: number;
    teamAName: string;
    teamBName: string;
    scoreA: number;
    scoreB: number;
    penaltyWinnerTeamId: string | null;
    endedAt: string | null;
  }[];
  participantsFrozen: boolean;
};

/** Fila Rei da Mesa: REGULAR + BIRTHDAY (Panela legado usa posição do DrawTeam). */
async function loadPlayableQueue(sessionId: string): Promise<QueueTeam[]> {
  const teams = await db.sessionTeam.findMany({
    where: { gameSessionId: sessionId, kind: { in: ["REGULAR", "BIRTHDAY"] } },
    select: {
      id: true,
      kind: true,
      initialQueuePosition: true,
      sourceDrawTeam: { select: { position: true } },
    },
  });
  return teams.flatMap((team) => {
    const initialQueuePosition =
      team.initialQueuePosition ??
      (team.kind === "BIRTHDAY" ? team.sourceDrawTeam?.position ?? null : null);
    if (initialQueuePosition === null) return [];
    return [{ id: team.id, initialQueuePosition }];
  });
}

export async function getLiveBoard(groupId: string, sessionId: string, now = new Date()): Promise<LiveBoard | null> {
  const session = await db.gameSession.findFirst({
    where: { id: sessionId, groupId },
    select: {
      id: true,
      status: true,
      matchDurationSec: true,
      teams: {
        orderBy: { initialQueuePosition: "asc" },
        select: { id: true, name: true, color: true, initialQueuePosition: true, kind: true, structuralVacancies: true },
      },
      matches: {
        select: { status: true, startedAt: true, pausedAt: true, pausedTotalMs: true },
      },
    },
  });
  if (!session) return null;

  // Sessão encerrada/cancelada: histórico permanece; nenhum placar "atual" ou sugestão de próxima.
  const sessionClosed = session.status === "FINISHED" || session.status === "CANCELLED";

  const displayById = new Map(
    session.teams.map((team) => {
      const display = resolveTeamDisplay({
        name: team.name,
        color: team.color,
        kind: team.kind,
        position: team.initialQueuePosition,
      });
      return [team.id, display] as const;
    }),
  );
  const resolvedTeams: TeamSummary[] = session.teams.map((team) => {
    const display = displayById.get(team.id)!;
    return {
      id: team.id,
      name: display.displayName,
      color: display.colorHex,
      initialQueuePosition: team.initialQueuePosition,
      structuralVacancies: team.structuralVacancies,
      kind: team.kind,
    };
  });

  const matches = await db.match.findMany({
    where: { gameSessionId: sessionId, status: { not: "CANCELLED" } },
    orderBy: { sequence: "asc" },
    select: {
      id: true,
      sequence: true,
      status: true,
      teamAId: true,
      teamBId: true,
      penaltyWinnerTeamId: true,
      endedAt: true,
      startedAt: true,
      pausedAt: true,
      pausedTotalMs: true,
      teamA: { select: { name: true } },
      teamB: { select: { name: true } },
      events: { select: { type: true, teamId: true, voidedAt: true } },
    },
  });

  const currentRow = sessionClosed
    ? null
    : (matches.find((match) => match.status === "IN_PROGRESS") ?? null);
  const current = currentRow ? await buildMatchView(db, currentRow.id, now) : null;

  const finished = matches
    .filter((match) => match.status === "FINISHED")
    .map((match) => {
      const { scoreA, scoreB } = scoreFromEvents(match.events, match.teamAId, match.teamBId);
      return {
        id: match.id,
        sequence: match.sequence,
        teamAId: match.teamAId,
        teamBId: match.teamBId,
        teamAName: displayById.get(match.teamAId)?.displayName ?? match.teamA.name,
        teamBName: displayById.get(match.teamBId)?.displayName ?? match.teamB.name,
        scoreA,
        scoreB,
        penaltyWinnerTeamId: match.penaltyWinnerTeamId,
        endedAt: match.endedAt?.toISOString() ?? null,
      };
    });

  const regular = await loadPlayableQueue(sessionId);
  const teamCount = regular.length === 3 || regular.length === 4 ? regular.length : null;
  let suggested: LiveBoard["suggested"] = null;
  let softHint: LiveBoard["softHint"] = null;
  if (!sessionClosed && teamCount && !currentRow) {
    try {
      const matchup = suggestMatchupAfterHistory({
        regularTeams: regular,
        finished: finished.map((match) => ({
          teamAId: match.teamAId,
          teamBId: match.teamBId,
          scoreA: match.scoreA,
          scoreB: match.scoreB,
          penaltyWinnerTeamId: match.penaltyWinnerTeamId,
        })),
      });
      if (matchup) {
        suggested = {
          teamAId: matchup.teamAId,
          teamBId: matchup.teamBId,
          waitingTeamIds: matchup.waiting.map((team) => team.id),
        };
      } else {
        const hint = softFirstMatchHint(regular);
        if (hint) softHint = { teamAId: hint.teamAId, teamBId: hint.teamBId };
      }
    } catch {
      suggested = null;
    }
  }

  const rosterRows = await db.sessionTeamPlayer.findMany({
    where: { gameSessionId: sessionId },
    select: {
      memberId: true,
      sessionTeamId: true,
      member: {
        select: {
          nickname: true,
          user: { select: { name: true } },
        },
      },
    },
  });
  const rostersByTeamId: Record<string, TeamRosterPlayer[]> = {};
  const homeTeamByMember = new Map<string, { id: string; name: string }>();
  for (const row of rosterRows) {
    const list = rostersByTeamId[row.sessionTeamId] ?? [];
    list.push({
      memberId: row.memberId,
      teamId: row.sessionTeamId,
      name: row.member.user.name,
      nickname: row.member.nickname,
      role: "FIELD",
    });
    rostersByTeamId[row.sessionTeamId] = list;
    homeTeamByMember.set(row.memberId, {
      id: row.sessionTeamId,
      name: displayById.get(row.sessionTeamId)?.displayName ?? "Time",
    });
  }

  const participantRows = await db.sessionRegistration.findMany({
    where: { gameSessionId: sessionId, status: "PARTICIPANT" },
    select: {
      memberId: true,
      attendance: true,
      unavailabilities: {
        where: { startedAt: { lte: now }, OR: [{ endedAt: null }, { endedAt: { gt: now } }] },
        select: { id: true }, take: 1,
      },
      member: { select: { nickname: true, user: { select: { name: true } } } },
    },
  });
  const participants: SessionParticipantOption[] = participantRows.map((row) => {
    const home = homeTeamByMember.get(row.memberId) ?? null;
    return {
      memberId: row.memberId,
      name: row.member.user.name,
      nickname: row.member.nickname,
      eligible: row.attendance !== "ABSENT" && !row.unavailabilities.length,
      homeTeamId: home?.id ?? null,
      homeTeamName: home?.name ?? null,
    };
  });

  const previous = finished.at(-1);
  return {
    sessionId: session.id,
    matchDurationSec: session.matchDurationSec,
    teamCount,
    teams: resolvedTeams,
    rostersByTeamId,
    participants,
    current,
    suggested,
    softHint,
    nextSequence: finished.length + 1,
    priorReplacements: previous ? await readMatchReplacements(db, sessionId, previous.id) : [],
    previousWinnerId: previous ? replacementWinner(previous) : null,
    history: finished.map((match) => ({
      id: match.id,
      sequence: match.sequence,
      teamAName: match.teamAName,
      teamBName: match.teamBName,
      scoreA: match.scoreA,
      scoreB: match.scoreB,
      penaltyWinnerTeamId: match.penaltyWinnerTeamId,
      endedAt: match.endedAt,
    })),
    participantsFrozen: session.matches.some((match) => matchClockHasStarted(match)),
  };
}
