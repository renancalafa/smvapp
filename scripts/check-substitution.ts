// SOMENTE DESENVOLVIMENTO: regressão de substituições ao vivo.
//
//   npm run check:substitution
import "dotenv/config";
import { requireLocalDatabaseUrl } from "../src/domain/db/database-safety";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import nodeModule from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { activeMatchPlayers } from "../src/domain/match/lineup";
import { PrismaClient, type Prisma } from "../src/generated/prisma/client";
import type { Viewer } from "../src/server/auth/dal";

type Tx = Prisma.TransactionClient;
type ResolveHook = (
  specifier: string,
  context: unknown,
  nextResolve: (specifier: string, context: unknown) => unknown,
) => unknown;


class SetupError extends Error {}
class Rollback extends Error {}

const emptyModule = pathToFileURL(path.resolve("node_modules/next/dist/compiled/server-only/empty.js")).href;
(nodeModule as unknown as { registerHooks(hooks: { resolve: ResolveHook }): void }).registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === "server-only" ? { url: emptyModule, shortCircuit: true } : nextResolve(specifier, context),
});

const txStore = new AsyncLocalStorage<Tx>();
(globalThis as { prisma?: unknown }).prisma = new Proxy(
  {},
  {
    get(_target, property) {
      const tx = txStore.getStore();
      if (!tx) throw new Error("db usado fora de uma transação de teste.");
      if (property === "$transaction") return <T>(run: (inner: Tx) => Promise<T>) => run(tx);
      return Reflect.get(tx, property);
    },
  },
);

const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail });
}

async function main() {
  const connectionString = requireLocalDatabaseUrl(process.env.DATABASE_URL);

  const matches = await import("../src/server/modules/matches/service");
  const stats = await import("../src/server/modules/stats/queries");
  const { ConflictError, UserFacingError } = await import("../src/server/errors");

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    try {
      await prisma.$transaction(
        (tx) =>
          txStore.run(tx, async () => {
            await dbScenario(tx, matches, stats, UserFacingError, ConflictError);
            throw new Rollback();
          }),
        { maxWait: 10_000, timeout: 120_000 },
      );
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }
  } finally {
    await prisma.$disconnect();
  }
}

async function dbScenario(
  tx: Tx,
  matches: typeof import("../src/server/modules/matches/service"),
  stats: typeof import("../src/server/modules/stats/queries"),
  UserFacingError: typeof import("../src/server/errors").UserFacingError,
  ConflictError: typeof import("../src/server/errors").ConflictError,
) {
  const group = await tx.group.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, timezone: true },
  });
  if (!group) throw new SetupError("Nenhum Group.");
  const season = await tx.season.findFirst({ where: { groupId: group.id }, select: { id: true } });
  if (!season) throw new SetupError("Nenhuma Season.");
  const admin = await tx.groupMember.findFirst({
    where: { groupId: group.id, role: "ADMIN", status: "ACTIVE" },
    select: {
      id: true,
      role: true,
      modality: true,
      status: true,
      user: { select: { id: true, username: true, name: true } },
    },
  });
  if (!admin) throw new SetupError("Nenhum ADMIN.");
  const players = await tx.groupMember.findMany({
    where: { groupId: group.id, role: "PLAYER", status: "ACTIVE" },
    orderBy: { user: { username: "asc" } },
    take: 8,
    select: {
      id: true,
      role: true,
      modality: true,
      status: true,
      user: { select: { id: true, username: true, name: true } },
    },
  });
  if (players.length < 8) throw new SetupError("Precisa de 8 jogadores (npm run seed:test-players).");

  const viewer = (member: typeof admin | (typeof players)[number]): Viewer => ({
    sessionId: "check-substitution",
    user: { id: member.user.id, username: member.user.username, name: member.user.name, mustChangePassword: false },
    group,
    member: { id: member.id, role: member.role, modality: member.modality, status: member.status },
  });
  const adminViewer = viewer(admin);

  const now = Date.now();
  const hour = 3_600_000;
  const session = await tx.gameSession.create({
    data: {
      groupId: group.id,
      seasonId: season.id,
      status: "OPEN",
      type: "NORMAL",
      origin: "EXTRAORDINARY",
      scheduledFor: new Date(now + 24 * hour),
      startsAt: new Date(now - hour),
      endsAt: new Date(now + 26 * hour),
      maxExtraMinutes: 10,
      registrationOpensAt: new Date(now - 3 * hour),
      openedAt: new Date(now - 3 * hour),
      priorityDeadlineAt: new Date(now - 2 * hour),
      priorityClosedAt: new Date(now - 2 * hour),
      maxPlayers: 20,
      teamSize: 2,
      matchDurationSec: 420,
      drawOptionsCount: 1,
      drawMinOptionDifference: 1,
      dailyFeeCents: 1000,
      venueName: "Teste substituição (rollback)",
    },
    select: { id: true },
  });

  const draw = await tx.draw.create({
    data: {
      gameSessionId: session.id,
      sequence: 1,
      status: "VOTING",
      seed: "check-substitution",
      algorithmVersion: "balance-v1",
      minOptionDifference: 1,
      createdByUserId: admin.user.id,
      options: {
        create: {
          label: "A",
          balanceScore: 0,
          teams: {
            create: [1, 2, 3, 4].map((position) => ({
              position,
              name: `Time ${position}`,
              kind: "REGULAR" as const,
              strengthTotal: 0,
            })),
          },
        },
      },
    },
    select: { id: true, options: { select: { id: true, teams: { select: { id: true, position: true } } } } },
  });
  const option = draw.options[0]!;
  await tx.draw.update({
    where: { id: draw.id },
    data: {
      status: "DECIDED",
      decisionMethod: "SINGLE_OPTION",
      winningOptionId: option.id,
      decidedAt: new Date(),
      decidedByUserId: admin.user.id,
      votingClosedAt: new Date(),
    },
  });

  const sessionTeams: { id: string; position: number }[] = [];
  for (const drawTeam of option.teams) {
    const created = await tx.sessionTeam.create({
      data: {
        gameSessionId: session.id,
        sourceDrawTeamId: drawTeam.id,
        origin: "DRAW",
        kind: "REGULAR",
        name: `Time ${drawTeam.position}`,
        initialQueuePosition: drawTeam.position,
      },
      select: { id: true },
    });
    sessionTeams.push({ id: created.id, position: drawTeam.position });
  }
  sessionTeams.sort((a, b) => a.position - b.position);

  for (let i = 0; i < 8; i++) {
    const member = players[i]!;
    const team = sessionTeams[Math.floor(i / 2)]!;
    await tx.sessionRegistration.create({
      data: {
        gameSessionId: session.id,
        memberId: member.id,
        status: "PARTICIPANT",
        queuedAt: new Date(),
        queueSortAt: new Date(),
        priorityTier: "GENERAL",
        modalitySnapshot: member.modality,
        source: "ADMIN",
        respondedAt: new Date(),
      },
    });
    await tx.sessionTeamPlayer.create({
      data: { sessionTeamId: team.id, gameSessionId: session.id, memberId: member.id },
    });
  }

  const team1 = sessionTeams.find((t) => t.position === 1)!;
  const team2 = sessionTeams.find((t) => t.position === 2)!;
  const team3 = sessionTeams.find((t) => t.position === 3)!;
  const team4 = sessionTeams.find((t) => t.position === 4)!;

  // Time 1: players[0], players[1] · Time 2: players[2], players[3]
  // Time 3: players[4], players[5] · Time 4: players[6], players[7]
  const outPlayer = players[0]!;
  const teammate = players[1]!;
  const loanPlayer = players[4]!; // Time 3 — empréstimo
  let match = await matches.kickoffMatchWithTeams(adminViewer, session.id, {
    operationId: randomUUID(),
    expectedSequence: 1,
    teamAId: team1.id,
    teamBId: team2.id,
  });
  check(
    "escalação inicial com enteredAt e sem leftAt",
    match.players.length === 4 &&
      match.players.every((player) => player.enteredAt && player.leftAt === null),
  );
  const firstEnteredAt = match.players.find((player) => player.memberId === outPlayer.id)!.enteredAt;

  match = await matches.recordMatchEvent(adminViewer, session.id, {
    matchId: match.id,
    expectedVersion: match.version,
    operationId: randomUUID(),
    type: "GOAL",
    memberId: outPlayer.id,
    assistMemberId: teammate.id,
  });
  check("gol do titular antes da troca", match.scoreA === 1 && match.scoreB === 0);

  const homeBefore = await tx.sessionTeamPlayer.findMany({
    where: { gameSessionId: session.id },
    select: { memberId: true, sessionTeamId: true },
    orderBy: { memberId: "asc" },
  });

  match = await matches.substituteMatchPlayer(adminViewer, session.id, {
    matchId: match.id,
    expectedVersion: match.version,
    operationId: randomUUID(),
    outMemberId: outPlayer.id,
    inMemberId: loanPlayer.id,
  });

  const outRow = match.players.find((player) => player.memberId === outPlayer.id)!;
  const inRow = match.players.find((player) => player.memberId === loanPlayer.id)!;
  const onField = activeMatchPlayers(match.players);
  check(
    "substituição normal / empréstimo: sai e entra no mesmo lado",
    !!outRow.leftAt &&
      inRow.leftAt === null &&
      inRow.teamId === team1.id &&
      onField.some((player) => player.memberId === loanPlayer.id) &&
      !onField.some((player) => player.memberId === outPlayer.id),
  );

  const homeAfter = await tx.sessionTeamPlayer.findMany({
    where: { gameSessionId: session.id },
    select: { memberId: true, sessionTeamId: true },
    orderBy: { memberId: "asc" },
  });
  check(
    "SessionTeamPlayer oficial inalterado",
    JSON.stringify(homeBefore) === JSON.stringify(homeAfter),
  );
  const loanHome = homeAfter.find((row) => row.memberId === loanPlayer.id);
  check("emprestado mantém time da noite", loanHome?.sessionTeamId === team3.id);

  const unavailCount = await tx.playerUnavailability.count({
    where: { sessionRegistration: { gameSessionId: session.id } },
  });
  check("substituição não cria PlayerUnavailability", unavailCount === 0);

  const scoutsAfterSub = match.events.filter((event) => !event.voidedAt);
  check(
    "scouts do titular preservados após saída (gol+assist)",
    scoutsAfterSub.some(
      (event) =>
        event.type === "GOAL" &&
        event.memberId === outPlayer.id &&
        event.assistMemberId === teammate.id,
    ),
  );

  match = await matches.recordMatchEvent(adminViewer, session.id, {
    matchId: match.id,
    expectedVersion: match.version,
    operationId: randomUUID(),
    type: "GOAL",
    memberId: loanPlayer.id,
  });
  check("substituto pode marcar", match.scoreA === 2 && match.scoreB === 0);
  check(
    "gol do titular permanece atribuído após gol do substituto",
    match.events.filter((event) => !event.voidedAt && event.type === "GOAL" && event.memberId === outPlayer.id)
      .length === 1,
  );

  async function syncMatchVersion() {
    // Harness: comando rejeitado após bump não dá rollback no tx compartilhado.
    const row = await tx.match.findUniqueOrThrow({
      where: { id: match.id },
      select: { version: true },
    });
    match = { ...match, version: row.version };
  }

  try {
    await matches.recordMatchEvent(adminViewer, session.id, {
      matchId: match.id,
      expectedVersion: match.version,
      operationId: randomUUID(),
      type: "BIG_MISS",
      memberId: outPlayer.id,
    });
    check("titular que saiu não recebe eventos", false);
  } catch (error) {
    check(
      "titular que saiu não recebe eventos",
      error instanceof UserFacingError && error.message.includes("em campo"),
    );
  }
  await syncMatchVersion();

  try {
    await matches.substituteMatchPlayer(adminViewer, session.id, {
      matchId: match.id,
      expectedVersion: match.version,
      operationId: randomUUID(),
      outMemberId: outPlayer.id,
      inMemberId: players[5]!.id,
    });
    check("substituir quem já saiu rejeita", false);
  } catch (error) {
    check(
      "substituir quem já saiu rejeita",
      error instanceof UserFacingError && error.message.includes("em campo"),
    );
  }
  await syncMatchVersion();

  try {
    await matches.substituteMatchPlayer(adminViewer, session.id, {
      matchId: match.id,
      expectedVersion: match.version,
      operationId: randomUUID(),
      outMemberId: teammate.id,
      inMemberId: loanPlayer.id,
    });
    check("substituto já em campo rejeita", false);
  } catch (error) {
    check(
      "substituto já em campo rejeita",
      error instanceof UserFacingError && error.message.includes("já está em campo"),
    );
  }
  await syncMatchVersion();

  const opponent = players[2]!; // Time 2, em campo
  try {
    await matches.substituteMatchPlayer(adminViewer, session.id, {
      matchId: match.id,
      expectedVersion: match.version,
      operationId: randomUUID(),
      outMemberId: opponent.id,
      inMemberId: outPlayer.id,
    });
    check("reentrada no outro lado rejeita", false);
  } catch (error) {
    check(
      "reentrada no outro lado rejeita",
      error instanceof UserFacingError && error.message.includes("outro time"),
    );
  }
  await syncMatchVersion();

  match = await matches.substituteMatchPlayer(adminViewer, session.id, {
    matchId: match.id,
    expectedVersion: match.version,
    operationId: randomUUID(),
    outMemberId: loanPlayer.id,
    inMemberId: outPlayer.id,
  });
  const reentered = match.players.find((player) => player.memberId === outPlayer.id)!;
  check(
    "reentrada preserva enteredAt e teamId",
    reentered.leftAt === null &&
      reentered.enteredAt === firstEnteredAt &&
      reentered.teamId === team1.id,
  );
  const subHistory = await tx.matchSubstitution.findMany({
    where: { matchId: match.id },
    orderBy: { substitutedAt: "asc" },
    select: { outMemberId: true, inMemberId: true, teamId: true },
  });
  check(
    "histórico append-only de substituições",
    subHistory.length === 2 &&
      subHistory[0]!.outMemberId === outPlayer.id &&
      subHistory[0]!.inMemberId === loanPlayer.id &&
      subHistory[1]!.outMemberId === loanPlayer.id &&
      subHistory[1]!.inMemberId === outPlayer.id &&
      subHistory.every((row) => row.teamId === team1.id),
  );

  match = await matches.recordMatchEvent(adminViewer, session.id, {
    matchId: match.id,
    expectedVersion: match.version,
    operationId: randomUUID(),
    type: "GOAL",
    memberId: outPlayer.id,
  });
  check("titular reentrante pode marcar de novo", match.scoreA === 3 && match.scoreB === 0);

  try {
    await matches.substituteMatchPlayer(adminViewer, session.id, {
      matchId: match.id,
      expectedVersion: match.version - 1,
      operationId: randomUUID(),
      outMemberId: teammate.id,
      inMemberId: players[5]!.id,
    });
    check("versão stale rejeita", false);
  } catch (error) {
    check("versão stale rejeita", error instanceof ConflictError);
  }
  await syncMatchVersion();

  const finished = await matches.finishMatch(adminViewer, session.id, {
    matchId: match.id,
    expectedVersion: match.version,
    expectedScoreA: match.scoreA,
    expectedScoreB: match.scoreB,
    operationId: randomUUID(),
  });
  check("finalização após substituição", finished.status === "FINISHED" && finished.scoreA === 3);

  const table = await stats.getPlayerStatsTable(group.id, group.timezone, {
    kind: "session",
    sessionId: session.id,
  });
  const outStats = table.find((row) => row.memberId === outPlayer.id)!;
  const loanStats = table.find((row) => row.memberId === loanPlayer.id)!;
  const assistStats = table.find((row) => row.memberId === teammate.id)!;
  check(
    "estatísticas históricas do titular preservadas",
    outStats.totals.goals === 2 && outStats.totals.matchesPlayed === 1 && outStats.totals.wins === 1,
  );
  check(
    "estatísticas do substituto (gol + PJ/V)",
    loanStats.totals.goals === 1 && loanStats.totals.matchesPlayed === 1 && loanStats.totals.wins === 1,
  );
  check("assistência do companheiro preservada", assistStats.totals.assists === 1);

  const { suggestMatchupAfterHistory } = await import("../src/domain/match/queue");
  const suggestion = suggestMatchupAfterHistory({
    regularTeams: sessionTeams.map((team) => ({ id: team.id, initialQueuePosition: team.position })),
    finished: [
      {
        teamAId: team1.id,
        teamBId: team2.id,
        scoreA: 3,
        scoreB: 0,
        penaltyWinnerTeamId: null,
      },
    ],
  });
  check("rotação Rei da Mesa após finalização (sem depender do lineup)", !!suggestion);

  const next = await matches.kickoffMatchWithTeams(adminViewer, session.id, {
    operationId: randomUUID(),
    expectedSequence: 2,
    teamAId: team3.id,
    teamBId: team4.id,
  });
  check(
    "próxima partida: empréstimo não altera time 3",
    next.teamA.id === team3.id &&
      activeMatchPlayers(next.players).some((player) => player.memberId === loanPlayer.id) &&
      activeMatchPlayers(next.players).every((player) => player.teamId === team3.id || player.teamId === team4.id),
  );

  await matches.finishMatch(adminViewer, session.id, {
    matchId: next.id,
    expectedVersion: next.version,
    expectedScoreA: next.scoreA,
    expectedScoreB: next.scoreB,
    operationId: randomUUID(),
  });

  // Titular que saiu na 1ª volta na escalação oficial do time 1.
  const kickoff = {
    operationId: randomUUID(),
    expectedSequence: 3,
    teamAId: team1.id,
    teamBId: team2.id,
    replacements: [{ teamId: team1.id, outMemberId: outPlayer.id, inMemberId: loanPlayer.id }],
  };
  const third = await matches.kickoffMatchWithTeams(adminViewer, session.id, kickoff);
  const replay = await matches.kickoffMatchWithTeams(adminViewer, session.id, kickoff);
  check("pré-apito temporário e retry", replay.id === third.id &&
    third.players.some((row) => row.memberId === loanPlayer.id && row.teamId === team1.id) &&
    !third.players.some((row) => row.memberId === outPlayer.id));
  const roster = await tx.sessionTeamPlayer.findMany({ where: { gameSessionId: session.id } });
  check("escalações oficiais preservadas", roster.length === 8 &&
    roster.some((row) => row.memberId === outPlayer.id && row.sessionTeamId === team1.id) &&
    roster.some((row) => row.memberId === loanPlayer.id && row.sessionTeamId === team3.id));

  async function win(match: Awaited<ReturnType<typeof matches.kickoffMatchWithTeams>>) {
    const scored = await matches.recordMatchEvent(adminViewer, session.id, {
      matchId: match.id, expectedVersion: match.version, operationId: randomUUID(),
      type: "GOAL", memberId: teammate.id,
    });
    await matches.finishMatch(adminViewer, session.id, {
      matchId: scored.id, expectedVersion: scored.version, operationId: randomUUID(),
      expectedScoreA: scored.scoreA, expectedScoreB: scored.scoreB,
    });
  }
  await win(third);
  const draft = await matches.confirmMatchTeams(adminViewer, session.id, {
    operationId: randomUUID(), expectedSequence: 4, teamAId: team1.id, teamBId: team4.id,
  });
  const scout = viewer(players[7]!);
  await tx.sessionScout.create({
    data: { gameSessionId: session.id, userId: scout.user.id, assignedByUserId: adminViewer.user.id },
  });
  const splitKickoff = {
    matchId: draft.id, expectedVersion: draft.version, operationId: randomUUID(),
  };
  const fourth = await matches.startMatchClock(scout, session.id, splitKickoff);
  const splitReplay = await matches.startMatchClock(scout, session.id, splitKickoff);
  check("authorized scout can start and retry split kickoff", splitReplay.id === fourth.id);
  check("vencedor mantém substituto no apito separado",
    fourth.players.some((row) => row.memberId === loanPlayer.id && row.teamId === team1.id));
  await win(fourth);
  const { resolveLineup } = await import("../src/server/modules/matches/replacements");
  const previous = {
    id: fourth.id, teamAId: team1.id, teamBId: team4.id,
    scoreA: 1, scoreB: 0, penaltyWinnerTeamId: null,
  };
  const lineupAt = new Date();
  const alternate = players[2]!;
  const slot = { teamId: team1.id, outMemberId: outPlayer.id };
  const changed = await resolveLineup(tx, session.id, [team1.id, team4.id], lineupAt, previous,
    [{ ...slot, inMemberId: alternate.id }]);
  check("operator can supersede a carried replacement",
    changed.active[0]?.inMemberId === alternate.id && changed.changes.some((c) => c.reason === "SUPERSEDED"));
  const cancelled = await resolveLineup(tx, session.id, [team1.id, team4.id], lineupAt, previous,
    [{ ...slot, inMemberId: null }]);
  check("operator can cancel a carried replacement",
    !cancelled.active.length && cancelled.changes.some((c) => c.reason === "CANCELLED"));
  const rotated = await resolveLineup(tx, session.id, [team1.id, team4.id], lineupAt, { ...previous, scoreA: 0, scoreB: 1 });
  check("losing destination expires even if manually selected again",
    !rotated.active.length && rotated.changes.some((c) => c.reason === "DESTINATION_ROTATED"));
  const registration = await tx.sessionRegistration.findFirstOrThrow({
    where: { gameSessionId: session.id, memberId: loanPlayer.id },
  });
  await tx.sessionRegistration.update({ where: { id: registration.id }, data: { attendance: "ABSENT" } });
  const ineligible = await resolveLineup(tx, session.id, [team1.id, team4.id], lineupAt, previous);
  check("ineligible replacement expires",
    !ineligible.active.length && ineligible.changes.some((c) => c.reason === "SUBSTITUTE_INELIGIBLE"));
  await tx.sessionRegistration.update({ where: { id: registration.id }, data: { attendance: registration.attendance } });
  try {
    await resolveLineup(tx, session.id, [team1.id, team3.id], lineupAt, previous, [{ ...slot, inMemberId: loanPlayer.id }]);
    check("cannot select a player from an opposing team", false);
  } catch (error) {
    check("cannot select a player from an opposing team", error instanceof UserFacingError);
  }
  const fifth = await matches.kickoffMatchWithTeams(adminViewer, session.id, {
    operationId: randomUUID(), expectedSequence: 5, teamAId: team1.id, teamBId: team3.id,
  });
  check("retorno ao time oficial e restauração da vaga", fifth.players.some(
    (row) => row.memberId === outPlayer.id && row.teamId === team1.id) &&
    fifth.players.filter((row) => row.memberId === loanPlayer.id).length === 1 &&
    fifth.players.some((row) => row.memberId === loanPlayer.id && row.teamId === team3.id));
  try {
    await matches.kickoffMatchWithTeams(adminViewer, session.id, {
      ...kickoff, operationId: randomUUID(), expectedSequence: 5,
    });
    check("competing kickoff cannot overwrite an accepted lineup", false);
  } catch (error) {
    check("competing kickoff cannot overwrite an accepted lineup", error instanceof ConflictError);
  }
  const originalMatch = await tx.matchPlayer.findMany({ where: { matchId: third.id } });
  check("expiration leaves completed appearances unchanged",
    originalMatch.some((row) => row.memberId === loanPlayer.id && row.teamId === team1.id) &&
    !originalMatch.some((row) => row.memberId === outPlayer.id));
  const audits = await tx.auditLog.findMany({
    where: { gameSessionId: session.id, action: "MATCH_REPLACEMENTS_RESOLVED" },
  });
  check("audita seleção, continuidade e expiração", audits.filter((a) => a.entityId === third.id).length === 1 &&
    JSON.stringify(audits.find((a) => a.entityId === fourth.id)?.after).includes("CARRIED") &&
    JSON.stringify(audits.find((a) => a.entityId === fifth.id)?.after).includes("HOME_TEAM_PLAYING"));

}

main()
  .then(() => {
    for (const result of results) {
      console.log(
        `${result.ok ? "ok  " : "FAIL"} ${result.name}${result.ok || !result.detail ? "" : ` (${result.detail})`}`,
      );
    }
    const failed = results.filter((result) => !result.ok).length;
    console.log(`\n${results.length - failed}/${results.length} verificações passaram. Nada foi gravado (rollback).`);
    if (failed > 0) process.exit(1);
  })
  .catch((error: unknown) => {
    console.error(error instanceof SetupError ? `Erro: ${error.message}` : error);
    process.exit(1);
  });
