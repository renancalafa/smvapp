import assert from "node:assert/strict";
import { generateDrawOptions, planDraw } from "../src/domain/draw/balance";
import { generateDrawOptionsV3 } from "../src/domain/draw/balance-v3";
import { partitionDistance } from "../src/domain/draw/partition";
import { createRng } from "../src/domain/draw/random";
import { selectBorrowers } from "../src/domain/match/borrowing";

for (const teamSize of [3, 5, 6]) {
  for (let count = 3 * teamSize; count <= 4 * teamSize; count++) {
    const plan = planDraw({ participants: count, teamSize, officialIncompleteTeam: true, overflowMode: "FLEXIBLE_ROTATION" });
    assert.ok(plan.ok);
    assert.equal(plan.rotatorsRequired, 0);
    const players = Array.from({ length: count }, (_, index) => {
      const level = index % 5 + 1;
      return { id: String(index), strength: level, overall: level, attack: level, defense: level, physical: level, preferredRole: "VERSATILE" as const };
    });
    const config = { players, teamSize, teamCount: plan.teamCount, incompleteSize: plan.incompleteSize, optionsCount: 2, minDifference: 3 };
    const expectedSizes: number[] = Array(plan.teamCount).fill(teamSize);
    expectedSizes[expectedSizes.length - 1] = plan.incompleteSize ?? teamSize;
    for (const result of [
      generateDrawOptions({ ...config, rng: createRng(`v2-${count}`) }),
      generateDrawOptionsV3({ ...config, rng: createRng(`v3-${count}`), strategy: "A" }),
    ]) {
      assert.equal(result.options.length, 2);
      for (const { teams } of result.options) {
        assert.deepEqual(teams.map((team) => team.length), expectedSizes);
        assert.equal(new Set(teams.flat().map(({ id }) => id)).size, count);
      }
      const [a, b] = result.options.map(({ teams }): string[][] => teams.map((team): string[] => team.map(({ id }) => id)));
      assert.ok(partitionDistance(a, b, true) >= 3);
    }
  }
}

const candidates = [1, 2, 5, 5, 4].map((level, index) => ({
  level, memberId: String(index), homeTeamId: "resting", turns: index === 2 ? 2 : 0, lastTurn: index === 2 ? 2 : 0,
}));
assert.deepEqual(selectBorrowers(candidates, 3, [3, 4], 15).map(({ memberId }) => memberId), ["0", "1", "3"]);
assert.deepEqual(selectBorrowers(candidates, 6, [], 15), []);
const largePool = Array.from({ length: 24 }, (_, i) => ({
  memberId: String(i).padStart(2, "0"), homeTeamId: "resting", level: i % 5 + 1, turns: i % 2, lastTurn: 0,
}));
const largeSelection = selectBorrowers(largePool, 11, [3], 36);
assert.equal(new Set(largeSelection.map(({ memberId }) => memberId)).size, 11);
assert.deepEqual(selectBorrowers([...largePool].reverse(), 11, [3], 36), largeSelection);
const panelaRoster = Array.from({ length: 17 }, (_, index) => {
  const level = index % 5 + 1;
  return { id: String(index), strength: level, overall: level, attack: level, defense: level, physical: level, preferredRole: null };
});
const fixedTeam = panelaRoster.slice(0, 5);
const panelaConfig = { fixedTeam, players: panelaRoster.slice(5), teamCount: 3, teamSize: 5, incompleteSize: 2,
  optionsCount: 2, minDifference: 3 };
for (const result of [
  generateDrawOptions({ ...panelaConfig, rng: createRng("panela-v2") }),
  generateDrawOptionsV3({ ...panelaConfig, rng: createRng("panela-v3"), strategy: "C" }),
]) {
  for (const { teams } of result.options) {
    assert.deepEqual(teams[0], fixedTeam);
    assert.deepEqual(teams.map((team) => team.length), [5, 5, 5, 2]);
  }
}
assert.deepEqual(planDraw({ participants: 17, teamSize: 5, overflowMode: "FLEXIBLE_ROTATION" }),
  { ok: true, teamCount: 3, rotatorsRequired: 2 });
console.log("Official Rotativos formation, diversity, combination balance, fairness, and legacy planning passed.");
