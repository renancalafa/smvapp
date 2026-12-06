"use client";

import { useActionState, useId } from "react";
import type { AutomaticNotificationType } from "@/domain/push/automatic-notifications";
import { darkBody } from "@/lib/ui/dark-surfaces";
import { saveNotificationToggle } from "./actions";

export function NotificationToggle({ type, title, description, enabled }: {
  type: AutomaticNotificationType;
  title: string;
  description: string;
  enabled: boolean;
}) {
  const [state, action, pending] = useActionState(saveNotificationToggle, { status: "idle", enabled });
  const id = useId();
  const checked = state?.enabled ?? enabled;
  return (
    <form action={action} className="flex items-start justify-between gap-3 px-4 py-3 sm:gap-5">
      <input type="hidden" name="type" value={type} />
      <div className="min-w-0 self-center">
        <h2 id={`${id}-title`} className="font-medium text-smv-cream">{title}</h2>
        <p id={`${id}-description`} className={`mt-1 ${darkBody}`}>{description}</p>
        {state?.status === "error" && <p role="alert" className="mt-1 text-sm text-red-200">{state.message}</p>}
      </div>
      <div className="shrink-0 text-center">
        <button
          type="submit"
          role="switch"
          name="enabled"
          value={String(!checked)}
          aria-checked={checked}
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-description`}
          disabled={pending}
          className="grid min-h-11 min-w-14 place-items-center rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold disabled:opacity-60"
        >
          <span aria-hidden="true" className={`flex h-7 w-12 items-center rounded-full border p-1 ${
            checked ? "justify-end border-smv-gold bg-smv-gold/25" : "border-white/25 bg-black/25"
          }`}>
            <span className={`size-4 rounded-full ${checked ? "bg-smv-gold-bright" : "bg-white/65"}`} />
          </span>
        </button>
        <span role="status" className="block text-xs text-white/70">
          {pending ? "Salvando…" : <>{checked ? "Ativada" : "Desativada"}{state?.status === "done" && <span className="block">Alteração salva.</span>}</>}
        </span>
      </div>
    </form>
  );
}
