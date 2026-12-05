// SOMENTE DESENVOLVIMENTO: presença unificada à confirmação (PARTICIPANT ⇒ PRESENT).
// Cobre auto-PRESENT, correções P/F, lock pós-FINISHED/CANCELLED, mural e diária.
// Tudo em transação com rollback — nada é gravado.
//
//   npm run check:attendance-present
import "dotenv/config";
import { createFinishedGameplay } from "./fixtures/finished-gameplay";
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

type MemberRow = {
  id: string;
  role: "ADMIN" | "PLAYER";
  modality: "MONTHLY" | "DAILY";
  status: "ACTIVE" | "INACTIVE";
  user: { id: string; username: string; name: string };
};
type Group = { id: string; name: string; timezone: string };

function viewerOf(group: Group, member: MemberRow): Viewer {
  return {
    sessionId: "check-attendance-present",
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

async function main() {
  const connectionString = requireLocalDatabaseUrl(process.env.DATABASE_URL);
  const sessions = await import("../src/server/modules/sessions/service");
  const muralService = await import("../src/server/modules/mural/service");
  const { UserFacingError } = await import("../src/server/errors");

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    try {
      await prisma.$transaction(
        (tx) =>
          txStore.run(tx, async () => {
            await scenario(tx, sessions, muralService, UserFacingError);
            throw new Rollback();
          }),
        { maxWait: 10_000, timeout: 180_000 },
      );
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }

    // Diagnóstico read-only fora do rollback: null attendance em sessões locais.
    await reportNullAttendance(prisma);
  } finally {
    await prisma.$disconnect();
  }

  const failed = results.filter((result) => !result.ok);
  for (const result of results) {
    const mark = result.ok ? "ok" : "FAIL";
    console.log(`${mark}  ${result.name}${result.detail ? ` — ${result.detail}` : ""}`);
  }
  if (failed.length > 0) {
    console.error(`\n${failed.length} falha(s).`);
    process.exit(1);
  }
  console.log(`\n${results.length} checks ok. Nada foi gravado (rollback).`);
}

async function reportNullAttendance(prisma: PrismaClient) {
  const rows = await prisma.sessionRegistration.groupBy({
    by: ["gameSessionId"],
    where: { status: "PARTICIPANT", attendance: null },
    _count: { _all: true },
  });
  if (rows.length === 0) {
    console.log("\n[diag] Nenhum PARTICIPANT com attendance=null no banco local.");
    return;
  }
  const sessions = await prisma.gameSession.findMany({
    where: { id: { in: rows.map((row) => row.gameSessionId) } },
    select: { id: true, status: true, startsAt: true, finishedAt: true, chargesGeneratedAt: true },
  });
  const byId = new Map(sessions.map((session) => [session.id, session]));
  console.log("\n[diag] PARTICIPANT com attendance=null (somente relatório; sem update):");
  for (const row of rows) {
    const session = byId.get(row.gameSessionId);
    console.log(
      `  session=${row.gameSessionId} status=${session?.status ?? "?"} count=${row._count._all} finishedAt=${session?.finishedAt?.toISOString() ?? "null"} chargesGeneratedAt=${session?.chargesGeneratedAt?.toISOString() ?? "null"}`,
    );
  }
  const finishedNull = sessions.filter((session) => session.status === "FINISHED").length;
  if (finishedNull > 0) {
    console.log(
      `[diag] ${finishedNull} sessão(ões) FINISHED com PARTICIPANT null — NÃO reconciliar em silêncio; plano explícito necessário.`,
    );
  }
}

async function attendanceOf(tx: Tx, registrationId: string) {
  const row = await tx.sessionRegistration.findUniqueOrThrow({
    where: { id: registrationId },
    select: { status: true, attendance: true },
  });
  return row;
}

async function scenario(
  tx: Tx,
  sessions: typeof import("../src/server/modules/sessions/service"),
  muralService: typeof import("../src/server/modules/mural/service"),
  UserFacingError: typeof import("../src/server/errors").UserFacingError,
) {
  const group = await tx.group.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, timezone: true },
  });
  if (!group) throw new SetupError("Nenhum Group. Rode o bootstrap primeiro.");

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
  if (!admin) throw new SetupError("Nenhum ADMIN ativo.");
  const adminViewer = viewerOf(group, admin);

  const members = await tx.groupMember.findMany({
    where: { groupId: group.id, status: "ACTIVE", role: "PLAYER" },
    orderBy: { user: { username: "asc" } },
    select: {
      id: true,
      role: true,
      modality: true,
      status: true,
      user: { select: { id: true, username: true, name: true } },
    },
  });
  const monthly = members.filter((member) => member.modality === "MONTHLY");
  const daily = members.filter((member) => member.modality === "DAILY");
  if (monthly.length < 2 || daily.length < 2) {
    throw new SetupError("Precisa de ≥2 mensalistas e ≥2 diaristas (npm run seed:test-players).");
  }
  const [m1, m2] = monthly;
  const [d1, d2] = daily;

  const now = Date.now();
  const hour = 3_600_000;
  const { id: sessionId } = await tx.gameSession.create({
    data: {
      groupId: group.id,
      seasonId: season.id,
      status: "OPEN",
      type: "NORMAL",
      origin: "EXTRAORDINARY",
      scheduledFor: new Date(now + 2 * hour),
      startsAt: new Date(now + 2 * hour),
      endsAt: new Date(now + 4 * hour),
      maxExtraMinutes: 10,
      registrationOpensAt: new Date(now - 2 * hour),
      openedAt: new Date(now - 2 * hour),
      priorityDeadlineAt: new Date(now - hour),
      priorityClosedAt: new Date(now - hour),
      maxPlayers: 3,
      teamSize: 2,
      matchDurationSec: 420,
      drawOptionsCount: 2,
      drawMinOptionDifference: 2,
      dailyFeeCents: 2500,
      venueName: "check-attendance-present (rollback)",
    },
    select: { id: true },
  });

  async function regId(memberId: string) {
    const row = await tx.sessionRegistration.findUniqueOrThrow({
      where: { gameSessionId_memberId: { gameSessionId: sessionId, memberId } },
      select: { id: true },
    });
    return row.id;
  }

  // 1) Self-confirm → PRESENT
  await sessions.respondToSession(viewerOf(group, m1), sessionId, "CONFIRM");
  const self = await attendanceOf(tx, await regId(m1.id));
  check("self-confirm → PARTICIPANT+PRESENT", self.status === "PARTICIPANT" && self.attendance === "PRESENT");

  // 2) Admin confirm-on-behalf → PRESENT
  await sessions.adminConfirmOnBehalf(adminViewer, sessionId, {
    memberId: m2.id,
    reason: "teste admin confirm",
  });
  const onBehalf = await attendanceOf(tx, await regId(m2.id));
  check(
    "admin confirm-on-behalf → PARTICIPANT+PRESENT",
    onBehalf.status === "PARTICIPANT" && onBehalf.attendance === "PRESENT",
  );

  // 3) Diarista confirma (vaga) → PRESENT; segundo fica WAITLISTED sem presença
  await sessions.respondToSession(viewerOf(group, d1), sessionId, "CONFIRM");
  const dailyPresent = await attendanceOf(tx, await regId(d1.id));
  check(
    "diarista confirmado → PARTICIPANT+PRESENT",
    dailyPresent.status === "PARTICIPANT" && dailyPresent.attendance === "PRESENT",
  );

  await sessions.respondToSession(viewerOf(group, d2), sessionId, "CONFIRM");
  const waitlisted = await attendanceOf(tx, await regId(d2.id));
  check(
    "espera → WAITLISTED sem PRESENT",
    waitlisted.status === "WAITLISTED" && waitlisted.attendance === null,
  );

  // Sem cobrança prematura (antes do FINISHED)
  const prematureCharges = await tx.charge.count({
    where: { gameSessionId: sessionId, type: "DAILY_FEE" },
  });
  check("confirmação não gera DAILY_FEE prematura", prematureCharges === 0);

  // 4) Remoção de vaga + promoção da espera → PRESENT
  await sessions.adminRemoveRegistration(adminViewer, sessionId, await regId(m2.id), "libera vaga");
  const removed = await attendanceOf(tx, await regId(m2.id));
  check("removido → não PRESENT", removed.status === "REMOVED" && removed.attendance === null);

  const promoted = await attendanceOf(tx, await regId(d2.id));
  check(
    "promoção da espera → PARTICIPANT+PRESENT",
    promoted.status === "PARTICIPANT" && promoted.attendance === "PRESENT",
  );

  // 5) Withdraw → limpa presença
  await sessions.respondToSession(viewerOf(group, m1), sessionId, "DECLINE");
  const withdrawn = await attendanceOf(tx, await regId(m1.id));
  check("desistência → não PRESENT", withdrawn.status === "WITHDRAWN" && withdrawn.attendance === null);

  // Restaura elenco para correções P/F e mural (cap 4: m1, m2, d1, d2).
  await tx.gameSession.update({ where: { id: sessionId }, data: { maxPlayers: 4 } });
  await sessions.respondToSession(viewerOf(group, m1), sessionId, "CONFIRM");
  await sessions.adminIncludeMember(adminViewer, sessionId, {
    memberId: m2.id,
    reason: "reinclui m2 para correções",
    replaceRegistrationId: null,
  });
  const m2present = await attendanceOf(tx, await regId(m2.id));
  check(
    "admin include → PRESENT",
    m2present.status === "PARTICIPANT" && m2present.attendance === "PRESENT",
  );

  const d1Id = await regId(d1.id);
  const m1Id = await regId(m1.id);

  // 6) Admin PRESENT → ABSENT during session
  await sessions.markAttendance(adminViewer, sessionId, d1Id, "ABSENT");
  const absent = await attendanceOf(tx, d1Id);
  check("admin PRESENT→ABSENT", absent.attendance === "ABSENT");
  const auditAbsent = await tx.auditLog.findFirst({
    where: { entityId: d1Id, action: "ATTENDANCE_MARKED" },
    orderBy: { createdAt: "desc" },
    select: { after: true },
  });
  check(
    "ABSENT auditado",
    Boolean(auditAbsent && (auditAbsent.after as { attendance?: string })?.attendance === "ABSENT"),
  );

  // 7) Admin ABSENT → PRESENT
  await sessions.markAttendance(adminViewer, sessionId, d1Id, "PRESENT");
  const restored = await attendanceOf(tx, d1Id);
  check("admin ABSENT→PRESENT", restored.attendance === "PRESENT");

  // Marca d1 ABSENT de novo para finance + mural
  await sessions.markAttendance(adminViewer, sessionId, d1Id, "ABSENT");

  // 8) Encerrar após uma partida e rejeitar nova tentativa.
  await createFinishedGameplay(tx, sessionId, admin.user.id);
  const finished = await sessions.endGameSession(adminViewer, sessionId);
  check("encerrar sessão", finished.alreadyFinished === false);
  await sessions.endGameSession(adminViewer, sessionId).then(
    () => check("encerrar novamente é rejeitado", false),
    (error: unknown) => check("encerrar novamente é rejeitado",
      error instanceof UserFacingError && error.message.includes("já está encerrada")),
  );

  // 9) markAttendance rejeitado após FINISHED
  let finishedBlocked = false;
  let finishedMsg = "";
  try {
    await sessions.markAttendance(adminViewer, sessionId, m1Id, "ABSENT");
  } catch (error) {
    finishedBlocked = error instanceof UserFacingError;
    finishedMsg = error instanceof Error ? error.message : "";
  }
  check("rejeita alteração após FINISHED", finishedBlocked, finishedMsg);
  const m1after = await attendanceOf(tx, m1Id);
  check("presença imutável pós-FINISHED", m1after.attendance === "PRESENT");

  // 10) CANCELLED rejeita markAttendance
  const { id: cancelledId } = await tx.gameSession.create({
    data: {
      groupId: group.id,
      seasonId: season.id,
      status: "CANCELLED",
      type: "NORMAL",
      origin: "EXTRAORDINARY",
      scheduledFor: new Date(now + 10 * hour),
      startsAt: new Date(now + 10 * hour),
      endsAt: new Date(now + 12 * hour),
      maxExtraMinutes: 10,
      registrationOpensAt: new Date(now - hour),
      openedAt: new Date(now - hour),
      priorityDeadlineAt: new Date(now + hour),
      maxPlayers: 4,
      teamSize: 2,
      matchDurationSec: 420,
      drawOptionsCount: 2,
      drawMinOptionDifference: 2,
      dailyFeeCents: 2500,
      venueName: "check-attendance-cancelled (rollback)",
      cancelledAt: new Date(),
      cancelledByUserId: admin.user.id,
      cancelReason: "teste",
    },
    select: { id: true },
  });
  const cancelledReg = await tx.sessionRegistration.create({
    data: {
      gameSessionId: cancelledId,
      memberId: m1.id,
      status: "PARTICIPANT",
      modalitySnapshot: "MONTHLY",
      source: "ADMIN",
      attendance: "PRESENT",
      attendanceMarkedAt: new Date(),
      attendanceMarkedByUserId: admin.user.id,
      queuedAt: new Date(),
      queueSortAt: new Date(),
      priorityTier: "GENERAL",
      respondedAt: new Date(),
    },
    select: { id: true },
  });
  let cancelledBlocked = false;
  try {
    await sessions.markAttendance(adminViewer, cancelledId, cancelledReg.id, "ABSENT");
  } catch (error) {
    cancelledBlocked = error instanceof UserFacingError;
  }
  check("rejeita alteração após CANCELLED", cancelledBlocked);

  // 11) Finance: ABSENT diarista sem charge; PRESENT diarista com charge (se financeiro implantado)
  const financeReady = Boolean(
    await tx.billingCycle.findFirst({ where: { groupId: group.id, kind: "OPENING" }, select: { id: true } }),
  );
  const d1Charge = await tx.charge.findUnique({
    where: { sessionRegistrationId: d1Id },
    select: { id: true, status: true },
  });
  const d2Id = await regId(d2.id);
  const d2Charge = await tx.charge.findUnique({
    where: { sessionRegistrationId: d2Id },
    select: { id: true, status: true },
  });
  if (financeReady) {
    check("diarista ABSENT sem DAILY_FEE", d1Charge == null);
    check("diarista PRESENT com DAILY_FEE", d2Charge?.status === "PENDING");
    const dup = await tx.charge.count({ where: { gameSessionId: sessionId, type: "DAILY_FEE", memberId: d2.id } });
    check("sem cobrança duplicada", dup === 1);
  } else {
    check("finance não implantado — sem charges geradas", d1Charge == null && d2Charge == null);
  }

  // 12) Mural: PRESENT publica; ABSENT não
  const sessionRow = await tx.gameSession.findUniqueOrThrow({
    where: { id: sessionId },
    select: { muralOpenedAt: true, muralClosesAt: true, status: true },
  });
  check("mural aberto no encerramento", sessionRow.muralOpenedAt != null && sessionRow.status === "FINISHED");

  let absentPublishBlocked = false;
  try {
    await muralService.createMuralPost(viewerOf(group, d1), {
      sessionId,
      body: "ausente não publica",
      targetMemberIds: [m1.id],
    });
  } catch (error) {
    absentPublishBlocked = error instanceof UserFacingError;
  }
  check("ABSENT não publica no mural", absentPublishBlocked);

  const post = await muralService.createMuralPost(viewerOf(group, m1), {
    sessionId,
    body: "presente publica no mural",
    targetMemberIds: [m2.id],
  });
  check("PRESENT publica no mural", Boolean(post.postId));

  await muralService.setMuralReaction(viewerOf(group, m2), { postId: post.postId, kind: "LIKE" });
  await muralService.setMuralReaction(viewerOf(group, m2), { postId: post.postId, kind: "DISLIKE" });
  const reaction = await tx.muralReaction.findUnique({
    where: { postId_memberId: { postId: post.postId, memberId: m2.id } },
    select: { kind: true },
  });
  check("reação like/dislike funcional", reaction?.kind === "DISLIKE");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
