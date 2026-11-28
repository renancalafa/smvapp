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
  /** Prefer fresher drafts within the same confirmation state. */
  updatedAtMs: number;
};

export type CelebrantPanelaNavChoice = {
  sessionId: string;
  href: string;
  attention: true;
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

/**
 * Pick an open selection window for a celebrant in a nonterminal session.
 */
export function chooseCelebrantPanelaNav(
  drafts: readonly CelebrantPanelaDraftCandidate[],
): CelebrantPanelaNavChoice | null {
  const eligible = drafts.filter(
    (d) =>
      d.selectionWindowOpen &&
      (d.status === "BUILDING" || d.status === "REJECTED") &&
      d.sessionStatus !== "FINISHED" &&
      d.sessionStatus !== "CANCELLED",
  );
  if (eligible.length === 0) return null;

  const ranked = [...eligible].sort((a, b) => {
    const scoreDiff = Number(celebrantPanelaNeedsAttention(b)) - Number(celebrantPanelaNeedsAttention(a));
    if (scoreDiff !== 0) return scoreDiff;
    return b.updatedAtMs - a.updatedAtMs;
  });
  const best = ranked[0]!;
  return {
    sessionId: best.sessionId,
    href: `/panela/${best.sessionId}`,
    attention: true,
    status: best.status,
  };
}
