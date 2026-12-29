// Comparação de opções de sorteio como partições (docs/architecture.md, "Diversidade
// entre opções de sorteio"). Nomes, cores e ordem dos times não importam.

/** Um time é a lista de ids dos jogadores; uma opção é a lista de times comparados. */
export type Partition = readonly (readonly string[])[];

function permutations(n: number): number[][] {
  if (n <= 1) return [[...Array(n).keys()]];
  const result: number[][] = [];
  for (const rest of permutations(n - 1)) {
    for (let position = 0; position <= rest.length; position++) {
      result.push([...rest.slice(0, position), n - 1, ...rest.slice(position)]);
    }
  }
  return result;
}

/** Matriz M[i][j] = |a_i ∩ b_j|; cores/ordem dos times não importam. */
export function teamOverlapMatrix(a: Partition, b: Partition): number[][] {
  if (a.length !== b.length) throw new Error("As opções precisam ter a mesma quantidade de times.");
  const teamOf = new Map<string, number>();
  b.forEach((team, index) => team.forEach((id) => teamOf.set(id, index)));
  return a.map((team) => {
    const row = new Array<number>(b.length).fill(0);
    for (const id of team) {
      const index = teamOf.get(id);
      if (index === undefined) throw new Error("As opções precisam ter os mesmos jogadores.");
      row[index]++;
    }
    return row;
  });
}

/**
 * Menor número de jogadores que precisam mudar de time para transformar `a` em `b`,
 * no melhor pareamento entre os times: N − max_σ Σ |a_i ∩ b_σ(i)|. Força bruta sobre
 * as permutações (até 4 times = 24).
 */
export function partitionDistance(a: Partition, b: Partition, preserveTeamSizes = false): number {
  const overlap = teamOverlapMatrix(a, b);
  const total = a.reduce((sum, team) => sum + team.length, 0);
  let best = 0;
  for (const sigma of permutations(a.length)) {
    if (preserveTeamSizes && sigma.some((j, i) => a[i].length !== b[j].length)) continue;
    const matched = sigma.reduce((sum, j, i) => sum + overlap[i][j], 0);
    if (matched > best) best = matched;
  }
  return total - best;
}

/**
 * Maior interseção entre qualquer time de `a` e qualquer time de `b` (independente de
 * cor/posição). Com times de 5, o limite de 40% é 2.
 */
export function maxTeamOverlap(a: Partition, b: Partition): number {
  const overlap = teamOverlapMatrix(a, b);
  let max = 0;
  for (const row of overlap) {
    for (const value of row) {
      if (value > max) max = value;
    }
  }
  return max;
}

/**
 * Teto recomendado de sobreposição cruzada entre opções para times regulares (≥5): floor(40% ×
 * teamSize) → 2 com times de 5. Em formatos menores (fixtures de teste), retorna
 * `null` e só vale a `partitionDistance` mínima.
 */
export function maxAllowedTeamOverlap(teamSize: number): number | null {
  if (teamSize < 1) throw new Error("teamSize inválido.");
  if (teamSize < 5) return null;
  return Math.floor(teamSize * 0.4);
}

/** Forma canônica para deduplicar candidatos: ids ordenados por time, times ordenados. */
export function canonicalKey(partition: Partition): string {
  return partition
    .map((team) => [...team].sort().join(","))
    .sort()
    .join("|");
}

/** Keep the original ranked anchor order. Only retry without the advisory cap. */
export function selectRankedOptions<T>(
  ranked: T[],
  partition: (candidate: T) => Partition,
  count: number,
  minimum: number,
  recommended: number | null,
): T[] | null {
  if (count === 1) return ranked.slice(0, 1);
  const partitions = ranked.map(partition);
  for (const limit of recommended === null ? [null] : [recommended, null]) {
    for (let i = 0; i < ranked.length; i++) {
      const selected = [i];
      // For pairs, earlier anchors already checked the reverse ordering.
      for (let j = count === 2 ? i + 1 : 0; j < ranked.length; j++) {
        if (i === j) continue;
        if (selected.every((k) =>
          (limit === null || maxTeamOverlap(partitions[k], partitions[j]) <= limit) &&
          partitionDistance(partitions[k], partitions[j], true) >= minimum
        )) {
          selected.push(j);
          if (selected.length === count) return selected.map((index) => ranked[index]);
        }
      }
    }
  }
  return null;
}
