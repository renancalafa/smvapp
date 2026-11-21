/** Group eligible teammates by Overall (1–5), highest first; names A→Z within each band. */

export type OverallBandPlayer = {
  memberId: string;
  name: string;
  overall: number;
};

export type OverallBand = {
  overall: number;
  label: string;
  players: OverallBandPlayer[];
};

function clampOverall(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(5, Math.max(1, Math.round(value)));
}

export function overallBandLabel(overall: number): string {
  const n = clampOverall(overall);
  return n === 1 ? "1 estrela" : `${n} estrelas`;
}

export function groupPlayersByOverall(
  players: readonly OverallBandPlayer[],
): OverallBand[] {
  const buckets = new Map<number, OverallBandPlayer[]>();
  for (const player of players) {
    const overall = clampOverall(player.overall);
    const list = buckets.get(overall) ?? [];
    list.push({ ...player, overall });
    buckets.set(overall, list);
  }

  const bands: OverallBand[] = [];
  for (let overall = 5; overall >= 1; overall--) {
    const list = buckets.get(overall);
    if (!list || list.length === 0) continue;
    list.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    bands.push({
      overall,
      label: overallBandLabel(overall),
      players: list,
    });
  }
  return bands;
}
