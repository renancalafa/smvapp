import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

function migration(folder) {
  return readFileSync(new URL("../prisma/migrations/" + folder + "/migration.sql", import.meta.url), "utf8");
}

const original = migration("20261122220000_mural_lamentacoes");
const correction = migration("20261125120000_mural_timestamp_instants");
const columns = [
  ["GameSession", "muralOpenedAt"],
  ["GameSession", "muralClosesAt"],
  ["MuralPost", "createdAt"],
  ["MuralPost", "updatedAt"],
  ["MuralPost", "deletedAt"],
  ["MuralReaction", "createdAt"],
  ["MuralReaction", "updatedAt"],
];

test("original migration content retains its known checksum", () => {
  const normalized = original.replace(/\r\n/g, "\n");
  const digest = createHash("sha256").update(normalized).digest("hex");
  assert.equal(digest, "77cf2e4b687a8fdeb1abadf70d4570b44ce5a36be5affea8ce35edf6341b18d8");
});

test("fresh replay accepts absent mapping and ignores NULL stored values", () => {
  assert.match(correction, /NULLIF\(current_setting\('smv\.mural_timestamp_mapping', true\), ''\),\s*'\[\]'/);
  assert.equal([...correction.matchAll(/WHERE stamps\.value IS NOT NULL/g)].length, 3);
  assert.match(correction, /LANGUAGE sql STABLE STRICT/);
});

test("populated replay rejects duplicates, missing, extra and stale mappings", () => {
  assert.match(correction, /PRIMARY KEY \(table_name, column_name, row_id\)/);
  assert.match(correction, /FULL JOIN pg_temp\.mural_timestamp_mapping AS reviewed\s+USING \(table_name, column_name, row_id\)\s+WHERE stored\.value IS DISTINCT FROM reviewed\.original_value/);
  assert.match(correction, /RAISE EXCEPTION 'Mural timestamp mapping must match every non-NULL stored value exactly'/);
  assert.match(correction, /AND reviewed\.original_value = source_value/);
  assert.ok(correction.indexOf("IN ACCESS EXCLUSIVE MODE;") < correction.indexOf("DO $validate$"));
  assert.ok(correction.indexOf("$validate$;") < correction.indexOf("DROP DEFAULT;"));
  assert.match(correction, /\bBEGIN;[\s\S]*\bCOMMIT;\s*$/);
});

test("every altered column has a matching validation entry and explicit conversion", () => {
  const validation = correction.slice(correction.indexOf("WITH stored AS"), correction.indexOf("FROM stored"));
  const validated = [];
  for (const branch of validation.split("UNION ALL")) {
    const [, table, alias] = branch.match(/FROM public\."(\w+)" AS (\w+)/);
    for (const match of branch.matchAll(/\('(\w+)', (\w+)\."(\w+)"\)/g)) {
      assert.equal(match[2], alias);
      assert.equal(match[1], match[3]);
      validated.push([table, match[1]]);
    }
  }
  assert.deepEqual(validated, columns);

  const altered = [...correction.matchAll(
    /ALTER COLUMN "(\w+)" TYPE timestamptz\(3\)\s+USING pg_temp\.mural_reviewed_instant\('(\w+)', '(\w+)', id, "(\w+)"\)/g,
  )].map(([, column, table, key, storedColumn]) => {
    assert.equal(key, column);
    assert.equal(storedColumn, column);
    return [table, column];
  });
  assert.deepEqual(altered, columns);
  assert.match(correction, /left\(utc_instant, -1\)::timestamp\(3\) AT TIME ZONE 'UTC'/);
  assert.doesNotMatch(correction, /::timestamptz|SET (?:LOCAL )?TIME\s*ZONE/i);
});

test("the two timestamp defaults are restored and column constraints are preserved", () => {
  for (const table of ["MuralPost", "MuralReaction"]) {
    const start = 'ALTER TABLE public."' + table + '" ALTER COLUMN "createdAt"';
    assert.ok(correction.includes(start + " DROP DEFAULT;"));
    assert.ok(correction.includes(start + " SET DEFAULT CURRENT_TIMESTAMP;"));
  }
  assert.doesNotMatch(correction, /(?:DROP|SET) NOT NULL|DROP (?:CONSTRAINT|COLUMN)/i);
});
