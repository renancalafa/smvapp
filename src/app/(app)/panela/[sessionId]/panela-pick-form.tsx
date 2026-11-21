"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { groupPlayersByOverall } from "@/domain/birthday/group-by-overall";
import { formatOverallTarget } from "@/domain/birthday/target";
import {
  darkBtnPrimary,
  darkMuted,
  darkMutedXs,
  darkSectionLabel,
} from "@/lib/ui/dark-surfaces";
import {
  confirmBirthdayDraftAction,
  setBirthdayPicksAction,
  type BirthdayActionState,
} from "@/server/modules/birthday/actions";
import { GoldStars, PlayerMiniCard, StrengthMeter } from "../panela-ui";

type Player = { memberId: string; name: string; overall: number };
type Celebrant = Player & { confirmed: boolean };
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
  target: number;
  celebrants: Celebrant[];
  eligible: Player[];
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

  const eligibleMap = useMemo(
    () => new Map(props.eligible.map((p) => [p.memberId, p])),
    [props.eligible],
  );

  const bands = useMemo(() => groupPlayersByOverall(props.eligible), [props.eligible]);

  const celebrantSum = useMemo(
    () => props.celebrants.reduce((sum, c) => sum + c.overall, 0),
    [props.celebrants],
  );

  const live = useMemo(() => {
    const picksSum = selected.reduce(
      (sum, id) => sum + (eligibleMap.get(id)?.overall ?? 0),
      0,
    );
    const teamSum = celebrantSum + picksSum;
    const delta = teamSum - props.target;
    const complete = selected.length === props.requiredPicks;
    return {
      teamSum,
      delta,
      overTarget: complete && delta > 0,
      remaining: Math.max(0, props.requiredPicks - selected.length),
    };
  }, [selected, eligibleMap, celebrantSum, props.target, props.requiredPicks]);

  const selectedPlayers = selected
    .map((id) => eligibleMap.get(id))
    .filter((p): p is Player => Boolean(p));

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
        <button type="submit" disabled={confirmPending} className={darkBtnPrimary}>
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
      <p className={`${darkMutedXs} text-white/45`} aria-live="polite">
        Salvando…
      </p>
    ) : saveStatus === "saved" && synced ? (
      <p className={`${darkMutedXs} text-emerald-300/80`} aria-live="polite">
        Salvo
      </p>
    ) : saveStatus === "error" ? (
      <div className="flex flex-wrap items-center gap-2" aria-live="assertive">
        <p className="text-xs text-rose-300">{saveError ?? "Falha ao salvar."}</p>
        <button
          type="button"
          onClick={retrySave}
          className="text-xs font-medium text-smv-gold-bright underline hover:text-smv-cream"
        >
          Tentar de novo
        </button>
      </div>
    ) : null;

  const summary = (
    <div className="flex flex-col gap-4">
      <div>
        <p className={darkSectionLabel}>Aniversariantes</p>
        <ul className="mt-2 flex flex-col gap-2">
          {props.celebrants.map((c) => (
            <li key={c.memberId}>
              <PlayerMiniCard
                name={c.name}
                overall={c.overall}
                footnote={c.confirmed ? "Confirmou" : "Aguardando confirmação"}
              />
            </li>
          ))}
        </ul>
      </div>

      <div>
        <p className={darkSectionLabel}>Companheiros escolhidos</p>
        {selectedPlayers.length === 0 ? (
          <p className={`mt-2 ${darkMuted}`}>Nenhum ainda — toque nos cartões à esquerda.</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-2">
            {selectedPlayers.map((p) => (
              <li key={p.memberId}>
                <button
                  type="button"
                  onClick={() => toggle(p.memberId)}
                  className="w-full text-left transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold"
                  aria-label={`Remover ${p.name}`}
                >
                  <PlayerMiniCard name={p.name} overall={p.overall} footnote="Toque para remover" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <StrengthMeter
        teamSum={live.teamSum}
        target={props.target}
        overTarget={live.overTarget}
        delta={live.delta}
        remaining={live.remaining}
        requiredPicks={props.requiredPicks}
        selectedCount={selected.length}
      />

      {saveFeedback}

      <form action={confirmAction} className="flex flex-col gap-2">
        <input type="hidden" name="sessionId" value={props.sessionId} />
        <input type="hidden" name="expectedVersion" value={String(draftVersion)} />
        <button
          type="submit"
          disabled={!canConfirm}
          className="inline-flex min-h-12 items-center justify-center rounded-xl bg-emerald-500 px-4 font-semibold text-zinc-950 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold"
        >
          {confirmPending ? "Confirmando…" : "Confirmar panela"}
        </button>
        {!canConfirm && selected.length === props.requiredPicks && saveStatus === "error" ? (
          <p className={darkMutedXs}>Corrija o salvamento antes de confirmar.</p>
        ) : null}
        {!canConfirm &&
        selected.length === props.requiredPicks &&
        (saveStatus === "pending" || saveStatus === "saving") ? (
          <p className={darkMutedXs}>Aguarde o salvamento terminar.</p>
        ) : null}
        {confirmState?.status === "error" && (
          <p className="text-sm text-rose-300">{confirmState.error}</p>
        )}
        {confirmState?.status === "done" && (
          <p className="text-sm text-emerald-300">{confirmState.message}</p>
        )}
      </form>

      {live.overTarget ? (
        <p className={darkMutedXs}>
          Alvo da sessão: {formatOverallTarget(props.target)} — aviso apenas.
        </p>
      ) : null}
    </div>
  );

  return (
    <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1.35fr)_minmax(17rem,0.9fr)] lg:items-start lg:gap-6">
      <div className="rounded-2xl border border-smv-gold/25 bg-gradient-to-br from-smv-gold/10 via-smv-navy-card to-smv-navy-deep p-3 ring-1 ring-white/10 lg:hidden">
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="text-white/70">
            {selected.length}/{props.requiredPicks} escolhidos
          </span>
          <span className="font-semibold text-smv-cream">
            Soma {live.teamSum}
            <span className="font-normal text-white/45">
              {" "}
              · alvo {formatOverallTarget(props.target)}
            </span>
          </span>
        </div>
        {live.overTarget ? (
          <p className="mt-2 text-xs text-amber-200">Acima do alvo (+{live.delta.toFixed(2)})</p>
        ) : null}
        <div className="mt-2">{saveFeedback}</div>
      </div>

      <div className="flex min-w-0 flex-col gap-5">
        <p className={darkMuted}>
          Escolha {props.requiredPicks} companheiro(s) entre os participantes confirmados
          (mensalistas ou diaristas). Agrupados por Overall. A seleção é salva automaticamente.
        </p>
        {bands.map((band) => (
          <section key={band.overall} className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-smv-gold">{band.label}</h2>
              <span className={darkMutedXs}>{band.players.length}</span>
            </div>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {band.players.map((p) => {
                const on = selected.includes(p.memberId);
                const full = !on && selected.length >= props.requiredPicks;
                return (
                  <li key={p.memberId}>
                    <button
                      type="button"
                      onClick={() => toggle(p.memberId)}
                      disabled={full}
                      aria-pressed={on}
                      className={`flex w-full min-h-14 items-center justify-between gap-3 rounded-2xl border px-3.5 py-3 text-left transition duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-smv-gold disabled:cursor-not-allowed disabled:opacity-40 ${
                        on
                          ? "border-smv-gold/70 bg-gradient-to-br from-smv-gold/25 to-smv-gold/5 text-smv-cream shadow-[0_0_0_1px_rgba(201,162,39,0.25)]"
                          : "border-white/10 bg-smv-navy-card/80 text-zinc-200 hover:border-smv-gold/35 hover:bg-smv-navy-mid/80"
                      }`}
                    >
                      <span className="min-w-0 truncate font-medium">{p.name}</span>
                      <GoldStars overall={p.overall} className="shrink-0 text-sm" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      <aside className="rounded-2xl border border-white/10 bg-gradient-to-b from-smv-navy-card to-smv-navy-deep p-4 shadow-lg shadow-black/20 ring-1 ring-white/5 lg:sticky lg:top-6">
        <p className={darkSectionLabel}>Resumo da panela</p>
        <div className="mt-3">{summary}</div>
      </aside>
    </div>
  );
}
