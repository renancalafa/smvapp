"use client";

import { useActionState } from "react";
import { FormError, SubmitButton, TextField } from "@/components/form-fields";
import {
  darkAlertSuccess,
  darkCardPad,
  darkControl,
  darkHint,
  darkLabel,
  darkMuted,
  darkSectionLabel,
} from "@/lib/ui/dark-surfaces";
import { updateOwnProfileAction } from "@/server/modules/members/actions";
import {
  EMAIL_MAX_LENGTH,
  NAME_MAX_LENGTH,
  NICKNAME_MAX_LENGTH,
} from "@/server/modules/members/validation";

export function ProfileForm({
  username,
  name,
  nickname,
  email,
}: {
  username: string;
  name: string;
  nickname: string | null;
  email: string | null;
}) {
  const [state, formAction, pending] = useActionState(updateOwnProfileAction, undefined);
  const values = state?.status === "error" ? state.values : undefined;

  return (
    <form action={formAction} className={`flex flex-col gap-5 ${darkCardPad} sm:p-5`}>
      <div className="border-b border-white/10 pb-4">
        <h2 className={darkSectionLabel}>Dados pessoais</h2>
        <p className={`mt-2 ${darkMuted}`}>
          Nome e apelido aparecem nas listas, times e rankings. O email é só contato — o login continua pelo
          usuário.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className={`${darkLabel} sm:col-span-2`}>
          Usuário
          <input
            value={username}
            readOnly
            className={`${darkControl} cursor-default opacity-80`}
            autoComplete="username"
          />
          <span className={darkHint}>Usado no login. Não pode ser alterado aqui.</span>
        </label>

        <TextField
          label="Nome completo"
          name="name"
          maxLength={NAME_MAX_LENGTH}
          defaultValue={values?.name ?? name}
          required
          autoComplete="name"
        />
        <TextField
          label="Apelido (opcional)"
          name="nickname"
          maxLength={NICKNAME_MAX_LENGTH}
          defaultValue={values?.nickname ?? nickname ?? ""}
          autoComplete="nickname"
        />
        <div className="sm:col-span-2">
          <TextField
            label="Email (opcional)"
            name="email"
            type="email"
            maxLength={EMAIL_MAX_LENGTH}
            defaultValue={values?.email ?? email ?? ""}
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            hint="Opcional. Guardado em minúsculas."
          />
        </div>
      </div>

      <div className="flex flex-col gap-3 border-t border-white/10 pt-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          {state?.status === "done" && <p className={darkAlertSuccess}>{state.message}</p>}
          <FormError message={state?.status === "error" ? state.error : undefined} />
        </div>
        <div className="sm:w-48">
          <SubmitButton pending={pending} label="Salvar dados" pendingLabel="Salvando…" />
        </div>
      </div>
    </form>
  );
}
