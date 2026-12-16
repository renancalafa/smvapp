import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import nodeModule from "node:module";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import type { Viewer } from "../src/server/auth/dal";

const target = "postgresql://ci:ci@127.0.0.1:55447/smv_rotativos_test";
const teamSize = 5;
const hour = 3_600_000;
const ratings = [3, 4, 2, 5, 3, 1, 4, 3, 2, 5, 3, 4, 1, 3, 2, 4, 5, 3, 2];

async function main() {
  if (process.env.SMV_ROTATIVOS_TEST_DATABASE_URL !== target ||
      process.env.SMV_DB_TARGET !== "local" || process.env.PUSH_DISPATCH_ENABLED !== "false" ||
      process.env.DIRECT_URL || (process.env.DATABASE_URL && process.env.DATABASE_URL !== target)) {
    throw new Error("Persisted Rotativos requires the disposable loopback smv_rotativos_test target, local mode and disabled push.");
  }

  const service = new PrismaClient({ adapter: new PrismaPg({ connectionString: target, max: 1 }) });
  const reader = new PrismaClient({ adapter: new PrismaPg({ connectionString: target, max: 1 }) });

  try {
    const identity = (client: PrismaClient) => client.$queryRaw<{ database: string; username: string; pid: number }[]>`
      SELECT current_database() AS database, current_user AS username, pg_backend_pid() AS pid
    `;
    const [[writerIdentity], [readerIdentity]] = await Promise.all([identity(service), identity(reader)]);
    for (const connection of [writerIdentity, readerIdentity]) {
      assert.equal(connection.database, "smv_rotativos_test");
      assert.equal(connection.username, "ci");
    }
    assert.notEqual(writerIdentity.pid, readerIdentity.pid);

    const now = Date.now();
    const { group, season, admin, members } = await service.$transaction(async (tx) => {
      const counts = [await tx.group.count(), await tx.user.count(), await tx.loginThrottle.count()];
      assert.deepEqual(counts, [0, 0, 0], "Rotativos needs a clean migrated database without business fixtures.");
      const group = await tx.group.create({
        data: { name: "CI Rotativos", slug: "ci-rotativos", timezone: "America/Fortaleza" },
      });
      const season = await tx.season.create({
        data: { groupId: group.id, name: "CI Rotativos season", startsOn: new Date(now - 48 * hour), endsOn: new Date(now + 48 * hour) },
      });
      const admin = await tx.groupMember.create({
        data: {
          group: { connect: { id: group.id } }, role: "ADMIN", status: "ACTIVE", modality: "MONTHLY", baseRating: 3,
          user: { create: { username: "ci-rotativos-admin", name: "CI Rotativos Admin", passwordHash: "fixture-login-disabled" } },
        },
        include: { user: true },
      });
      const members = [];
      for (const [index, baseRating] of ratings.entries()) {
        const number = String(index + 1).padStart(2, "0");
        members.push(await tx.groupMember.create({
          data: {
            group: { connect: { id: group.id } }, role: "PLAYER", status: "ACTIVE", modality: index < 12 ? "MONTHLY" : "DAILY", baseRating,
            user: { create: { username: `ci-rotativos-${number}`, name: `CI Rotativos ${number}`, passwordHash: "fixture-login-disabled" } },
          },
        }));
      }
      return { group, season, admin, members };
    }, { isolationLevel: "Serializable" });

    const empty = pathToFileURL(resolve("node_modules/next/dist/compiled/server-only/empty.js")).href;
    type ResolveHook = (id: string, context: unknown, next: (id: string, context: unknown) => unknown) => unknown;
    (nodeModule as unknown as { registerHooks(hooks: { resolve: ResolveHook }): void }).registerHooks({
      resolve: (id, context, next) => id === "server-only"
        ? { url: empty, shortCircuit: true } : next(id, context),
    });
    (globalThis as { prisma?: PrismaClient }).prisma = service;
    process.env.DATABASE_URL = target;
    const { generateDraw, openDrawVoting } = await import("../src/server/modules/draws/service");
    const { previewBorrowing, kickoffMatchWithTeams, confirmMatchTeams, startMatchClock, finishMatch,
      recordMatchEvent, substituteMatchPlayer } = await import("../src/server/modules/matches/service");
    const { getLiveBoard } = await import("../src/server/modules/matches/queries");
    const { markAttendance } = await import("../src/server/modules/sessions/service");
    const operator: Viewer = { sessionId: randomUUID(), member: admin, user: admin.user, group };
    const readRoster = (gameSessionId: string) => reader.sessionTeam.findMany({
      where: { gameSessionId },
      orderBy: { initialQueuePosition: "asc" },
      include: { players: { orderBy: { memberId: "asc" } } },
    });

    type Verify = (actual: unknown, expected: unknown, message: string) => void;
    let totalAssertions = 0;
    let passedScenarios = 0;

    async function scenario(name: string, run: (verify: Verify) => Promise<void>) {
      const started = performance.now();
      let assertions = 0;
      await run((actual, expected, message) => {
        assert.deepEqual(actual, expected, `${name}: ${message}`);
        assertions++;
      });
      totalAssertions += assertions;
      passedScenarios++;
      console.log(`PASS ${name}, ${assertions}/${assertions} state assertions, ${((performance.now() - started) / 1_000).toFixed(2)}s`);
    }

    const readState = (gameSessionId: string) => reader.$transaction([
      reader.gameSession.findUniqueOrThrow({ where: { id: gameSessionId } }),
      reader.sessionRegistration.findMany({ where: { gameSessionId }, orderBy: { id: "asc" } }),
      reader.match.findMany({
        where: { gameSessionId }, orderBy: { sequence: "asc" },
        include: { players: { orderBy: { id: "asc" } }, events: { orderBy: { id: "asc" } }, substitutions: { orderBy: { id: "asc" } } },
      }),
      reader.matchBorrowing.findMany({ where: { gameSessionId }, orderBy: { id: "asc" } }),
      reader.auditLog.findMany({ where: { gameSessionId }, orderBy: { id: "asc" } }),
      reader.idempotentOperation.findMany({ where: { groupId: group.id }, orderBy: { operationId: "asc" } }),
    ]);

    async function setAbsent(gameSessionId: string, memberId: string) {
      const registration = await reader.sessionRegistration.findUniqueOrThrow({
        where: { gameSessionId_memberId: { gameSessionId, memberId } },
      });
      await markAttendance(operator, gameSessionId, registration.id, "ABSENT");
    }

    async function prepareDraw(participantCount: number, verify: Verify) {
      const participants = members.slice(0, participantCount);
      const session = await service.gameSession.create({
        data: {
          groupId: group.id, seasonId: season.id, status: "OPEN", type: "NORMAL", origin: "EXTRAORDINARY",
          scheduledFor: new Date(now), startsAt: new Date(now - hour), endsAt: new Date(now + 2 * hour),
          registrationOpensAt: new Date(now - 4 * hour), openedAt: new Date(now - 4 * hour),
          priorityDeadlineAt: new Date(now - 3 * hour), priorityClosedAt: new Date(now - 3 * hour),
          maxExtraMinutes: 10, maxPlayers: 20, teamSize, matchDurationSec: 420, drawOptionsCount: 1,
          drawMinOptionDifference: 3, dailyFeeCents: 0, venueName: `CI Rotativos ${participantCount}`,
          officialIncompleteTeam: true, overflowMode: "FLEXIBLE_ROTATION",
          registrations: { create: participants.map(({ id, modality }, index) => {
            const queuedAt = new Date(now - 2 * hour + index * 1_000);
            return {
              memberId: id, status: "PARTICIPANT", priorityTier: "GENERAL", modalitySnapshot: modality,
              source: "ADMIN", queuedAt, queueSortAt: queuedAt, respondedAt: queuedAt,
            };
          }) },
        },
      });
      const gameSessionId = session.id;
      await generateDraw(operator, gameSessionId);
      const draft = await reader.draw.findFirstOrThrow({
        where: { gameSessionId, invalidatedAt: null },
        include: { options: { include: { teams: { include: { players: true } } } } },
      });
      verify(draft.status, "PRE_VOTING", "draw draft committed");
      verify(draft.options.length, 1, "one confirmable draw option");
      verify(await readRoster(gameSessionId), [], "no official teams before confirmation");
      await openDrawVoting(operator, gameSessionId, draft.id);
      const decided = await reader.draw.findUniqueOrThrow({ where: { id: draft.id } });
      verify([decided.status, decided.winningOptionId], ["DECIDED", draft.options[0].id], "single option confirmed");

      const roster = await readRoster(gameSessionId);
      return { gameSessionId, roster, participants, draft };
    }

    for (const participantCount of [16, 17, 18, 19]) {
      await scenario(`formation and kickoff with ${participantCount} participants`, async (verify) => {
        const { gameSessionId, roster, participants, draft } = await prepareDraw(participantCount, verify);
        const fixedSize = participantCount - 3 * teamSize;
        const vacancies = teamSize - fixedSize;
        verify(roster.length, 4, "four official teams");
        verify(roster.map(({ players }) => players.length).sort((a, b) => a - b), [fixedSize, 5, 5, 5], "official roster sizes");
        verify(roster.map((team) => team.structuralVacancies).sort((a, b) => a - b), [0, 0, 0, vacancies], "structural vacancy counts");
        verify(roster.every(({ kind, origin }) => kind === "REGULAR" && origin === "DRAW"), true, "official draw teams without a legacy pool");
        const memberIds = roster.flatMap(({ players }) => players.map(({ memberId }) => memberId));
        verify(memberIds.sort(), participants.map(({ id }) => id).sort(), "every participant has exactly one home assignment");
        for (const team of roster) {
          const source = draft.options[0].teams.find(({ id }) => id === team.sourceDrawTeamId);
          verify(Boolean(source), true, "official team links to its draw team");
          verify(team.structuralVacancies, source?.structuralVacancies, "draw vacancy count was materialized");
          verify(team.players.map(({ memberId }) => memberId), source?.players.map(({ memberId }) => memberId).sort(), "draw roster was materialized");
        }

        const incomplete = roster.find(({ structuralVacancies }) => structuralVacancies > 0)!;
        const opponent = roster.find(({ structuralVacancies }) => structuralVacancies === 0)!;
        const resting = roster.filter(({ id }) => id !== incomplete.id && id !== opponent.id);
        const absentMemberId = resting[0].players[0].memberId;
        await setAbsent(gameSessionId, absentMemberId);
        const beforePreview = await readState(gameSessionId);

        const preview = await previewBorrowing(operator, gameSessionId, incomplete.id, opponent.id, [], []);
        verify(preview.unfilled, 0, "preview fills every vacancy");
        verify(preview.borrowing.length, vacancies, "preview proposes the exact loan count");
        verify(await readState(gameSessionId), beforePreview, "preview did not persist session, registration, match, loan, audit or operation changes");
        verify(await readRoster(gameSessionId), roster, "preview preserved official rosters");

        const view = await kickoffMatchWithTeams(operator, gameSessionId, {
          operationId: randomUUID(), expectedSequence: 1, teamAId: incomplete.id, teamBId: opponent.id,
        });
        const match = await reader.match.findUniqueOrThrow({
          where: { id: view.id }, include: { players: true, borrowingHistory: true },
        });
        verify([match.gameSessionId, match.sequence, match.status], [gameSessionId, 1, "IN_PROGRESS"], "kickoff committed the match");
        verify([match.teamAId, match.teamBId], [incomplete.id, opponent.id], "kickoff persisted the selected sides");
        verify(match.pausedAt, null, "kickoff started the clock");
        verify(match.players.length, 2 * teamSize, "ten committed player appearances");
        verify(new Set(match.players.map(({ memberId }) => memberId)).size, 2 * teamSize, "no player appears twice");
        verify(match.players.every(({ role, leftAt }) => role === "FIELD" && leftAt === null), true, "all kickoff players are on the field");
        verify(match.borrowingHistory.length, vacancies, "exact number of committed borrowing records");

        const home = new Map(resting.flatMap((team) => team.players.map(({ memberId }) => [memberId, team.id] as const)));
        const eligible = new Set(beforePreview[1].filter(({ status, attendance }) => status === "PARTICIPANT" && attendance !== "ABSENT")
          .map(({ memberId }) => memberId));
        const loanIds = match.borrowingHistory.map(({ memberId }) => memberId);
        verify(new Set(loanIds).size, vacancies, "distinct borrower in each structural vacancy");
        verify(match.borrowingHistory.every((loan) =>
          loan.gameSessionId === gameSessionId && loan.receivingTeamId === incomplete.id &&
          home.get(loan.memberId) === loan.homeTeamId && eligible.has(loan.memberId) &&
          loan.action === "ASSIGNED" && loan.releaseReason === null && loan.operatorId === null),
        true, "automatic loans are eligible participants from resting home teams");
        verify(loanIds.includes(absentMemberId), false, "absent resting player was excluded");
        const onSide = (teamId: string) => match.players.filter((row) => row.teamId === teamId).map(({ memberId }) => memberId).sort();
        verify(onSide(opponent.id), opponent.players.map(({ memberId }) => memberId), "opponent fielded its official roster");
        verify(onSide(incomplete.id), [...incomplete.players.map(({ memberId }) => memberId), ...loanIds].sort(), "incomplete side fielded its fixed players and borrowers");
        verify(await readRoster(gameSessionId), roster, "committed kickoff preserved the permanent rosters");
      });
    }

    const kick = (gameSessionId: string, teamAId: string, teamBId: string, expectedSequence: number, borrowerIds?: string[]) =>
      kickoffMatchWithTeams(operator, gameSessionId, { operationId: randomUUID(), teamAId, teamBId, expectedSequence, borrowerIds });
    type MatchView = Awaited<ReturnType<typeof kickoffMatchWithTeams>>;
    const goal = (match: MatchView, memberId: string, assistMemberId?: string) =>
      recordMatchEvent(operator, match.gameSessionId, {
        matchId: match.id, expectedVersion: match.version, operationId: randomUUID(), type: "GOAL", memberId, assistMemberId,
      });
    const finish = (match: MatchView) => finishMatch(operator, match.gameSessionId, {
      matchId: match.id, expectedVersion: match.version, operationId: randomUUID(),
      expectedScoreA: match.scoreA, expectedScoreB: match.scoreB,
    });
    const readMatch = (id: string) => reader.match.findUniqueOrThrow({
      where: { id },
      include: {
        players: { orderBy: { id: "asc" } },
        events: { orderBy: { id: "asc" } },
        substitutions: { orderBy: { id: "asc" } },
        borrowingHistory: { orderBy: { id: "asc" } },
      },
    });
    async function prepareLifecycle(participantCount: number, verify: Verify) {
      const { gameSessionId, roster } = await prepareDraw(participantCount, verify);
      const incomplete = roster.find(({ structuralVacancies }) => structuralVacancies > 0)!;
      const [opponent, ...resting] = roster.filter(({ structuralVacancies }) => structuralVacancies === 0);
      return { gameSessionId, roster, incomplete, opponent, resting };
    }

    async function verifyRejected(
      gameSessionId: string,
      command: () => Promise<unknown>,
      message: RegExp,
      verify: Verify,
      auditedOperationId?: string,
    ) {
      const before = await readState(gameSessionId);
      const roster = await readRoster(gameSessionId);
      await assert.rejects(command, message);
      const after = await readState(gameSessionId);
      const [session, registrations, matches, borrowing, audits, operations] = after;
      const newAudit = audits.filter(({ operationId }) => auditedOperationId !== undefined && operationId === auditedOperationId);
      verify([session, registrations, matches, borrowing, audits.filter((row) => !newAudit.includes(row)), operations],
        before, "rejected command preserved persisted rows, match version, clock, and operation history");
      verify(await readRoster(gameSessionId), roster, "rejected command preserved official rosters");
      if (auditedOperationId) {
        verify(newAudit.map(({ operationId, outcome }) => [operationId, outcome]),
          [[auditedOperationId, "FAILURE"]], "only the command failure audit was appended");
      }
    }

    await scenario("carryover, home-team entry, scoring and history", async (verify) => {
      const { gameSessionId, roster, incomplete, opponent, resting: [entering, staying] } = await prepareLifecycle(17, verify);
      const scorer = entering.players[0].memberId;
      const assistant = staying.players[0].memberId;
      const first = await kick(gameSessionId, incomplete.id, opponent.id, 1, [scorer, assistant]);
      const scored = await goal(first, scorer, assistant);
      verify([scored.scoreA, scored.scoreB], [1, 0], "borrowed goal counts for the represented team");
      const event = (await readMatch(first.id)).events[0];
      verify([event.memberId, event.assistMemberId, event.teamId], [scorer, assistant, incomplete.id], "goal and assist persisted on the represented side");
      await finish(scored);
      const historic = await readMatch(first.id);
      verify(historic.borrowingHistory.every(({ action }) => action !== "RELEASED"), true, "winning side retains its loans at finish");
      const suggestion = (await getLiveBoard(group.id, gameSessionId))?.suggested;
      verify([suggestion?.teamAId, suggestion?.teamBId].sort(), [incomplete.id, entering.id].sort(), "queue keeps the winner and brings in the waiting home team");

      const second = await kick(gameSessionId, incomplete.id, entering.id, 2);
      const current = await readMatch(second.id);
      const prior = await readMatch(first.id);
      const priorLoanIds = new Set(historic.borrowingHistory.map(({ id }) => id));
      const released = prior.borrowingHistory.filter(({ id }) => !priorLoanIds.has(id));
      const expectedReleased = historic.borrowingHistory.filter(({ homeTeamId }) => homeTeamId === entering.id).map(({ memberId }) => memberId);
      verify(released.map(({ memberId }) => memberId).sort(), expectedReleased.sort(), "every borrower from the entering home team is released");
      verify(released.every(({ action, releaseReason }) => action === "RELEASED" && releaseReason === "HOME_TEAM_ENTERED"), true, "release reason is persisted");
      verify(current.borrowingHistory.filter(({ action }) => action === "CARRIED").map(({ memberId }) => memberId).sort(),
        historic.borrowingHistory.filter(({ homeTeamId }) => homeTeamId === staying.id).map(({ memberId }) => memberId).sort(),
        "every still-resting borrower carries into the next match");
      verify(current.borrowingHistory.filter(({ action }) => action === "ASSIGNED").length, expectedReleased.length, "new borrowers fill the released positions");
      verify(current.players.find(({ memberId }) => memberId === scorer)?.teamId, entering.id, "former borrower plays for their home team");
      verify(current.players.find(({ memberId }) => memberId === assistant)?.teamId, incomplete.id, "carried borrower still plays for the incomplete team");
      verify(new Set(current.players.map(({ memberId }) => memberId)).size, 10, "replacement restores two complete and distinct lineups");
      verify({ ...prior, borrowingHistory: prior.borrowingHistory.filter(({ id }) => priorLoanIds.has(id)) }, historic,
        "later kickoff only appended releases and preserved the earlier match, appearances, and scoring event");
      verify(await readRoster(gameSessionId), roster, "carryover and later home appearance preserved home assignments");
    });

    for (const outcome of ["loss", "four-team draw"] as const) {
      await scenario(`receiving team leaves after ${outcome}`, async (verify) => {
        const { gameSessionId, roster, incomplete, opponent } = await prepareLifecycle(18, verify);
        const first = await kick(gameSessionId, incomplete.id, opponent.id, 1);
        const result = outcome === "loss" ? await goal(first, opponent.players[0].memberId) : first;
        const before = await readMatch(first.id);
        await finish(result);
        const historic = await readMatch(first.id);
        const loanIds = new Set(before.borrowingHistory.map(({ id }) => id));
        const releases = historic.borrowingHistory.filter(({ id }) => !loanIds.has(id));
        verify([historic.status, historic.penaltyWinnerTeamId], ["FINISHED", null], "match finished without a penalty winner");
        verify(releases.map(({ memberId }) => memberId).sort(), before.borrowingHistory.map(({ memberId }) => memberId).sort(), "every borrower was released at finish");
        verify(releases.every(({ action, releaseReason }) => action === "RELEASED" && releaseReason === "TEAM_LEFT_PITCH"), true, "release records explain why the loans ended");
        verify(historic.borrowingHistory.filter(({ id }) => loanIds.has(id)), before.borrowingHistory, "finish preserved the original loan records");
        verify([historic.players, historic.events], [before.players, before.events], "finish preserved appearance and event rows");
        const next = (await getLiveBoard(group.id, gameSessionId))?.suggested;
        verify(Boolean(next), true, "queue suggested the next match");
        verify([next!.teamAId, next!.teamBId].includes(incomplete.id), false, "incomplete team left the pitch");
        verify([next!.teamAId, next!.teamBId].includes(opponent.id), outcome === "loss", "only a winner stays");
        const second = await kick(gameSessionId, next!.teamAId, next!.teamBId, 2);
        verify((await readMatch(second.id)).borrowingHistory, [], "next complete-team matchup did not carry loans");
        verify(await readMatch(first.id), historic, "next kickoff did not duplicate releases or alter finished history");
        verify(await readRoster(gameSessionId), roster, "releases preserved official rosters");
      });
    }

    await scenario("manual selection, rejected commands and live replacement", async (verify) => {
      const { gameSessionId, roster, incomplete, opponent, resting } = await prepareLifecycle(19, verify);
      const outgoing = resting[0].players[0].memberId;
      const incoming = resting[1].players[0].memberId;
      const absent = resting[1].players[1].memberId;
      const opponentPlayer = opponent.players[0].memberId;
      await setAbsent(gameSessionId, absent);
      for (const borrowerIds of [[outgoing, outgoing], [outgoing, incoming], [opponentPlayer], [absent]]) {
        await verifyRejected(gameSessionId, () => kick(gameSessionId, incomplete.id, opponent.id, 1, borrowerIds),
          /jogadores disponíveis dos times que estão descansando/, verify);
      }

      const first = await kick(gameSessionId, incomplete.id, opponent.id, 1, [outgoing]);
      const scored = await goal(first, outgoing, incomplete.players[0].memberId);
      const initial = await readMatch(first.id);
      verify(initial.borrowingHistory.map(({ memberId, homeTeamId, receivingTeamId, action, operatorId }) =>
        [memberId, homeTeamId, receivingTeamId, action, operatorId]),
      [[outgoing, resting[0].id, incomplete.id, "MANUAL", operator.user.id]], "manual selection persisted the borrower and operator");

      const replace = (inMemberId: string, operationId: string) => substituteMatchPlayer(operator, gameSessionId, {
        matchId: first.id, expectedVersion: scored.version, operationId, outMemberId: outgoing, inMemberId,
      });
      const rejectedOperation = randomUUID();
      await verifyRejected(gameSessionId, () => replace(opponentPlayer, rejectedOperation), /já está em campo/, verify, rejectedOperation);
      const operationId = randomUUID();
      const updated = await replace(incoming, operationId);
      const current = await readMatch(first.id);
      verify(current.version, initial.version + 1, "only the successful substitution bumped the version");
      const firstAppearance = initial.players.find(({ memberId }) => memberId === outgoing)!;
      const outgoingAppearance = current.players.find(({ memberId }) => memberId === outgoing)!;
      verify({ ...outgoingAppearance, leftAt: null }, firstAppearance, "outgoing appearance kept its original ID, side, and entry time");
      verify(outgoingAppearance.leftAt instanceof Date, true, "outgoing borrower left the field");
      verify(current.players.find(({ memberId }) => memberId === incoming)?.teamId, incomplete.id, "replacement represents the incomplete side");
      verify(current.players.filter(({ leftAt }) => leftAt === null).length, 10, "live replacement preserved ten active appearances");
      verify(current.borrowingHistory.find(({ id }) => id === initial.borrowingHistory[0].id), initial.borrowingHistory[0], "original manual loan remained intact");
      verify(current.borrowingHistory.filter(({ id }) => id !== initial.borrowingHistory[0].id)
        .map(({ memberId, homeTeamId, receivingTeamId, action, releaseReason, operatorId }) =>
          [memberId, homeTeamId, receivingTeamId, action, releaseReason, operatorId])
        .sort((a, b) => String(a[3]).localeCompare(String(b[3]))),
      [
        [incoming, resting[1].id, incomplete.id, "MANUAL", null, operator.user.id],
        [outgoing, resting[0].id, incomplete.id, "RELEASED", "LIVE_SUBSTITUTION", operator.user.id],
      ], "replacement appended the outgoing release and incoming manual loan");
      verify(current.substitutions.map(({ outMemberId, inMemberId, teamId, operationId: operation }) =>
        [outMemberId, inMemberId, teamId, operation]),
      [[outgoing, incoming, incomplete.id, operationId]], "substitution history links both members to the represented team");
      verify(current.events, initial.events, "substitution preserved the earlier borrowed goal and assist");
      await finish(updated);
      const finished = await readMatch(first.id);
      verify([finished.players, finished.events, finished.borrowingHistory, finished.substitutions],
        [current.players, current.events, current.borrowingHistory, current.substitutions], "finishing the winning side preserved appearances, events and history");
      verify(await readRoster(gameSessionId), roster, "manual choices never rewrote permanent assignments");
    });

    await scenario("insufficient borrowers block both kickoff paths", async (verify) => {
      const { gameSessionId, incomplete, opponent, resting } = await prepareLifecycle(16, verify);
      const candidates = resting.flatMap(({ players }) => players.map(({ memberId }) => memberId));
      for (const memberId of candidates.slice(1)) await setAbsent(gameSessionId, memberId);
      const preview = await previewBorrowing(operator, gameSessionId, incomplete.id, opponent.id, [], []);
      verify([preview.unfilled, preview.borrowing.map(({ memberId }) => memberId)], [3, candidates.slice(0, 1)], "preview identifies the three unfillable vacancies");
      const shortfall = /Escalação incompleta: faltam 3 jogadores elegíveis/;
      await verifyRejected(gameSessionId, () => kick(gameSessionId, incomplete.id, opponent.id, 1), shortfall, verify);

      const awaiting = await confirmMatchTeams(operator, gameSessionId, {
        operationId: randomUUID(), expectedSequence: 1, teamAId: incomplete.id, teamBId: opponent.id,
      });
      verify(awaiting.awaitingKickoff, true, "team confirmation created an awaiting match");
      const provisional = await readMatch(awaiting.id);
      verify(provisional.borrowingHistory, [], "confirmation did not commit structural loans before the whistle");
      const operationId = randomUUID();
      await verifyRejected(gameSessionId, () => startMatchClock(operator, gameSessionId, {
        matchId: awaiting.id, expectedVersion: awaiting.version, operationId,
      }), shortfall, verify, operationId);
      verify(await readMatch(awaiting.id), provisional, "blocked clock start preserved the provisional lineup and clock exactly");
    });

    console.log(`Persisted Rotativos: ${passedScenarios}/9 scenarios, ${totalAssertions}/${totalAssertions} scenario assertions plus 6 database safety assertions.`);
  } finally {
    await Promise.all([service.$disconnect(), reader.$disconnect()]);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
