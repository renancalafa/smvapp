import type { SessionPhase } from "@/server/modules/sessions/queries";

export function extraordinaryLabel(origin: "AUTOMATIC" | "EXTRAORDINARY"): string | null {
  return origin === "EXTRAORDINARY" ? "Extraordinária" : null;
}

type PhaseLabelSession = {
  status: string;
  endsAt: Date;
  registrationOpensAt: Date;
  priorityDeadlineAt: Date;
  priorityClosedAt: Date | null;
};

/**
 * Rótulo de fase para listagens (somente exibição).
 * "Encerrada" = status FINISHED; após endsAt sem FINISHED → "Aguardando encerramento".
 * Não altera sessionPhase / regras de ciclo de vida.
 */
export function sessionListPhaseLabel(session: PhaseLabelSession, now: Date): string {
  if (session.status === "CANCELLED") return "Cancelada";
  if (session.status === "FINISHED") return "Encerrada";
  if (now >= session.endsAt) return "Aguardando encerramento";
  if (now < session.registrationOpensAt) return "Agendada";
  const priorityOpen =
    session.priorityClosedAt == null && now < session.priorityDeadlineAt;
  return priorityOpen ? "Prioridade mensalistas" : "Lista aberta";
}

export function formatDateTime(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(instant);
}

export function formatSessionTitle(startsAt: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
    timeZone,
  }).format(startsAt);
}

export function formatTime(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone }).format(instant);
}

export function phaseDescription(
  phase: SessionPhase,
  session: {
    status?: string;
    registrationOpensAt: Date;
    priorityDeadlineAt: Date;
    cancelReason: string | null;
  },
  timeZone: string,
): string {
  switch (phase) {
    case "SCHEDULED":
      return `A lista abre ${formatDateTime(session.registrationOpensAt, timeZone)}.`;
    case "PRIORITY":
      return `Lista aberta. Prioridade dos mensalistas até ${formatDateTime(session.priorityDeadlineAt, timeZone)}.`;
    case "GENERAL":
      return "Lista aberta para todos, por ordem de confirmação.";
    case "CLOSED":
      return session.status === "FINISHED" ? "Sessão encerrada." : "Aguardando encerramento.";
    case "CANCELLED":
      return `Sessão cancelada${session.cancelReason ? `: ${session.cancelReason}` : "."}`;
  }
}

export function displayName(registration: { member: { nickname: string | null; user: { name: string } } }): string {
  return registration.member.nickname
    ? `${registration.member.user.name} (${registration.member.nickname})`
    : registration.member.user.name;
}
