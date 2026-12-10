/** Outcome persistido em AuditLog.outcome (null = legado → SUCCESS na UI). */
export type AuditOutcome = "SUCCESS" | "FAILURE" | "DENIED";

/** Severidade persistida em AuditLog.severity (null = legado → INFO na UI). */
export type AuditSeverity = "INFO" | "WARN" | "ERROR";

/** Categorias de filtro no Admin → Logs. */
export type AuditCategory =
  | "MATCH"
  | "ATTENDANCE"
  | "DRAW"
  | "SCOUT"
  | "ADMIN"
  | "AUTH"
  | "SYSTEM"
  | "FINANCE"
  | "OTHER";

export const AUDIT_OUTCOMES: readonly AuditOutcome[] = ["SUCCESS", "FAILURE", "DENIED"];
export const AUDIT_CATEGORIES: readonly AuditCategory[] = [
  "MATCH",
  "ATTENDANCE",
  "DRAW",
  "SCOUT",
  "ADMIN",
  "AUTH",
  "SYSTEM",
  "FINANCE",
  "OTHER",
];

const MATCH_ACTIONS = new Set([
  "MATCH_TEAMS_CONFIRMED",
  "MATCH_TEAMS_CHANGED",
  "MATCH_KICKOFF",
  "MATCH_STARTED",
  "MATCH_PAUSED",
  "MATCH_RESUMED",
  "MATCH_FINISHED",
  "MATCH_CANCELLED",
  "MATCH_EVENT_RECORDED",
  "MATCH_EVENT_VOIDED",
  "MATCH_EVENT_HISTORICAL_ADDED",
  "MATCH_EVENT_HISTORICAL_VOIDED",
  "MATCH_EVENT_HISTORICAL_CORRECTED",
  "MATCH_PENALTY_SET",
  "MATCH_REPLACEMENTS_RESOLVED",
  "MATCH_PLAYER_SUBSTITUTED",
  "SESSION_TEAM_PLAYER_SUBSTITUTED",
  "MATCH_COMMAND_CONFLICT",
]);

const ATTENDANCE_ACTIONS = new Set([
  "REGISTRATION_CONFIRMED",
  "REGISTRATION_ADMIN_CONFIRMED_ON_BEHALF",
  "REGISTRATION_DECLINED",
  "REGISTRATION_WITHDRAWN",
  "REGISTRATION_PROMOTED",
  "REGISTRATION_DEMOTED",
  "REGISTRATION_ADMIN_INCLUDED",
  "REGISTRATION_ADMIN_REMOVED",
  "REGISTRATION_ADMIN_PROMOTED",
  "ATTENDANCE_MARKED",
  "REGISTRATION_ROTATING_SET",
  "SESSION_OVERFLOW_MODE_SET",
]);

const DRAW_ACTIONS = new Set([
  "DRAW_GENERATED",
  "DRAW_PLAYERS_SWAPPED",
  "DRAW_SWAP_UNDONE",
  "DRAW_OPTION_RESTORED",
  "DRAW_VOTING_OPENED",
  "DRAW_SINGLE_OPTION_CONFIRMED",
  "DRAW_VOTE_CAST",
  "DRAW_VOTING_CLOSED",
  "DRAW_DECIDED",
  "DRAW_INVALIDATED",
  "BIRTHDAY_DRAFT_CREATED",
  "BIRTHDAY_SELECTION_OPENED",
  "BIRTHDAY_SELECTION_CLOSED",
  "BIRTHDAY_PICKS_CHOSEN_ON_BEHALF",
  "BIRTHDAY_PICKS_UPDATED",
  "BIRTHDAY_DRAFT_CONFIRMED",
  "BIRTHDAY_DRAFT_SUBMITTED",
  "BIRTHDAY_DRAFT_APPROVED",
  "BIRTHDAY_DRAFT_REJECTED",
  "BIRTHDAY_DRAFT_CANCELLED",
]);

const SCOUT_ACTIONS = new Set(["SESSION_SCOUT_ASSIGNED", "SESSION_SCOUT_REVOKED"]);

const ADMIN_ACTIONS = new Set([
  "MEMBER_CREATED",
  "MEMBER_DEACTIVATED",
  "MEMBER_REACTIVATED",
  "MEMBER_ROLE_CHANGED",
  "MEMBER_MODALITY_CHANGED",
  "MEMBER_RATING_CHANGED",
  "MEMBER_PREFERRED_ROLE_CHANGED",
  "RATING_PROPOSAL_CREATED",
  "RATING_PROPOSAL_APPROVED_FOR_VOTING",
  "RATING_PROPOSAL_REJECTED_INITIAL",
  "RATING_PROPOSAL_VOTE_CAST",
  "RATING_PROPOSAL_VOTE_WITHDRAWN",
  "RATING_PROPOSAL_VOTING_CLOSED",
  "RATING_PROPOSAL_APPLIED",
  "RATING_PROPOSAL_REJECTED_FINAL",
  "RATING_PROPOSAL_SUPERSEDED",
  "PASSWORD_RESET",
  "GROUP_SETTINGS_UPDATED",
  "NOTIFICATION_PUSH_SETTING_UPDATED",
  "SESSION_CREATED",
  "SESSION_SCHEDULE_UPDATED",
  "SESSION_CANCELLED",
  "SESSION_FINISHED",
  "DEV_RESET_MATCHES",
  "DEV_RESET_DRAW_AND_MATCHES",
  "PUSH_TEST_SENT",
  "MURAL_POST_CREATED",
  "MURAL_POST_UPDATED",
  "MURAL_POST_DELETED",
  "MURAL_POST_ADMIN_REMOVED",
  "MURAL_REACTION_SET",
  "MURAL_REACTION_CLEARED",
]);

const AUTH_ACTIONS = new Set(["PASSWORD_CHANGED", "USER_PROFILE_UPDATED", "AUTHZ_DENIED"]);

const SYSTEM_ACTIONS = new Set([
  "SYSTEM_BOOTSTRAPPED",
  "SESSION_REGISTRATION_OPENED",
  "SESSION_PRIORITY_CLOSED",
  "OPERATION_FAILED",
]);

const FINANCE_ACTIONS = new Set([
  "BILLING_CYCLE_FROZEN",
  "BILLING_CYCLE_ACTIVATION_OVERRIDDEN",
  "FINANCE_INITIALIZED",
  "DAILY_FEE_CHARGES_GENERATED",
  "CHARGE_CREATED",
  "CHARGE_CANCELLED",
  "CHARGE_REACTIVATED",
  "PAYMENT_CONFIRMED",
  "PAYMENT_REVERSED",
  "FIELD_COST_RECORDED",
  "CASH_TRANSACTION_REVERSED",
  "MEMBER_FEE_EXEMPT_CHANGED",
  "BILLING_CREDIT_APPROVED",
  "OTHER_EXPENSE_RECORDED",
  "CASH_ADJUSTMENT_RECORDED",
  "PAYMENT_RECEIPT_UPLOADED",
  "PAYMENT_RECEIPT_APPROVED",
  "PAYMENT_RECEIPT_REJECTED",
  "PAYMENT_RECEIPT_DELETE_MARKED",
  "PAYMENT_RECEIPT_DELETED",
  "FINANCIAL_ACCESS_GRANTED",
  "FINANCIAL_ACCESS_REVOKED",
]);

/** Classifica action string (incluindo legado desconhecido). */
export function categorizeAuditAction(action: string): AuditCategory {
  if (MATCH_ACTIONS.has(action)) return "MATCH";
  if (ATTENDANCE_ACTIONS.has(action)) return "ATTENDANCE";
  if (DRAW_ACTIONS.has(action)) return "DRAW";
  if (SCOUT_ACTIONS.has(action)) return "SCOUT";
  if (FINANCE_ACTIONS.has(action)) return "FINANCE";
  if (ADMIN_ACTIONS.has(action)) return "ADMIN";
  if (AUTH_ACTIONS.has(action)) return "AUTH";
  if (SYSTEM_ACTIONS.has(action)) return "SYSTEM";
  if (action.startsWith("MATCH_")) return "MATCH";
  if (action.startsWith("REGISTRATION_") || action.startsWith("ATTENDANCE_")) return "ATTENDANCE";
  if (action.startsWith("DRAW_")) return "DRAW";
  if (action.startsWith("SESSION_SCOUT_")) return "SCOUT";
  if (
    action.startsWith("BILLING_") ||
    action.startsWith("CHARGE_") ||
    action.startsWith("PAYMENT_") ||
    action.startsWith("FIELD_COST_") ||
    action.startsWith("CASH_") ||
    action.startsWith("FINANCE_") ||
    action.startsWith("DAILY_FEE_")
  ) {
    return "FINANCE";
  }
  if (action.startsWith("MURAL_")) return "ADMIN";
  if (action.startsWith("MEMBER_") || action.startsWith("SESSION_")) return "ADMIN";
  return "OTHER";
}

/** Actions pertencentes a uma categoria (para filtro SQL). */
export function actionsForCategory(category: AuditCategory): readonly string[] {
  switch (category) {
    case "MATCH":
      return [...MATCH_ACTIONS];
    case "ATTENDANCE":
      return [...ATTENDANCE_ACTIONS];
    case "DRAW":
      return [...DRAW_ACTIONS];
    case "SCOUT":
      return [...SCOUT_ACTIONS];
    case "ADMIN":
      return [...ADMIN_ACTIONS];
    case "AUTH":
      return [...AUTH_ACTIONS];
    case "SYSTEM":
      return [...SYSTEM_ACTIONS];
    case "FINANCE":
      return [...FINANCE_ACTIONS];
    case "OTHER":
      return [];
  }
}

export function resolveAuditOutcome(raw: string | null | undefined): AuditOutcome {
  if (raw === "FAILURE" || raw === "DENIED" || raw === "SUCCESS") return raw;
  return "SUCCESS";
}

export function resolveAuditSeverity(raw: string | null | undefined, outcome: AuditOutcome): AuditSeverity {
  if (raw === "INFO" || raw === "WARN" || raw === "ERROR") return raw;
  if (outcome === "DENIED") return "WARN";
  if (outcome === "FAILURE") return "ERROR";
  return "INFO";
}

/** Mapeia commandType de partida → AuditAction de falha correspondente. */
export function matchCommandToAuditAction(commandType: string): string {
  switch (commandType) {
    case "MATCH_PAUSE":
      return "MATCH_PAUSED";
    case "MATCH_RESUME":
      return "MATCH_RESUMED";
    case "MATCH_FINISH":
      return "MATCH_FINISHED";
    case "MATCH_KICKOFF":
    case "MATCH_KICKOFF_WITH_TEAMS":
      return "MATCH_KICKOFF";
    case "MATCH_START_CLOCK":
      return "MATCH_STARTED";
    case "MATCH_EVENT":
      return "MATCH_EVENT_RECORDED";
    case "MATCH_EVENT_VOID":
      return "MATCH_EVENT_VOIDED";
    case "MATCH_EVENT_HISTORICAL_ADD":
      return "MATCH_EVENT_HISTORICAL_ADDED";
    case "MATCH_EVENT_HISTORICAL_VOID":
      return "MATCH_EVENT_HISTORICAL_VOIDED";
    case "MATCH_EVENT_HISTORICAL_CORRECT":
      return "MATCH_EVENT_HISTORICAL_CORRECTED";
    case "MATCH_SUBSTITUTE":
      return "MATCH_PLAYER_SUBSTITUTED";
    case "MATCH_CANCEL_AWAITING":
      return "MATCH_CANCELLED";
    default:
      return "OPERATION_FAILED";
  }
}

const SENSITIVE_KEY = /password|secret|token|cookie|authorization|credential|hash/i;

/** Remove campos sensíveis de JSON antes de persistir/exibir. */
export function redactAuditJson(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(redactAuditJson);
  if (typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY.test(key) ? "[redacted]" : redactAuditJson(nested);
  }
  return out;
}
