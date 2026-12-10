export type BorrowCandidate = {
  memberId: string;
  homeTeamId: string;
  level: number | null;
  turns: number;
  lastTurn: number;
};

export function selectBorrowers(
  candidates: readonly BorrowCandidate[],
  vacancies: number,
  fixedLevels: readonly number[],
  targetTotal: number,
  compareAdvanced?: (left: readonly BorrowCandidate[], right: readonly BorrowCandidate[]) => number,
): BorrowCandidate[] {
  let best: BorrowCandidate[] = [];
  let bestScore: number[] | undefined;
  const ordered = [...candidates].sort((a, b) => a.memberId.localeCompare(b.memberId));
  if (vacancies < 1 || vacancies > ordered.length) return [];
  const rank = (selected: readonly BorrowCandidate[], target: number) => {
    // Missing snapshots are neutral for planning and explicitly penalized.
    const levels = [...fixedLevels, ...selected.map(({ level }) => level ?? 3)];
    const total = levels.reduce((sum, level) => sum + level, 0);
    return [
      selected.filter(({ level }) => level === null).length,
      -new Set(levels.map(Math.round)).size,
      Math.round(Math.abs(total - target) * 2),
      selected.reduce((sum, player) => sum + player.turns, 0),
      selected.reduce((sum, player) => sum + player.lastTurn, 0),
    ];
  };
  const consider = (selected: BorrowCandidate[]) => {
    const score = rank(selected, targetTotal);
    const comparison = bestScore
      ? score[0] - bestScore[0] || score[1] - bestScore[1] || score[2] - bestScore[2] ||
        compareAdvanced?.(selected, best) || score[3] - bestScore[3] || score[4] - bestScore[4]
      : -1;
    if (comparison < 0) {
      best = selected;
      bestScore = score;
    }
  };
  // Larger formats can have millions of combinations. Keep a bounded pool of
  // promising partial lineups and compare complete lineups with the same score.
  if (ordered.length > 16) {
    const fixedTotal = fixedLevels.reduce((sum, level) => sum + level, 0);
    let partials = [{ next: 0, players: [] as BorrowCandidate[], rank: [] as number[] }];
    for (let size = 1; size <= vacancies; size++) {
      const partialTarget = fixedTotal + (targetTotal - fixedTotal) * size / vacancies;
      const next: typeof partials = [];
      for (const partial of partials) {
        for (let index = partial.next; index < ordered.length - (vacancies - size); index++) {
          const players = [...partial.players, ordered[index]];
          if (size === vacancies) consider(players);
          else next.push({ next: index + 1, players, rank: rank(players, partialTarget) });
        }
      }
      partials = next.sort((a, b) =>
        a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2] ||
        a.rank[3] - b.rank[3] || a.rank[4] - b.rank[4],
      ).slice(0, 512);
    }
    return best;
  }
  const visit = (start: number, selected: BorrowCandidate[]) => {
    if (selected.length === vacancies) {
      consider(selected);
      return;
    }
    for (let index = start; index <= ordered.length - (vacancies - selected.length); index++) {
      visit(index + 1, [...selected, ordered[index]]);
    }
  };
  visit(0, []);
  return best;
}
