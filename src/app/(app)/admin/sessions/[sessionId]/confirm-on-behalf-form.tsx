"use client";

import { useActionState } from "react";
import { FormError, SelectField, SubmitButton, TextField } from "@/components/form-fields";
import {
  darkAlertSuccess,
  darkAlertWarn,
  darkBody,
  darkCardPad,
  darkMuted,
  darkTitleMd,
} from "@/lib/ui/dark-surfaces";
import { adminConfirmOnBehalfAction } from "@/server/modules/sessions/actions";

type Candidate = {
  value: string;
  label: string;
  modality: "MONTHLY" | "DAILY";
};

function sortByLabel(a: Candidate, b: Candidate) {
  return a.label.localeCompare(b.label, "pt-BR", { sensitivity: "base" });
}

function modalityGroups(candidates: Candidate[]) {
  const monthly = candidates.filter((c) => c.modality === "MONTHLY").sort(sortByLabel);
  const daily = candidates.filter((c) => c.modality === "DAILY").sort(sortByLabel);
  const groups: { label: string; options: { value: string; label: string }[] }[] = [];
  if (monthly.length > 0) {
    groups.push({
      label: "Mensalistas",
      options: monthly.map(({ value, label }) => ({ value, label })),
    });
  }
  if (daily.length > 0) {
    groups.push({
      label: "Diaristas",
      options: daily.map(({ value, label }) => ({ value, label })),
    });
  }
  return groups;
}

/** Confirmação normal em nome do jogador (mesmas regras de alocação do self-CONFIRM). */
export function ConfirmOnBehalfForm({
  sessionId,
  candidates,
  note,
}: {
  sessionId: string;
  candidates: Candidate[];
  note?: string;
}) {
  const [state, formAction, pending] = useActionState(adminConfirmOnBehalfAction, undefined);
  const groups = modalityGroups(candidates);

  return (
    <form action={formAction} className={`flex flex-col gap-3 ${darkCardPad}`}>
      <h2 className={darkTitleMd}>Confirmar pelo jogador</h2>
      <p className={darkBody}>
        Confirmação normal: mesmas regras do jogador no app. Antes do prazo, diaristas só entram se um mensalista
        liberar a vaga com “Não vou” (FIFO); vagas vazias sem essa liberação não admitem diarista. Depois do prazo,
        a espera sobe em FIFO conforme a capacidade. Para furar a regra, use “Incluir excepcionalmente”.
      </p>
      {note && <p className={darkAlertWarn}>{note}</p>}
      <input type="hidden" name="sessionId" value={sessionId} />
      <SelectField
        label="Jogador"
        name="memberId"
        required
        defaultValue=""
        options={[
          {
            value: "",
            label: candidates.length ? "Escolha…" : "Ninguém pendente",
          },
        ]}
        groups={groups}
      />
      <TextField
        label="Motivo (opcional)"
        name="reason"
        maxLength={300}
        placeholder="Ex.: Confirmado a pedido do jogador"
        hint="Opcional — a confirmação e o admin responsável ficam no histórico mesmo sem motivo."
      />
      <FormError message={state?.status === "error" ? state.error : undefined} />
      {state?.status === "done" && <p className={darkAlertSuccess}>{state.message}</p>}
      {candidates.length === 0 ? (
        <p className={darkMuted}>Não há jogadores ativos pendentes de confirmação.</p>
      ) : (
        <SubmitButton pending={pending} label="Confirmar pelo jogador" pendingLabel="Confirmando…" />
      )}
    </form>
  );
}
