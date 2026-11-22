/**
 * Marcação recuperável de exclusão de comprovante sem migration.
 * DB e storage não são atômicos: SUPERSEDED + prefixo no rejectionReason
 * permitem retentar limpeza de objeto e exclusão definitiva da linha.
 */

export const RECEIPT_STORAGE_DELETE_PENDING_PREFIX = "STORAGE_DELETE_PENDING|";

export function buildReceiptStorageDeletePendingReason(input: {
  adminReason: string;
  storageKey: string;
  markedAtIso: string;
}): string {
  const reason = input.adminReason.trim().replace(/\s+/g, " ");
  return `${RECEIPT_STORAGE_DELETE_PENDING_PREFIX}${input.markedAtIso}|${input.storageKey}|${reason}`;
}

export function parseReceiptStorageDeletePendingReason(
  rejectionReason: string | null | undefined,
): { markedAtIso: string; storageKey: string; adminReason: string } | null {
  if (!rejectionReason?.startsWith(RECEIPT_STORAGE_DELETE_PENDING_PREFIX)) return null;
  const rest = rejectionReason.slice(RECEIPT_STORAGE_DELETE_PENDING_PREFIX.length);
  const firstBar = rest.indexOf("|");
  if (firstBar < 0) return null;
  const markedAtIso = rest.slice(0, firstBar);
  const afterMark = rest.slice(firstBar + 1);
  const secondBar = afterMark.indexOf("|");
  if (secondBar < 0) return null;
  return {
    markedAtIso,
    storageKey: afterMark.slice(0, secondBar),
    adminReason: afterMark.slice(secondBar + 1),
  };
}

export function isReceiptEligibleForDeletion(input: {
  chargeStatus: "PENDING" | "PAID" | "CANCELLED";
  paymentStatus: "CONFIRMED" | "REVERSED" | null;
}): boolean {
  if (input.chargeStatus === "CANCELLED") return true;
  if (input.paymentStatus === "REVERSED") return true;
  return false;
}
