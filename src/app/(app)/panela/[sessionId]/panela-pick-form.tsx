"use client";

import { useActionState, useMemo, useState } from "react";
import { formatOverallTarget } from "@/domain/birthday/target";
import {
  confirmBirthdayDraftAction,
  setBirthdayPicksAction,
  type BirthdayActionState,
} from "@/server/modules/birthday/actions";

type Eligible = { memberId: string; name: string; overall: number };

export function PanelaPickForm(props: {
  sessionId: string;
  version: number;
  requiredPicks: number;
  eligible: Eligible[];
  selectedIds: string[];
  strength: { teamSum: number; target: number; overTarget: boolean; delta: number } | null;
  confirmOnly?: boolean;
}) {
  const [selected, setSelected] = useState<string[]>(props.selectedIds);
  const [saveState, saveAction, savePending] = useActionState(
    setBirthdayPicksAction,
    undefined as BirthdayActionState,
  );
  const [confirmState, confirmAction, confirmPending] = useActionState(
    confirmBirthdayDraftAction,
    undefined as BirthdayActionState,
  );

  const selectedOverall = useMemo(() => {
    const map = new Map(props.eligible.map((e) => [e.memberId, e.overall]));
    // Celebrants not in eligible list — strength from server is authoritative when complete.
    return selected.reduce((sum, id) => sum + (map.get(id) ?? 0), 0);
  }, [selected, props.eligible]);

  function toggle(id: string) {
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= props.requiredPicks) return prev;
      return [...prev, id];
    });
  }

  if (props.confirmOnly) {
    return (
      <form action={confirmAction} className="mt-3 flex flex-col gap-2">
        <input type="hidden" name="sessionId" value={props.sessionId} />
        <input type="hidden" name="expectedVersion" value={String(props.version)} />
        <button
          type="submit"
          disabled={confirmPending}
          className="rounded-lg bg-emerald-500 px-3 py-2 font-medium text-zinc-950"
        >
          {confirmPending ? "Confirmando…" : "Confirmar esta panela"}
        </button>
        {confirmState?.status === "error" && (
          <p className="text-sm text-rose-300">{confirmState.error}</p>
        )}
        {confirmState?.status === "done" && (
          <p className="text-sm text-emerald-300">{confirmState.message}</p>
        )}
      </form>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-zinc-300">
        Escolha {props.requiredPicks} companheiro(s) entre os participantes (mensalistas ou
        diaristas). Selecionados: {selected.length}/{props.requiredPicks}
      </p>
      {props.strength && (
        <p className="text-sm text-zinc-300">
          Alvo da sessão: <strong>{formatOverallTarget(props.strength.target)}</strong>
          {props.strength.overTarget && (
            <span className="text-amber-300"> — panela atual acima do alvo</span>
          )}
        </p>
      )}
      <form action={saveAction} className="flex flex-col gap-3">
        <input type="hidden" name="sessionId" value={props.sessionId} />
        <input type="hidden" name="expectedVersion" value={String(props.version)} />
        {selected.map((id) => (
          <input key={id} type="hidden" name="pickMemberId" value={id} />
        ))}
        <ul className="flex flex-col gap-2">
          {props.eligible.map((p) => {
            const on = selected.includes(p.memberId);
            return (
              <li key={p.memberId}>
                <button
                  type="button"
                  onClick={() => toggle(p.memberId)}
                  className={`flex w-full items-center justify-between rounded-xl border px-3 py-3 text-left text-sm ${
                    on
                      ? "border-amber-400 bg-amber-500/15 text-white"
                      : "border-white/10 bg-zinc-900/40 text-zinc-200"
                  }`}
                >
                  <span>{p.name}</span>
                  <span className="text-amber-300">{"★".repeat(p.overall)}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <p className="text-xs text-zinc-500">
          Overall dos escolhidos (sem aniversariantes): {selectedOverall}
        </p>
        <button
          type="submit"
          disabled={savePending || selected.length !== props.requiredPicks}
          className="rounded-lg bg-amber-500 px-3 py-2 font-medium text-zinc-950 disabled:opacity-50"
        >
          {savePending ? "Salvando…" : "Salvar seleção"}
        </button>
        {saveState?.status === "error" && (
          <p className="text-sm text-rose-300">{saveState.error}</p>
        )}
        {saveState?.status === "done" && (
          <p className="text-sm text-emerald-300">{saveState.message}</p>
        )}
      </form>

      {selected.length === props.requiredPicks && (
        <form action={confirmAction} className="flex flex-col gap-2">
          <input type="hidden" name="sessionId" value={props.sessionId} />
          <input type="hidden" name="expectedVersion" value={String(props.version)} />
          <button
            type="submit"
            disabled={confirmPending}
            className="rounded-lg bg-emerald-500 px-3 py-2 font-medium text-zinc-950"
          >
            {confirmPending ? "Confirmando…" : "Confirmar panela"}
          </button>
          {confirmState?.status === "error" && (
            <p className="text-sm text-rose-300">{confirmState.error}</p>
          )}
          {confirmState?.status === "done" && (
            <p className="text-sm text-emerald-300">{confirmState.message}</p>
          )}
        </form>
      )}
    </div>
  );
}
