"use client";

import { useActionState, useMemo, useState } from "react";
import { useConfirmSubmit } from "@/components/confirm-dialog";
import { ActionToast } from "@/components/toast/action-toast";
import {
  darkAlertError,
  darkBtnDanger,
  darkBtnPrimary,
  darkBtnSecondary,
  darkControl,
  darkEmptyCompact,
  darkList,
  darkMuted,
  darkMutedXs,
} from "@/lib/ui/dark-surfaces";
import { shellSectionLabel } from "@/lib/ui/shell-text";
import {
  assignSessionScoutAction,
  revokeSessionScoutAction,
  type ScoutActionState,
} from "@/server/modules/scouts/actions";
import type { SessionScoutRow } from "@/server/modules/scouts/queries";

function Feedback({ state }: { state: ScoutActionState }) {
  return (
    <>
      <ActionToast state={state} successTitle="Scout atualizado" errorTitle="Falha no scout" />
      {state?.status === "error" ? <p className={darkAlertError}>{state.error}</p> : null}
    </>
  );
}

function scoutLabel(row: SessionScoutRow): string {
  return row.nickname ? `${row.name} (${row.nickname})` : row.name;
}

export function SessionScoutsPanel({
  sessionId,
  canManage,
  active,
  history,
  candidates,
}: {
  sessionId: string;
  canManage: boolean;
  active: SessionScoutRow[];
  history: SessionScoutRow[];
  candidates: { userId: string; label: string }[];
}) {
  const [assignState, assignAction, assigning] = useActionState(assignSessionScoutAction, undefined);
  const [revokeState, revokeAction, revoking] = useActionState(revokeSessionScoutAction, undefined);
  const confirmSubmit = useConfirmSubmit();
  const [assignOpen, setAssignOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return candidates;
    return candidates.filter((candidate) => candidate.label.toLowerCase().includes(needle));
  }, [candidates, query]);

  function toggle(userId: string) {
    setSelected((current) =>
      current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId],
    );
  }

  function closeAssignForm() {
    setAssignOpen(false);
    setQuery("");
    setSelected([]);
  }

  const [prevAssignState, setPrevAssignState] = useState(assignState);
  if (assignState !== prevAssignState) {
    setPrevAssignState(assignState);
    if (assignState?.status === "done") {
      setAssignOpen(false);
      setQuery("");
      setSelected([]);
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className={shellSectionLabel}>Scouts da sessão</h2>
      <p className={darkMuted}>
        Scouts operam partidas no Ao Vivo desta sessão (cronômetro, gols, substituições). Não alteram lista,
        sorteio nem configuração.
      </p>

      {active.length === 0 ? (
        <p className={darkEmptyCompact}>Nenhum scout ativo.</p>
      ) : (
        <ul className={darkList}>
          {active.map((row) => (
            <li key={row.id} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="truncate font-medium text-white">{scoutLabel(row)}</p>
                <p className={darkMutedXs}>
                  @{row.username} · desde {new Date(row.assignedAt).toLocaleString("pt-BR")} · por{" "}
                  {row.assignedByName}
                </p>
              </div>
              {canManage ? (
                <form
                  action={revokeAction}
                  onSubmit={confirmSubmit({
                    title: "Revogar scout?",
                    description: `${scoutLabel(row)} deixa de operar partidas nesta sessão.`,
                    confirmLabel: "Revogar",
                    tone: "danger",
                  })}
                  className="shrink-0"
                >
                  <input type="hidden" name="sessionId" value={sessionId} />
                  <input type="hidden" name="sessionScoutId" value={row.id} />
                  <button type="submit" disabled={revoking} className={`min-h-10 px-3 ${darkBtnDanger}`}>
                    {revoking ? "Revogando…" : "Revogar"}
                  </button>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <Feedback state={revokeState} />

      {canManage ? (
        !assignOpen ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className={darkMutedXs}>
              {candidates.length === 0
                ? "Nenhum participante elegível para scout."
                : `${candidates.length} participante(s) elegível(is).`}
            </p>
            <button
              type="button"
              disabled={candidates.length === 0}
              onClick={() => setAssignOpen(true)}
              className={`min-h-11 w-full sm:w-auto sm:min-w-[10rem] ${darkBtnPrimary}`}
            >
              Atribuir scouts
            </button>
          </div>
        ) : (
          <form
            action={assignAction}
            className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-black/20 p-3"
            onSubmit={() => {
              /* seleção via checkboxes name=userId */
            }}
          >
            <input type="hidden" name="sessionId" value={sessionId} />
            <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
              <p className="text-sm font-medium text-white/75">Selecionar scouts</p>
              <p className={darkMutedXs}>
                {selected.length === 0
                  ? "Nenhum selecionado"
                  : `${selected.length} selecionado${selected.length === 1 ? "" : "s"}`}
              </p>
            </div>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar por nome…"
              className={darkControl}
              aria-label="Buscar candidatos a scout"
            />
            <ul className="grid max-h-64 gap-2 overflow-y-auto sm:grid-cols-2">
              {filtered.length === 0 ? (
                <li className={`px-1 py-2 sm:col-span-2 ${darkMuted}`}>Nenhum resultado.</li>
              ) : (
                filtered.map((candidate) => {
                  const checked = selected.includes(candidate.userId);
                  return (
                    <label
                      key={candidate.userId}
                      className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-white/10 bg-black/25 px-3 py-2.5 text-sm text-smv-cream transition hover:border-smv-gold/40"
                    >
                      <input
                        type="checkbox"
                        name="userId"
                        value={candidate.userId}
                        checked={checked}
                        onChange={() => toggle(candidate.userId)}
                        className="size-4 accent-smv-gold"
                      />
                      <span className="min-w-0 flex-1 truncate">{candidate.label}</span>
                    </label>
                  );
                })
              )}
            </ul>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={assigning}
                onClick={closeAssignForm}
                className={darkBtnSecondary}
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={assigning || selected.length === 0}
                className={darkBtnPrimary}
              >
                {assigning
                  ? "Atribuindo…"
                  : selected.length <= 1
                    ? "Atribuir scout"
                    : `Atribuir ${selected.length} scouts`}
              </button>
            </div>
            <Feedback state={assignState} />
          </form>
        )
      ) : (
        <p className={darkEmptyCompact}>Sessão encerrada ou cancelada: não dá para atribuir novos scouts.</p>
      )}

      {history.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 className={darkMutedXs}>Histórico de revogações</h3>
          <ul className="flex flex-col gap-1">
            {history.map((row) => (
              <li key={row.id} className={`rounded-lg px-3 py-2 ${darkMuted}`}>
                {scoutLabel(row)} · revogado{" "}
                {row.revokedAt ? new Date(row.revokedAt).toLocaleString("pt-BR") : "—"}
                {row.revokedByName ? ` por ${row.revokedByName}` : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
