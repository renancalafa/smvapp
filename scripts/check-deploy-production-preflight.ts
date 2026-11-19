/**
 * Local unit checks for production deploy preflight (no network, no deploy).
 *
 *   npm run check:deploy-production-preflight
 */
import {
  OFFICIAL_VERCEL_PROJECT_ID,
  OFFICIAL_VERCEL_PROJECT_NAME,
  ProductionDeploySafetyError,
  runDeployPreflight,
} from "../src/domain/deploy/production-deploy-safety";

const results: { name: string; ok: boolean; detail?: string }[] = [];

function check(name: string, fn: () => void) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    results.push({ name, ok: false, detail });
  }
}

function expectThrow(name: string, fn: () => void) {
  try {
    fn();
    results.push({ name, ok: false, detail: "expected throw" });
  } catch (error) {
    const ok = error instanceof ProductionDeploySafetyError;
    results.push({
      name,
      ok,
      detail: ok ? undefined : `wrong error: ${error instanceof Error ? error.message : error}`,
    });
  }
}

const officialLink = {
  projectId: OFFICIAL_VERCEL_PROJECT_ID,
  projectName: OFFICIAL_VERCEL_PROJECT_NAME,
};

const baseOk = {
  allowProductionDeploy: "I_UNDERSTAND",
  approvedCommitSha: "9fce312811fa81bebbb6eae73bbfecb11acc00dd",
  headCommitSha: "9fce312811fa81bebbb6eae73bbfecb11acc00dd",
  gitStatusPorcelain: "",
  projectLink: officialLink,
  execute: false,
  productionTarget: true,
};

expectThrow("rejects missing authorization", () =>
  runDeployPreflight({ ...baseOk, allowProductionDeploy: undefined }),
);
expectThrow("rejects wrong authorization", () =>
  runDeployPreflight({ ...baseOk, allowProductionDeploy: "yes" }),
);
expectThrow("rejects dirty worktree", () =>
  runDeployPreflight({ ...baseOk, gitStatusPorcelain: " M package.json\n" }),
);
expectThrow("rejects missing commit", () =>
  runDeployPreflight({ ...baseOk, approvedCommitSha: undefined }),
);
expectThrow("rejects mismatched commit", () =>
  runDeployPreflight({
    ...baseOk,
    approvedCommitSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  }),
);
expectThrow("rejects missing project link", () =>
  runDeployPreflight({ ...baseOk, projectLink: null }),
);
expectThrow("rejects wrong project id", () =>
  runDeployPreflight({
    ...baseOk,
    projectLink: {
      projectId: "prj_F0rKLJ68wRXVdU6CTcyzfdhqm510",
      projectName: "smvapp-balance-strategy-ac-release-wt",
    },
  }),
);
expectThrow("rejects wrong project name", () =>
  runDeployPreflight({
    ...baseOk,
    projectLink: {
      projectId: OFFICIAL_VERCEL_PROJECT_ID,
      projectName: "smvapp-balance-strategy-ac-release-wt",
    },
  }),
);
expectThrow("rejects non-production target", () =>
  runDeployPreflight({ ...baseOk, productionTarget: false }),
);

check("accepts clean official preflight", () => {
  const result = runDeployPreflight(baseOk);
  if (!result.ok) throw new Error("expected ok");
  if (result.projectId !== OFFICIAL_VERCEL_PROJECT_ID) throw new Error("bad id");
});

check("accepts short/long sha prefix match", () => {
  runDeployPreflight({
    ...baseOk,
    approvedCommitSha: "9fce312",
    headCommitSha: "9fce312811fa81bebbb6eae73bbfecb11acc00dd",
  });
});

for (const r of results) {
  console.log(`${r.ok ? "ok  " : "FAIL"} ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} verificações passaram.`);
process.exit(failed.length > 0 ? 1 : 0);
