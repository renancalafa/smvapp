import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import nodeModule from "node:module";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { PrismaClient, type Prisma } from "../src/generated/prisma/client";
import type { Viewer } from "../src/server/auth/dal";

// Supply a freshly provisioned, migrated PostgreSQL database on loopback.
// This test commits fixtures so independent connections can see each other's work.
const url = new URL(process.env.SMV_KICKOFF_TEST_DATABASE_URL ?? "postgresql://invalid/");
if (url.protocol !== "postgresql:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.pathname !== "/smv_kickoff_test" || url.search || url.hash) {
  throw new Error("SMV_KICKOFF_TEST_DATABASE_URL must identify the disposable loopback smv_kickoff_test database.");
}

const empty = pathToFileURL(resolve("node_modules/next/dist/compiled/server-only/empty.js")).href;
type ResolveHook = (specifier: string, context: unknown, next: (specifier: string, context: unknown) => unknown) => unknown;
(nodeModule as unknown as { registerHooks(hooks: { resolve: ResolveHook }): void }).registerHooks({
  resolve(specifier, context, next) {
    return specifier === "server-only" ? { url: empty, shortCircuit: true } : next(specifier, context);
  },
});

const runId = randomUUID();
const pools = ["admin", "scout", "control"].map((name) => new Pool({
  connectionString: url.href, max: 1, application_name: `smv-kickoff-${runId}-${name}`,
}));
const [adminPool, scoutPool, control] = pools;
const clients = pools.slice(0, 2).map((pool) => new PrismaClient({ adapter: new PrismaPg(pool) }));
const [adminDb, scoutDb] = clients;
const context = new AsyncLocalStorage<{ db: PrismaClient; holdCommit?: () => Promise<void> }>();
(globalThis as { prisma?: unknown }).prisma = new Proxy({}, {
  get(_target, key) {
    const current = context.getStore();
    assert(current, "Match service must run on its assigned connection");
    if (key === "$transaction") {
      return <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) =>
        current.db.$transaction(async (tx) => {
          const result = await work(tx);
          await current.holdCommit?.();
          return result;
        }, { timeout: 15000 });
    }
    return Reflect.get(current.db, key);
  },
});

async function waitForBlockedConnections(count: number) {
  for (let i = 0; i < 100; i++) {
    const result = await control.query<{ pid: number }>(
      "SELECT pid FROM pg_stat_activity WHERE application_name LIKE $1 AND cardinality(pg_blocking_pids(pid)) > 0",
      [`smv-kickoff-${runId}-%`],
    );
    if (result.rows.length === count) return;
    await delay(25);
  }
  throw new Error(`Expected ${count} PostgreSQL backends to wait on locks`);
}

async function race<A, B>(sessionId: string, first: () => Promise<A>, second: () => Promise<B>) {
  // Use a separate client for the gate so the monitoring connection stays free.
  const gatePool = new Pool({ connectionString: url.href, max: 1 });
  const gate = await gatePool.connect();
  let requests: Promise<[PromiseSettledResult<A>, PromiseSettledResult<B>]> | undefined;
  try {
    await gate.query("BEGIN");
    await gate.query('SELECT id FROM "GameSession" WHERE id = $1 FOR UPDATE', [sessionId]);
    requests = Promise.allSettled([first(), second()]);
    await waitForBlockedConnections(2);
  } finally {
    await gate.query("ROLLBACK");
    gate.release();
    await gatePool.end();
    await requests;
  }
  assert(requests);
  return requests;
}

async function fixture() {
  return adminDb.$transaction(async (tx) => {
    const group = await tx.group.create({ data: {
      name: "Kickoff concurrency", slug: runId, timezone: "America/Fortaleza",
    } });
    const now = new Date();
    const hour = 3600000;
    const season = await tx.season.create({ data: {
      groupId: group.id, name: "Test", startsOn: new Date(+now - 86400000), endsOn: new Date(+now + 86400000),
    } });
    const session = await tx.gameSession.create({ data: {
      groupId: group.id, seasonId: season.id, status: "OPEN", type: "NORMAL", origin: "EXTRAORDINARY",
      scheduledFor: now, startsAt: new Date(+now - hour), endsAt: new Date(+now + hour),
      registrationOpensAt: new Date(+now - 3 * hour), openedAt: new Date(+now - 3 * hour),
      priorityDeadlineAt: new Date(+now - 2 * hour), priorityClosedAt: new Date(+now - 2 * hour),
      maxExtraMinutes: 10, maxPlayers: 20, teamSize: 5, matchDurationSec: 420,
      drawOptionsCount: 1, drawMinOptionDifference: 1, dailyFeeCents: 1000, venueName: "Fixture",
    } });
    async function player(name: string, role: "ADMIN" | "PLAYER" = "PLAYER"): Promise<Viewer> {
      const user = await tx.user.create({ data: { name, username: `${runId}-${name.toLowerCase()}`, passwordHash: "fixture" } });
      const member = await tx.groupMember.create({ data: {
        groupId: group.id, userId: user.id, role, modality: "MONTHLY", baseRating: 3,
      } });
      return { sessionId: runId, user, group, member };
    }
    const admin = await player("Admin", "ADMIN");
    const scout = await player("Scout");
    await tx.sessionScout.create({ data: {
      gameSessionId: session.id, userId: scout.user.id, assignedByUserId: admin.user.id,
    } });
    const draw = await tx.draw.create({ data: {
      gameSessionId: session.id, sequence: 1, seed: runId, algorithmVersion: "balance-v1",
      minOptionDifference: 1, createdByUserId: admin.user.id,
    } });
    const option = await tx.drawOption.create({ data: { drawId: draw.id, label: "A", balanceScore: 0 } });
    const teams = [];
    for (const [index, name] of ["Azul", "Vermelho", "Preto", "Branco"].entries()) {
      const position = index + 1;
      const drawn = await tx.drawTeam.create({ data: {
        drawOptionId: option.id, name, position, kind: "REGULAR", strengthTotal: 15,
      } });
      const team = await tx.sessionTeam.create({ data: {
        gameSessionId: session.id, sourceDrawTeamId: drawn.id, origin: "DRAW",
        kind: "REGULAR", name, initialQueuePosition: position,
      } });
      const members = [];
      for (let slot = 0; slot < 5; slot++) {
        const member = (await player(slot === 0 && name === "Azul" ? "Samuel" :
          slot === 0 && name === "Branco" ? "Thiago" : `${name}-${slot}`)).member;
        members.push(member.id);
        await tx.sessionRegistration.create({ data: {
          gameSessionId: session.id, memberId: member.id, status: "PARTICIPANT",
          queuedAt: now, queueSortAt: now, priorityTier: "GENERAL", modalitySnapshot: "MONTHLY",
          source: "ADMIN", respondedAt: now, attendance: name === "Azul" && slot === 0 ? "ABSENT" : "PRESENT",
        } });
        await tx.drawTeamPlayer.create({ data: {
          drawTeamId: drawn.id, drawOptionId: option.id, memberId: member.id, strengthSnapshot: 3,
        } });
        await tx.sessionTeamPlayer.create({ data: {
          gameSessionId: session.id, sessionTeamId: team.id, memberId: member.id,
        } });
      }
      teams.push({ id: team.id, members });
    }
    await tx.draw.update({ where: { id: draw.id }, data: {
      status: "DECIDED", decisionMethod: "SINGLE_OPTION", winningOptionId: option.id,
      decidedAt: now, decidedByUserId: admin.user.id, votingClosedAt: now,
    } });
    return { session, option, admin, scout, teams };
  });
}

async function main() {
  const matches = await import("../src/server/modules/matches/service");
  const { ConflictError } = await import("../src/server/errors");
  const { session, option, admin, scout, teams: [azul, vermelho, preto, branco] } = await fixture();
  const sessionId = session.id;
  const [samuel, scorer] = azul.members;
  const [thiago] = branco.members;
  const slot = { teamId: azul.id, outMemberId: samuel };
  const official = () => adminDb.sessionTeamPlayer.findMany({ where: { gameSessionId: sessionId }, orderBy: { id: "asc" } });
  const drawn = () => adminDb.drawTeamPlayer.findMany({ where: { drawOptionId: option.id }, orderBy: { id: "asc" } });
  const before = await official();
  const drawBefore = await drawn();
  assert.equal(before.length, 20);
  assert.equal(drawBefore.length, 20);

  type Kickoff = Parameters<typeof matches.kickoffMatchWithTeams>[2];
  type View = Awaited<ReturnType<typeof matches.kickoffMatchWithTeams>>;
  const command = (sequence: number, opponent: string): Kickoff => ({
    operationId: randomUUID(), expectedSequence: sequence, teamAId: azul.id, teamBId: opponent,
  });
  const kick = (input: Kickoff, db = adminDb, viewer = admin) =>
    context.run({ db }, () => matches.kickoffMatchWithTeams(viewer, sessionId, input));
  const first = { ...command(1, vermelho.id), replacements: [{ ...slot, inMemberId: thiago }] };
  const [sameA, sameB] = await race(sessionId, () => kick(first), () => kick(first, scoutDb));
  assert.equal(sameA.status, "fulfilled");
  assert.equal(sameB.status, "fulfilled");
  const started = sameA.value;
  assert.deepEqual(sameB.value, started);
  assert.deepEqual(await kick(first, scoutDb), started);

  async function verify(view: View, auditReasons: string[], azulReplacement: string | null, playerCount = 10) {
    const stored = await adminDb.match.findMany({
      where: { gameSessionId: sessionId, sequence: view.sequence }, include: { players: true },
    });
    assert.equal(stored.length, 1);
    assert.equal(stored[0].id, view.id);
    assert.equal(stored[0].version, 0);
    assert.equal(view.version, 0);
    assert.equal(stored[0].players.length, playerCount);
    assert.equal(new Set(stored[0].players.map((row) => row.memberId)).size, playerCount);
    if (azulReplacement) {
      assert.equal(stored[0].players.find((row) => row.memberId === azulReplacement)?.teamId, azul.id);
    }
    assert(!stored[0].players.some((row) => row.memberId === samuel));
    const audits = await adminDb.auditLog.findMany({
      where: { gameSessionId: sessionId, entityId: view.id, action: {
        in: ["MATCH_KICKOFF", "MATCH_STARTED", "MATCH_REPLACEMENTS_RESOLVED"],
      } },
    });
    for (const action of ["MATCH_KICKOFF", "MATCH_STARTED", "MATCH_REPLACEMENTS_RESOLVED"]) {
      assert.equal(audits.filter((row) => row.action === action).length, 1);
    }
    const payload = audits.find((row) => row.action === "MATCH_REPLACEMENTS_RESOLVED")?.after as {
      active: { inMemberId: string }[]; changes: { reason: string }[];
    };
    assert.deepEqual(payload.active.map((row) => row.inMemberId), azulReplacement ? [azulReplacement] : []);
    assert.deepEqual(payload.changes.map((row) => row.reason), auditReasons);
  }
  await verify(started, ["SELECTED"], thiago);
  console.log("PASS identical simultaneous requests, cross-connection retry, and one committed kickoff");

  async function score(view: View) {
    return context.run({ db: adminDb }, () => matches.recordMatchEvent(admin, sessionId, {
      matchId: view.id, operationId: randomUUID(), expectedVersion: view.version, type: "GOAL", memberId: scorer,
    }));
  }
  function finish(view: View, holdCommit?: () => Promise<void>) {
    return context.run({ db: adminDb, holdCommit }, () => matches.finishMatch(admin, sessionId, {
      matchId: view.id, operationId: randomUUID(), expectedVersion: view.version,
      expectedScoreA: view.scoreA, expectedScoreB: view.scoreB,
    }));
  }
  const scored = await score(started);
  const finishedButUncommitted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finishing = finish(scored, async () => {
    finishedButUncommitted.resolve();
    await release.promise;
  });
  let next: Promise<View> | undefined;
  try {
    await Promise.race([finishedButUncommitted.promise, finishing]);
    next = kick(command(2, preto.id), scoutDb, scout);
    await waitForBlockedConnections(1);
  } finally {
    release.resolve();
    await Promise.allSettled(next ? [finishing, next] : [finishing]);
  }
  assert(next);
  const finished = await finishing;
  assert.equal(finished.version, started.version + 2);
  const carried = await next;
  await verify(carried, ["CARRIED"], thiago);
  console.log("PASS kickoff waits for finalization and carries Thiago into Azul vs. Preto");

  await finish(await score(carried));
  function acceptedRace(results: PromiseSettledResult<View>[]) {
    const index = results.findIndex((result) => result.status === "fulfilled");
    assert(index >= 0);
    const accepted = results[index];
    const rejected = results[1 - index];
    assert.equal(accepted.status, "fulfilled");
    assert.equal(rejected.status, "rejected");
    assert(rejected.reason instanceof ConflictError);
    return { view: accepted.value, index };
  }

  const third = command(3, branco.id);
  const { view: expired } = acceptedRace(await race(sessionId,
    () => kick(third),
    () => kick({ ...third, operationId: randomUUID() }, scoutDb, scout),
  ));
  await verify(expired, ["HOME_TEAM_PLAYING"], null, 9);
  assert.equal(expired.players.find((row) => row.memberId === thiago)?.teamId, branco.id);
  console.log("PASS same lineup with distinct operations commits once and audits expiry once");

  await finish(await score(expired));
  const fourth = command(4, vermelho.id);
  const candidates = preto.members.slice(0, 2);
  const [selectionA, selectionB] = candidates.map((inMemberId, index) => ({
    ...fourth, operationId: index === 0 ? fourth.operationId : randomUUID(), replacements: [{ ...slot, inMemberId }],
  }));
  const { view: replacement, index } = acceptedRace(await race(sessionId,
    () => kick(selectionA),
    () => kick(selectionB, scoutDb, scout),
  ));
  await verify(replacement, ["SELECTED"], candidates[index]);
  assert(!replacement.players.some((row) => row.memberId === thiago));
  assert.deepEqual(await official(), before);
  assert.deepEqual(await drawn(), drawBefore);
  assert.equal(await adminDb.match.count({ where: { gameSessionId: sessionId } }), 4);
  console.log("PASS competing Admin/scout selections commit one replacement for the restored Samuel slot");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  await Promise.all(clients.map((client) => client.$disconnect()));
  await Promise.all([adminPool, scoutPool, control].filter((pool) => !pool.ended).map((pool) => pool.end()));
});
