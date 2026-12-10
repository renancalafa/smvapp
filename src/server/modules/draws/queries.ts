import "server-only";
import { sortDrawRosterPlayers } from "@/domain/draw/roster-order";
import { resolveTeamDisplay } from "@/domain/team/colors";
import { db } from "@/server/db";
import { requireAdmin } from "@/server/auth/dal";
import { eligibleDrawVoter } from "@/domain/draw/voting-eligibility";
import type { Prisma } from "@/generated/prisma/client";

// Leituras do sorteio. Força (balanceScore, strengthTotal, strengthSnapshot) e nomes de
// votantes só saem daqui com `admin: true` (PROJECT.md, seção 30).

export type DrawPlayerView = { memberId: string; name: string; strength: number | null };
export type DrawTeamView = {
  id: string;
  position: number;
  name: string;
  color: string | null;
  kind: "REGULAR" | "BIRTHDAY" | "ROTATION_POOL";
  strengthTotal: number | null;
  structuralVacancies?: number;
  players: DrawPlayerView[];
};
export type DrawOptionView = {
  id: string;
  label: string;
  balanceScore: number | null;
  teams: DrawTeamView[];
  /** Votos de quem ainda é elegível. */
  votes: number;
  voterNames: string[] | null;
};
export type DrawBalanceDiagnosticsView = {
  requestedAlgorithm: "balance-v2" | "balance-v3" | string;
  usedAlgorithm: "balance-v2" | "balance-v3" | string;
  requestedStrategy: "A" | "C" | null;
  usedStrategy: "A" | "C" | null;
  advancedFlagEnabled: boolean;
  ratingsComplete: boolean;
  fallbackReason: string | null;
};

export type DrawView = {
  id: string;
  sequence: number;
  status: "PRE_VOTING" | "VOTING" | "DECIDED" | "TIED" | "INVALIDATED";
  revision?: number;
  decisionMethod: "VOTE" | "SINGLE_OPTION" | "ADMIN_RESOLUTION" | null;
  winningOptionId: string | null;
  optionDistance: number | null;
  minOptionDifference: number;
  /** Admin-only generation metadata. */
  algorithmVersion: string | null;
  balancingStrategy: string | null;
  balanceDiagnostics: DrawBalanceDiagnosticsView | null;
  createdAt: Date;
  decidedAt: Date | null;
  invalidatedAt: Date | null;
  invalidationReason: string | null;
  options: DrawOptionView[];
  eligibleVoters: number;
  /** Votos que deixaram de contar (o votante não é mais elegível). */
  ignoredVotes: number;
  myVoteOptionId: string | null;
};

const memberName = (member: { nickname: string | null; user: { name: string } }) =>
  member.nickname ? `${member.user.name} (${member.nickname})` : member.user.name;

async function loadDraws(where: Prisma.DrawWhereInput) {
  return db.draw.findMany({
    where,
    orderBy: { sequence: "desc" },
    select: {
      id: true,
      sequence: true,
      revision: true,
      status: true,
      decisionMethod: true,
      winningOptionId: true,
      optionDistance: true,
      minOptionDifference: true,
      algorithmVersion: true,
      balancingStrategy: true,
      balanceDiagnostics: true,
      createdAt: true,
      decidedAt: true,
      invalidatedAt: true,
      invalidationReason: true,
      options: {
        orderBy: { label: "asc" },
        select: {
          id: true,
          label: true,
          balanceScore: true,
          teams: {
            orderBy: { position: "asc" },
            select: {
              id: true,
              position: true,
              name: true,
              color: true,
              kind: true,
              strengthTotal: true,
              structuralVacancies: true,
              players: {
                select: {
                  memberId: true,
                  strengthSnapshot: true,
                  member: { select: { nickname: true, user: { select: { name: true } } } },
                },
              },
            },
          },
          votes: {
            select: { voterMemberId: true, voter: { select: { nickname: true, user: { select: { name: true } } } } },
          },
        },
      },
    },
  });
}

type DrawRow = Awaited<ReturnType<typeof loadDraws>>[number];

function toView(draw: DrawRow, eligible: Set<string>, admin: boolean, viewerMemberId: string): DrawView {
  // Sorteios encerrados mostram todos os votos registrados; na votação aberta só contam elegíveis.
  const counts = (memberId: string) => draw.status !== "VOTING" || eligible.has(memberId);
  let ignoredVotes = 0;
  let myVoteOptionId: string | null = null;
  const options = draw.options.map((option) => {
    const counted = option.votes.filter((vote) => counts(vote.voterMemberId));
    ignoredVotes += option.votes.length - counted.length;
    if (option.votes.some((vote) => vote.voterMemberId === viewerMemberId)) myVoteOptionId = option.id;
    return {
      id: option.id,
      label: option.label,
      balanceScore: admin ? option.balanceScore : null,
      votes: counted.length,
      voterNames: admin ? counted.map((vote) => memberName(vote.voter)).sort((a, b) => a.localeCompare(b, "pt-BR")) : null,
      teams: option.teams.map((team) => {
        const display = resolveTeamDisplay({
          name: team.name,
          color: team.color,
          kind: team.kind,
          position: team.position,
        });
        return {
          id: team.id,
          position: team.position,
          name: display.displayName,
          color: display.colorHex,
          kind: team.kind,
          strengthTotal: admin ? team.strengthTotal : null,
          structuralVacancies: team.structuralVacancies,
          // Ordenação só de apresentação: snapshot da época (não a nota atual).
          players: sortDrawRosterPlayers(
            team.players.map((player) => ({
              memberId: player.memberId,
              name: memberName(player.member),
              strength: player.strengthSnapshot,
            })),
          ).map((player) => ({
            memberId: player.memberId,
            name: player.name,
            strength: admin ? player.strength : null,
          })),
        };
      }),
    };
  });
  const diagnosticsRaw = draw.balanceDiagnostics;
  let balanceDiagnostics: DrawBalanceDiagnosticsView | null = null;
  if (admin && diagnosticsRaw && typeof diagnosticsRaw === "object" && !Array.isArray(diagnosticsRaw)) {
    const d = diagnosticsRaw as Record<string, unknown>;
    balanceDiagnostics = {
      requestedAlgorithm: typeof d.requestedAlgorithm === "string" ? d.requestedAlgorithm : "balance-v2",
      usedAlgorithm: typeof d.usedAlgorithm === "string" ? d.usedAlgorithm : "balance-v2",
      requestedStrategy: d.requestedStrategy === "A" || d.requestedStrategy === "C" ? d.requestedStrategy : null,
      usedStrategy: d.usedStrategy === "A" || d.usedStrategy === "C" ? d.usedStrategy : null,
      advancedFlagEnabled: d.advancedFlagEnabled === true,
      ratingsComplete: d.ratingsComplete === true,
      fallbackReason: typeof d.fallbackReason === "string" ? d.fallbackReason : null,
    };
  }

  return {
    id: draw.id,
    sequence: draw.sequence,
    revision: admin ? draw.revision : undefined,
    status: draw.status,
    decisionMethod: draw.decisionMethod,
    winningOptionId: draw.winningOptionId,
    optionDistance: admin ? draw.optionDistance : null,
    minOptionDifference: draw.minOptionDifference,
    algorithmVersion: admin ? draw.algorithmVersion : null,
    balancingStrategy: admin ? draw.balancingStrategy : null,
    balanceDiagnostics,
    createdAt: draw.createdAt,
    decidedAt: draw.decidedAt,
    invalidatedAt: draw.invalidatedAt,
    invalidationReason: draw.invalidationReason,
    options,
    eligibleVoters: eligible.size,
    ignoredVotes,
    myVoteOptionId,
  };
}

async function eligibleVoters(sessionId: string): Promise<Set<string>> {
  const rows = await db.sessionRegistration.findMany({
    where: {
      gameSessionId: sessionId,
      ...eligibleDrawVoter,
    },
    select: { memberId: true },
  });
  return new Set(rows.map((row) => row.memberId));
}

/** Sorteio ativo da sessão (o groupId já foi validado por quem chama). */
export async function getActiveDraw(sessionId: string, viewerMemberId: string, admin: boolean): Promise<DrawView | null> {
  const groupId = admin ? (await requireAdmin()).group.id : undefined;
  const [draws, eligible] = await Promise.all([
    loadDraws({ gameSessionId: sessionId, invalidatedAt: null,
      ...(groupId ? { gameSession: { groupId } } : { status: { not: "PRE_VOTING" } }) }),
    eligibleVoters(sessionId),
  ]);
  return draws[0] ? toView(draws[0], eligible, admin, viewerMemberId) : null;
}

/** Só o estado do sorteio ativo, para o card do início. */
export async function getActiveDrawStatus(sessionId: string) {
  const draw = await db.draw.findFirst({
    where: { gameSessionId: sessionId, invalidatedAt: null, status: { not: "PRE_VOTING" } },
    select: { status: true },
  });
  return draw?.status === "PRE_VOTING" ? null : draw?.status ?? null;
}

/** Sorteios invalidados, com opções e votos preservados (somente ADMIN). */
export async function getDrawHistory(sessionId: string, viewerMemberId: string): Promise<DrawView[]> {
  const { group } = await requireAdmin();
  const [draws, eligible] = await Promise.all([
    loadDraws({ gameSessionId: sessionId, gameSession: { groupId: group.id }, invalidatedAt: { not: null } }),
    eligibleVoters(sessionId),
  ]);
  return draws.map((draw) => toView(draw, eligible, true, viewerMemberId));
}

/** Dados para escolher a formação e os rotativos (somente ADMIN). */
export async function getFormation(sessionId: string) {
  const [session, participants, matches] = await Promise.all([
    db.gameSession.findUniqueOrThrow({
      where: { id: sessionId },
      select: {
        groupId: true,
        teamSize: true,
        maxPlayers: true,
        overflowMode: true,
        officialIncompleteTeam: true,
        priorityClosedAt: true,
        priorityDeadlineAt: true,
        drawOptionsCount: true,
        drawMinOptionDifference: true,
      },
    }),
    db.sessionRegistration.findMany({
      where: { gameSessionId: sessionId, status: "PARTICIPANT" },
      orderBy: { member: { user: { name: "asc" } } },
      select: {
        id: true,
        isRotating: true,
        modalitySnapshot: true,
        member: {
          select: {
            nickname: true,
            user: { select: { name: true } },
            baseRating: true,
            attackRating: true,
            defenseRating: true,
            physicalRating: true,
          },
        },
      },
    }),
    db.match.count({ where: { gameSessionId: sessionId } }),
  ]);
  const groupSettings = await db.groupSettings.findUnique({
    where: { groupId: session.groupId },
    select: { advancedDrawBalancingEnabled: true },
  });
  return {
    ...session,
    hasMatches: matches > 0,
    advancedDrawBalancingEnabled: groupSettings?.advancedDrawBalancingEnabled === true,
    participants: participants.map((registration) => ({
      id: registration.id,
      isRotating: registration.isRotating,
      modality: registration.modalitySnapshot,
      name: memberName(registration.member),
      baseRating: registration.member.baseRating,
      attackRating: registration.member.attackRating,
      defenseRating: registration.member.defenseRating,
      physicalRating: registration.member.physicalRating,
    })),
  };
}
