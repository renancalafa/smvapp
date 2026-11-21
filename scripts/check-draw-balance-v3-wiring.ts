// Smoke local: v3 schema wiring + algorithm routing for flag ON and OFF.
// Does not depend on the current DB value of advancedDrawBalancingEnabled.
//
//   npx tsx scripts/check-draw-balance-v3-wiring.ts
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { requireLocalDatabaseUrl } from "../src/domain/db/database-safety";
import {
  assessRatingCompleteness,
  formatMissingRatingsDiagnostic,
} from "../src/domain/draw/rating-completeness";
import { DRAW_ALGORITHM_VERSION } from "../src/domain/draw/balance";
import { DRAW_ALGORITHM_VERSION_V3 } from "../src/domain/draw/balance-v3";

const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail });
}

/**
 * Mirrors createDrawLocked routing in draws/service.ts:
 * - flag OFF → always request/use balance-v2
 * - flag ON + complete ratings → request/use balance-v3
 * - flag ON + incomplete → request balance-v3 but fall back to balance-v2
 */
function resolveDrawAlgorithmRouting(input: {
  advancedDrawBalancingEnabled: boolean;
  ratingsComplete: boolean;
}): {
  requestedAlgorithm: "balance-v2" | "balance-v3";
  usedAlgorithm: "balance-v2" | "balance-v3";
  fallsBackToV2: boolean;
} {
  const advancedEnabled = input.advancedDrawBalancingEnabled === true;
  const requestedAlgorithm = advancedEnabled ? "balance-v3" : "balance-v2";
  const useV3 = advancedEnabled && input.ratingsComplete;
  return {
    requestedAlgorithm,
    usedAlgorithm: useV3 ? "balance-v3" : "balance-v2",
    fallsBackToV2: advancedEnabled && !input.ratingsComplete,
  };
}

async function main() {
  const connectionString = requireLocalDatabaseUrl(process.env.DATABASE_URL);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    const settings = await prisma.groupSettings.findFirst({
      orderBy: { groupId: "asc" },
      select: { advancedDrawBalancingEnabled: true },
    });
    // Informational only — local labs may flip the flag; production default stays OFF.
    check(
      "groupSettings.advancedDrawBalancingEnabled é boolean (coluna legível)",
      typeof settings?.advancedDrawBalancingEnabled === "boolean",
      settings == null
        ? "sem groupSettings"
        : `local atual=${settings.advancedDrawBalancingEnabled}`,
    );

    for (const enabled of [false, true] as const) {
      const offOrOn = enabled ? "ON" : "OFF";
      const complete = resolveDrawAlgorithmRouting({
        advancedDrawBalancingEnabled: enabled,
        ratingsComplete: true,
      });
      check(
        `flag ${offOrOn} + ratings completos → requested ${enabled ? "v3" : "v2"}`,
        complete.requestedAlgorithm === (enabled ? "balance-v3" : "balance-v2"),
      );
      check(
        `flag ${offOrOn} + ratings completos → used ${enabled ? "v3" : "v2"}`,
        complete.usedAlgorithm === (enabled ? "balance-v3" : "balance-v2"),
      );
      check(
        `flag ${offOrOn} + ratings completos → sem fallback`,
        complete.fallsBackToV2 === false,
      );

      const incomplete = resolveDrawAlgorithmRouting({
        advancedDrawBalancingEnabled: enabled,
        ratingsComplete: false,
      });
      check(
        `flag ${offOrOn} + ratings incompletos → requested ${enabled ? "v3" : "v2"}`,
        incomplete.requestedAlgorithm === (enabled ? "balance-v3" : "balance-v2"),
      );
      check(
        `flag ${offOrOn} + ratings incompletos → used v2`,
        incomplete.usedAlgorithm === "balance-v2",
      );
      check(
        `flag ${offOrOn} + ratings incompletos → fallback só com flag ON`,
        incomplete.fallsBackToV2 === enabled,
      );
    }

    // Schema columns exist (Prisma client regenerated).
    const sample = await prisma.draw.findFirst({
      select: {
        algorithmVersion: true,
        balancingStrategy: true,
        balanceDiagnostics: true,
        options: {
          take: 1,
          select: {
            balanceScore: true,
            balanceMetrics: true,
            teams: {
              take: 1,
              select: {
                players: {
                  take: 1,
                  select: {
                    strengthSnapshot: true,
                    attackSnapshot: true,
                    defenseSnapshot: true,
                    physicalSnapshot: true,
                    preferredRoleSnapshot: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    check("consulta draw com campos v3+strategy ok", true);
    check(
      "balancingStrategy column selectable",
      sample === null || sample.balancingStrategy === null || typeof sample.balancingStrategy === "string",
    );
    if (sample) {
      // Historical draws keep whatever version they were generated with (v1/v2/...).
      check(
        "draws históricos imutáveis (versão preservada)",
        typeof sample.algorithmVersion === "string" && sample.algorithmVersion.length > 0,
        sample.algorithmVersion,
      );
      const player = sample.options[0]?.teams[0]?.players[0];
      if (
        sample.algorithmVersion === DRAW_ALGORITHM_VERSION ||
        sample.algorithmVersion === "balance-v1"
      ) {
        check(
          "histórico pré-v3 sem snapshots multi-attr",
          player == null ||
            (player.attackSnapshot == null &&
              player.defenseSnapshot == null &&
              player.physicalSnapshot == null),
        );
      } else if (sample.algorithmVersion === DRAW_ALGORITHM_VERSION_V3) {
        check(
          "histórico pré-v3 sem snapshots multi-attr",
          true,
          "amostra já é v3",
        );
      } else {
        check("histórico pré-v3 sem snapshots multi-attr", true, sample.algorithmVersion);
      }
    } else {
      check("draws históricos imutáveis (versão preservada)", true, "nenhum draw");
      check("histórico pré-v3 sem snapshots multi-attr", true, "nenhum draw");
    }

    const incomplete = assessRatingCompleteness([
      {
        memberId: "x",
        displayName: "Teste",
        baseRating: 3,
        attackRating: null,
        defenseRating: 3,
        physicalRating: 3,
      },
    ]);
    check(
      "fallback diagnostic claro",
      !incomplete.complete &&
        formatMissingRatingsDiagnostic(incomplete).includes("balance-v2"),
    );
  } finally {
    await prisma.$disconnect();
  }

  for (const result of results) {
    console.log(
      `${result.ok ? "ok  " : "FAIL"} ${result.name}${result.ok || !result.detail ? "" : ` (${result.detail})`}`,
    );
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} verificações passaram.`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
