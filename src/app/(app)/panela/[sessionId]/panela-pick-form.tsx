"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { formatOverallTarget } from "@/domain/birthday/target";
import {
  confirmBirthdayDraftAction,
  setBirthdayPicksAction,
  type BirthdayActionState,
} from "@/server/modules/birthday/actions";

type Eligible = { memberId: string; name: string; overall: number };
type SaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

const AUTOSAVE_MS = 280;

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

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
  const [draftVersion, setDraftVersion] = useState(props.version);
  const [persistedIds, setPersistedIds] = useState<string[]>(props.selectedIds);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);

  const [confirmState, confirmAction, confirmPending] = useActionState(
    confirmBirthdayDraftAction,
    undefined as BirthdayActionState,
  );

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectedRef = useRef(selected);
  const versionRef = useRef(draftVersion);
  const persistedRef = useRef(persistedIds);
  const inflightRef = useRef(false);
  const queuedIdsRef = useRef<string[] | null>(null);

  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);
  useEffect(() => {
    versionRef.current = draftVersion;
  }, [draftVersion]);
  useEffect(() => {
    persistedRef.current = persistedIds;
  }, [persistedIds]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const selectedOverall = useMemo(() => {
    const map = new Map(props.eligible.map((e) => [e.memberId, e.overall]));
    return selected.reduce((sum, id) => sum + (map.get(id) ?? 0), 0);
  }, [selected, props.eligible]);

  const synced = sameIdSet(selected, persistedIds);
  const canConfirm =
    selected.length === props.requiredPicks &&
    synced &&
    saveStatus !== "pending" &&
    saveStatus !== "saving" &&
    saveStatus !== "error" &&
    !confirmPending;

  async function flushPersist(initialIds: string[]) {
    if (inflightRef.current) {
      queuedIdsRef.current = initialIds;
      setSaveStatus("pending");
      return;
    }

    inflightRef.current = true;
    setSaveStatus("saving");
    setSaveError(null);
    let ids = initialIds;

    try {
      while (true) {
        if (sameIdSet(ids, persistedRef.current)) {
          setSaveStatus("saved");
          break;
        }

        const result = await setBirthdayPicksAction(
          props.sessionId,
          ids,
          versionRef.current,
        );

        if (result.status === "error") {
          setSaveStatus("error");
          setSaveError(result.error);
          break;
        }

        setDraftVersion(result.version);
        versionRef.current = result.version;
        setPersistedIds(ids);
        persistedRef.current = ids;

        if (queuedIdsRef.current) {
          ids = queuedIdsRef.current;
          queuedIdsRef.current = null;
          setSaveStatus("saving");
          continue;
        }

        if (!sameIdSet(ids, selectedRef.current)) {
          ids = selectedRef.current;
          setSaveStatus("saving");
          continue;
        }

        setSaveStatus("saved");
        break;
      }
    } finally {
      inflightRef.current = false;
    }
  }

  function schedulePersist(nextIds: string[]) {
    if (timerRef.current) clearTimeout(timerRef.current);
    setSaveStatus("pending");
    setSaveError(null);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void flushPersist(nextIds);
    }, AUTOSAVE_MS);
  }

  function toggle(id: string) {
    setSelected((prev) => {
      let next: string[];
      if (prev.includes(id)) next = prev.filter((x) => x !== id);
      else if (prev.length >= props.requiredPicks) return prev;
      else next = [...prev, id];
      selectedRef.current = next;
      schedulePersist(next);
      return next;
    });
  }

  function retrySave() {
    if (timerRef.current) clearTimeout(timerRef.current);
    queuedIdsRef.current = null;
    void flushPersist(selectedRef.current);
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

  const saveFeedback =
    saveStatus === "pending" || saveStatus === "saving" ? (
      <p className="text-xs text-zinc-500" aria-live="polite">
        Salvando…
      </p>
    ) : saveStatus === "saved" && synced ? (
      <p className="text-xs text-emerald-300/80" aria-live="polite">
        Salvo
      </p>
    ) : saveStatus === "error" ? (
      <div className="flex flex-wrap items-center gap-2" aria-live="assertive">
        <p className="text-xs text-rose-300">{saveError ?? "Falha ao salvar."}</p>
        <button
          type="button"
          onClick={retrySave}
          className="text-xs font-medium text-amber-300 underline"
        >
          Tentar de novo
        </button>
      </div>
    ) : null;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-zinc-300">
        Escolha {props.requiredPicks} companheiro(s) entre os participantes (mensalistas ou
        diaristas). Selecionados: {selected.length}/{props.requiredPicks}. A seleção é salva
        automaticamente.
      </p>
      {props.strength && (
        <p className="text-sm text-zinc-300">
          Alvo da sessão: <strong>{formatOverallTarget(props.strength.target)}</strong>
          {props.strength.overTarget && (
            <span className="text-amber-300"> — panela atual acima do alvo</span>
          )}
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {props.eligible.map((p) => {
          const on = selected.includes(p.memberId);
          const full = !on && selected.length >= props.requiredPicks;
          return (
            <li key={p.memberId}>
              <button
                type="button"
                onClick={() => toggle(p.memberId)}
                disabled={full}
                aria-pressed={on}
                className={`flex w-full items-center justify-between rounded-xl border px-3 py-3 text-left text-sm disabled:cursor-not-allowed disabled:opacity-40 ${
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
      {saveFeedback}
      <form action={confirmAction} className="flex flex-col gap-2">
        <input type="hidden" name="sessionId" value={props.sessionId} />
        <input type="hidden" name="expectedVersion" value={String(draftVersion)} />
        <button
          type="submit"
          disabled={!canConfirm}
          className="rounded-lg bg-emerald-500 px-3 py-2 font-medium text-zinc-950 disabled:opacity-50"
        >
          {confirmPending ? "Confirmando…" : "Confirmar panela"}
        </button>
        {!canConfirm && selected.length === props.requiredPicks && saveStatus === "error" ? (
          <p className="text-xs text-zinc-500">Corrija o salvamento antes de confirmar.</p>
        ) : null}
        {!canConfirm &&
        selected.length === props.requiredPicks &&
        (saveStatus === "pending" || saveStatus === "saving") ? (
          <p className="text-xs text-zinc-500">Aguarde o salvamento terminar.</p>
        ) : null}
        {confirmState?.status === "error" && (
          <p className="text-sm text-rose-300">{confirmState.error}</p>
        )}
        {confirmState?.status === "done" && (
          <p className="text-sm text-emerald-300">{confirmState.message}</p>
        )}
      </form>
    </div>
  );
}
