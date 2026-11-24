/**
 * Máscaras BR para formulários: data dd/mm/aaaa e hora HH:mm (24h).
 * Só dígitos; separadores inseridos automaticamente.
 */

export function digitsOnly(raw: string, max: number): string {
  return raw.replace(/\D/g, "").slice(0, max);
}

/** Formata até 8 dígitos como dd/mm/aaaa. */
export function maskBrDateInput(raw: string): string {
  const digits = digitsOnly(raw, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

/** Formata até 4 dígitos como HH:mm. */
export function maskBrTimeInput(raw: string): string {
  const digits = digitsOnly(raw, 4);
  if (digits.length <= 2) return digits;
  return `${digits.slice(0, 2)}:${digits.slice(2)}`;
}

export function isCompleteBrDateMask(value: string): boolean {
  return /^\d{2}\/\d{2}\/\d{4}$/.test(value.trim());
}

export function isCompleteBrTimeMask(value: string): boolean {
  return /^\d{2}:\d{2}$/.test(value.trim());
}
