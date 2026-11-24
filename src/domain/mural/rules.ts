export const MURAL_MAX_BODY_LENGTH = 500;
export const MURAL_ADMIN_REASON_MAX = 300;

export function normalizeMuralBody(raw: string): string {
  return raw.replace(/\r\n/g, "\n").trim();
}

export function validateMuralBody(raw: string): string | null {
  const body = normalizeMuralBody(raw);
  if (!body) return "Escreva a lamentação.";
  if (body.length > MURAL_MAX_BODY_LENGTH) {
    return `A lamentação pode ter no máximo ${MURAL_MAX_BODY_LENGTH} caracteres.`;
  }
  return null;
}

export function validateAdminRemovalReason(raw: string): string | null {
  const reason = raw.trim();
  if (!reason) return "Informe o motivo da remoção.";
  if (reason.length > MURAL_ADMIN_REASON_MAX) {
    return `O motivo pode ter no máximo ${MURAL_ADMIN_REASON_MAX} caracteres.`;
  }
  return null;
}

/** Where clause helper for public post visibility. */
export const visibleMuralPostWhere = { deletedAt: null } as const;
