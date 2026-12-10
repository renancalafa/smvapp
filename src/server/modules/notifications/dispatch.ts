import "server-only";
import { eligibleDrawVoter } from "@/domain/draw/voting-eligibility";
import { buildPushPayload, isAllowedPushEndpoint, isExpiredSubscriptionStatus } from "@/domain/push/subscription";
import { AUTOMATIC_NOTIFICATIONS, isAutomaticNotificationType } from "@/domain/push/automatic-notifications";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { isUuid } from "@/server/modules/members/validation";
import { suppressStalePriorityReminder } from "@/server/modules/sessions/priority-reminder";
import { getVapidPublicKey, webPushSender, type PushSender } from "./push";

// Dispatcher do outbox: nunca corre dentro da transação de jogo. Falha de push não sobe.

export const DISPATCH_BATCH_SIZE = 10;
export const DISPATCH_CONCURRENCY = 3;
export const DISPATCH_BUDGET_MS = 8_000;
export const DISPATCH_SEND_TIMEOUT_MS = 4_000;
export const DISPATCH_MAX_ATTEMPTS = 5;
export const DISPATCH_CLAIM_LEASE_MS = 30_000;
export const DISPATCH_SCAN_LIMIT = 40;
const LAST_ERROR_MAX = 500;
const CANCELLABLE_SESSION_NOTICES = ["LIST_OPENED", "WAITLIST_PROMOTED", "PRIORITY_REMINDER", "EXTRAORDINARY_SESSION_CREATED"] as const;
const SESSION_NOTICES = [...CANCELLABLE_SESSION_NOTICES, "SESSION_CANCELLED", "MURAL_OPENED", "DRAW_VOTING_OPENED"];
export const SMOKE_DEDUPE_PREFIX = "SMOKE_DISPATCH:";
const MAX_NOTIFICATION_AGE_MS = 24 * 60 * 60 * 1000;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_CAP_MS = 60 * 60 * 1000;

export type DispatchEnv = NodeJS.Dict<string | undefined>;

export type DispatchConfig =
  | { ok: true; cutoff: Date }
  | { ok: false; reason: "disabled" | "missing_cutoff" | "invalid_cutoff" };

export type DispatchResult = {
  scanned: number;
  claimed: number;
  sent: number;
  expired: number;
  failed: number;
  skipped: number;
  reason?: string;
};

type DispatchClient = Pick<
  PrismaClient,
  "notification" | "notificationDelivery" | "pushSubscription" | "groupMember" | "gameSession" | "notificationPushSetting"
>;

export type DispatchOptions = {
  send?: PushSender;
  now?: Date;
  env?: DispatchEnv;
  db?: DispatchClient;
  batchSize?: number;
  concurrency?: number;
  budgetMs?: number;
  sendTimeoutMs?: number;
  /** Quando definido, só esta notificação entra na seleção. Os demais filtros continuam valendo. */
  onlyNotificationId?: string;
  /** Reserved for the single-recipient smoke runner, never for the periodic worker. */
  allowSmokeNotification?: boolean;
};

type WorkItem = {
  notificationId: string;
  groupId: string;
  recipientUserId: string;
  type: string;
  createdAt: Date;
  title: string;
  body: string;
  data: Prisma.JsonValue | null;
  subscriptionId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  deliveryId: string | null;
  isSmoke: boolean;
};

type DeliveryClaim = { id: string; leaseUntil: Date };

function subscriptionMatches(item: WorkItem) {
  return { userId: item.recipientUserId, endpoint: item.endpoint, p256dh: item.p256dh, auth: item.auth };
}

function sessionIdFromData(data: Prisma.JsonValue | null): string | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const id = data.gameSessionId;
  return typeof id === "string" && isUuid(id) ? id : null;
}

async function sessionNoticeIsCurrent(client: DispatchClient, item: Pick<WorkItem,
  "notificationId" | "groupId" | "recipientUserId" | "type" | "data" | "isSmoke"
>, now: Date): Promise<boolean> {
  if (item.isSmoke || !SESSION_NOTICES.includes(item.type)) return true;
  const id = sessionIdFromData(item.data);
  if (item.type === "PRIORITY_REMINDER") {
    return (await suppressStalePriorityReminder(client, {
      notificationId: item.notificationId,
      groupId: item.groupId,
      recipientUserId: item.recipientUserId,
      data: id ? item.data : null,
      now,
    })) === "kept";
  }
  if (!id) return false;
  const where: Prisma.GameSessionWhereInput = { id, groupId: item.groupId };
  switch (item.type) {
    case "DRAW_VOTING_OPENED": {
      const drawId = item.data && typeof item.data === "object" && !Array.isArray(item.data) ? item.data.drawId : null;
      if (typeof drawId !== "string" || !isUuid(drawId)) return false;
      where.status = { notIn: ["CANCELLED", "FINISHED"] };
      where.endsAt = { gt: now };
      where.draws = { some: { id: drawId, status: "VOTING", invalidatedAt: null } };
      where.registrations = { some: {
        ...eligibleDrawVoter,
        member: { ...eligibleDrawVoter.member, userId: item.recipientUserId },
      } };
      break;
    }
    case "SESSION_CANCELLED":
      where.status = "CANCELLED";
      break;
    case "MURAL_OPENED":
      where.status = "FINISHED";
      where.muralClosesAt = { gt: now };
      where.registrations = { some: {
        status: "PARTICIPANT", attendance: "PRESENT", member: { userId: item.recipientUserId },
      } };
      break;
    case "LIST_OPENED":
      where.status = "OPEN";
      where.endsAt = { gt: now };
      break;
    case "EXTRAORDINARY_SESSION_CREATED":
      where.origin = "EXTRAORDINARY";
      where.status = { notIn: ["CANCELLED", "FINISHED"] };
      where.endsAt = { gt: now };
      break;
    case "WAITLIST_PROMOTED":
      where.status = { notIn: ["CANCELLED", "FINISHED"] };
      where.endsAt = { gt: now };
      where.registrations = { some: {
        status: "PARTICIPANT", member: { userId: item.recipientUserId },
      } };
      break;
  }
  return Boolean(await client.gameSession.findFirst({ where, select: { id: true } }));
}

/** Ligado só com o valor exato "true". Ausente, vazio ou qualquer outra coisa = desligado. */
export function isPushDispatchEnabled(env: DispatchEnv = process.env): boolean {
  return env.PUSH_DISPATCH_ENABLED === "true";
}

export function readDispatchConfig(env: DispatchEnv = process.env): DispatchConfig {
  if (!isPushDispatchEnabled(env)) return { ok: false, reason: "disabled" };
  const raw = env.DISPATCH_AFTER?.trim();
  if (!raw) return { ok: false, reason: "missing_cutoff" };
  const cutoff = new Date(raw);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw) ||
      Number.isNaN(cutoff.getTime())) return { ok: false, reason: "invalid_cutoff" };
  return { ok: true, cutoff };
}

export function dispatchBackoffMs(attempts: number): number {
  const exp = Math.max(0, attempts - 1);
  return Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** exp);
}

function urlFromData(data: Prisma.JsonValue | null): string {
  if (data && typeof data === "object" && !Array.isArray(data) && typeof data.url === "string") {
    return data.url;
  }
  return "/";
}

function clipError(message: string): string {
  const trimmed = message.trim();
  return trimmed.length <= LAST_ERROR_MAX ? trimmed : `${trimmed.slice(0, LAST_ERROR_MAX - 1)}…`;
}

function sendWithTimeout(send: PushSender, timeoutMs: number): PushSender {
  return (subscription, payload) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, message: "timeout" }), timeoutMs);
      send(subscription, payload).then(
        (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        (error) => {
          clearTimeout(timer);
          resolve({ ok: false, message: error instanceof Error ? error.message : String(error) });
        },
      );
    });
}

async function runPool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const n = Math.min(Math.max(1, concurrency), items.length);
  const workers = await Promise.allSettled(
    Array.from({ length: n }, async () => {
      while (index < items.length) {
        const current = index;
        index += 1;
        await worker(items[current]);
      }
    }),
  );
  const failed = workers.find((result) => result.status === "rejected");
  if (failed?.status === "rejected") throw failed.reason;
}

function emptyResult(reason: string): DispatchResult {
  return { scanned: 0, claimed: 0, sent: 0, expired: 0, failed: 0, skipped: 0, reason };
}

/**
 * Drena o outbox: cria deliveries, reclama atomicamente e envia.
 * Não lança: falha de push vira FAILED/EXPIRED. Sem kill switch + corte, não faz nada.
 */
export async function dispatchPending(options: DispatchOptions = {}): Promise<DispatchResult> {
  try {
    return await dispatchPendingUnsafe(options);
  } catch (error) {
    console.error("dispatchPending", error);
    return emptyResult("error");
  }
}

async function dispatchPendingUnsafe(options: DispatchOptions): Promise<DispatchResult> {
  const config = readDispatchConfig(options.env ?? process.env);
  if (!config.ok) return emptyResult(config.reason);

  const send = options.send ?? webPushSender;
  if (send === webPushSender && !getVapidPublicKey()) return emptyResult("unconfigured");

  const client = options.db ?? db;
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? DISPATCH_BATCH_SIZE;
  const concurrency = options.concurrency ?? DISPATCH_CONCURRENCY;
  const budgetMs = options.budgetMs ?? DISPATCH_BUDGET_MS;
  const started = Date.now();
  // The real transport owns its timeout and aborts the request. Do not release
  // a failed claim while an abandoned provider request is still running.
  const timedSend = send === webPushSender
    ? send
    : sendWithTimeout(send, options.sendTimeoutMs ?? DISPATCH_SEND_TIMEOUT_MS);

  const onlyNotificationId = options.onlyNotificationId?.trim();
  const allowSmoke = Boolean(onlyNotificationId && options.allowSmokeNotification);
  if (options.allowSmokeNotification && !onlyNotificationId) return emptyResult("missing_smoke_target");
  const oldest = new Date(Math.max(config.cutoff.getTime(), now.getTime() - MAX_NOTIFICATION_AGE_MS));
  const settings = await client.notificationPushSetting.findMany();
  const excludedBySettings: Prisma.NotificationWhereInput[] = AUTOMATIC_NOTIFICATIONS.flatMap(({ type }) => {
    const setting = settings.find((row) => row.type === type);
    if (!setting?.enabled) return [{ type }];
    return setting.resumedAfter ? [{ type, createdAt: { lte: setting.resumedAfter } }] : [];
  });
  // Session notices are generated before endsAt. Keep the inbox and delivery
  // history, but exclude obsolete push work before applying the scan limit.
  const cancelledSessions = await client.gameSession.findMany({
    where: { status: "CANCELLED", endsAt: { gte: oldest } },
    select: { id: true },
  });
  const obsoleteNotices: Prisma.NotificationWhereInput[] = cancelledSessions.map(({ id }) => ({
    type: { in: [...CANCELLABLE_SESSION_NOTICES] },
    data: { equals: { url: `/sessions/${id}`, gameSessionId: id } },
  }));
  const rows = await client.notification.findMany({
    where: {
      ...(onlyNotificationId ? { id: onlyNotificationId } : {}),
      AND: [
        ...(excludedBySettings.length ? [{ NOT: { OR: excludedBySettings } }] : []),
        ...(obsoleteNotices.length ? [{ OR: [{ data: { equals: Prisma.DbNull } }, { NOT: obsoleteNotices }] }] : []),
      ],
      createdAt: { gte: oldest },
      suppressedAt: null,
      ...(allowSmoke ? {} : { dedupeKey: { not: { startsWith: SMOKE_DEDUPE_PREFIX } } }),
      recipient: { disabledAt: null, memberships: { some: { status: "ACTIVE" } } },
      OR: [
        {
          deliveries: { none: {} },
          recipient: { pushSubscriptions: { some: {} } },
        },
        {
          deliveries: {
            some: {
              status: { in: ["PENDING", "FAILED"] },
              subscriptionId: { not: null },
              attempts: { lt: DISPATCH_MAX_ATTEMPTS },
              OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
            },
          },
        },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: DISPATCH_SCAN_LIMIT,
    select: {
      id: true,
      dedupeKey: true,
      type: true,
      title: true,
      body: true,
      data: true,
      groupId: true,
      recipientUserId: true,
      createdAt: true,
      recipient: {
        select: {
          disabledAt: true,
          memberships: { select: { groupId: true, status: true } },
          pushSubscriptions: { select: { id: true, endpoint: true, p256dh: true, auth: true } },
        },
      },
      deliveries: {
        select: { id: true, subscriptionId: true, status: true, attempts: true, nextAttemptAt: true },
      },
    },
  });

  const work: WorkItem[] = [];
  let skipped = 0;
  for (const row of rows) {
    if (Date.now() - started >= budgetMs) break;
    const activeMember = row.recipient.memberships.some(
      (membership) => membership.groupId === row.groupId && membership.status === "ACTIVE",
    );
    if (!activeMember) {
      await client.notification.updateMany({
        where: { id: row.id, suppressedAt: null }, data: { suppressedAt: options.now ?? new Date() },
      });
      skipped += 1;
      continue;
    }
    if (row.recipient.pushSubscriptions.length === 0) {
      skipped += 1;
      continue;
    }
    const notice = {
      notificationId: row.id,
      groupId: row.groupId,
      recipientUserId: row.recipientUserId,
      type: row.type,
      createdAt: row.createdAt,
      data: row.data,
      isSmoke: allowSmoke && row.dedupeKey.startsWith(`${SMOKE_DEDUPE_PREFIX}${row.recipientUserId}:`),
    };
    if (allowSmoke && !notice.isSmoke) continue;
    if (!(await sessionNoticeIsCurrent(client, notice, options.now ?? new Date()))) {
      await client.notification.updateMany({
        where: { id: row.id, suppressedAt: null },
        data: { suppressedAt: options.now ?? new Date() },
      });
      skipped += 1;
      continue;
    }
    const subscriptions = row.recipient.pushSubscriptions.filter(({ endpoint }) => isAllowedPushEndpoint(endpoint));
    // Record every current device before applying the send limit. A partial
    // batch can then resume the remaining devices on the next tick.
    const newDeliveries = subscriptions
      .filter(({ id }) => !row.deliveries.some(({ subscriptionId }) => subscriptionId === id))
      .map(({ id }) => ({ notificationId: row.id, subscriptionId: id }));
    if (newDeliveries.length) {
      await client.notificationDelivery.createMany({ data: newDeliveries, skipDuplicates: true });
    }
    for (const subscription of subscriptions) {
      const delivery = row.deliveries.find((item) => item.subscriptionId === subscription.id);
      if (delivery) {
        const due =
          (delivery.status === "PENDING" || delivery.status === "FAILED") &&
          delivery.attempts < DISPATCH_MAX_ATTEMPTS &&
          (delivery.nextAttemptAt === null || delivery.nextAttemptAt <= now);
        if (!due) continue;
      }
      work.push({
        ...notice,
        title: row.title,
        body: row.body,
        subscriptionId: subscription.id,
        endpoint: subscription.endpoint,
        p256dh: subscription.p256dh,
        auth: subscription.auth,
        deliveryId: delivery?.id ?? null,
      });
      if (work.length >= batchSize) break;
    }
    if (work.length >= batchSize) break;
  }

  const result: DispatchResult = {
    scanned: rows.length,
    claimed: 0,
    sent: 0,
    expired: 0,
    failed: 0,
    skipped,
  };

  await runPool(work, concurrency, async (item) => {
    if (Date.now() - started >= budgetMs) return;
    const claimNow = options.now ?? new Date();
    if (!(await sessionNoticeIsCurrent(client, item, claimNow))) {
      result.skipped += 1;
      return;
    }
    const claim = await claimDelivery(client, item, claimNow);
    if (!claim) return;
    result.claimed += 1;

    const payload = JSON.stringify(
      buildPushPayload({ title: item.title, body: item.body, url: urlFromData(item.data) }),
    );
    if (isAutomaticNotificationType(item.type)) {
      const setting = await client.notificationPushSetting.findUnique({ where: { type: item.type } });
      if (!setting?.enabled || (setting.resumedAfter && item.createdAt <= setting.resumedAfter)) {
        result.skipped += 1;
        return;
      }
    }
    const sent = await timedSend(
      { endpoint: item.endpoint, p256dh: item.p256dh, auth: item.auth },
      payload,
    );

    if (sent.ok) {
      await markSent(client, claim, item);
      result.sent += 1;
      return;
    }
    if (isExpiredSubscriptionStatus(sent.statusCode)) {
      await markExpired(client, claim, item, sent);
      result.expired += 1;
      return;
    }
    await markFailed(client, claim, sent.message, options.now ?? new Date());
    result.failed += 1;
  });

  return result;
}

async function claimDelivery(client: DispatchClient, item: WorkItem, now: Date): Promise<DeliveryClaim | null> {
  const deliveryId = item.deliveryId ?? (await client.notificationDelivery.findUnique({
    where: { notificationId_subscriptionId: {
      notificationId: item.notificationId, subscriptionId: item.subscriptionId,
    } },
    select: { id: true },
  }))?.id;
  if (!deliveryId) return null;

  const leaseUntil = new Date(now.getTime() + DISPATCH_CLAIM_LEASE_MS);
  const claimed = await client.notificationDelivery.updateMany({
    where: {
      id: deliveryId,
      status: { in: ["PENDING", "FAILED"] },
      attempts: { lt: DISPATCH_MAX_ATTEMPTS },
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      subscription: { is: subscriptionMatches(item) },
      notification: {
        suppressedAt: null,
        recipient: { disabledAt: null, memberships: { some: { groupId: item.groupId, status: "ACTIVE" } } },
      },
    },
    data: { nextAttemptAt: leaseUntil },
  });
  return claimed.count === 1 ? { id: deliveryId, leaseUntil } : null;
}

async function markSent(client: DispatchClient, claim: DeliveryClaim, item: WorkItem): Promise<void> {
  const result = await client.notificationDelivery.updateMany({
    where: { id: claim.id, nextAttemptAt: claim.leaseUntil },
    data: { status: "SENT", sentAt: new Date(), lastError: null, nextAttemptAt: null },
  });
  if (result.count) {
    await client.pushSubscription.updateMany({
      where: { id: item.subscriptionId, ...subscriptionMatches(item) },
      data: { lastSuccessAt: new Date() },
    });
  }
}

async function markExpired(
  client: DispatchClient,
  claim: DeliveryClaim,
  item: WorkItem,
  sent: { statusCode?: number; message: string },
): Promise<void> {
  const result = await client.notificationDelivery.updateMany({
    where: { id: claim.id, nextAttemptAt: claim.leaseUntil },
    data: {
      status: "EXPIRED",
      lastError: clipError(`HTTP ${sent.statusCode ?? ""} ${sent.message}`.trim()),
      nextAttemptAt: null,
    },
  });
  if (result.count) {
    await client.pushSubscription.deleteMany({
      where: { id: item.subscriptionId, ...subscriptionMatches(item) },
    });
  }
}

async function markFailed(client: DispatchClient, claim: DeliveryClaim, message: string, now: Date): Promise<void> {
  const row = await client.notificationDelivery.findUnique({
    where: { id: claim.id },
    select: { attempts: true },
  });
  const attempts = (row?.attempts ?? 0) + 1;
  const terminal = attempts >= DISPATCH_MAX_ATTEMPTS;
  await client.notificationDelivery.updateMany({
    where: { id: claim.id, nextAttemptAt: claim.leaseUntil },
    data: {
      status: "FAILED",
      attempts,
      lastError: clipError(message),
      nextAttemptAt: terminal ? null : new Date(now.getTime() + dispatchBackoffMs(attempts)),
    },
  });
}
