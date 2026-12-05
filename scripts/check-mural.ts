// SOMENTE DESENVOLVIMENTO: regressão do Mural das Lamentações.
//
//   npm run check:mural
import "dotenv/config";
import { createFinishedGameplay } from "./fixtures/finished-gameplay";
import { requireLocalDatabaseUrl } from "../src/domain/db/database-safety";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import nodeModule from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "../src/generated/prisma/client";
import type { Viewer } from "../src/server/auth/dal";
import { computeMuralClosesAt, isMuralPostingOpen } from "../src/domain/mural/deadline";
import { validateMuralBody, validateAdminRemovalReason } from "../src/domain/mural/rules";
import { zonedInstant } from "../src/domain/time/zoned";

type Tx = Prisma.TransactionClient;
type ResolveHook = (
  specifier: string,
  context: unknown,
  nextResolve: (specifier: string, context: unknown) => unknown,
) => unknown;

const hour = 3_600_000;
const TZ = "America/Recife";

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
      if (property === "$transaction") {
        return <T>(run: (inner: Tx) => Promise<T>) => run(tx);
      }
      return Reflect.get(tx, property);
    },
  },
);

const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail });
}

function viewerOf(
  group: { id: string; name: string; timezone: string },
  member: {
    id: string;
    role: "ADMIN" | "PLAYER";
    modality: "MONTHLY" | "DAILY";
    status: "ACTIVE" | "INACTIVE";
    user: { id: string; username: string; name: string };
  },
): Viewer {
  return {
    sessionId: "check-mural",
    user: {
      id: member.user.id,
      username: member.user.username,
      name: member.user.name,
      mustChangePassword: false,
    },
    group,
    member: {
      id: member.id,
      role: member.role,
      modality: member.modality,
      status: member.status,
    },
  };
}

function checkDeadlinePure() {
  // Domingo 23:00 Recife → segunda 22:00 seguinte
  const sunday = zonedInstant({ year: 2026, month: 11, day: 22 }, 23 * 60, TZ);
  const fromSunday = computeMuralClosesAt(sunday, TZ);
  const expectedMon = zonedInstant({ year: 2026, month: 11, day: 23 }, 22 * 60, TZ);
  check("deadline: domingo 23h → segunda 22h", fromSunday.getTime() === expectedMon.getTime());

  // Segunda 21:59 → mesma segunda 22:00
  const monBefore = zonedInstant({ year: 2026, month: 11, day: 23 }, 21 * 60 + 59, TZ);
  check(
    "deadline: segunda 21:59 → mesma segunda 22h",
    computeMuralClosesAt(monBefore, TZ).getTime() === expectedMon.getTime(),
  );

  // Segunda 22:00 exatamente → próxima segunda
  const monExact = zonedInstant({ year: 2026, month: 11, day: 23 }, 22 * 60, TZ);
  const nextMon = zonedInstant({ year: 2026, month: 11, day: 30 }, 22 * 60, TZ);
  check(
    "deadline: segunda 22:00 → próxima segunda (estritamente após)",
    computeMuralClosesAt(monExact, TZ).getTime() === nextMon.getTime(),
  );

  check("posting open antes do close", isMuralPostingOpen(expectedMon, monBefore));
  check("posting closed no close", !isMuralPostingOpen(expectedMon, monExact));
  check("body vazio rejeitado", validateMuralBody("   ") != null);
  check("body 500 ok", validateMuralBody("x".repeat(500)) == null);
  check("body 501 rejeitado", validateMuralBody("x".repeat(501)) != null);
  check("admin reason obrigatório", validateAdminRemovalReason("") != null);
}

async function main() {
  checkDeadlinePure();

  const connectionString = requireLocalDatabaseUrl(process.env.DATABASE_URL);
  const sessions = await import("../src/server/modules/sessions/service");
  const muralService = await import("../src/server/modules/mural/service");
  const muralQueries = await import("../src/server/modules/mural/queries");
  const { UserFacingError } = await import("../src/server/errors");

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    try {
      await prisma.$transaction(
        (tx) =>
          txStore.run(tx, async () => {
            await scenario(tx, sessions, muralService, muralQueries, UserFacingError);
            throw new Rollback();
          }),
        { maxWait: 10_000, timeout: 180_000 },
      );
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }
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
  console.log(`\n${results.length} checks ok.`);
}

async function unusedAutomaticDate(tx: Tx, groupId: string): Promise<Date> {
  for (let i = 0; i < 80; i += 1) {
    const scheduledFor = new Date(
      Date.UTC(2098, Math.floor(Math.random() * 12), 1 + Math.floor(Math.random() * 28)),
    );
    const existing = await tx.gameSession.findFirst({
      where: { groupId, origin: "AUTOMATIC", scheduledFor },
      select: { id: true },
    });
    if (!existing) return scheduledFor;
  }
  throw new SetupError("Sem scheduledFor AUTOMATIC livre.");
}

async function scenario(
  tx: Tx,
  sessions: typeof import("../src/server/modules/sessions/service"),
  muralService: typeof import("../src/server/modules/mural/service"),
  muralQueries: typeof import("../src/server/modules/mural/queries"),
  UserFacingError: typeof import("../src/server/errors").UserFacingError,
) {
  const group = await tx.group.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, timezone: true },
  });
  if (!group) throw new SetupError("Nenhum Group.");

  const season = await tx.season.findFirst({
    where: { groupId: group.id },
    orderBy: { startsOn: "desc" },
    select: { id: true },
  });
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
    take: 4,
    select: {
      id: true,
      role: true,
      modality: true,
      status: true,
      user: { select: { id: true, username: true, name: true } },
    },
  });
  if (players.length < 3) throw new SetupError("Precisa de ≥3 PLAYER (seed:test-players).");

  const [a, b, c] = players;
  const adminViewer = viewerOf(group, admin);
  const viewerA = viewerOf(group, a!);
  const viewerB = viewerOf(group, b!);
  const viewerC = viewerOf(group, c!);

  const scheduledFor = await unusedAutomaticDate(tx, group.id);
  const startsAt = new Date(Date.now() - 3 * hour);
  const endsAt = new Date(Date.now() - hour);
  const session = await tx.gameSession.create({
    data: {
      groupId: group.id,
      seasonId: season.id,
      status: "IN_PROGRESS",
      type: "NORMAL",
      origin: "AUTOMATIC",
      scheduledFor,
      startsAt,
      endsAt,
      maxExtraMinutes: 30,
      registrationOpensAt: new Date(startsAt.getTime() - 48 * hour),
      openedAt: new Date(startsAt.getTime() - 48 * hour),
      priorityDeadlineAt: new Date(startsAt.getTime() - 24 * hour),
      priorityClosedAt: new Date(startsAt.getTime() - 24 * hour),
      startedAt: startsAt,
      maxPlayers: 20,
      teamSize: 5,
      matchDurationSec: 420,
      drawOptionsCount: 2,
      drawMinOptionDifference: 3,
      dailyFeeCents: 1500,
      venueName: "check-mural (rollback)",
    },
    select: { id: true },
  });

  for (const [member, attendance] of [
    [a!, "PRESENT"],
    [b!, "PRESENT"],
    [c!, "ABSENT"],
  ] as const) {
    await tx.sessionRegistration.create({
      data: {
        gameSessionId: session.id,
        memberId: member.id,
        status: "PARTICIPANT",
        queuedAt: new Date(startsAt.getTime() - 40 * hour),
        queueSortAt: new Date(startsAt.getTime() - 40 * hour),
        priorityTier: "GENERAL",
        modalitySnapshot: member.modality,
        source: "SELF",
        respondedAt: new Date(startsAt.getTime() - 40 * hour),
        attendance,
        attendanceMarkedAt: startsAt,
        attendanceMarkedByUserId: admin.user.id,
      },
    });
  }

  await createFinishedGameplay(tx, session.id, admin.user.id);
  const first = await sessions.endGameSession(adminViewer, session.id);
  check("endSession abre mural", !first.alreadyFinished);

  const afterOpen = await tx.gameSession.findUniqueOrThrow({
    where: { id: session.id },
    select: { status: true, muralOpenedAt: true, muralClosesAt: true, finishedAt: true },
  });
  check("status FINISHED", afterOpen.status === "FINISHED");
  check("muralOpenedAt set", afterOpen.muralOpenedAt != null);
  check("muralClosesAt set", afterOpen.muralClosesAt != null);
  const frozenCloses = afterOpen.muralClosesAt!.getTime();
  const expectedClose = computeMuralClosesAt(afterOpen.finishedAt!, group.timezone).getTime();
  check("closesAt = deadline(finishedAt)", frozenCloses === expectedClose);

  const notifs = await tx.notification.findMany({
    where: { type: "MURAL_OPENED", dedupeKey: { startsWith: `MURAL_OPENED:${session.id}:` } },
    select: { recipientUserId: true, dedupeKey: true },
  });
  const presentUserIds = new Set([a!.user.id, b!.user.id]);
  check(
    "notifica só PRESENT",
    notifs.length === 2 && notifs.every((n) => presentUserIds.has(n.recipientUserId)),
    `count=${notifs.length}`,
  );

  await sessions.endGameSession(adminViewer, session.id).then(
    () => check("sessão encerrada não pode ser encerrada novamente", false),
    (error: unknown) => check("sessão encerrada não pode ser encerrada novamente",
      error instanceof UserFacingError && error.message.includes("já está encerrada")),
  );
  const afterSecond = await tx.gameSession.findUniqueOrThrow({
    where: { id: session.id },
    select: { muralClosesAt: true },
  });
  check("closesAt não se move", afterSecond.muralClosesAt!.getTime() === frozenCloses);
  const notifsAgain = await tx.notification.count({
    where: { type: "MURAL_OPENED", dedupeKey: { startsWith: `MURAL_OPENED:${session.id}:` } },
  });
  check("notificações deduplicadas", notifsAgain === 2);

  // ABSENT cannot post
  let absentBlocked = false;
  try {
    await muralService.createMuralPost(viewerC, {
      sessionId: session.id,
      body: "eu não estava",
      targetMemberIds: [a!.id],
    });
  } catch (error) {
    absentBlocked = error instanceof UserFacingError;
  }
  check("ABSENT não publica", absentBlocked);

  // self-target blocked
  let selfBlocked = false;
  try {
    await muralService.createMuralPost(viewerA, {
      sessionId: session.id,
      body: "eu mesmo",
      targetMemberIds: [a!.id],
    });
  } catch (error) {
    selfBlocked = error instanceof UserFacingError;
  }
  check("self-tag bloqueado", selfBlocked);

  const created = await muralService.createMuralPost(viewerA, {
    sessionId: session.id,
    body: "primeira lamentação do check",
    targetMemberIds: [b!.id],
  });
  check("PRESENT publica", Boolean(created.postId));

  const page = await muralQueries.getMuralPageData(viewerB, { sessionId: session.id, sort: "newest" });
  check("page lista post", page.posts.some((p) => p.id === created.postId));
  check("autor identificado", page.posts[0]?.author.memberId === a!.id);
  check("targets presentes", page.posts[0]?.targets.some((t) => t.memberId === b!.id) === true);

  await muralService.setMuralReaction(viewerB, { postId: created.postId, kind: "LIKE" });
  await muralService.setMuralReaction(viewerB, { postId: created.postId, kind: "DISLIKE" });
  const reaction = await tx.muralReaction.findUnique({
    where: { postId_memberId: { postId: created.postId, memberId: b!.id } },
    select: { kind: true },
  });
  check("reação única upsert DISLIKE", reaction?.kind === "DISLIKE");
  await muralService.clearMuralReaction(viewerB, created.postId);
  const cleared = await tx.muralReaction.findUnique({
    where: { postId_memberId: { postId: created.postId, memberId: b!.id } },
  });
  check("reação removida", cleared == null);

  // Cross-group: fake other group id on find — use foreign session id
  const foreign = randomUUID();
  let crossBlocked = false;
  try {
    await muralService.createMuralPost(viewerA, {
      sessionId: foreign,
      body: "x",
      targetMemberIds: [b!.id],
    });
  } catch (error) {
    crossBlocked = error instanceof UserFacingError;
  }
  check("cross-group session bloqueado", crossBlocked);

  // Force close window and block edit
  await tx.gameSession.update({
    where: { id: session.id },
    data: { muralClosesAt: new Date(Date.now() - 60_000) },
  });
  let editBlocked = false;
  try {
    const post = await tx.muralPost.findUniqueOrThrow({
      where: { id: created.postId },
      select: { updatedAt: true },
    });
    await muralService.updateMuralPost(viewerA, {
      postId: created.postId,
      body: "tarde demais",
      targetMemberIds: [b!.id],
      expectedUpdatedAt: post.updatedAt.toISOString(),
    });
  } catch (error) {
    editBlocked = error instanceof UserFacingError;
  }
  check("edit após deadline bloqueado", editBlocked);

  // Reactions still ok after close
  let reactOk = true;
  try {
    await muralService.setMuralReaction(viewerB, { postId: created.postId, kind: "LIKE" });
  } catch {
    reactOk = false;
  }
  check("reação após deadline ok", reactOk);

  // Admin remove with reason
  await muralService.adminRemoveMuralPost(adminViewer, {
    postId: created.postId,
    reason: "conteúdo inadequado (check)",
  });
  const deleted = await tx.muralPost.findUniqueOrThrow({
    where: { id: created.postId },
    select: { deletedAt: true, deletionKind: true, deletionReason: true },
  });
  check("soft-delete admin", deleted.deletedAt != null && deleted.deletionKind === "ADMIN");
  check("motivo admin gravado", deleted.deletionReason === "conteúdo inadequado (check)");

  const pageAfter = await muralQueries.getMuralPageData(viewerA, { sessionId: session.id });
  check("post deletado some da UI", !pageAfter.posts.some((p) => p.id === created.postId));

  let reactDeletedBlocked = false;
  try {
    await muralService.setMuralReaction(viewerA, { postId: created.postId, kind: "LIKE" });
  } catch (error) {
    reactDeletedBlocked = error instanceof UserFacingError;
  }
  check("não reage a deletado", reactDeletedBlocked);

  const audit = await tx.auditLog.findFirst({
    where: { entityId: created.postId, action: "MURAL_POST_ADMIN_REMOVED" },
    select: { reason: true },
  });
  check("audit admin remove", audit?.reason === "conteúdo inadequado (check)");

  // Second mural post for liked sort — reopen window
  await tx.gameSession.update({
    where: { id: session.id },
    data: { muralClosesAt: new Date(Date.now() + 7 * 24 * hour) },
  });
  const p2 = await muralService.createMuralPost(viewerB, {
    sessionId: session.id,
    body: "segunda",
    targetMemberIds: [a!.id],
  });
  const p3 = await muralService.createMuralPost(viewerA, {
    sessionId: session.id,
    body: "terceira",
    targetMemberIds: [b!.id],
  });
  await muralService.setMuralReaction(viewerA, { postId: p2.postId, kind: "LIKE" });
  await muralService.setMuralReaction(viewerC, { postId: p2.postId, kind: "LIKE" });
  await muralService.setMuralReaction(viewerB, { postId: p3.postId, kind: "LIKE" });
  const liked = await muralQueries.getMuralPageData(viewerA, { sessionId: session.id, sort: "liked" });
  check(
    "sort liked coloca p2 primeiro",
    liked.posts[0]?.id === p2.postId,
    liked.posts.map((p) => `${p.id.slice(0, 8)}:${p.likeCount}`).join(","),
  );

  // Author delete while open
  await muralService.deleteOwnMuralPost(viewerA, p3.postId);
  const ownDeleted = await tx.muralPost.findUniqueOrThrow({
    where: { id: p3.postId },
    select: { deletionKind: true, deletedAt: true },
  });
  check("autor soft-delete", ownDeleted.deletedAt != null && ownDeleted.deletionKind === "AUTHOR");
}

main().catch((error) => {
  console.error(error instanceof SetupError ? error.message : error);
  process.exit(1);
});
