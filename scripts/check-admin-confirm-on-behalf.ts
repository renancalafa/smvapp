// SOMENTE DESENVOLVIMENTO: confirmação ADMIN em nome do jogador (mesmas regras de alocação).
//
//   npm run check:admin-confirm-on-behalf
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { requireLocalDatabaseUrl } from "../src/domain/db/database-safety";
import { AsyncLocalStorage } from "node:async_hooks";
import nodeModule from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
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

const txStore = new AsyncLocalStorage<Tx | PrismaClient>();
(globalThis as { prisma?: unknown }).prisma = new Proxy(
  {},
  {
    get(_target, property) {
      const tx = txStore.getStore();
      if (!tx) throw new Error("db usado fora de uma transação de teste.");
      if (property === "$transaction" && !("$transaction" in tx)) {
        return <T>(run: (inner: Tx) => Promise<T>) => run(tx);
      }
      const value = Reflect.get(tx, property);
      return typeof value === "function" ? value.bind(tx) : value;
    },
  },
);

const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail });
}

type MemberRow = {
  id: string;
  role: "ADMIN" | "PLAYER";
  modality: "MONTHLY" | "DAILY";
  status: "ACTIVE" | "INACTIVE";
  user: { id: string; username: string; name: string };
};

function viewerOf(group: { id: string; name: string; timezone: string }, member: MemberRow): Viewer {
  return {
    sessionId: "check-admin-confirm-on-behalf",
    user: {
      id: member.user.id,
      username: member.user.username,
      name: member.user.name,
      mustChangePassword: false,
    },
    group,
    member: { id: member.id, role: member.role, modality: member.modality, status: member.status },
  };
}

async function expectRejected(name: string, run: () => Promise<unknown>, includes: string) {
  try {
    await run();
    check(name, false, "deveria ter rejeitado");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    check(name, message.toLowerCase().includes(includes.toLowerCase()), message);
  }
}

async function main() {
  const connectionString = requireLocalDatabaseUrl(process.env.DATABASE_URL);

  const sessions = await import("../src/server/modules/sessions/service");
  const { UserFacingError } = await import("../src/server/errors");

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    try {
      await prisma.$transaction(
        (tx) =>
          txStore.run(tx, async () => {
            await scenario(tx, sessions, UserFacingError);
            throw new Rollback();
          }),
        { maxWait: 10_000, timeout: 120_000 },
      );
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }
    await batchRace(prisma, sessions);
  } finally {
    await prisma.$disconnect();
  }

  for (const result of results) {
    console.log(
      `${result.ok ? "ok  " : "FAIL"} ${result.name}${result.ok || !result.detail ? "" : ` (${result.detail})`}`,
    );
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} verificações passaram. Fixtures locais revertidas ou removidas.`);
  if (failed > 0) process.exit(1);
}

async function batchRace(prisma: PrismaClient, sessions: typeof import("../src/server/modules/sessions/service")) {
  const group = await prisma.group.findFirstOrThrow({ orderBy: { createdAt: "asc" } });
  const season = await prisma.season.findFirstOrThrow({ where: { groupId: group.id } });
  const admin = await prisma.groupMember.findFirstOrThrow({
    where: { groupId: group.id, role: "ADMIN", status: "ACTIVE" },
    include: { user: true },
  });
  const [first, second] = await prisma.groupMember.findMany({
    where: { groupId: group.id, role: "PLAYER", status: "ACTIVE" }, take: 2,
  });
  if (!first || !second) throw new SetupError("Precisa de dois jogadores ativos.");
  const viewer = viewerOf(group, admin);
  const session = await createOpenSession(prisma, group.id, season.id, { maxPlayers: 1, priorityOpen: false });
  const registrationScope = { gameSessionId: session.id };
  const cancellationNoticeScope = { type: "SESSION_CANCELLED" as const, dedupeKey: { startsWith: `SESSION_CANCELLED:${session.id}:` } };
  const confirm = (memberIds: string[]) => txStore.run(prisma, () =>
    sessions.adminConfirmBatchOnBehalf(viewer, session.id, { memberIds, reason: "Confirmação em lote" }),
  );
  try {
    await expectRejected("batch with an unknown player is rejected", () =>
      confirm([first.id, "00000000-0000-4000-8000-000000000001"]), "seleção 2");
    check("rejected batch rolls back registrations and audit",
      (await prisma.sessionRegistration.count({ where: registrationScope })) === 0 &&
      (await prisma.auditLog.count({ where: registrationScope })) === 0);

    await Promise.all([confirm([first.id, second.id, first.id]), confirm([second.id])]);
    const rows = await prisma.sessionRegistration.findMany({ where: registrationScope });
    check("concurrent overlapping batches do not duplicate or exceed capacity",
      rows.length === 2 &&
      rows.filter((row) => row.status === "PARTICIPANT" && row.attendance === "PRESENT").length === 1 &&
      rows.filter((row) => row.status === "WAITLISTED" && row.attendance === null).length === 1);
    check("concurrent confirmations audit each new player once with the shared reason",
      (await prisma.auditLog.count({
        where: { ...registrationScope, action: "REGISTRATION_ADMIN_CONFIRMED_ON_BEHALF", reason: "Confirmação em lote" },
      })) === 2);
    const { cancelGameSession } = await import("../src/server/modules/sessions/extraordinary");
    await prisma.gameSession.update({
      where: { id: session.id },
      data: { origin: "AUTOMATIC", scheduledFor: new Date("2099-12-29T12:00:00Z") },
    });
    const cancel = () => txStore.run(prisma, () => cancelGameSession(viewer, session.id, "Chuva"));
    const cancellations = await Promise.allSettled([cancel(), cancel()]);
    check("concurrent automatic cancellations produce only one audit event",
      cancellations.filter((result) => result.status === "fulfilled").length === 1 &&
      (await prisma.auditLog.count({ where: { ...registrationScope, action: "SESSION_CANCELLED" } })) === 1 &&
      (await prisma.notification.count({ where: cancellationNoticeScope })) > 0);
  } finally {
    await prisma.$transaction([
      prisma.notificationDelivery.deleteMany({ where: { notification: cancellationNoticeScope } }),
      prisma.notification.deleteMany({ where: cancellationNoticeScope }),
      prisma.auditLog.deleteMany({ where: registrationScope }),
      prisma.sessionRegistration.deleteMany({ where: registrationScope }),
      prisma.gameSession.delete({ where: { id: session.id } }),
    ]);
  }
}

async function createOpenSession(
  tx: Tx,
  groupId: string,
  seasonId: string,
  opts: { maxPlayers: number; priorityOpen: boolean },
) {
  const now = Date.now();
  const hour = 3_600_000;
  return tx.gameSession.create({
    data: {
      groupId,
      seasonId,
      status: "OPEN",
      type: "NORMAL",
      origin: "EXTRAORDINARY",
      scheduledFor: new Date(now + 72 * hour),
      startsAt: new Date(now + 72 * hour),
      endsAt: new Date(now + 74 * hour),
      maxExtraMinutes: 10,
      registrationOpensAt: new Date(now - 2 * hour),
      openedAt: new Date(now - 2 * hour),
      priorityDeadlineAt: opts.priorityOpen ? new Date(now + hour) : new Date(now - hour),
      priorityClosedAt: opts.priorityOpen ? null : new Date(now - hour),
      maxPlayers: opts.maxPlayers,
      teamSize: 5,
      matchDurationSec: 420,
      drawOptionsCount: 2,
      drawMinOptionDifference: 2,
      dailyFeeCents: 1000,
      venueName: "check-admin-confirm-on-behalf (rollback)",
    },
    select: { id: true },
  });
}

async function statusOf(tx: Tx, sessionId: string, memberId: string) {
  return (
    await tx.sessionRegistration.findUnique({
      where: { gameSessionId_memberId: { gameSessionId: sessionId, memberId } },
      select: { status: true, priorityTier: true, source: true, queueSortAt: true },
    })
  )?.status ?? null;
}

async function scenario(
  tx: Tx,
  sessions: typeof import("../src/server/modules/sessions/service"),
  UserFacingError: typeof import("../src/server/errors").UserFacingError,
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
  const monthly = players.filter((p) => p.modality === "MONTHLY");
  const daily = players.filter((p) => p.modality === "DAILY");
  if (monthly.length < 2 || daily.length < 2) {
    throw new SetupError("Precisa de ≥2 mensalistas e ≥2 diaristas (npm run seed:test-players).");
  }

  const adminViewer = viewerOf(group, admin);
  const playerViewer = viewerOf(group, daily[0]!);
  const reason = "Confirmado a pedido do jogador";

  // --- prioridade aberta: mensalista ocupa vaga; diarista fica WAITLISTED mesmo com vagas ---
  const sessionPriority = await createOpenSession(tx, group.id, season.id, {
    maxPlayers: 2,
    priorityOpen: true,
  });
  const m1 = await sessions.adminConfirmOnBehalf(adminViewer, sessionPriority.id, {
    memberId: monthly[0]!.id,
    reason,
  });
  check("prioridade: mensalista → PARTICIPANT", m1.status === "PARTICIPANT");
  const d1 = await sessions.adminConfirmOnBehalf(adminViewer, sessionPriority.id, {
    memberId: daily[0]!.id,
    reason,
  });
  check(
    "prioridade: diarista com vaga livre → WAITLISTED (não bypassa prazo)",
    d1.status === "WAITLISTED" && d1.dailyHeldForPriority === true,
  );
  const d1Row = await tx.sessionRegistration.findUniqueOrThrow({
    where: { gameSessionId_memberId: { gameSessionId: sessionPriority.id, memberId: daily[0]!.id } },
    select: { priorityTier: true, source: true, status: true, manualOverrideAt: true },
  });
  check(
    "diarista GENERAL + source ADMIN sem manualOverride",
    d1Row.priorityTier === "GENERAL" && d1Row.source === "ADMIN" && d1Row.manualOverrideAt === null,
  );

  const m2Priority = await sessions.adminConfirmOnBehalf(adminViewer, sessionPriority.id, {
    memberId: monthly[1]!.id,
    reason,
  });
  check(
    "prioridade: 2º mensalista preenche a 2ª vaga; diarista permanece WAITLISTED",
    m2Priority.status === "PARTICIPANT" &&
      (
        await tx.sessionRegistration.findUniqueOrThrow({
          where: { gameSessionId_memberId: { gameSessionId: sessionPriority.id, memberId: daily[0]!.id } },
          select: { status: true },
        })
      ).status === "WAITLISTED",
  );

  const waitlistedAgain = await sessions.adminConfirmOnBehalf(adminViewer, sessionPriority.id, {
    memberId: daily[0]!.id,
    reason,
  });
  check("já WAITLISTED: idempotente sem promover", waitlistedAgain.status === "WAITLISTED");
  const waitCount = await tx.sessionRegistration.count({
    where: { gameSessionId: sessionPriority.id, memberId: daily[0]!.id, status: "WAITLISTED" },
  });
  check("já WAITLISTED: uma inscrição só", waitCount === 1);

  // Self-CONFIRM do diarista espelha ADMIN confirm-on-behalf
  const sessionSelfMirror = await createOpenSession(tx, group.id, season.id, {
    maxPlayers: 20,
    priorityOpen: true,
  });
  const selfDaily = await sessions.respondToSession(viewerOf(group, daily[1]!), sessionSelfMirror.id, "CONFIRM");
  const adminDaily = await sessions.adminConfirmOnBehalf(adminViewer, sessionSelfMirror.id, {
    memberId: daily[0]!.id,
    reason,
  });
  check(
    "admin normal = self: ambos WAITLISTED antes do prazo com vagas",
    selfDaily.status === "WAITLISTED" &&
      selfDaily.dailyHeldForPriority === true &&
      adminDaily.status === "WAITLISTED" &&
      adminDaily.dailyHeldForPriority === true,
  );

  // Inclusão excepcional: diarista vira PARTICIPANT com manualOverride antes do prazo
  const sessionOverride = await createOpenSession(tx, group.id, season.id, {
    maxPlayers: 2,
    priorityOpen: true,
  });
  await sessions.adminIncludeMember(adminViewer, sessionOverride.id, {
    memberId: daily[0]!.id,
    reason: "Inclusão excepcional de teste",
    replaceRegistrationId: null,
  });
  const overrideRow = await tx.sessionRegistration.findUniqueOrThrow({
    where: { gameSessionId_memberId: { gameSessionId: sessionOverride.id, memberId: daily[0]!.id } },
    select: { status: true, manualOverrideAt: true, priorityTier: true },
  });
  check(
    "excepcional: DAILY → PARTICIPANT com manualOverride antes do prazo",
    overrideRow.status === "PARTICIPANT" && overrideRow.manualOverrideAt !== null,
  );
  await sessions.adminConfirmOnBehalf(adminViewer, sessionOverride.id, {
    memberId: monthly[0]!.id,
    reason,
  });
  const overrideAfterMonthly = await tx.sessionRegistration.findUniqueOrThrow({
    where: { gameSessionId_memberId: { gameSessionId: sessionOverride.id, memberId: daily[0]!.id } },
    select: { status: true, manualOverrideAt: true },
  });
  check(
    "excepcional: override não é deslocado por mensalista / rebalance",
    overrideAfterMonthly.status === "PARTICIPANT" && overrideAfterMonthly.manualOverrideAt !== null,
  );

  // Passagem do prazo com vagas: promove WAITLISTED FIFO sem novo CONFIRM
  const sessionDeadline = await createOpenSession(tx, group.id, season.id, {
    maxPlayers: 2,
    priorityOpen: true,
  });
  await sessions.adminConfirmOnBehalf(adminViewer, sessionDeadline.id, {
    memberId: daily[0]!.id,
    reason,
  });
  await sessions.adminConfirmOnBehalf(adminViewer, sessionDeadline.id, {
    memberId: daily[1]!.id,
    reason,
  });
  const beforeClose = await tx.sessionRegistration.findMany({
    where: { gameSessionId: sessionDeadline.id },
    select: { memberId: true, status: true, queuedAt: true },
    orderBy: { queuedAt: "asc" },
  });
  check(
    "prazo: ambos diaristas WAITLISTED com 2 vagas antes do close",
    beforeClose.length === 2 && beforeClose.every((row) => row.status === "WAITLISTED"),
  );
  const deadlineNow = Date.now();
  await tx.gameSession.update({
    where: { id: sessionDeadline.id },
    data: { priorityDeadlineAt: new Date(deadlineNow - 60_000) },
  });
  const { advanceLockedSession, lockSession } = await import("../src/server/modules/sessions/engine");
  const lockedDeadline = await lockSession(tx, sessionDeadline.id);
  if (!lockedDeadline) throw new SetupError("sessionDeadline sumiu");
  await advanceLockedSession(tx, lockedDeadline, new Date(deadlineNow));
  const afterClose = await tx.sessionRegistration.findMany({
    where: { gameSessionId: sessionDeadline.id },
    select: { memberId: true, status: true, promotedAt: true, queuedAt: true },
    orderBy: { queuedAt: "asc" },
  });
  check(
    "prazo: advance promove FIFO sem novo CONFIRM",
    afterClose.length === 2 &&
      afterClose[0]!.status === "PARTICIPANT" &&
      afterClose[0]!.promotedAt !== null &&
      afterClose[0]!.memberId === daily[0]!.id &&
      afterClose[1]!.status === "PARTICIPANT" &&
      afterClose[1]!.promotedAt !== null &&
      afterClose[1]!.memberId === daily[1]!.id,
  );

  // --- capacidade geral: diarista com vaga → PARTICIPANT ---
  const sessionGeneral = await createOpenSession(tx, group.id, season.id, {
    maxPlayers: 2,
    priorityOpen: false,
  });
  const d2 = await sessions.adminConfirmOnBehalf(adminViewer, sessionGeneral.id, {
    memberId: daily[1]!.id,
    reason,
  });
  check("geral: diarista com vaga → PARTICIPANT", d2.status === "PARTICIPANT");
  const m2 = await sessions.adminConfirmOnBehalf(adminViewer, sessionGeneral.id, {
    memberId: monthly[1]!.id,
    reason,
  });
  check("geral: segundo mensalista → PARTICIPANT (enche)", m2.status === "PARTICIPANT");
  const d3 = await sessions.adminConfirmOnBehalf(adminViewer, sessionGeneral.id, {
    memberId: daily[0]!.id,
    reason,
  });
  check("geral: cheio → WAITLISTED", d3.status === "WAITLISTED");

  const audit = await tx.auditLog.findFirst({
    where: { gameSessionId: sessionGeneral.id, action: "REGISTRATION_ADMIN_CONFIRMED_ON_BEHALF" },
    orderBy: { createdAt: "desc" },
    select: { actorUserId: true, reason: true, after: true, metadata: true },
  });
  check(
    "AuditLog REGISTRATION_ADMIN_CONFIRMED_ON_BEHALF",
    Boolean(
      audit &&
        audit.actorUserId === admin.user.id &&
        audit.reason === reason &&
        (audit.metadata as { targetMemberId?: string } | null)?.targetMemberId &&
        (audit.after as { status?: string } | null)?.status,
    ),
  );

  const sessionOptionalReason = await createOpenSession(tx, group.id, season.id, {
    maxPlayers: 2,
    priorityOpen: false,
  });
  const optionalConfirm = await sessions.adminConfirmOnBehalf(adminViewer, sessionOptionalReason.id, {
    memberId: monthly[0]!.id,
    reason: "",
  });
  check("motivo opcional: confirma sem reason", optionalConfirm.status === "PARTICIPANT");
  const optionalAudit = await tx.auditLog.findFirst({
    where: {
      gameSessionId: sessionOptionalReason.id,
      action: "REGISTRATION_ADMIN_CONFIRMED_ON_BEHALF",
    },
    orderBy: { createdAt: "desc" },
    select: { actorUserId: true, reason: true },
  });
  check(
    "motivo opcional: AuditLog guarda admin sem reason",
    Boolean(optionalAudit && optionalAudit.actorUserId === admin.user.id && !optionalAudit.reason),
  );

  await expectRejected(
    "PLAYER não confirma em nome de outro",
    () =>
      sessions.adminConfirmOnBehalf(playerViewer, sessionGeneral.id, {
        memberId: monthly[0]!.id,
        reason,
      }),
    "administrador",
  );

  // lista ainda fechada
  const now = Date.now();
  const hour = 3_600_000;
  const closedList = await tx.gameSession.create({
    data: {
      groupId: group.id,
      seasonId: season.id,
      status: "SCHEDULED",
      type: "NORMAL",
      origin: "EXTRAORDINARY",
      scheduledFor: new Date(now + 96 * hour),
      startsAt: new Date(now + 96 * hour),
      endsAt: new Date(now + 98 * hour),
      maxExtraMinutes: 10,
      registrationOpensAt: new Date(now + 24 * hour),
      priorityDeadlineAt: new Date(now + 48 * hour),
      maxPlayers: 10,
      teamSize: 5,
      matchDurationSec: 420,
      drawOptionsCount: 2,
      drawMinOptionDifference: 2,
      dailyFeeCents: 1000,
      venueName: "lista fechada (rollback)",
    },
    select: { id: true },
  });
  await expectRejected(
    "lista ainda não abriu",
    () =>
      sessions.adminConfirmOnBehalf(adminViewer, closedList.id, {
        memberId: monthly[0]!.id,
        reason,
      }),
    "ainda não abriu",
  );

  // votação iniciada
  const votingSession = await createOpenSession(tx, group.id, season.id, {
    maxPlayers: 10,
    priorityOpen: false,
  });
  await sessions.adminConfirmOnBehalf(adminViewer, votingSession.id, {
    memberId: monthly[0]!.id,
    reason,
  });
  await tx.draw.create({
    data: {
      gameSessionId: votingSession.id,
      sequence: 1,
      status: "VOTING",
      seed: "check-admin-confirm",
      algorithmVersion: "balance-v1",
      minOptionDifference: 2,
      createdByUserId: admin.user.id,
      options: { create: { label: "A", balanceScore: 0 } },
    },
  });
  await expectRejected(
    "votação iniciada bloqueia confirmação em nome",
    () =>
      sessions.adminConfirmOnBehalf(adminViewer, votingSession.id, {
        memberId: daily[1]!.id,
        reason,
      }),
    "votação iniciada",
  );
  const { cancelGameSession, getSessionCancellationImpact } = await import("../src/server/modules/sessions/extraordinary");
  const draws = await import("../src/server/modules/draws/service");
  const matches = await import("../src/server/modules/matches/service");
  await tx.gameSession.update({
    where: { id: votingSession.id },
    data: { origin: "AUTOMATIC", scheduledFor: new Date("2099-12-30T12:00:00Z") },
  });
  const activeDraw = await tx.draw.findFirstOrThrow({
    where: { gameSessionId: votingSession.id },
    include: { options: true },
  });
  await expectRejected("automatic cancellation requires admin", () =>
    cancelGameSession(playerViewer, votingSession.id, "Teste"), "administrador");
  await expectRejected("automatic cancellation requires a reason", () =>
    cancelGameSession(adminViewer, votingSession.id, " "), "motivo");
  await tx.gameSession.update({
    where: { id: votingSession.id },
    data: { startedAt: new Date() },
  });
  await expectRejected("automatic cancellation rejects a recorded kickoff", () =>
    cancelGameSession(adminViewer, votingSession.id, "Teste"), "já começaram");
  await tx.gameSession.update({ where: { id: votingSession.id }, data: { startedAt: null } });
  const impact = await getSessionCancellationImpact(tx, votingSession.id);
  check("automatic cancellation preview counts registration and draw",
    impact.registrations === 1 && impact.draws === 1 && impact.matches === 0 &&
    impact.charges === 0 && impact.cashTransactions === 0);
  await cancelGameSession(adminViewer, votingSession.id, "Chuva");
  const afterCancellation = await tx.gameSession.findUniqueOrThrow({ where: { id: votingSession.id } });
  const preserved = await getSessionCancellationImpact(tx, votingSession.id);
  check("automatic cancellation preserves history and produces one audit record",
    afterCancellation.status === "CANCELLED" && afterCancellation.cancelReason === "Chuva" &&
    preserved.registrations === impact.registrations && preserved.draws === impact.draws &&
    (await tx.auditLog.count({ where: { gameSessionId: votingSession.id, action: "SESSION_CANCELLED" } })) === 1);
  const staleNotice = await tx.notification.create({
    data: {
      groupId: group.id, recipientUserId: admin.user.id, type: "LIST_OPENED",
      title: "Test", body: "Test", dedupeKey: randomUUID(),
      data: { gameSessionId: votingSession.id, url: `/sessions/${votingSession.id}` },
    },
  });
  await tx.pushSubscription.create({
    data: { userId: admin.user.id, endpoint: `https://example.invalid/${randomUUID()}`, p256dh: "test", auth: "test" },
  });
  const { dispatchPending } = await import("../src/server/modules/notifications/dispatch");
  const noticeResult = await dispatchPending({
    db: tx,
    onlyNotificationId: staleNotice.id,
    env: { PUSH_DISPATCH_ENABLED: "true", DISPATCH_AFTER: "2026-01-01T00:00:00Z" },
    send: async () => ({ ok: true }),
  });
  check("obsolete list-opening push is excluded without deleting its inbox history",
    noticeResult.scanned === 0 && !noticeResult.reason &&
    await tx.notification.count({ where: { id: staleNotice.id } }) === 1);
  await expectRejected("cancelled automatic session rejects new confirmation", () =>
    sessions.adminConfirmOnBehalf(adminViewer, votingSession.id, { memberId: monthly[1]!.id }), "cancelada");
  await expectRejected("cancelled automatic session rejects votes", () =>
    draws.castVote(adminViewer, votingSession.id, activeDraw.id, activeDraw.options[0]!.id), "cancelada");
  await expectRejected("cancelled automatic session rejects voting finalization", () =>
    draws.closeVoting(adminViewer, votingSession.id, activeDraw.id), "cancelada");
  await expectRejected("cancelled automatic session rejects kickoff", () =>
    matches.kickoffMatchWithTeams(adminViewer, votingSession.id, {
      operationId: randomUUID(), expectedSequence: 1, teamAId: randomUUID(), teamBId: randomUUID(),
    }), "permissão para operar partidas");

  const scheduled = await createOpenSession(tx, group.id, season.id, { maxPlayers: 5, priorityOpen: true });
  await tx.gameSession.update({
    where: { id: scheduled.id },
    data: { origin: "AUTOMATIC", status: "SCHEDULED", openedAt: null, scheduledFor: new Date("2099-12-31T12:00:00Z") },
  });
  const financialDate = new Date("2099-12-01T00:00:00Z");
  const cycle = await tx.billingCycle.create({
    data: {
      groupId: group.id, referenceMonth: financialDate, freezesAt: financialDate,
      monthlyFeeDueDate: financialDate, fieldPaymentDueDate: financialDate, fieldCostSnapshotCents: 100,
    },
  });
  const cash = await tx.cashTransaction.create({
    data: {
      groupId: group.id, billingCycleId: cycle.id, gameSessionId: scheduled.id,
      direction: "OUT", category: "OTHER_EXPENSE", amountCents: 100, occurredAt: financialDate,
      reason: "Test cancellation preflight", createdByUserId: admin.user.id,
    },
  });
  check("cancellation preview finds linked finance", (await getSessionCancellationImpact(tx, scheduled.id)).cashTransactions === 1);
  await expectRejected("linked finance blocks cancellation", () =>
    cancelGameSession(adminViewer, scheduled.id, "Chuva"), "movimentações de caixa");
  check("finance rejection preserves session and cash",
    (await tx.gameSession.findUniqueOrThrow({ where: { id: scheduled.id } })).status === "SCHEDULED" &&
    await tx.cashTransaction.count({ where: { id: cash.id } }) === 1);
  await tx.cashTransaction.delete({ where: { id: cash.id } });
  await cancelGameSession(adminViewer, scheduled.id, "Chuva");
  const scheduledCancelled = await tx.gameSession.findUniqueOrThrow({ where: { id: scheduled.id } });
  check("scheduled automatic cancellation does not open registration",
    scheduledCancelled.status === "CANCELLED" && scheduledCancelled.openedAt === null);

  // inativo
  const inactive = await tx.groupMember.findFirst({
    where: { groupId: group.id, status: "INACTIVE" },
    select: { id: true },
  });
  if (inactive) {
    await expectRejected(
      "jogador inativo rejeitado",
      () => sessions.adminConfirmOnBehalf(adminViewer, sessionGeneral.id, { memberId: inactive.id, reason }),
      "inativos",
    );
  } else {
    check("jogador inativo rejeitado", true, "sem INACTIVE no banco — pulado");
  }

  // cancelada
  const cancelled = await createOpenSession(tx, group.id, season.id, { maxPlayers: 5, priorityOpen: false });
  await tx.gameSession.update({
    where: { id: cancelled.id },
    data: {
      status: "CANCELLED",
      cancelledAt: new Date(),
      cancelledByUserId: admin.user.id,
      cancelReason: "teste",
    },
  });
  await expectRejected(
    "sessão cancelada bloqueia",
    () =>
      sessions.adminConfirmOnBehalf(adminViewer, cancelled.id, {
        memberId: monthly[0]!.id,
        reason,
      }),
    "cancelada",
  );

  void statusOf;
  void UserFacingError;
}

main().catch((error: unknown) => {
  console.error(error instanceof SetupError ? error.message : error);
  process.exit(1);
});
