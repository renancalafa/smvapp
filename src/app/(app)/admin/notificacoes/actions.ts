"use server";

import { isAutomaticNotificationType } from "@/domain/push/automatic-notifications";
import { requireAdminAction } from "@/server/auth/dal";
import { UserFacingError } from "@/server/errors";
import { updateNotificationPushSetting } from "@/server/modules/notifications/settings";

export type NotificationToggleState =
  | { status: "idle"; enabled: boolean }
  | { status: "done"; enabled: boolean }
  | { status: "error"; message: string; enabled: boolean }
  | null;

export async function saveNotificationToggle(
  previous: NotificationToggleState,
  form: FormData,
): Promise<NotificationToggleState> {
  const type = form.get("type");
  const value = form.get("enabled");
  const previousEnabled = previous?.enabled ?? false;
  if (!isAutomaticNotificationType(type) || (value !== "true" && value !== "false")) {
    return { status: "error", message: "Configuração inválida.", enabled: previousEnabled };
  }
  try {
    const viewer = await requireAdminAction();
    const enabled = value === "true";
    await updateNotificationPushSetting(viewer, type, enabled);
    return { status: "done", enabled };
  } catch (error) {
    if (!(error instanceof UserFacingError)) console.error("saveNotificationToggle", error);
    return {
      status: "error",
      message: error instanceof UserFacingError ? error.message : "Não foi possível salvar. Tente novamente.",
      enabled: previousEnabled,
    };
  }
}
