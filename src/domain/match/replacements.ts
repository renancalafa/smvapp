export type Replacement = { teamId: string; outMemberId: string; inMemberId: string };
export type ReplacementEdit = Omit<Replacement, "inMemberId"> & { inMemberId: string | null };

export function carryoverReason(
  replacement: Replacement,
  winnerId: string | null,
  teams: readonly string[],
  homeTeamId: string | null,
  eligible: boolean,
): string | null {
  if (replacement.teamId !== winnerId || !teams.includes(replacement.teamId)) return "DESTINATION_ROTATED";
  if (homeTeamId && teams.includes(homeTeamId)) return "HOME_TEAM_PLAYING";
  if (!eligible) return "SUBSTITUTE_INELIGIBLE";
  return null;
}

export function replacementWinner(match: {
  teamAId: string; teamBId: string; scoreA: number; scoreB: number; penaltyWinnerTeamId: string | null;
}) {
  if (match.scoreA > match.scoreB) return match.teamAId;
  if (match.scoreB > match.scoreA) return match.teamBId;
  return match.penaltyWinnerTeamId;
}
