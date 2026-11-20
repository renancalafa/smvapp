"use client";

import { useActionState } from "react";
import { BIRTHDAY_STATUS_LABEL } from "@/domain/birthday/labels";
import { formatOverallTarget } from "@/domain/birthday/target";
import {
  approveBirthdayDraftAction,
  cancelBirthdayDraftAction,
  closeBirthdayWindowAction,
  createBirthdayDraftAction,
  openBirthdayWindowAction,
  rejectBirthdayDraftAction,
  type BirthdayActionState,
} from "@/server/modules/birthday/actions";
import type { BirthdayDraftView } from "@/server/modules/birthday/service";

type RosterOption = { memberId: string; name: string; overall: number };

export function PanelaAdminPanel(props: {
  sessionId: string;
  draft: BirthdayDraftView | null;
  rosterOptions: RosterOption[];
}) {
  const { sessionId, draft, rosterOptions } = props;
  const [createState, createAction, createPending] = useActionState(
    createBirthdayDraftAction,
    undefined as BirthdayActionState,
  );
  const [openState, openAction, openPending] = useActionState(
    openBirthdayWindowAction,
    undefined as BirthdayActionState,
  );
  const [closeState, closeAction, closePending] = useActionState(
    closeBirthdayWindowAction,
    undefined as BirthdayActionState,
  );
  const [approveState, approveAction, approvePending] = useActionState(
    approveBirthdayDraftAction,
    undefined as BirthdayActionState,
  );
  const [rejectState, rejectAction, rejectPending] = useActionState(
    rejectBirthdayDraftAction,
    undefined as BirthdayActionState,
  );
  const [cancelState, cancelAction, cancelPending] = useActionState(
    cancelBirthdayDraftAction,
    undefined as BirthdayActionState,
  );

  const flash =
    createState?.status === "error"
      ? createState.error
      : createState?.status === "done"
        ? createState.message
        : openState?.status === "error"
          ? openState.error
          : openState?.status === "done"
            ? openState.message
            : closeState?.status === "error"
              ? closeState.error
              : closeState?.status === "done"
                ? closeState.message
                : approveState?.status === "error"
                  ? approveState.error
                  : approveState?.status === "done"
                    ? approveState.message
                    : rejectState?.status === "error"
                      ? rejectState.error
                      : rejectState?.status === "done"
                        ? rejectState.message
                        : cancelState?.status === "error"
                          ? cancelState.error
                          : cancelState?.status === "done"
                            ? cancelState.message
                            : null;

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-white/10 bg-zinc-900/60 p-4">
      <div>
        <h2 className="font-medium text-white">Panela de Aniversário</h2>
        <p className="text-sm text-zinc-400">
          1 ou 2 aniversariantes (mensalistas) escolhem companheiros (mensalistas ou
          diaristas); você aprova antes do sorteio.
        </p>
      </div>

      {flash && (
        <p
          className={
            flash.includes("aprovada") || flash.includes("aberta") || flash.includes("criada")
              ? "text-sm text-emerald-300"
              : "text-sm text-amber-200"
          }
        >
          {flash}
        </p>
      )}

      {!draft && (
        <form action={createAction} className="flex flex-col gap-3">
          <input type="hidden" name="sessionId" value={sessionId} />
          <p className="text-sm text-zinc-300">Selecione 1 ou 2 aniversariantes (mensalistas):</p>
          <ul className="grid max-h-64 gap-2 overflow-y-auto">
            {rosterOptions.map((p) => (
              <label key={p.memberId} className="flex items-center gap-2 text-sm text-zinc-100">
                <input type="checkbox" name="celebrantMemberId" value={p.memberId} />
                <span className="flex-1">{p.name}</span>
                <span className="text-amber-300">{"★".repeat(p.overall)}</span>
              </label>
            ))}
          </ul>
          <button
            type="submit"
            disabled={createPending}
            className="rounded-lg bg-amber-500 px-3 py-2 text-sm font-medium text-zinc-950 disabled:opacity-60"
          >
            {createPending ? "Criando…" : "Criar panela"}
          </button>
        </form>
      )}

      {draft && (
        <div className="flex flex-col gap-3 text-sm text-zinc-200">
          <p>
            Status:{" "}
            <span className="font-medium text-white">
              {BIRTHDAY_STATUS_LABEL[draft.status] ?? draft.status}
            </span>
            {" · "}v{draft.version}
            {draft.selectionWindowOpen ? " · janela aberta" : " · janela fechada"}
          </p>
          {draft.reviewReason && (
            <p className="text-amber-200">Motivo: {draft.reviewReason}</p>
          )}
          <div>
            <p className="text-zinc-400">Aniversariantes</p>
            <ul>
              {draft.celebrants.map((c) => (
                <li key={c.memberId}>
                  {c.name} {"★".repeat(c.overall)}
                  {c.confirmed ? " · confirmou" : " · pendente"}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="text-zinc-400">
              Escolhidos ({draft.picks.length}/{draft.requiredPicks})
            </p>
            <ul>
              {draft.picks.map((p) => (
                <li key={p.memberId}>
                  {p.name} {"★".repeat(p.overall)}
                </li>
              ))}
            </ul>
          </div>
          {draft.strength && (
            <p>
              Overall panela: <strong>{draft.strength.teamSum}</strong> · alvo{" "}
              <strong>{formatOverallTarget(draft.strength.target)}</strong>
              {draft.strength.overTarget && (
                <span className="text-amber-300"> · acima do alvo</span>
              )}
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            {(draft.status === "BUILDING" || draft.status === "REJECTED") &&
              !draft.selectionWindowOpen && (
                <form action={openAction}>
                  <input type="hidden" name="sessionId" value={sessionId} />
                  <button
                    type="submit"
                    disabled={openPending}
                    className="rounded-lg bg-sky-500 px-3 py-2 text-sm font-medium text-zinc-950"
                  >
                    Abrir janela
                  </button>
                </form>
              )}
            {draft.selectionWindowOpen && (
              <form action={closeAction}>
                <input type="hidden" name="sessionId" value={sessionId} />
                <button
                  type="submit"
                  disabled={closePending}
                  className="rounded-lg border border-white/20 px-3 py-2 text-sm"
                >
                  Fechar janela
                </button>
              </form>
            )}
          </div>

          {draft.status === "SUBMITTED" && (
            <div className="flex flex-col gap-2 border-t border-white/10 pt-3">
              <form action={approveAction} className="flex flex-col gap-2">
                <input type="hidden" name="sessionId" value={sessionId} />
                <input
                  name="note"
                  placeholder="Nota opcional"
                  className="rounded-lg border border-white/15 bg-zinc-950 px-3 py-2"
                />
                <button
                  type="submit"
                  disabled={approvePending}
                  className="rounded-lg bg-emerald-500 px-3 py-2 font-medium text-zinc-950"
                >
                  Aprovar panela
                </button>
              </form>
              <form action={rejectAction} className="flex flex-col gap-2">
                <input type="hidden" name="sessionId" value={sessionId} />
                <input
                  name="reason"
                  required
                  placeholder="Motivo da rejeição"
                  className="rounded-lg border border-white/15 bg-zinc-950 px-3 py-2"
                />
                <button
                  type="submit"
                  disabled={rejectPending}
                  className="rounded-lg bg-rose-500 px-3 py-2 font-medium text-white"
                >
                  Rejeitar
                </button>
              </form>
            </div>
          )}

          {draft.status === "FINALIZED" && (
            <form action={rejectAction} className="flex flex-col gap-2 border-t border-white/10 pt-3">
              <input type="hidden" name="sessionId" value={sessionId} />
              <p className="text-zinc-400">Emendar panela aprovada (exige sorteio inválido):</p>
              <input
                name="reason"
                required
                placeholder="Motivo da emenda"
                className="rounded-lg border border-white/15 bg-zinc-950 px-3 py-2"
              />
              <button
                type="submit"
                disabled={rejectPending}
                className="rounded-lg border border-rose-400/40 px-3 py-2 text-rose-200"
              >
                Reabrir para correção
              </button>
            </form>
          )}

          {draft.status !== "CANCELLED" && (
            <form action={cancelAction} className="flex flex-col gap-2 border-t border-white/10 pt-3">
              <input type="hidden" name="sessionId" value={sessionId} />
              <input
                name="reason"
                required
                placeholder="Motivo do cancelamento"
                className="rounded-lg border border-white/15 bg-zinc-950 px-3 py-2"
              />
              <button
                type="submit"
                disabled={cancelPending}
                className="rounded-lg px-3 py-2 text-zinc-400 underline"
              >
                Cancelar panela
              </button>
            </form>
          )}

          {!draft && null}
          <p className="text-xs text-zinc-500">
            Aniversariantes montam em <code className="text-zinc-300">/panela/{sessionId}</code>
          </p>
        </div>
      )}
    </section>
  );
}
