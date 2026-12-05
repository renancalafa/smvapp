"use client";

import { useActionState, useId, useState } from "react";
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

const playerGroups = [
  { modality: "MONTHLY", label: "Mensalistas" },
  { modality: "DAILY", label: "Diaristas" },
] as const;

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
  const groupId = useId();
  const candidatesById = new Map(candidates.map((candidate) => [candidate.value, candidate]));
  const selectedPlayers = selected.flatMap((id) => {
    const candidate = candidatesById.get(id);
    return candidate ? [candidate] : [];
  });
  const query = searchKey(search);
  const visible = candidates.filter((candidate) => searchKey(candidate.label).includes(query)).sort(sortByLabel);
  const removePlayer = (id: string) => setSelected((ids) => ids.filter((value) => value !== id));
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
      {selectedPlayers.map(({ value }) => <input key={value} type="hidden" name="memberId" value={value} />)}
      {candidates.length > 0 && (
        <fieldset className="flex min-w-0 flex-col gap-2" disabled={pending}>
          <legend className={darkTitleMd}>Jogadores</legend>
          <TextField
            label="Buscar jogador"
            name="playerSearch"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <p className={darkMuted} role="status">{selectedPlayers.length} selecionado(s)</p>
          {selectedPlayers.length > 0 && (
            <ul aria-label="Jogadores selecionados" className="flex flex-wrap gap-1.5">
              {selectedPlayers.map(({ value, label }) => (
                <li key={value} className="min-w-0 max-w-full">
                  <button
                    type="button"
                    aria-label={`Remover ${label} da seleção`}
                    onClick={() => removePlayer(value)}
                    className="flex min-h-8 max-w-full items-center gap-2 rounded-md bg-smv-gold/15 px-2 text-left text-sm text-smv-gold-bright focus-visible:outline-2 focus-visible:outline-smv-gold"
                  >
                    <span className="min-w-0 break-words">{label}</span>
                    <span aria-hidden="true">×</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {visible.length === 0 ? (
            <p className={darkMuted}>Nenhum jogador encontrado.</p>
          ) : (
            <div className="flex max-h-64 min-w-0 flex-col gap-2 overflow-y-auto rounded-lg border border-white/10 p-1">
              {playerGroups.map(({ modality, label }) => {
                const players = visible.filter((candidate) => candidate.modality === modality);
                if (players.length === 0) return null;
                const headingId = `${groupId}-${modality}`;
                return (
                  <section key={modality} aria-labelledby={headingId} className="min-w-0 shrink-0">
                    <h3 id={headingId} className="px-3 py-1 text-xs font-semibold text-smv-cream">
                      {label} ({players.length})
                    </h3>
                    {players.map((candidate) => (
                      <label key={candidate.value} className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-3 py-1.5 text-sm hover:bg-white/5 has-checked:bg-smv-gold/10 has-focus-visible:outline-2 has-focus-visible:outline-smv-gold">
                        <input
                          type="checkbox"
                          className="size-4 shrink-0 accent-smv-gold"
                          checked={selected.includes(candidate.value)}
                          onChange={(event) => {
                            if (event.target.checked) setSelected((ids) => [...ids, candidate.value]);
                            else removePlayer(candidate.value);
                          }}
                        />
                        <span className="min-w-0 break-words">{candidate.label}</span>
                      </label>
                    ))}
                  </section>
                );
              })}
            </div>
          )}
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
        <SubmitButton pending={pending} disabled={selectedPlayers.length === 0} label="Confirmar pelo jogador" pendingLabel="Confirmando…" />
      )}
    </form>
  );
}
