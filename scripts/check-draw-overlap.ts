import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { OverlapWarning } from "../src/app/(app)/admin/sessions/[sessionId]/draw/overlap-warning";
import { generateDrawOptions } from "../src/domain/draw/balance";
import { generateDrawOptionsV3 } from "../src/domain/draw/balance-v3";
import { maxTeamOverlap, partitionDistance } from "../src/domain/draw/partition";
import { createRng } from "../src/domain/draw/random";

const roster = Array.from({ length: 18 }, (_, i) => {
  const overall = [5, 2, 2][i] ?? 3;
  return { id: String(i), overall, strength: overall, attack: 3, defense: 3, physical: 3, preferredRole: null };
});
const equal = roster.map((p) => ({ ...p, overall: 3, strength: 3 }));

for (const strategy of ["v2", "A", "C"] as const) {
  for (const scenario of ["forced", "equal", "panela"] as const) {
    const fixed = scenario === "panela";
    const generate = () => {
      const input = {
        players: scenario === "forced" ? roster : equal.slice(fixed ? 6 : 0),
        fixedTeam: fixed ? equal.slice(0, 6) : undefined,
        teamCount: fixed ? 2 : 3, teamSize: 6, optionsCount: 2, minDifference: 3, rng: createRng("bug05"),
      };
      return strategy === "v2" ? generateDrawOptions(input) : generateDrawOptionsV3({ ...input, strategy });
    };
    const result = generate();
    assert.deepEqual(generate(), result);
    const options = result.options.map(({ teams }, i) => {
      assert.deepEqual(teams.map((t) => t.length), [6, 6, 6]);
      assert.deepEqual(teams.flat().map((p) => p.id).sort(), roster.map((p) => p.id).sort());
      if (fixed) assert.deepEqual(teams[0], equal.slice(0, 6));
      return {
        id: String(i), label: String(i), balanceScore: null, votes: 0, voterNames: null,
        teams: teams.map((team, position) => ({
          position, id: String(position), name: "", color: null, strengthTotal: null,
          kind: fixed && position === 0 ? "BIRTHDAY" as const : "REGULAR" as const,
          players: team.map(({ id }) => ({ memberId: id, name: "", strength: null })),
        })),
      };
    });
    const [a, b] = options.map(({ teams }) => teams.slice(fixed ? 1 : 0)
      .map(({ players }) => players.map(({ memberId }) => memberId)));
    const distance = partitionDistance(a, b, true);
    const overlap = maxTeamOverlap(a, b);
    assert.equal(result.optionDistance, distance);
    assert.equal(result.maxTeamOverlap, overlap);
    assert.ok(distance >= 3);
    const draw = { options, optionDistance: distance, minOptionDifference: 3 };
    const html = renderToStaticMarkup(OverlapWarning({ draw, teamSize: 6 }));
    if (scenario === "equal") {
      assert.equal(overlap, 2);
      assert.equal(distance, 12);
      assert.equal(html, "");
    } else {
      assert.ok(overlap > 2);
      assert.ok(html.includes("diferentes: " + overlap + " (recomendado até 2)"));
      assert.ok(html.includes("opções: " + distance + " (mínimo exigido na geração: 3)"));
      assert.match(html, /Refazer sorteio/);
      assert.doesNotMatch(html, /<button|<form/);
    }
    console.log(strategy, scenario, { distance, overlap, scores: result.options.map((o) => o.balanceScore) });
  }
  const impossible = { players: equal.slice(0, 12), teamCount: 2, teamSize: 6,
    optionsCount: 2, minDifference: 7, rng: createRng("bug05") };
  assert.throws(() => strategy === "v2" ? generateDrawOptions(impossible)
    : generateDrawOptionsV3({ ...impossible, strategy }), /diferença mínima de 7/);
}
