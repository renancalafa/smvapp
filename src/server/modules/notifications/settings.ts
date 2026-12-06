import "server-only";
import { AUTOMATIC_NOTIFICATIONS, isAutomaticNotificationType, type AutomaticNotificationType } from "@/domain/push/automatic-notifications";
import { writeAuditLog } from "@/server/audit";
import type { Viewer } from "@/server/auth/dal";
import { db } from "@/server/db";
import { UserFacingError } from "@/server/errors";

export async function getNotificationPushSettings() {
  const settings = await db.notificationPushSetting.findMany({ select: { type: true, enabled: true } });
  return AUTOMATIC_NOTIFICATIONS.map((notification) => {
    const setting = settings.find(({ type }) => type === notification.type);
    if (!setting) throw new Error("Missing global notification setting");
    return { ...notification, enabled: setting.enabled };
  });
}

export async function updateNotificationPushSetting(
  viewer: Viewer,
  type: AutomaticNotificationType,
  enabled: boolean,
): Promise<void> {
  if (viewer.member.role !== "ADMIN") throw new UserFacingError("Acesso restrito a administradores.");
  if (!isAutomaticNotificationType(type) || typeof enabled !== "boolean") {
    throw new UserFacingError("Configuração inválida.");
  }

  await db.$transaction(async (tx) => {
    const [current] = await tx.$queryRaw<{ enabled: boolean }[]>`
      SELECT "enabled" FROM "NotificationPushSetting"
      WHERE "type" = ${type}::"NotificationType"
      FOR UPDATE
    `;
    if (!current) throw new UserFacingError("Configuração indisponível. Tente novamente.");
    if (current.enabled === enabled) return;

    // Start a new delivery window on re-enable. The database clock also
    // timestamps outbox rows, including those created while this type was off.
    const cutoff = enabled
      ? await tx.$queryRaw<{ milliseconds: bigint }[]>`
          SELECT CEIL(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint AS milliseconds
        `
      : null;
    await tx.notificationPushSetting.update({
      where: { type },
      data: {
        enabled,
        ...(cutoff ? { resumedAfter: new Date(Number(cutoff[0].milliseconds)) } : {}),
      },
    });
    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "NOTIFICATION_PUSH_SETTING_UPDATED",
      entityType: "NotificationPushSetting",
      entityId: type,
      before: { type, enabled: current.enabled },
      after: { type, enabled },
    });
  });
}
