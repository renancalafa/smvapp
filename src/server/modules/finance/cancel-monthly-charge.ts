import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { writeAuditLog } from "@/server/audit";
import type { Viewer } from "@/server/auth/dal";
import { UserFacingError } from "@/server/errors";
import {
  beginIdempotentOperation,
  completeIdempotentOperation,
  hashRequest,
} from "@/server/modules/matches/idempotency";
import { freezeDueCyclesInTx } from "./cycles";
import { dbNow, lockGroup, withFinanceTransaction, type Tx } from "./lock";

export type CancelMonthlyFeeChargeInput = {
  chargeId: string;
  reason: string;
  operationId: string;
};

export type CancelMonthlyFeeChargeResult = {
  chargeId: string;
  alreadyCancelled: boolean;
};

/**
 * Cancela cobrança MONTHLY_FEE pendente sem pagamentos CONFIRMED.
 * Não gera CashTransaction. Mantém a linha da Charge + AuditLog.
 */
export async function cancelMonthlyFeeCharge(
  viewer: Viewer,
  input: CancelMonthlyFeeChargeInput,
): Promise<CancelMonthlyFeeChargeResult> {
  if (viewer.member.role !== "ADMIN") {
    throw new UserFacingError("Acesso restrito a administradores.");
  }
  const reason = input.reason.trim();
  if (!reason) throw new UserFacingError("Motivo do cancelamento obrigatório.");

  const requestHash = hashRequest({ chargeId: input.chargeId, reason });

  return withFinanceTransaction(async (tx) => {
    const began = await beginIdempotentOperation(tx, {
      operationId: input.operationId,
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      commandType: "MONTHLY_FEE_CHARGE_CANCEL",
      requestHash,
      targetType: "Charge",
      targetId: input.chargeId,
    });
    if (began.kind === "replay") return began.result as CancelMonthlyFeeChargeResult;

    const result = await cancelMonthlyFeeChargeInTx(tx, viewer, {
      chargeId: input.chargeId,
      reason,
    });

    await completeIdempotentOperation(tx, {
      operationId: input.operationId,
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      commandType: "MONTHLY_FEE_CHARGE_CANCEL",
      requestHash,
      targetType: "Charge",
      targetId: input.chargeId,
      result: result as unknown as Prisma.InputJsonValue,
    });
    return result;
  });
}

async function cancelMonthlyFeeChargeInTx(
  tx: Tx,
  viewer: Viewer,
  input: { chargeId: string; reason: string },
): Promise<CancelMonthlyFeeChargeResult> {
  await freezeDueCyclesInTx(tx, viewer.group.id, viewer.user.id);
  await lockGroup(tx, viewer.group.id);

  await tx.$queryRaw`
    SELECT "id" FROM "Charge" WHERE "id" = ${input.chargeId}::uuid FOR UPDATE`;

  const charge = await tx.charge.findFirst({
    where: { id: input.chargeId, groupId: viewer.group.id },
  });
  if (!charge) throw new UserFacingError("Cobrança não encontrada.");
  if (charge.type !== "MONTHLY_FEE") {
    throw new UserFacingError("Somente cobranças de mensalidade podem ser canceladas por este comando.");
  }
  if (charge.status === "CANCELLED") {
    return { chargeId: charge.id, alreadyCancelled: true };
  }
  if (charge.status === "PAID") {
    throw new UserFacingError(
      "Cobrança paga: estorne o pagamento confirmado antes de cancelar.",
    );
  }
  if (charge.status !== "PENDING") {
    throw new UserFacingError("Somente cobranças pendentes podem ser canceladas.");
  }

  const confirmedPayments = await tx.payment.count({
    where: { chargeId: charge.id, status: "CONFIRMED" },
  });
  if (confirmedPayments > 0) {
    throw new UserFacingError(
      "Há pagamento confirmado nesta cobrança. Estorne antes de cancelar.",
    );
  }

  const now = await dbNow(tx);
  const updated = await tx.charge.updateMany({
    where: { id: charge.id, status: "PENDING", type: "MONTHLY_FEE" },
    data: {
      status: "CANCELLED",
      cancelledAt: now,
      cancelledByUserId: viewer.user.id,
      cancelReason: input.reason,
    },
  });
  if (updated.count !== 1) {
    throw new UserFacingError("A cobrança mudou durante a operação. Tente de novo.");
  }

  await writeAuditLog(tx, {
    groupId: viewer.group.id,
    actorUserId: viewer.user.id,
    action: "CHARGE_CANCELLED",
    entityType: "Charge",
    entityId: charge.id,
    before: {
      status: "PENDING",
      type: "MONTHLY_FEE",
      amountCents: charge.amountCents,
      billingCycleId: charge.billingCycleId,
      monthlyFeeOrigin: charge.monthlyFeeOrigin,
    },
    after: { status: "CANCELLED", cancelReason: input.reason },
    reason: input.reason,
  });

  return { chargeId: charge.id, alreadyCancelled: false };
}
