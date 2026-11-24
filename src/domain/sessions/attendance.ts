/**
 * Presença unificada à confirmação:
 * PARTICIPANT ⇒ PRESENT por padrão; Admin só corrige ABSENT/PRESENT até FINISHED.
 */

export function presentAttendanceFields(now: Date, actorUserId: string | null) {
  return {
    attendance: "PRESENT" as const,
    attendanceMarkedAt: now,
    attendanceMarkedByUserId: actorUserId,
  };
}

/** Ao sair de PARTICIPANT (espera, desistência, remoção). */
export function clearAttendanceFields() {
  return {
    attendance: null,
    attendanceMarkedAt: null,
    attendanceMarkedByUserId: null,
  };
}
