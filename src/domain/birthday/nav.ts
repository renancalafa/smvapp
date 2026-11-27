import type { GameSessionStatus } from "@/generated/prisma/enums";

/**
 * Pure helpers for celebrant-only Panela navigation.
 * Visibility and attention are derived from draft workflow — never invent CTAs.
 */

export type CelebrantPanelaDraftCandidate = {
  sessionId: string;
  sessionStatus: GameSessionStatus;
  status: string;
  selectionWindowOpen: boolean;
  viewerConfirmed: boolean;
  /** Prefer fresher drafts when scores tie. */
  updatedAtMs: number;
};

export type CelebrantPanelaNavChoice = {
  sessionId: string;
  href: string;
  /** Window open + BUILDING/REJECTED + viewer has not confirmed this version. */
  attention: boolean;
  status: string;
};

/** True when the celebrant still owes an action on this draft. */
export function celebrantPanelaNeedsAttention(
  draft: Pick<
    CelebrantPanelaDraftCandidate,
    "status" | "selectionWindowOpen" | "viewerConfirmed"
  >,
): boolean {
  if (!draft.selectionWindowOpen) return false;
  if (draft.status !== "BUILDING" && draft.status !== "REJECTED") return false;
  return !draft.viewerConfirmed;
}

function priorityScore(draft: CelebrantPanelaDraftCandidate): number {
  if (celebrantPanelaNeedsAttention(draft)) return 400;
  if (draft.status === "SUBMITTED") return 300;
  if (draft.status === "BUILDING" || draft.status === "REJECTED") return 200;
  if (draft.status === "FINALIZED") return 100;
  return 0;
}

/**
 * Pick the best non-cancelled draft for a celebrant in a nonterminal session.
 */
export function chooseCelebrantPanelaNav(
  drafts: readonly CelebrantPanelaDraftCandidate[],
): CelebrantPanelaNavChoice | null {
  const eligible = drafts.filter(
    (d) =>
      d.status !== "CANCELLED" &&
      d.sessionStatus !== "FINISHED" &&
      d.sessionStatus !== "CANCELLED",
  );
  if (eligible.length === 0) return null;

  const ranked = [...eligible].sort((a, b) => {
    const scoreDiff = priorityScore(b) - priorityScore(a);
    if (scoreDiff !== 0) return scoreDiff;
    return b.updatedAtMs - a.updatedAtMs;
  });
  const best = ranked[0]!;
  return {
    sessionId: best.sessionId,
    href: `/panela/${best.sessionId}`,
    attention: celebrantPanelaNeedsAttention(best),
    status: best.status,
  };
}
