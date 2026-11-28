"use client";

import { useActionState } from "react";
import { FormError, SubmitButton, TextField } from "@/components/form-fields";
import {
  darkAlertSuccess,
  darkAlertWarn,
  darkBody,
  darkTitleMd,
} from "@/lib/ui/dark-surfaces";
import { cancelGameSessionAction } from "@/server/modules/sessions/actions";
import type { getSessionCancellationImpact } from "@/server/modules/sessions/extraordinary";
import { CANCEL_REASON_MAX_LENGTH } from "@/server/modules/sessions/extraordinary-input";

export function CancelSessionForm({ sessionId, impact }: {
  sessionId: string;
  impact: Awaited<ReturnType<typeof getSessionCancellationImpact>>;
}) {
  const [state, formAction, pending] = useActionState(cancelGameSessionAction, undefined);
  const financialDependencies = impact.charges > 0 || impact.cashTransactions > 0;

  return (
    <form action={formAction} className={`flex flex-col gap-3 p-4 ${darkAlertWarn}`}>
      <input type="hidden" name="sessionId" value={sessionId} />
      <div>
        <h2 className={darkTitleMd}>Cancelar sessão</h2>
        <p className={darkBody}>
          Disponível antes do início das partidas. Os registros da sessão ficam no histórico.
        </p>
      </div>
      <ul className={darkBody}>
        <li>{impact.registrations} inscrições ({impact.waitlist} na espera)</li>
        <li>{impact.draws} sorteios · {impact.matches} partidas</li>
        <li>{impact.charges} cobranças · {impact.cashTransactions} movimentações de caixa</li>
      </ul>
      {financialDependencies && <FormError message="Revise as dependências financeiras antes de cancelar." />}
      <fieldset disabled={financialDependencies || pending} className="flex flex-col gap-3">
        <TextField
          label="Motivo"
          name="reason"
          required
          maxLength={CANCEL_REASON_MAX_LENGTH}
          hint={`Obrigatório · até ${CANCEL_REASON_MAX_LENGTH} caracteres.`}
        />
        <label className={darkBody}>
          <input type="checkbox" name="confirmCancellation" value="yes" required className="mr-2" />
          Confirmo o cancelamento desta sessão.
        </label>
      </fieldset>
      <FormError message={state?.status === "error" ? state.error : undefined} />
      {state?.status === "done" && <p className={darkAlertSuccess}>{state.message}</p>}
      <SubmitButton
        pending={pending}
        disabled={financialDependencies}
        label="Cancelar sessão"
        pendingLabel="Cancelando…"
        variant="danger"
      />
    </form>
  );
}
