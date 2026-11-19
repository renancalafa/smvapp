/**
 * Official SMV production deploy wrapper (fail-closed).
 *
 * Preflight only (default):
 *   SMV_ALLOW_PRODUCTION_DEPLOY=I_UNDERSTAND npm run deploy:production -- --commit=<sha>
 *
 * Execute deploy (requires separate human approval in the conversation + --execute):
 *   SMV_ALLOW_PRODUCTION_DEPLOY=I_UNDERSTAND npm run deploy:production -- --commit=<sha> --execute
 *
 * Never creates Vercel projects. Never deploys preview. Never prints secrets.
 */
import { spawnSync } from "node:child_process";
import {
  OFFICIAL_PRODUCTION_URL,
  OFFICIAL_VERCEL_PROJECT_ID,
  OFFICIAL_VERCEL_PROJECT_NAME,
  ProductionDeploySafetyError,
  SMV_ALLOW_PRODUCTION_DEPLOY_ENV,
  readVercelProjectLink,
  runDeployPreflight,
} from "../src/domain/deploy/production-deploy-safety";

function argValue(name: string): string | undefined {
  const prefix = `${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (hit) return hit.slice(prefix.length);
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1] && !process.argv[idx + 1]!.startsWith("-")) {
    return process.argv[idx + 1];
  }
  return undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

function git(args: string[]): string {
  const result = spawnSync("git", args, { encoding: "utf8", shell: true });
  if (result.status !== 0) {
    throw new ProductionDeploySafetyError(
      `git ${args.join(" ")} falhou (fail-closed): ${(result.stderr || result.stdout || "").trim() || "sem saída"}`,
    );
  }
  return (result.stdout || "").trim();
}

function main() {
  const approvedCommit = argValue("--commit") || process.env.SMV_DEPLOY_COMMIT;
  const execute = hasFlag("--execute");
  // Preview explicitly rejected even if someone adds flags later.
  if (hasFlag("--preview") || hasFlag("--pre") || process.argv.includes("preview")) {
    throw new ProductionDeploySafetyError("Preview deploy proibido.");
  }

  const head = git(["rev-parse", "HEAD"]);
  const status = git(["status", "--porcelain"]);
  const link = readVercelProjectLink(process.cwd());

  const result = runDeployPreflight({
    allowProductionDeploy: process.env[SMV_ALLOW_PRODUCTION_DEPLOY_ENV],
    approvedCommitSha: approvedCommit,
    headCommitSha: head,
    gitStatusPorcelain: status,
    projectLink: link,
    execute,
    productionTarget: true,
  });

  console.log("Preflight OK");
  console.log(`  project: ${result.projectName} (${result.projectId})`);
  console.log(`  commit:  ${result.approvedCommitSha}`);
  console.log(`  url:     ${OFFICIAL_PRODUCTION_URL}`);
  console.log(`  execute: ${execute ? "yes" : "no (preflight only)"}`);

  if (!execute) {
    console.log(
      "Sem --execute: nenhum deploy foi feito. Para publicar (só com autorização humana): " +
        `SMV_ALLOW_PRODUCTION_DEPLOY=I_UNDERSTAND npm run deploy:production -- --commit=${result.approvedCommitSha} --execute`,
    );
    return;
  }

  // Re-assert official link immediately before spawn (TOCTOU-ish guard).
  const linkAgain = readVercelProjectLink(process.cwd());
  if (
    !linkAgain ||
    linkAgain.projectId !== OFFICIAL_VERCEL_PROJECT_ID ||
    linkAgain.projectName !== OFFICIAL_VERCEL_PROJECT_NAME
  ) {
    throw new ProductionDeploySafetyError(
      "Deploy abortado: .vercel/project.json mudou ou não aponta ao projeto oficial.",
    );
  }

  console.log("Executando: npx vercel deploy --prod --yes");
  const deploy = spawnSync("npx", ["vercel", "deploy", "--prod", "--yes"], {
    stdio: "inherit",
    shell: true,
    env: { ...process.env },
  });
  process.exit(deploy.status ?? 1);
}

try {
  main();
} catch (error) {
  const message =
    error instanceof ProductionDeploySafetyError
      ? error.message
      : error instanceof Error
        ? error.message
        : String(error);
  console.error(message);
  process.exit(1);
}
