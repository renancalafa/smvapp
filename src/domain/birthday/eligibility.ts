/** Pure eligibility helpers for Panela de Aniversário v1. */

export type BirthdayRosterPlayer = {
  memberId: string;
  status: "PARTICIPANT" | "WAITLISTED" | "REMOVED" | "DECLINED" | "WITHDRAWN" | string;
  isRotating: boolean;
  attendance: "PRESENT" | "ABSENT" | null;
  baseRating: number;
  /** Session modality snapshot when known. */
  modality?: "MONTHLY" | "DAILY" | string | null;
};

/** Base pool: confirmed participant, present, not rotator. */
export function isEligibleBirthdayPoolMember(player: BirthdayRosterPlayer): boolean {
  if (player.status !== "PARTICIPANT") return false;
  if (player.isRotating) return false;
  if (player.attendance === "ABSENT") return false;
  return true;
}

/**
 * Celebrants (aniversariantes): ACTIVE MONTHLY only.
 * DAILY members (e.g. Ciron) cannot be designated as celebrants.
 */
export function isEligibleBirthdayCelebrant(player: BirthdayRosterPlayer): boolean {
  if (!isEligibleBirthdayPoolMember(player)) return false;
  return player.modality === "MONTHLY";
}

/**
 * Teammates (companheiros): any eligible PARTICIPANT, including DAILY.
 * Guiga (MONTHLY celebrant) may select Ciron (DAILY).
 */
export function isEligibleBirthdayTeammate(player: BirthdayRosterPlayer): boolean {
  return isEligibleBirthdayPoolMember(player);
}

export function requiredPickCount(input: { celebrantCount: number; teamSize: number }): number {
  if (input.teamSize < 2) throw new Error("teamSize inválido.");
  if (input.celebrantCount < 1 || input.celebrantCount > 2) {
    throw new Error("A panela v1 admite 1 ou 2 aniversariantes.");
  }
  return input.teamSize - input.celebrantCount;
}

export function assertValidCelebrantSelection(input: {
  celebrantIds: readonly string[];
  eligibleIds: ReadonlySet<string>;
}): void {
  if (input.celebrantIds.length < 1 || input.celebrantIds.length > 2) {
    throw new Error("Selecione 1 ou 2 aniversariantes.");
  }
  const unique = new Set(input.celebrantIds);
  if (unique.size !== input.celebrantIds.length) {
    throw new Error("Aniversariantes duplicados.");
  }
  for (const id of input.celebrantIds) {
    if (!input.eligibleIds.has(id)) {
      throw new Error(
        "Aniversariante precisa ser mensalista participante elegível da sessão (diaristas não podem ser aniversariantes).",
      );
    }
  }
}

/**
 * Draft/autosave validation: 0..needed unique eligible teammates (not celebrants).
 * Full team completeness is enforced only on confirm/approve.
 */
export function assertValidPartialPickSelection(input: {
  celebrantIds: readonly string[];
  pickIds: readonly string[];
  eligibleIds: ReadonlySet<string>;
  teamSize: number;
}): void {
  const needed = requiredPickCount({
    celebrantCount: input.celebrantIds.length,
    teamSize: input.teamSize,
  });
  if (input.pickIds.length > needed) {
    throw new Error(`Selecione no máximo ${needed} companheiro(s).`);
  }
  const unique = new Set(input.pickIds);
  if (unique.size !== input.pickIds.length) {
    throw new Error("Companheiros duplicados.");
  }
  const celebrants = new Set(input.celebrantIds);
  for (const id of input.pickIds) {
    if (celebrants.has(id)) throw new Error("Aniversariante não pode ser escolhido como companheiro.");
    if (!input.eligibleIds.has(id)) {
      throw new Error("Companheiro precisa ser participante elegível (não rotativo/ausente).");
    }
  }
}

export function assertValidPickSelection(input: {
  celebrantIds: readonly string[];
  pickIds: readonly string[];
  eligibleIds: ReadonlySet<string>;
  teamSize: number;
}): void {
  const needed = requiredPickCount({
    celebrantCount: input.celebrantIds.length,
    teamSize: input.teamSize,
  });
  assertValidPartialPickSelection(input);
  if (input.pickIds.length !== needed) {
    throw new Error(`Selecione exatamente ${needed} companheiro(s).`);
  }
  const total = input.celebrantIds.length + input.pickIds.length;
  if (total !== input.teamSize) {
    throw new Error(`A panela deve ter exatamente ${input.teamSize} jogadores.`);
  }
}

export function panelaMemberIds(input: {
  celebrantIds: readonly string[];
  pickIds: readonly string[];
}): string[] {
  return [...input.celebrantIds, ...input.pickIds];
}
