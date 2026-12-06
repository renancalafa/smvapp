"use client";

import { useActionState } from "react";
import { useConfirmSubmit } from "@/components/confirm-dialog";
import { FormError, SubmitButton, TextField } from "@/components/form-fields";
import { ActionToast } from "@/components/toast/action-toast";
import type { MemberStatus, PlayerModality } from "@/generated/prisma/enums";
import {
  darkCardPad,
  darkMuted,
  darkTitleMd,
} from "@/lib/ui/dark-surfaces";
import { changeMemberToDailyAction, promoteMemberToMonthlyAction } from "@/server/modules/members/actions";
import { MODALITY_LABEL } from "../../../labels";

const PROMOTE_DESCRIPTION =
  "A modalidade passa a Mensalista imediatamente. Inscrições já feitas, papel, estatísticas e histórico não mudam. " +
  "Se o ciclo do mês já estiver fechado, a mensalidade do mês corrente não é gerada; a cobrança começa no próximo ciclo.";

export function PromoteModality({
  memberId,
  username,
  modality,
  status,
}: {
  memberId: string;
  username: string;
  modality: PlayerModality;
  status: MemberStatus;
}) {
  const toDaily = modality === "MONTHLY";
  const [state, formAction, pending] = useActionState(toDaily ? changeMemberToDailyAction : promoteMemberToMonthlyAction, undefined);
  const confirmSubmit = useConfirmSubmit();
  const eligible = status === "ACTIVE";

  return (
    <div className={`flex flex-col gap-2 ${darkCardPad}`}>
      <ActionToast
        state={state}
        successTitle="Modalidade atualizada"
        errorTitle="Falha ao alterar modalidade"
      />
      <h2 className={darkTitleMd}>Modalidade</h2>
      <p className={darkMuted}>
        Modalidade atual:{" "}
        <span className="font-medium text-white">{MODALITY_LABEL[modality]}</span> ({username}).
        {status !== "ACTIVE" ? " A modalidade pode ser alterada para jogadores ativos." : null}
      </p>
      {eligible ? (
        <form
          action={formAction}
          className="flex flex-col items-start gap-2"
          onSubmit={confirmSubmit({
            title: toDaily ? "Alterar para diarista?" : "Promover a mensalista?",
            description: toDaily
              ? "A nova modalidade vale para futuras inscrições e cobranças. Inscrições e cobranças existentes permanecem como estão."
              : PROMOTE_DESCRIPTION,
            confirmLabel: toDaily ? "Alterar para diarista" : "Promover",
          })}
        >
          <input type="hidden" name="memberId" value={memberId} />
          {toDaily ? <TextField name="reason" label="Motivo da alteração" required maxLength={500} /> : null}
          <SubmitButton
            pending={pending}
            label={toDaily ? "Alterar para diarista" : "Promover a mensalista"}
            pendingLabel="Salvando…"
            variant="primary"
          />
        </form>
      ) : null}
      <FormError message={state?.status === "error" ? state.error : undefined} />
    </div>
  );
}
