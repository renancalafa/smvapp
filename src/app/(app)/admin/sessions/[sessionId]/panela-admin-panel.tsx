"use client";

import { useActionState, useState } from "react";
import { BIRTHDAY_STATUS_LABEL } from "@/domain/birthday/labels";
import { birthdayTeamOverallSum, formatOverallTarget } from "@/domain/birthday/target";
import { useConfirmSubmit } from "@/components/confirm-dialog";
import {
  darkAlertWarn,
  darkBtnDanger,
  darkBtnPrimary,
  darkBtnSecondary,
  darkControl,
  darkMuted,
  darkMutedXs,
  darkSectionLabel,
  darkTitleMd,
} from "@/lib/ui/dark-surfaces";
import {
  approveBirthdayDraftAction,
  cancelBirthdayDraftAction,
  chooseBirthdayPicksOnBehalfAction,
  closeBirthdayWindowAction,
  createBirthdayDraftAction,
  openBirthdayWindowAction,
  rejectBirthdayDraftAction,
  type BirthdayActionState,
} from "@/server/modules/birthday/actions";
import type { GameSessionStatus } from "@/generated/prisma/enums";
import type { BirthdayDraftView } from "@/server/modules/birthday/service";
import {
  GoldStars,
  PanelaCakeIcon,
  PlayerMiniCard,
  StatusPill,
  StrengthMeter,
} from "../../../panela/panela-ui";

type RosterOption = { memberId: string; name: string; overall: number };

function Flash({ message }: { message: string | null }) {
  if (!message) return null;
  const ok =
    message.includes("aprovada") ||
    message.includes("aberta") ||
    message.includes("criada") ||
    message.includes("fechada");
  return (
    <p className={ok ? "text-sm text-emerald-300" : "text-sm text-amber-200"}>{message}</p>
  );
}

function actionFlash(...states: Array<BirthdayActionState>): string | null {
  for (const state of states) {
    if (state?.status === "error") return state.error;
    if (state?.status === "done") return state.message;
  }
  return null;
}

export function PanelaAdminPanel(props: {
  sessionId: string;
  draft: BirthdayDraftView | null;
  rosterOptions: RosterOption[];
  sessionStatus: GameSessionStatus;
}) {
  const { sessionId, draft, rosterOptions, sessionStatus } = props;
  const confirmSubmit = useConfirmSubmit();
  const [beneficiaryId, setBeneficiaryId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [amendReason, setAmendReason] = useState("");
  const [cancelReason, setCancelReason] = useState("");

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

  const canChoose = draft?.selectionWindowOpen &&
    (draft.status === "BUILDING" || draft.status === "REJECTED") &&
    sessionStatus !== "FINISHED" && sessionStatus !== "CANCELLED";
  const eligibleCelebrants = new Set(rosterOptions.map((player) => player.memberId));
  const beneficiary = canChoose && beneficiaryId && eligibleCelebrants.has(beneficiaryId)
    ? draft.celebrants.find((celebrant) => celebrant.memberId === beneficiaryId)
    : null;

  const flash = actionFlash(
    createState,
    openState,
    closeState,
    approveState,
    rejectState,
    cancelState,
  );

  return (
    <section className="flex flex-col gap-4 overflow-hidden rounded-2xl border border-smv-gold/20 bg-gradient-to-br from-smv-navy-card via-smv-navy to-smv-navy-deep p-4 shadow-lg shadow-black/25 ring-1 ring-white/10 sm:p-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex size-11 shrink-0 items-center justify-center rounded-xl bg-smv-gold/15 text-smv-gold-bright ring-1 ring-smv-gold/35">
            <PanelaCakeIcon className="size-5" />
          </span>
          <div>
            <h2 className={darkTitleMd}>Panela de Aniversário</h2>
            <p className={`${darkMuted} mt-1`}>
              Aniversariantes mensalistas escolhem companheiros (mensalistas ou diaristas); você
              aprova antes do sorteio.
            </p>
          </div>
        </div>
        {draft ? (
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill
              status={draft.status}
              label={BIRTHDAY_STATUS_LABEL[draft.status] ?? draft.status}
            />
            <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-xs text-white/70 ring-1 ring-white/10">
              v{draft.version}
            </span>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs ring-1 ${
                draft.selectionWindowOpen
                  ? "bg-sky-400/15 text-sky-100 ring-sky-300/30"
                  : "bg-white/10 text-white/60 ring-white/10"
              }`}
            >
              {draft.selectionWindowOpen ? "Janela aberta" : "Janela fechada"}
            </span>
          </div>
        ) : null}
      </header>

      <Flash message={flash} />

      {!draft && !createOpen && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className={darkMuted}>Nenhuma panela ativa nesta sessão.</p>
          <button type="button" onClick={() => setCreateOpen(true)} className={`min-h-11 ${darkBtnPrimary}`}>
            Ativar Panela
          </button>
        </div>
      )}

      {!draft && createOpen && (
        <form action={createAction} className="flex flex-col gap-3">
          <p className={darkSectionLabel}>Criar panela</p>
          <p className={darkMutedXs}>Selecione 1 ou 2 aniversariantes (mensalistas elegíveis).</p>
          <ul className="grid max-h-72 gap-2 overflow-y-auto sm:grid-cols-2">
            {rosterOptions.map((p) => (
              <label
                key={p.memberId}
                className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-sm text-smv-cream transition hover:border-smv-gold/40"
              >
                <input
                  type="checkbox"
                  name="celebrantMemberId"
                  value={p.memberId}
                  className="size-4 accent-smv-gold"
                />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                <GoldStars overall={p.overall} className="text-xs" />
              </label>
            ))}
          </ul>
          <input type="hidden" name="sessionId" value={sessionId} />
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={createPending}
              onClick={() => setCreateOpen(false)}
              className={darkBtnSecondary}
            >
              Cancelar
            </button>
            <button type="submit" disabled={createPending} className={darkBtnPrimary}>
              {createPending ? "Criando…" : "Criar panela"}
            </button>
          </div>
        </form>
      )}

      {draft && (
        <div className="flex flex-col gap-4">
          {draft.reviewReason ? (
            <p className={darkAlertWarn}>Motivo: {draft.reviewReason}</p>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
            <div className="flex flex-col gap-4">
              <div>
                <p className={darkSectionLabel}>Aniversariantes</p>
                <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                  {draft.celebrants.map((c) => (
                    <li key={c.memberId}>
                      <PlayerMiniCard
                        name={c.name}
                        overall={c.overall}
                        footnote={c.confirmed ? "Confirmou" : "Pendente"}
                      />
                      {canChoose && eligibleCelebrants.has(c.memberId) && (
                        <button type="button" className={darkBtnSecondary + " mt-2 w-full"} onClick={() => setBeneficiaryId(c.memberId)}>
                          Escolher por {c.name}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <p className={darkSectionLabel}>
                  Companheiros ({draft.picks.length}/{draft.requiredPicks})
                </p>
                {draft.picks.length === 0 ? (
                  <p className={`mt-2 ${darkMuted}`}>Aguardando escolhas dos aniversariantes.</p>
                ) : (
                  <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                    {draft.picks.map((p) => (
                      <li key={p.memberId}>
                        <PlayerMiniCard name={p.name} overall={p.overall} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-white/10 bg-black/25 p-4 ring-1 ring-white/5">
              <StrengthMeter
                teamSum={draft.strength?.teamSum ?? null}
                target={draft.target}
                overTarget={Boolean(draft.strength?.overTarget)}
                delta={draft.strength?.delta ?? null}
                remaining={Math.max(0, draft.requiredPicks - draft.picks.length)}
                requiredPicks={draft.requiredPicks}
                selectedCount={draft.picks.length}
              />
              {draft.strength ? (
                <p className={`${darkMutedXs} mt-3`}>
                  Alvo formatado: {formatOverallTarget(draft.strength.target)}
                </p>
              ) : null}
            </div>
          </div>

          {beneficiary && (
            <ChooseOnBehalfForm
              key={beneficiary.memberId}
              sessionId={sessionId}
              draft={draft}
              beneficiary={beneficiary}
              onClose={() => setBeneficiaryId(null)}
            />
          )}

          <div className="flex flex-wrap gap-2 border-t border-white/10 pt-4">
            {(draft.status === "BUILDING" || draft.status === "REJECTED") &&
              !draft.selectionWindowOpen && (
                <form action={openAction}>
                  <input type="hidden" name="sessionId" value={sessionId} />
                  <button type="submit" disabled={openPending} className={darkBtnSecondary}>
                    {openPending ? "Abrindo…" : "Abrir janela de seleção"}
                  </button>
                </form>
              )}
            {draft.selectionWindowOpen && (
              <form action={closeAction}>
                <input type="hidden" name="sessionId" value={sessionId} />
                <button type="submit" disabled={closePending} className={darkBtnSecondary}>
                  {closePending ? "Fechando…" : "Fechar janela"}
                </button>
              </form>
            )}
          </div>

          {draft.status === "SUBMITTED" && (
            <div className="grid gap-4 rounded-2xl border border-emerald-400/20 bg-emerald-500/5 p-4 ring-1 ring-white/5 lg:grid-cols-2">
              <form
                action={approveAction}
                className="flex flex-col gap-2"
                onSubmit={confirmSubmit({
                  title: "Aprovar esta panela?",
                  description: draft.strength?.overTarget
                    ? "A panela está acima do alvo (aviso). A aprovação ainda é permitida."
                    : "O time fixo entrará no próximo sorteio.",
                })}
              >
                <p className={darkSectionLabel}>Aprovar</p>
                <input type="hidden" name="sessionId" value={sessionId} />
                <input
                  name="note"
                  placeholder="Nota opcional"
                  className={darkControl}
                />
                <button type="submit" disabled={approvePending} className={darkBtnPrimary}>
                  {approvePending ? "Aprovando…" : "Aprovar panela"}
                </button>
              </form>
              <form
                action={rejectAction}
                className="flex flex-col gap-2"
                onSubmit={confirmSubmit({
                  title: "Rejeitar panela?",
                  description: "Os aniversariantes precisarão ajustar e confirmar de novo.",
                  tone: "danger",
                })}
              >
                <p className={darkSectionLabel}>Rejeitar</p>
                <input type="hidden" name="sessionId" value={sessionId} />
                <input
                  name="reason"
                  required
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="Motivo da rejeição (obrigatório)"
                  className={darkControl}
                />
                <button
                  type="submit"
                  disabled={rejectPending || !rejectReason.trim()}
                  className={darkBtnDanger}
                >
                  {rejectPending ? "Rejeitando…" : "Rejeitar"}
                </button>
              </form>
            </div>
          )}

          {draft.status === "FINALIZED" && (
            <form
              action={rejectAction}
              className="flex flex-col gap-2 rounded-2xl border border-rose-400/20 bg-rose-500/5 p-4"
              onSubmit={confirmSubmit({
                title: "Reabrir panela aprovada?",
                description: "Exige sorteio inválido. Os aniversariantes montam de novo.",
                tone: "danger",
              })}
            >
              <input type="hidden" name="sessionId" value={sessionId} />
              <p className={darkSectionLabel}>Emendar panela aprovada</p>
              <input
                name="reason"
                required
                value={amendReason}
                onChange={(e) => setAmendReason(e.target.value)}
                placeholder="Motivo da emenda (obrigatório)"
                className={darkControl}
              />
              <button
                type="submit"
                disabled={rejectPending || !amendReason.trim()}
                className={darkBtnDanger}
              >
                Reabrir para correção
              </button>
            </form>
          )}

          {draft.status !== "CANCELLED" && (
            <form
              action={cancelAction}
              className="flex flex-col gap-2 border-t border-white/10 pt-4"
              onSubmit={confirmSubmit({
                title: "Cancelar panela?",
                description: "Esta ação encerra o fluxo desta panela.",
                tone: "danger",
              })}
            >
              <input type="hidden" name="sessionId" value={sessionId} />
              <input
                name="reason"
                required
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Motivo do cancelamento (obrigatório)"
                className={darkControl}
              />
              <button
                type="submit"
                disabled={cancelPending || !cancelReason.trim()}
                className="text-sm text-white/45 underline hover:text-white/70"
              >
                Cancelar panela
              </button>
            </form>
          )}

          <p className={darkMutedXs}>
            Aniversariantes montam em{" "}
            <code className="text-smv-gold-bright/90">/panela/{sessionId}</code>
          </p>
        </div>
      )}
    </section>
  );
}

function ChooseOnBehalfForm({
  sessionId,
  draft,
  beneficiary,
  onClose,
}: {
  sessionId: string;
  draft: BirthdayDraftView;
  beneficiary: RosterOption;
  onClose: () => void;
}) {
  const [version] = useState(draft.version);
  const [selected, setSelected] = useState(draft.picks.map((player) => player.memberId));
  const [state, action, pending] = useActionState(chooseBirthdayPicksOnBehalfAction, undefined);
  const availableIds = new Set(draft.eligible.map((player) => player.memberId));
  const options = [...draft.eligible, ...draft.picks.filter((player) => !availableIds.has(player.memberId))];
  const picks = options.filter((player) => selected.includes(player.memberId));
  const hasIneligiblePick = selected.some((id) => !availableIds.has(id));
  const teamSum = birthdayTeamOverallSum([...draft.celebrants, ...picks].map((player) => player.overall));
  const delta = teamSum - draft.target;
  const remaining = Math.max(0, draft.requiredPicks - selected.length);

  if (state?.status === "done") {
    return (
      <div className="flex items-center justify-between gap-2">
        <p role="status" className="text-sm text-emerald-300">{state.message}</p>
        <button type="button" className={darkBtnSecondary} onClick={onClose}>Fechar</button>
      </div>
    );
  }

  return (
    <form action={action} className="flex flex-col gap-3 rounded-2xl border border-smv-gold/20 bg-black/25 p-4">
      <h3 className={darkTitleMd}>Escolher por {beneficiary.name}</h3>
      <p className={darkMutedXs}>As escolhas salvas ainda precisam da confirmação dos aniversariantes.</p>
      <input type="hidden" name="sessionId" value={sessionId} />
      <input type="hidden" name="celebrantMemberId" value={beneficiary.memberId} />
      <input type="hidden" name="expectedVersion" value={version} />
      {selected.map((id) => <input key={id} type="hidden" name="pickMemberId" value={id} />)}
      <fieldset disabled={pending} className="grid gap-2">
        <legend className={darkSectionLabel}>Companheiros</legend>
        <div className="grid max-h-72 gap-2 overflow-y-auto sm:grid-cols-2">
          {options.map((player) => {
            const checked = selected.includes(player.memberId);
            return (
              <label key={player.memberId} className="flex min-h-11 items-center gap-2 rounded-xl border border-white/10 px-3 text-sm">
                <input
                  type="checkbox"
                  checked={checked}
                  className="accent-smv-gold"
                  disabled={!checked && (!availableIds.has(player.memberId) || remaining === 0)}
                  onChange={(event) => setSelected(event.target.checked
                    ? [...selected, player.memberId]
                    : selected.filter((id) => id !== player.memberId))}
                />
                <span className="flex-1">{player.name}{!availableIds.has(player.memberId) && " (indisponível)"}</span>
                <GoldStars overall={player.overall} className="text-xs" />
              </label>
            );
          })}
        </div>
      </fieldset>
      <div>
        <p className={darkSectionLabel}>Seleção atual</p>
        <p className={darkMuted}>{[...draft.celebrants, ...picks].map((player) => player.name).join(", ")}</p>
      </div>
      <StrengthMeter teamSum={teamSum} target={draft.target} delta={delta}
        overTarget={remaining === 0 && delta > 0} remaining={remaining}
        requiredPicks={draft.requiredPicks} selectedCount={selected.length} />
      <label className="grid gap-1 text-sm">
        Motivo (opcional)
        <input name="reason" maxLength={300} className={darkControl} disabled={pending} />
      </label>
      {state?.status === "error" && <p role="alert" className={darkAlertWarn}>{state.error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={darkBtnSecondary} onClick={onClose} disabled={pending}>Fechar</button>
        <button type="submit" className={darkBtnPrimary} disabled={pending || hasIneligiblePick}>
          {pending ? "Salvando..." : "Confirmar escolhas"}
        </button>
      </div>
    </form>
  );
}
