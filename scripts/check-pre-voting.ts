import { maxTeamOverlap } from "../src/domain/draw/partition";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import nodeModule from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import type { Viewer } from "../src/server/auth/dal";
import { requireLocalDatabaseUrl } from "../src/domain/db/database-safety";

// Commits synthetic fixtures for cross-connection assertions. Use a disposable database.
const connectionString = requireLocalDatabaseUrl(process.env.SMV_PRE_VOTING_TEST_DATABASE_URL);
assert.equal(new URL(connectionString).port, "55443");
assert.equal(process.env.PUSH_DISPATCH_ENABLED, "false");
const empty = pathToFileURL(resolve("node_modules/next/dist/compiled/server-only/empty.js")).href;
type ResolveHook = (id: string, context: unknown, next: (id: string, context: unknown) => unknown) => unknown;
(nodeModule as unknown as { registerHooks(hooks: { resolve: ResolveHook }): void }).registerHooks({
  resolve: (id, context, next) => id === "server-only"
  ? { url: empty, shortCircuit: true } : next(id, context) });
const first = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const other = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const fixtureSubscriptions: string[] = [];
const connection = new AsyncLocalStorage<PrismaClient>();
(globalThis as { prisma?: unknown }).prisma = new Proxy(first, {
  get(target, property) {
    const client = connection.getStore() ?? target;
    const value = Reflect.get(client, property);
    return typeof value === "function" ? value.bind(client) : value;
  },
});

async function main() {
  const { generateDraw, invalidateDraw, openDrawVoting, closeVoting, castVote } = await import("../src/server/modules/draws/service");
  const { editDraft } = await import("../src/server/modules/draws/pre-voting");
  const { getActiveDraw, getActiveDrawStatus } = await import("../src/server/modules/draws/queries");
  const { dispatchPending } = await import("../src/server/modules/notifications/dispatch");
  const { pushDispatchRuntime } = await import("../src/server/modules/notifications/schedule");
  const { getNotificationPushSettings, updateNotificationPushSetting } = await import("../src/server/modules/notifications/settings");
  const notificationType = "DRAW_VOTING_OPENED" as const;
  const { respondToSession, adminRemoveRegistration, adminIncludeMember, adminConfirmOnBehalf, adminPromoteRegistration,
    markAttendance, releaseMemberFromUpcomingSessions, withLockedSession } = await import("../src/server/modules/sessions/service");
  const { rebalanceLockedSession } = await import("../src/server/modules/sessions/engine");
  const admin = await first.groupMember.findFirstOrThrow({ where: { role: "ADMIN" }, include: { user: true, group: true } });
  const season = await first.season.findFirstOrThrow({ where: { groupId: admin.groupId } });
  const members = await first.groupMember.findMany({
    where: { groupId: admin.groupId, role: "PLAYER" }, take: 19, orderBy: { id: "asc" }, include: { user: true },
  });
  assert.equal(members.length, 19);
  const viewer = (member: typeof admin | (typeof members)[number]): Viewer => ({
    sessionId: randomUUID(), member, user: member.user, group: admin.group,
  });
  const operator = viewer(admin);
  const guest = viewer(members[0]);
  const now = Date.now();
  const hour = 3_600_000;
  const makeSession = (drawOptionsCount: number, teamSize = 5, participants = 17) => first.gameSession.create({
    data: {
      groupId: admin.groupId, seasonId: season.id, status: "OPEN", type: "NORMAL", origin: "EXTRAORDINARY",
      scheduledFor: new Date(now), startsAt: new Date(now + hour), endsAt: new Date(now + 3 * hour),
      registrationOpensAt: new Date(now - 3 * hour), openedAt: new Date(now - 3 * hour),
      priorityDeadlineAt: new Date(now - 2 * hour), priorityClosedAt: new Date(now - 2 * hour),
      maxExtraMinutes: 10, maxPlayers: 20, teamSize, matchDurationSec: 420, drawOptionsCount,
      drawMinOptionDifference: 3, dailyFeeCents: 0, venueName: "Fixture pré-votação",
      officialIncompleteTeam: true, overflowMode: "FLEXIBLE_ROTATION",
      registrations: { create: members.slice(0, participants).map(({ id, modality }) => ({
        memberId: id, status: "PARTICIPANT", priorityTier: "GENERAL", modalitySnapshot: modality,
        source: "ADMIN", queuedAt: new Date(now - hour), queueSortAt: new Date(now - hour), respondedAt: new Date(now - hour),
      })) },
    },
  });
  const session = await makeSession(2);
  await generateDraw(operator, session.id);
  const active = () => first.draw.findFirstOrThrow({
    where: { gameSessionId: session.id, invalidatedAt: null },
    include: { options: { orderBy: { label: "asc" }, include: { teams: { include: { players: true } } } } },
  });
  const draft = await active();
  assert.equal(draft.status, "PRE_VOTING");
  assert.equal(await getActiveDraw(session.id, guest.member.id, false), null);
  assert.equal(await getActiveDrawStatus(session.id), null);
  assert.equal(draft.options.length, 2);
  assert.equal(await first.sessionTeam.count({ where: { gameSessionId: session.id } }), 0);
  const registration = await first.sessionRegistration.findUniqueOrThrow({
    where: { gameSessionId_memberId: { gameSessionId: session.id, memberId: guest.member.id } },
  });
  const waitlisted = await respondToSession(viewer(members[17]), session.id, "CONFIRM");
  assert.equal(waitlisted.status, "WAITLISTED");
  const waiting = await first.sessionRegistration.findUniqueOrThrow({
    where: { gameSessionId_memberId: { gameSessionId: session.id, memberId: members[17].id } },
  });
  for (const task of [
    () => respondToSession(guest, session.id, "DECLINE"),
    () => adminRemoveRegistration(operator, session.id, registration.id, "fixture"),
    () => adminIncludeMember(operator, session.id, { memberId: members[18].id, reason: "fixture", replaceRegistrationId: null }),
    () => adminConfirmOnBehalf(operator, session.id, { memberId: members[18].id, reason: "fixture" }),
    () => adminPromoteRegistration(operator, session.id, waiting.id, "fixture"),
  ]) await assert.rejects(task, /temporariamente fechada/);
  assert.deepEqual(await withLockedSession(admin.groupId, session.id, (tx, locked, time) =>
    rebalanceLockedSession(tx, locked, time)), { promoted: [] });
  const rollback = new Error("rollback de verificação da desativação");
  await assert.rejects(first.$transaction(async (tx) => {
    await releaseMemberFromUpcomingSessions(tx, {
      groupId: admin.groupId, memberId: guest.member.id, actorUserId: admin.user.id, reason: "Fixture de desativação",
    });
    assert.equal((await tx.sessionRegistration.findUniqueOrThrow({ where: { id: registration.id } })).status, "PARTICIPANT");
    throw rollback;
  }), (error) => error === rollback);
  await markAttendance(operator, session.id, registration.id, "PRESENT");
  const [a, b] = draft.options;
  const shortTeam = a.teams.find((team) => team.structuralVacancies > 0)!;
  const fullTeam = a.teams.find((team) => team.structuralVacancies === 0)!;
  const player = shortTeam.players[0].memberId;
  const target = fullTeam.players.find((row) => row.strengthSnapshot !== shortTeam.players[0].strengthSnapshot)?.memberId
    ?? fullTeam.players[0].memberId;
  const command = { drawId: draft.id, optionId: a.id, kind: "swap" as const, first: player, second: target,
    revision: 0, operationId: randomUUID() };
  await assert.rejects(editDraft(guest, session.id, command), /administradores/);
  await first.drawTeam.update({ where: { id: fullTeam.id }, data: { kind: "BIRTHDAY" } });
  await assert.rejects(editDraft(operator, session.id, command), /editáveis/);
  await first.drawTeam.update({ where: { id: fullTeam.id }, data: { kind: "REGULAR" } });
  const races = await Promise.allSettled([
    connection.run(first, () => editDraft(operator, session.id, command)),
    connection.run(other, () => editDraft(operator, session.id, { ...command, operationId: randomUUID() })),
  ]);
  assert.equal(races.filter(({ status }) => status === "fulfilled").length, 1);
  const swapped = await active();
  assert.equal(swapped.revision, 1);
  const swappedOption = swapped.options.find(({ id }) => id === a.id)!;
  assert.equal(swappedOption.teams.find(({ id }) => id === fullTeam.id)!.players.some(({ memberId }) => memberId === player), true);
  const map = (option: typeof a) => option.teams.flatMap((team) => team.players.map((row) => `${row.memberId}:${team.id}`)).sort();
  assert.deepEqual(map(swapped.options[1]), map(b));
  const mutation = (kind: "undo" | "restore", revision: number) =>
    editDraft(operator, session.id, { ...command, kind, revision, operationId: randomUUID() });
  await mutation("undo", 1);
  assert.deepEqual(map((await active()).options[0]), map(a));
  const nextSwap = { ...command, revision: 2, operationId: randomUUID() };
  await editDraft(operator, session.id, nextSwap);
  await connection.run(other, () => editDraft(operator, session.id, nextSwap));
  assert.equal((await active()).revision, 3);
  const thirdSwap = { ...command, revision: 3, operationId: randomUUID() };
  await editDraft(operator, session.id, thirdSwap);
  await mutation("undo", 4);
  assert.deepEqual(map((await active()).options[0]), map(swapped.options[0]));
  await mutation("undo", 5);
  assert.deepEqual(map((await active()).options[0]), map(a));
  await editDraft(operator, session.id, { ...command, revision: 6, operationId: randomUUID() });
  await mutation("restore", 7);
  await assert.rejects(mutation("undo", 8), /Não há troca/);
  assert.equal(await first.auditLog.count({ where: { entityId: a.id, action: "DRAW_PLAYERS_SWAPPED" } }), 4);
  await first.gameSession.update({ where: { id: session.id }, data: { drawMinOptionDifference: 17 } });
  await assert.rejects(invalidateDraw(operator, session.id, {
    drawId: draft.id, expectedDraftRevision: 8, reason: "fixture", regenerate: true,
  }), /gerar/);
  assert.equal((await active()).id, draft.id);
  assert.deepEqual(map((await active()).options[0]), map(a));
  await first.gameSession.update({ where: { id: session.id }, data: { drawMinOptionDifference: 3 } });
  await invalidateDraw(operator, session.id, { drawId: draft.id, expectedDraftRevision: 8, reason: "fixture", regenerate: true });
  const regenerated = await active();
  assert.equal(regenerated.status, "PRE_VOTING");
  assert.equal(regenerated.replacesDrawId, draft.id);
  assert.equal((await first.sessionRegistration.count({ where: { gameSessionId: session.id, status: "PARTICIPANT" } })), 17);
  const noticesFor = (drawId: string) => first.notification.findMany({
    where: { type: notificationType, dedupeKey: { startsWith: `${notificationType}:${drawId}:` } },
  });
  assert.equal((await noticesFor(draft.id)).length, 0);
  assert.equal((await noticesFor(regenerated.id)).length, 0);
  const voter = members.slice(0, 17).find(({ modality }) => modality === "MONTHLY")!;
  const absent = members.slice(0, 17).find(({ id, modality }) => id !== voter.id && modality === "MONTHLY")!;
  const absence = await first.sessionRegistration.findUniqueOrThrow({
    where: { gameSessionId_memberId: { gameSessionId: session.id, memberId: absent.id } },
  });
  await markAttendance(operator, session.id, absence.id, "ABSENT");
  const devices = await first.pushSubscription.createManyAndReturn({ data: [1, 2].map(() => ({
    userId: voter.user.id, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, p256dh: "mock", auth: "mock",
  })), select: { id: true } });
  fixtureSubscriptions.push(...devices.map(({ id }) => id));
  const deviceCount = await first.pushSubscription.count({ where: { userId: voter.user.id } });
  const settings = await getNotificationPushSettings();
  assert.equal(settings.length, 7);
  assert.ok(settings.find(({ type }) => type === notificationType)?.enabled);
  const scheduled: Array<() => void | Promise<void>> = [];
  const previousAfter = pushDispatchRuntime.after;
  const previousDispatch = pushDispatchRuntime.dispatch;
  pushDispatchRuntime.after = (task) => { scheduled.push(task); };
  const open = () => openDrawVoting(operator, session.id, regenerated.id);
  const [opened, racedSwap] = await Promise.allSettled([
    connection.run(first, open),
    connection.run(other, () => editDraft(operator, session.id, { ...command, drawId: regenerated.id,
      optionId: regenerated.options[0].id, operationId: randomUUID() })),
  ]);
  pushDispatchRuntime.after = previousAfter;
  assert.equal(opened.status, "fulfilled");
  assert.equal((await active()).status, "VOTING");
  if (racedSwap.status === "rejected") assert.match(String(racedSwap.reason), /pré-votação|editáveis/);
  await assert.rejects(editDraft(operator, session.id, { ...command, drawId: regenerated.id,
    optionId: regenerated.options[0].id, operationId: randomUUID() }), /pré-votação/);
  await assert.rejects(connection.run(other, open), /pré-votação/);
  const notices = await noticesFor(regenerated.id);
  const expectedRecipients = members.slice(0, 17).filter(({ id, modality }) => id !== absent.id && modality === "MONTHLY");
  assert.deepEqual(notices.map(({ recipientUserId }) => recipientUserId).sort(), expectedRecipients.map(({ userId }) => userId).sort());
  assert.ok(notices.every(({ data }) =>
    (data as { url?: string }).url === `/sessions/${session.id}#votacao-sorteio`));
  const notice = notices.find(({ recipientUserId }) => recipientUserId === voter.user.id)!;
  const dispatch = (cutoff: Date, shouldFail = false, notificationId = notice.id) => dispatchPending({
    db: first, onlyNotificationId: notificationId, batchSize: deviceCount,
    env: { PUSH_DISPATCH_ENABLED: "true", DISPATCH_AFTER: cutoff.toISOString() },
    send: async () => shouldFail ? { ok: false, statusCode: 503, message: "mock failure" } : { ok: true },
  });
  const beforeNotice = new Date(notice.createdAt.getTime() - 60_000);
  assert.equal((await dispatch(new Date(notice.createdAt.getTime() + 1))).sent, 0);
  assert.ok(scheduled.length >= 1);
  pushDispatchRuntime.dispatch = () => dispatch(beforeNotice, true);
  try { await scheduled[0](); } finally { pushDispatchRuntime.dispatch = previousDispatch; }
  const deliveries = await first.notificationDelivery.findMany({ where: { notificationId: notice.id } });
  assert.equal(deliveries.length, deviceCount);
  assert.ok(deliveries.every(({ status }) => status === "FAILED"));
  assert.equal((await active()).status, "VOTING");
  await first.notificationDelivery.updateMany({ where: { notificationId: notice.id }, data: { nextAttemptAt: null } });
  assert.equal((await dispatch(beforeNotice)).sent, deviceCount);
  assert.equal((await dispatch(beforeNotice)).sent, 0);
  await castVote(viewer(voter), session.id, regenerated.id, regenerated.options[0].id);
  assert.equal(await closeVoting(operator, session.id, regenerated.id), "DECIDED");
  assert.equal(await first.sessionTeam.count({ where: { gameSessionId: session.id } }), 4);
  assert.equal((await noticesFor(regenerated.id)).length, notices.length);
  const diversity = await makeSession(2);
  await generateDraw(operator, diversity.id);
  const diversityDraw = await first.draw.findFirstOrThrow({
    where: { gameSessionId: diversity.id }, include: { options: { include: {
      teams: { orderBy: { position: "asc" }, include: { players: true } },
    } } },
  });
  const [source, copy] = diversityDraw.options;
  for (const [index, team] of source.teams.entries()) {
    await first.drawTeam.update({ where: { id: copy.teams[index].id }, data: { name: `Cor alternativa ${index}` } });
    for (const row of team.players) await first.drawTeamPlayer.update({
      where: { drawOptionId_memberId: { drawOptionId: copy.id, memberId: row.memberId } },
      data: { drawTeamId: copy.teams[index].id },
    });
  }
  await assert.rejects(openDrawVoting(operator, diversity.id, diversityDraw.id, 0), /mesma composição/);
  await editDraft(operator, diversity.id, { drawId: diversityDraw.id, optionId: copy.id, kind: "swap", revision: 0,
    operationId: randomUUID(), first: source.teams[0].players[0].memberId, second: source.teams[1].players[0].memberId });
  await assert.rejects(openDrawVoting(operator, diversity.id, diversityDraw.id), /diferença reduzida/);
  assert.equal((await noticesFor(diversityDraw.id)).length, 0);
  await updateNotificationPushSetting(operator, notificationType, false);
  const openingRace = await Promise.allSettled([first, other].map((client) => connection.run(client,
    () => openDrawVoting(operator, diversity.id, diversityDraw.id, 1))));
  assert.equal(openingRace.filter(({ status }) => status === "fulfilled").length, 1);
  const disabledNotices = await noticesFor(diversityDraw.id);
  assert.equal(disabledNotices.length, expectedRecipients.length + 1);
  assert.equal(new Set(disabledNotices.map(({ recipientUserId }) => recipientUserId)).size, disabledNotices.length);
  const muted = disabledNotices.find(({ recipientUserId }) => recipientUserId === voter.user.id)!;
  assert.equal((await dispatch(beforeNotice, false, muted.id)).sent, 0);
  await updateNotificationPushSetting(operator, notificationType, true);
  assert.equal((await dispatch(beforeNotice, false, muted.id)).sent, 0);
  await invalidateDraw(operator, diversity.id, { drawId: diversityDraw.id, reason: "fixture", regenerate: false });
  // Clear just the test cutoff to isolate the stale-draw guard from the no-replay guard.
  await first.notificationPushSetting.update({ where: { type: notificationType }, data: { resumedAfter: null } });
  assert.equal((await dispatch(beforeNotice, false, muted.id)).sent, 0);
  const override = await first.auditLog.findFirstOrThrow({
    where: { entityId: diversityDraw.id, action: "DRAW_VOTING_OPENED" }, select: { after: true },
  });
  assert.equal((override.after as { override?: boolean }).override, true);
  const single = await makeSession(1);
  await generateDraw(operator, single.id);
  const singleDraw = await first.draw.findFirstOrThrow({ where: { gameSessionId: single.id } });
  assert.equal(singleDraw.status, "PRE_VOTING");
  assert.equal(await first.sessionTeam.count({ where: { gameSessionId: single.id } }), 0);
  await openDrawVoting(operator, single.id, singleDraw.id);
  assert.equal((await noticesFor(singleDraw.id)).length, 0);
  assert.equal(await first.sessionTeam.count({ where: { gameSessionId: single.id } }), 4);
  // BUG-05: a forced triple must reach preview, with voting still an explicit action.
  const forced = await makeSession(2, 6, 18);
  const setRatings = (restore: boolean) => first.$transaction(members.slice(0, 18).map((member, index) =>
    first.groupMember.update({ where: { id: member.id },
      data: { baseRating: restore ? member.baseRating : ([5, 2, 2][index] ?? 3) } })));
  await setRatings(false);
  try {
    assert.equal((await generateDraw(operator, forced.id)).status, "PRE_VOTING");
    const preview = await first.draw.findFirstOrThrow({
      where: { gameSessionId: forced.id },
      include: { options: { include: { teams: { include: { players: true } } } } },
    });
    const [a, b] = preview.options.map(({ teams }) => teams.map(({ players }) => players.map((p) => p.memberId)));
    assert.ok(maxTeamOverlap(a, b) > 2);
    assert.ok(preview.optionDistance !== null && preview.optionDistance >= 3);
    assert.equal(preview.status, "PRE_VOTING");
    assert.equal(await getActiveDraw(forced.id, guest.member.id, false), null);
    assert.equal((await noticesFor(preview.id)).length, 0);
    assert.equal(await first.sessionTeam.count({ where: { gameSessionId: forced.id } }), 0);
    await openDrawVoting(operator, forced.id, preview.id);
    assert.equal((await first.draw.findUniqueOrThrow({ where: { id: preview.id } })).status, "VOTING");
  } finally {
    await setRatings(true);
  }
  if (process.env.SMV_PRE_VOTING_HTTP === "1") {
    const { createSession } = await import("../src/server/auth/session");
    const { SESSION_COOKIE_NAME } = await import("../src/server/auth/constants");
    const privateSession = await makeSession(2);
    await generateDraw(operator, privateSession.id);
    const privateDraw = await first.draw.findFirstOrThrow({
      where: { gameSessionId: privateSession.id },
      include: { options: { select: { id: true } } },
    });
    const identities = [admin, members[0], members[1]];
    await first.sessionScout.create({
      data: { gameSessionId: privateSession.id, userId: members[1].user.id, assignedByUserId: admin.user.id },
    });
    const tokens: string[] = [];
    for (const identity of identities) {
      await first.user.update({ where: { id: identity.user.id }, data: { mustChangePassword: false } });
      tokens.push((await createSession(first, identity.user.id, "SMV local pre-voting fixture")).token);
    }
    const read = (path: string, token?: string) => fetch(`http://127.0.0.1:3117${path}`, {
      redirect: "manual", headers: token ? { Cookie: `${SESSION_COOKIE_NAME}=${token}` } : {},
    });
    const adminRoute = `/admin/sessions/${privateSession.id}/draw`;
    const memberRoute = `/sessions/${privateSession.id}`;
    const privileged = await read(adminRoute, tokens[0]);
    assert.equal(privileged.status, 200);
    assert.match(await privileged.text(), /Iniciar votação/);
    for (const token of tokens.slice(1)) {
      const blocked = await read(adminRoute, token);
      const deniedBody = await blocked.text();
      // Next can stream a notFound boundary after sending the 200 shell.
      assert.ok([302, 303, 307, 308, 403, 404].includes(blocked.status) ||
        (blocked.status === 200 && /noindex|NEXT_HTTP_ERROR_FALLBACK;404/.test(deniedBody)), String(blocked.status));
      assert.ok(!deniedBody.includes(privateDraw.id));
      for (const route of [memberRoute, "/api/live"]) {
        const response = await read(route, token);
        assert.equal(response.status, 200);
        const text = await response.text();
        assert.ok(!text.includes(privateDraw.id));
        for (const { id } of privateDraw.options) assert.ok(!text.includes(id));
      }
    }
    assert.equal((await read("/api/live")).status, 401);
    console.log("HTTP: Admin sees the draft, player and scout direct routes are blocked, and session/live responses omit draft IDs.");
  }
  console.log("Pre-voting DB and notifications: privacy, roster guards, edits, independent connections, voting, eligibility, devices, stale notices, switches and cutoff passed.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => {
    try {
      await first.pushSubscription.deleteMany({ where: { id: { in: fixtureSubscriptions } } });
    } finally {
      await Promise.all([first.$disconnect(), other.$disconnect()]);
    }
  });
