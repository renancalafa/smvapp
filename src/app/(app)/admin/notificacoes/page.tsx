import type { Metadata } from "next";
import { darkAlertError, darkBody, darkList, darkTitle } from "@/lib/ui/dark-surfaces";
import { requireAdmin } from "@/server/auth/dal";
import { getNotificationPushSettings } from "@/server/modules/notifications/settings";
import { NotificationToggle } from "./notification-toggle";

export const metadata: Metadata = { title: "Notificações" };

export default async function AdminNotificationsPage() {
  await requireAdmin();
  const settings = await getNotificationPushSettings().catch((error: unknown) => {
    console.error("getNotificationPushSettings", error);
    return null;
  });
  return (
    <section className="flex flex-col gap-4">
      <header>
        <h1 className={darkTitle}>Notificações</h1>
        <p className={`mt-1 ${darkBody}`}>Escolha quais notificações automáticas podem ser enviadas em todos os grupos.</p>
      </header>
      {settings ? (
        <div className={darkList}>
          {settings.map((setting) => <NotificationToggle key={setting.type} {...setting} />)}
        </div>
      ) : (
        <p role="alert" className={`rounded-xl p-3 ${darkAlertError}`}>Não foi possível carregar as configurações. Atualize a página para tentar novamente.</p>
      )}
    </section>
  );
}
