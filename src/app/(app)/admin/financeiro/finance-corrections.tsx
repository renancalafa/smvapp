"use client";

import { useActionState, useState } from "react";
import { useConfirmSubmit } from "@/components/confirm-dialog";
import { FormError, SubmitButton, TextField } from "@/components/form-fields";
import { ActionToast } from "@/components/toast/action-toast";
import { formatCentsBRL } from "@/lib/money";
import {
  darkAlertWarn,
  darkBadge,
  darkBadgeGold,
  darkCardPad,
  darkLinkCard,
  darkMuted,
  darkMutedXs,
  darkTitleMd,
} from "@/lib/ui/dark-surfaces";
import type { AdminFinanceCorrections } from "@/server/modules/finance/queries";
import {
  cancelMonthlyFeeChargeForm,
  deletePaymentReceiptForm,
  reversePaymentForm,
  retryPendingReceiptStorageDeletesForm,
  type FinanceFormState,
} from "@/server/modules/finance/form-actions";

function Banner({
  state,
  successTitle,
}: {
  state: FinanceFormState;
  successTitle: string;
}) {
  return (
    <>
      <ActionToast state={state} successTitle={successTitle} errorTitle="Operação financeira" />
      <FormError message={state?.status === "error" ? state.error : undefined} />
    </>
  );
}

function chargeKindLabel(type: "DAILY_FEE" | "MONTHLY_FEE"): string {
  return type === "DAILY_FEE" ? "Diária" : "Mensalidade";
}

export function FinanceCorrectionsPanel({ data }: { data: AdminFinanceCorrections }) {
  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className={darkTitleMd}>Correções administrativas</h2>
        <p className={darkMutedXs}>
          Estorno de pagamento, cancelamento de mensalidade e exclusão de comprovante. Exigem motivo
          e confirmação. O histórico e o audit log são preservados.
        </p>
      </div>
      <ReversePaymentsCard items={data.confirmedPayments} />
      <CancelMonthlyChargesCard items={data.cancellableMonthlyCharges} />
      <DeleteReceiptsCard items={data.deletableReceipts} />
      <PendingStorageCleanupCard items={data.pendingStorageDeletes} />
    </section>
  );
}

function ReversePaymentsCard({
  items,
}: {
  items: AdminFinanceCorrections["confirmedPayments"];
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  return (
    <article className={darkCardPad}>
      <h3 className="text-base font-semibold text-white">Estornar pagamento</h3>
      <p className={`${darkMutedXs} mt-1`}>
        Remove o valor confirmado do caixa (lançamento inverso) e reabre o saldo da cobrança. Não
        apaga o registro do pagamento — ele fica como estornado no histórico.
      </p>
      {items.length === 0 ? (
        <p className={`${darkMuted} mt-3`}>Nenhum pagamento confirmado elegível.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {items.map((item) => {
            const open = expandedId === item.id;
            return (
              <li
                key={item.id}
                className="overflow-hidden rounded-xl border border-white/12 bg-black/20"
              >
                <button
                  type="button"
                  className="flex w-full min-h-12 items-center gap-3 px-3 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-smv-gold"
                  aria-expanded={open}
                  onClick={() => setExpandedId(open ? null : item.id)}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-smv-cream">
                      {item.playerName}{" "}
                      <span className={darkMutedXs}>@{item.playerUsername}</span>
                    </p>
                    <p className={`${darkMutedXs} truncate`}>
                      {formatCentsBRL(item.amountCents)} · {chargeKindLabel(item.chargeType)}
                      {item.cycleLabel ? ` · ciclo ${item.cycleLabel}` : ""} · {item.paidAtLabel}
                      {item.methodLabel ? ` · ${item.methodLabel}` : ""}
                    </p>
                  </div>
                  <span className={darkBadgeGold}>{formatCentsBRL(item.amountCents)}</span>
                </button>
                {open ? <ReversePaymentExpanded item={item} /> : null}
              </li>
            );
          })}
        </ul>
      )}
    </article>
  );
}

function ReversePaymentExpanded({
  item,
}: {
  item: AdminFinanceCorrections["confirmedPayments"][number];
}) {
  const [state, action, pending] = useActionState(reversePaymentForm, undefined);
  const confirmSubmit = useConfirmSubmit();

  return (
    <form
      action={action}
      onSubmit={confirmSubmit({
        title: "Estornar este pagamento?",
        description:
          "O valor sai do caixa com lançamento de estorno. A cobrança volta a considerar este valor em aberto. Pagamentos já estornados não aparecem de novo.",
        confirmLabel: "Estornar pagamento",
        tone: "danger",
      })}
      className="flex flex-col gap-3 border-t border-white/10 px-3 py-3"
    >
      <Banner state={state} successTitle="Pagamento estornado" />
      <input type="hidden" name="paymentId" value={item.id} />
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div>
          <dt className={darkMutedXs}>Jogador</dt>
          <dd className="text-white">
            {item.playerName} (@{item.playerUsername})
          </dd>
        </div>
        <div>
          <dt className={darkMutedXs}>Valor</dt>
          <dd className="font-semibold text-smv-gold-bright">{formatCentsBRL(item.amountCents)}</dd>
        </div>
        <div>
          <dt className={darkMutedXs}>Cobrança</dt>
          <dd className="text-white">
            {chargeKindLabel(item.chargeType)} · {formatCentsBRL(item.chargeAmountCents)}
          </dd>
        </div>
        <div>
          <dt className={darkMutedXs}>Ciclo / referência</dt>
          <dd className="text-white">{item.cycleLabel ?? "Sessão / diária"}</dd>
        </div>
      </dl>
      <p className={darkAlertWarn}>
        Consequência contábil: gera saída de caixa (estorno) e reduz o pago da cobrança. Não apaga
        auditoria nem o pagamento original.
      </p>
      <TextField
        label="Motivo do estorno"
        name="reason"
        required
        placeholder="Ex.: valor lançado em duplicidade"
      />
      <SubmitButton
        pending={pending}
        label="Estornar pagamento"
        pendingLabel="Estornando…"
        variant="danger"
      />
    </form>
  );
}

function CancelMonthlyChargesCard({
  items,
}: {
  items: AdminFinanceCorrections["cancellableMonthlyCharges"];
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const eligible = items.filter((i) => !i.blockedByConfirmedPayments);
  const blocked = items.filter((i) => i.blockedByConfirmedPayments);

  return (
    <article className={darkCardPad}>
      <h3 className="text-base font-semibold text-white">Cancelar mensalidade</h3>
      <p className={`${darkMutedXs} mt-1`}>
        Cancela a cobrança MONTHLY_FEE sem gerar lançamento de caixa. A linha permanece no histórico
        com motivo. Pagamentos confirmados precisam ser estornados antes.
      </p>

      {eligible.length === 0 && blocked.length === 0 ? (
        <p className={`${darkMuted} mt-3`}>Nenhuma mensalidade elegível ou bloqueada listada.</p>
      ) : null}

      {eligible.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-2">
          {eligible.map((item) => {
            const open = expandedId === item.id;
            return (
              <li
                key={item.id}
                className="overflow-hidden rounded-xl border border-white/12 bg-black/20"
              >
                <button
                  type="button"
                  className="flex w-full min-h-12 items-center gap-3 px-3 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-smv-gold"
                  aria-expanded={open}
                  onClick={() => setExpandedId(open ? null : item.id)}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-smv-cream">
                      {item.playerName}{" "}
                      <span className={darkMutedXs}>@{item.playerUsername}</span>
                    </p>
                    <p className={`${darkMutedXs} truncate`}>
                      Em aberto {formatCentsBRL(item.remainingCents)} de{" "}
                      {formatCentsBRL(item.amountCents)}
                      {item.cycleLabel ? ` · ciclo ${item.cycleLabel}` : ""}
                    </p>
                  </div>
                  <span className={darkBadge}>Elegível</span>
                </button>
                {open ? <CancelMonthlyExpanded item={item} /> : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {blocked.length > 0 ? (
        <div className="mt-4">
          <p className={`${darkMutedXs} mb-2`}>
            Bloqueadas por pagamento confirmado — estorne antes de cancelar:
          </p>
          <ul className="flex flex-col gap-2">
            {blocked.map((item) => (
              <li
                key={item.id}
                className="rounded-xl border border-amber-300/25 bg-amber-950/20 px-3 py-2.5"
              >
                <p className="font-medium text-amber-50">
                  {item.playerName}{" "}
                  <span className={darkMutedXs}>@{item.playerUsername}</span>
                </p>
                <p className={`${darkMutedXs} mt-0.5`}>
                  {formatCentsBRL(item.amountCents)}
                  {item.cycleLabel ? ` · ciclo ${item.cycleLabel}` : ""} ·{" "}
                  {item.confirmedPaymentCount} pagamento(s) confirmado(s)
                </p>
                <p className="mt-1 text-sm text-amber-100/90">
                  Ação: use «Estornar pagamento» acima e tente o cancelamento em seguida.
                </p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </article>
  );
}

function CancelMonthlyExpanded({
  item,
}: {
  item: AdminFinanceCorrections["cancellableMonthlyCharges"][number];
}) {
  const [state, action, pending] = useActionState(cancelMonthlyFeeChargeForm, undefined);
  const confirmSubmit = useConfirmSubmit();

  return (
    <form
      action={action}
      onSubmit={confirmSubmit({
        title: "Cancelar esta mensalidade?",
        description:
          "A cobrança fica CANCELLED no histórico. Não gera lançamento de caixa. Dívida deixa de restringir acesso se for a última pendência.",
        confirmLabel: "Cancelar mensalidade",
        tone: "danger",
      })}
      className="flex flex-col gap-3 border-t border-white/10 px-3 py-3"
    >
      <Banner state={state} successTitle="Mensalidade cancelada" />
      <input type="hidden" name="chargeId" value={item.id} />
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div>
          <dt className={darkMutedXs}>Jogador</dt>
          <dd className="text-white">
            {item.playerName} (@{item.playerUsername})
          </dd>
        </div>
        <div>
          <dt className={darkMutedXs}>Valor da cobrança</dt>
          <dd className="text-white">{formatCentsBRL(item.amountCents)}</dd>
        </div>
        <div>
          <dt className={darkMutedXs}>Ciclo</dt>
          <dd className="text-white">{item.cycleLabel ?? "—"}</dd>
        </div>
        <div>
          <dt className={darkMutedXs}>Em aberto</dt>
          <dd className="text-white">{formatCentsBRL(item.remainingCents)}</dd>
        </div>
      </dl>
      <p className={darkAlertWarn}>
        Não apaga caixa nem pagamentos. Se ainda houver pagamento confirmado, a operação será
        rejeitada com mensagem clara — estorne antes.
      </p>
      <TextField
        label="Motivo do cancelamento"
        name="reason"
        required
        placeholder="Ex.: mensalidade gerada por engano no go-live"
      />
      <SubmitButton
        pending={pending}
        label="Cancelar mensalidade"
        pendingLabel="Cancelando…"
        variant="danger"
      />
    </form>
  );
}

function DeleteReceiptsCard({
  items,
}: {
  items: AdminFinanceCorrections["deletableReceipts"];
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  return (
    <article className={darkCardPad}>
      <h3 className="text-base font-semibold text-white">Apagar comprovante</h3>
      <p className={`${darkMutedXs} mt-1`}>
        Só após estorno do pagamento ou cancelamento da cobrança. Remove o arquivo do storage e a
        linha do comprovante; o audit log registra a exclusão. Chaves internas de storage não são
        exibidas.
      </p>
      {items.length === 0 ? (
        <p className={`${darkMuted} mt-3`}>Nenhum comprovante elegível para exclusão.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {items.map((item) => {
            const open = expandedId === item.id;
            return (
              <li
                key={item.id}
                className="overflow-hidden rounded-xl border border-white/12 bg-black/20"
              >
                <button
                  type="button"
                  className="flex w-full min-h-12 items-center gap-3 px-3 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-smv-gold"
                  aria-expanded={open}
                  onClick={() => setExpandedId(open ? null : item.id)}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-smv-cream">
                      {item.playerName}{" "}
                      <span className={darkMutedXs}>@{item.playerUsername}</span>
                    </p>
                    <p className={`${darkMutedXs} truncate`}>
                      {chargeKindLabel(item.chargeType)} · {item.periodLabel} · {item.createdAtLabel}
                      {item.claimedAmountCents != null
                        ? ` · ${formatCentsBRL(item.claimedAmountCents)}`
                        : ""}
                    </p>
                  </div>
                  <span className={darkBadge}>
                    {item.eligibilityReason === "charge_cancelled"
                      ? "Cobrança cancelada"
                      : "Pagamento estornado"}
                  </span>
                </button>
                {open ? <DeleteReceiptExpanded item={item} /> : null}
              </li>
            );
          })}
        </ul>
      )}
    </article>
  );
}

function DeleteReceiptExpanded({
  item,
}: {
  item: AdminFinanceCorrections["deletableReceipts"][number];
}) {
  const [state, action, pending] = useActionState(deletePaymentReceiptForm, undefined);
  const confirmSubmit = useConfirmSubmit();

  return (
    <div className="flex flex-col gap-3 border-t border-white/10 px-3 py-3">
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div>
          <dt className={darkMutedXs}>Jogador</dt>
          <dd className="text-white">
            {item.playerName} (@{item.playerUsername})
          </dd>
        </div>
        <div>
          <dt className={darkMutedXs}>Elegibilidade</dt>
          <dd className="text-white">
            {item.eligibilityReason === "charge_cancelled"
              ? "Cobrança cancelada"
              : "Pagamento estornado"}
          </dd>
        </div>
      </dl>
      {item.hasFile ? (
        <a
          href={`/api/finance/receipts/${item.id}`}
          target="_blank"
          rel="noreferrer"
          className={darkLinkCard}
        >
          Abrir comprovante
        </a>
      ) : (
        <p className={darkMutedXs}>Declaração sem arquivo anexado.</p>
      )}
      <p className={darkAlertWarn}>
        Se a limpeza no storage falhar, o comprovante fica marcado como pendente de limpeza (sem
        expor chave interna). Use «Retentar limpeza» abaixo.
      </p>
      <form
        action={action}
        onSubmit={confirmSubmit({
          title: "Apagar este comprovante?",
          description:
            "O arquivo será removido do storage privado e o registro do comprovante será excluído após a limpeza. O audit log permanece.",
          confirmLabel: "Apagar comprovante",
          tone: "danger",
        })}
        className="flex flex-col gap-3"
      >
        <Banner state={state} successTitle="Comprovante processado" />
        <input type="hidden" name="receiptId" value={item.id} />
        <TextField
          label="Motivo da exclusão"
          name="reason"
          required
          placeholder="Ex.: comprovante de teste no go-live"
        />
        <SubmitButton
          pending={pending}
          label="Apagar comprovante"
          pendingLabel="Apagando…"
          variant="danger"
        />
      </form>
    </div>
  );
}

function PendingStorageCleanupCard({
  items,
}: {
  items: AdminFinanceCorrections["pendingStorageDeletes"];
}) {
  const [state, action, pending] = useActionState(
    retryPendingReceiptStorageDeletesForm,
    undefined,
  );
  const confirmSubmit = useConfirmSubmit();

  return (
    <article className={darkCardPad}>
      <h3 className="text-base font-semibold text-white">Limpeza de storage pendente</h3>
      <p className={`${darkMutedXs} mt-1`}>
        Comprovantes já marcados para exclusão cujo arquivo ainda não foi removido do storage.
        Retentativa limitada (até 50) e idempotente — sem exclusão em massa irrestrita.
      </p>

      {items.length === 0 ? (
        <p className={`${darkMuted} mt-3`}>Nenhuma limpeza pendente.</p>
      ) : (
        <>
          <ul className="mt-3 flex flex-col gap-2">
            {items.map((item) => (
              <li
                key={item.id}
                className="rounded-xl border border-amber-300/30 bg-amber-950/25 px-3 py-2.5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium text-amber-50">
                    {item.playerName}{" "}
                    <span className={darkMutedXs}>@{item.playerUsername}</span>
                  </p>
                  <span className={darkBadgeGold}>STORAGE_DELETE_PENDING</span>
                </div>
                <p className={`${darkMutedXs} mt-1`}>
                  Marcado em {item.markedAtLabel}
                  {item.adminReason ? ` · ${item.adminReason}` : ""}
                  {item.hasFile ? "" : " · sem arquivo"}
                </p>
              </li>
            ))}
          </ul>
          <form
            action={action}
            onSubmit={confirmSubmit({
              title: "Retentar limpeza de storage?",
              description: `Serão processados até ${Math.min(items.length, 50)} comprovante(s) pendente(s). Operação idempotente.`,
              confirmLabel: "Retentar limpeza",
            })}
            className="mt-3 flex flex-col gap-2"
          >
            <Banner state={state} successTitle="Limpeza executada" />
            <SubmitButton
              pending={pending}
              label="Retentar limpeza"
              pendingLabel="Limpando…"
              variant="secondary"
            />
          </form>
        </>
      )}
    </article>
  );
}
