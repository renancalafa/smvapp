"use client";

import { useActionState, useState } from "react";
import { FormError, SubmitButton, TextField } from "@/components/form-fields";
import {
  darkAlertSuccess,
  darkAlertWarn,
  darkBody,
  darkCardPad,
  darkMuted,
  darkTitleMd,
} from "@/lib/ui/dark-surfaces";
import { adminConfirmOnBehalfAction, type SessionActionState } from "@/server/modules/sessions/actions";

type Candidate = {
  value: string;
  label: string;
  modality: "MONTHLY" | "DAILY";
};

function sortByLabel(a: Candidate, b: Candidate) {
  return a.label.localeCompare(b.label, "pt-BR", { sensitivity: "base" });
}

function searchKey(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR").trim();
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
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const selectedIds = selected.filter((id) => candidates.some((candidate) => candidate.value === id));
  const visible = candidates.filter((candidate) => searchKey(candidate.label).includes(searchKey(search))).sort(sortByLabel);
  const [state, formAction, pending] = useActionState(async (previous: SessionActionState, data: FormData) => {
    const result = await adminConfirmOnBehalfAction(previous, data);
    if (result?.status === "done") {
      setSelected([]);
      setSearch("");
    }
    return result;
  }, undefined);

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
      {selectedIds.map((id) => <input key={id} type="hidden" name="memberId" value={id} />)}
      {candidates.length > 0 && (
        <fieldset className="flex flex-col gap-2" disabled={pending}>
          <legend className={darkTitleMd}>Jogadores</legend>
          <TextField
            label="Buscar jogador"
            name="playerSearch"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <p className={darkMuted} aria-live="polite">{selectedIds.length} selecionado(s)</p>
          <div className="max-h-52 overflow-y-auto">
            {visible.map((candidate) => (
              <label key={candidate.value} className="flex min-h-10 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={selectedIds.includes(candidate.value)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setSelected((ids) => checked ? [...ids, candidate.value] : ids.filter((id) => id !== candidate.value));
                  }}
                />
                {candidate.label} · {candidate.modality === "MONTHLY" ? "Mensalista" : "Diarista"}
              </label>
            ))}
            {visible.length === 0 && <p className={darkMuted}>Nenhum jogador encontrado.</p>}
          </div>
        </fieldset>
      )}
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
        <SubmitButton pending={pending} disabled={selectedIds.length === 0} label="Confirmar pelo jogador" pendingLabel="Confirmando…" />
      )}
    </form>
  );
}
