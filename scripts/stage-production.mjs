import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkReleasePreflight } from "./check-release-preflight.mjs";
import { githubStageApi, readStageArtifact, verifyStageDispatch } from "./read-stage-artifact.mjs";
import { extractVerifiedPayload } from "./release-prebuilt-payload.mjs";
import { deploymentHost, deploymentIdPattern, readUploadResult } from "./stage-upload-result.mjs";
import {
  OFFICIAL_VERCEL_PROJECT_ID, OFFICIAL_VERCEL_PROJECT_NAME, runDeployPreflight,
} from "../src/domain/deploy/production-deploy-safety.ts";

const orgId = "team_YLX0Y7AJ4v2MR6OvzLQsIFNG";
const aliases = ["smvapp-orcin.vercel.app", "smvapp-renan-calafanges-projects.vercel.app"];
const baseline = { id: "dpl_GbKTQ1rv5pF6PPmZfE6o5QPfniav", sha: "e40bbdf91ce62af06cf4dafe2dbb27f03b5279ef" };
export const cliVersion = "69.2.0";
const shaPattern = /^[0-9a-f]{40}$/;
const attemptPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function requireEvidence(condition, message) {
  if (!condition) throw new Error(message);
}

function productionDeployment(deployment) {
  requireEvidence(deploymentIdPattern.test(deployment.id ?? "") &&
    deployment.projectId === OFFICIAL_VERCEL_PROJECT_ID &&
    deployment.target === "production" && deployment.readyState === "READY",
  "Vercel did not identify a READY production deployment for the official project.");
  return deployment;
}

function runtimeKeys(deployment) {
  const keys = deployment.env;
  requireEvidence(Array.isArray(keys) && keys.includes("DATABASE_URL") &&
    keys.every((key) => typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) &&
    new Set(keys).size === keys.length, "Production runtime key evidence is missing or ambiguous.");
  return [...keys].sort().join("\n");
}

export function stageArgs({ sha, tree, attempt, configDirectory }) {
  requireEvidence(typeof attempt === "string" && attempt.length === 36 && attemptPattern.test(attempt),
    "Missing or invalid upload attempt ID.");
  return [
    "deploy", "--prebuilt", "--prod", "--skip-domain", "--non-interactive", "--json",
    "--global-config", configDirectory,
    "--project", OFFICIAL_VERCEL_PROJECT_ID,
    "--meta", `smvCandidateSha=${sha}`,
    "--meta", `smvSourceTree=${tree}`,
    "--meta", `smvStageAttempt=${attempt}`,
  ];
}

export async function stageProduction({ env, git, api, revalidate, upload, attempt = randomUUID() }) {
  verifyStageDispatch(env);
  requireEvidence(env.SMV_STAGE_REQUESTED === "true", "Explicit staging request is required.");
  const sha = env.RELEASE_COMMIT_SHA;
  requireEvidence(sha?.length === 40 && shaPattern.test(sha) &&
    sha === env.GITHUB_SHA && sha === git(["rev-parse", "HEAD"]), "Staging requires the exact workflow commit.");
  requireEvidence(env.VERCEL_TOKEN && env.VERCEL_PROJECT_ID === OFFICIAL_VERCEL_PROJECT_ID &&
    env.VERCEL_ORG_ID === orgId, "Official Vercel staging credentials or identifiers are unavailable.");
  runDeployPreflight({
    allowProductionDeploy: env.SMV_ALLOW_PRODUCTION_DEPLOY,
    approvedCommitSha: sha, headCommitSha: sha,
    gitStatusPorcelain: git(["status", "--porcelain=v1", "--untracked-files=all"]),
    projectLink: { projectId: env.VERCEL_PROJECT_ID, projectName: OFFICIAL_VERCEL_PROJECT_NAME, orgId },
    execute: true, productionTarget: true,
  });

  const tree = git(["rev-parse", "HEAD^{tree}"]);
  requireEvidence(shaPattern.test(tree), "Candidate source tree is unavailable.");
  const project = await api(`/v9/projects/${OFFICIAL_VERCEL_PROJECT_ID}`);
  requireEvidence(project.id === OFFICIAL_VERCEL_PROJECT_ID && project.name === OFFICIAL_VERCEL_PROJECT_NAME &&
    project.accountId === orgId && project.commandForIgnoringBuildStep === "exit 0" &&
    !project.rootDirectory && project.framework === "nextjs",
  "Official project, owner, build-ignore setting, or application root could not be verified.");

  const checkAliases = async (expectedKeys) => {
    const results = await Promise.allSettled(aliases.map(async (alias) => {
      let deployment;
      try {
        deployment = productionDeployment(await api(`/v13/deployments/${alias}`));
      } catch {
        throw new Error(`Unable to verify production alias ${alias}.`);
      }
      requireEvidence(deployment.id === baseline.id && deployment.meta?.gitCommitSha === baseline.sha,
        `Production alias ${alias} drifted from the approved baseline deployment and SHA.`);
      const keys = runtimeKeys(deployment);
      requireEvidence(expectedKeys === undefined || keys === expectedKeys,
        `Runtime key evidence changed for production alias ${alias}.`);
      return keys;
    }));
    const errors = results.filter(({ status }) => status === "rejected").map(({ reason }) => reason);
    if (errors.length) throw new AggregateError(errors, errors.map(({ message }) => message).join(" "));
    requireEvidence(results[0].value === results[1].value, "Production aliases report different runtime environment keys.");
    return results[0].value;
  };

  async function readRuntimeRevision() {
    const response = await api(`/v10/projects/${OFFICIAL_VERCEL_PROJECT_ID}/env?decrypt=false`);
    requireEvidence(Array.isArray(response.envs) && !response.pagination?.next,
      "Production environment metadata is unavailable or incomplete.");
    const entries = response.envs.filter(({ target }) => Array.isArray(target) && target.includes("production"));
    requireEvidence(entries.filter(({ key }) => key === "DATABASE_URL").length === 1 &&
      entries.every(({ id, key, updatedAt, createdAt }) => typeof id === "string" && typeof key === "string" &&
        Number.isFinite(updatedAt ?? createdAt)), "Production environment configuration is ambiguous.");
    return entries.map(({ key, id, updatedAt, createdAt }) => JSON.stringify([key, id, updatedAt ?? createdAt])).sort().join("\n");
  }

  const liveRuntimeKeys = await checkAliases();
  const runtimeRevision = await readRuntimeRevision();
  for (const [path, type] of [["prisma/schema.prisma", "blob"], ["prisma/migrations", "tree"]]) {
    const oldObject = `${baseline.sha}:${path}`;
    const newObject = `${sha}:${path}`;
    requireEvidence(git(["cat-file", "-t", oldObject]) === type && git(["cat-file", "-t", newObject]) === type &&
      git(["rev-parse", oldObject]) === git(["rev-parse", newObject]),
    `Staging blocked by an unverifiable or changed ${path}. Handle migrations separately.`);
  }
  requireEvidence(await checkAliases() === liveRuntimeKeys, "Production runtime key evidence changed during preflight.");
  requireEvidence(await readRuntimeRevision() === runtimeRevision, "Production environment metadata changed before upload.");
  await revalidate();

  let verified;
  let failure;
  let cliIssue;
  let reference;
  let state = "indeterminate";
  try {
    const result = readUploadResult(await upload({ sha, tree, attempt }));
    if (result.issue) cliIssue = new Error(result.issue);
    if (result.didNotStart) {
      state = "failed";
      throw new Error("Upload process did not start.");
    }
    requireEvidence(!result.ambiguous, `CLI output contains conflicting deployment identifiers: ${result.references.join(", ")}.`);
    reference = result.id ?? result.host;
    requireEvidence(reference && reference !== baseline.id && !aliases.includes(result.host),
      "The CLI did not return a distinct deployment ID or URL.");
    const staged = await api(`/v13/deployments/${reference}`);
    requireEvidence(staged && deploymentIdPattern.test(staged.id ?? "") && staged.id !== baseline.id &&
      (!result.id || staged.id === result.id) && (!result.host || deploymentHost(staged.url) === result.host) &&
      staged.projectId === OFFICIAL_VERCEL_PROJECT_ID && staged.target === "production" && staged.source === "cli" &&
      staged.meta?.smvCandidateSha === sha && staged.meta?.smvSourceTree === tree &&
      staged.meta?.smvStageAttempt === attempt,
    "Vercel did not verify a distinct official project deployment for this upload attempt.");
    reference = staged.id;
    if (["ERROR", "CANCELED"].includes(staged.readyState)) {
      state = "failed";
      throw new Error(`Vercel confirmed terminal deployment state ${staged.readyState}.`);
    }
    requireEvidence(staged.readyState === "READY", "Vercel did not confirm READY for this upload attempt.");
    requireEvidence(staged.readySubstate === "STAGED" && staged.aliasAssigned === false &&
      (staged.alias === undefined || (Array.isArray(staged.alias) && !staged.alias.some((alias) => aliases.includes(alias)))),
    "Vercel did not confirm promotion-pending state for this upload attempt.");
    requireEvidence(runtimeKeys(staged) === liveRuntimeKeys,
      "Staged runtime environment keys differ from the approved production baseline.");
    state = "staged";
    verified = { state, id: staged.id, sha, tree, baselineId: baseline.id,
      ...(cliIssue ? { uploadWarning: cliIssue.message } : {}) };
  } catch (error) {
    failure = error;
  }
  const checks = await Promise.allSettled([
    checkAliases(liveRuntimeKeys),
    readRuntimeRevision().then((revision) => requireEvidence(revision === runtimeRevision, "Production environment metadata changed after upload.")),
  ]);
  const errors = checks.filter(({ status }) => status === "rejected").map(({ reason }) => reason);
  if (failure || errors.length) {
    const issues = [cliIssue, failure, ...errors].filter(Boolean);
    const result = new AggregateError(issues,
      `Upload outcome: ${state === "staged" ? "staged, but post-upload verification blocked" : state}.` +
      (reference ? ` Deployment reference: ${reference}.` : "") + ` Upload attempt: ${attempt}.` +
      ` ${issues.map(({ message }) => message).join(" ")} No automatic retry. Check Vercel deployment and alias history before another attempt.`);
    result.state = state;
    result.deploymentReference = reference;
    result.attempt = attempt;
    throw result;
  }
  return verified;
}

export function verifyNativeCli(directory) {
  try {
    const toolchain = realpathSync(directory);
    const executable = join(toolchain, "node_modules/@vercel/vc-native-linux-x64/bin/vercel");
    const launcher = join(toolchain, "node_modules/vercel/dist/vc.js");
    const verifier = join(toolchain, "verify.mjs");
    requireEvidence([executable, launcher, verifier].every((file) => realpathSync(file) === file),
      "Unexpected link in Vercel CLI toolchain.");
    const checkedInVerifier = new URL("../tools/vercel-cli/verify.mjs", import.meta.url);
    requireEvidence(readFileSync(verifier).equals(readFileSync(checkedInVerifier)),
      "Unexpected Vercel CLI verifier.");
    execFileSync(process.execPath, [verifier, "linux-x64"], {
      cwd: toolchain,
      env: {},
      stdio: "ignore",
      timeout: 10_000,
    });
    return executable;
  } catch {
    throw new Error("Locked Vercel CLI integrity verification failed.");
  }
}

const STAGING_EXECUTION_ENABLED = false;

export function prebuiltUploadCommand({ executable, candidateDirectory, configDirectory, controllerDirectory, env, sha, tree, attempt }) {
  const candidate = realpathSync(candidateDirectory);
  const independent = [executable, configDirectory, controllerDirectory].map((file) => realpathSync(file));
  const isInside = (parent, file) => {
    const rel = relative(parent, file);
    return rel === "" || (!isAbsolute(rel) && !rel.startsWith(".." + sep) && rel !== "..");
  };
  for (const location of independent) {
    requireEvidence(!isInside(candidate, location) && !isInside(location, candidate),
      "Uploader files must be independent of the extracted artifact.");
  }
  return {
    executable: independent[0],
    args: stageArgs({ sha, tree, attempt, configDirectory: independent[1] }),
    options: {
      cwd: candidate, encoding: "utf8", timeout: 900_000, maxBuffer: 16 * 1024 * 1024,
      env: {
        PATH: "/usr/bin:/bin", HOME: independent[1], TMPDIR: independent[1], CI: "true",
        VERCEL_TOKEN: env.VERCEL_TOKEN, VERCEL_PROJECT_ID: env.VERCEL_PROJECT_ID,
        VERCEL_ORG_ID: env.VERCEL_ORG_ID, VERCEL_TELEMETRY_DISABLED: "1",
      },
    },
  };
}

async function main() {
  if (!STAGING_EXECUTION_ENABLED) throw new Error("Phase 3.4 staging execution is disabled.");
  const env = process.env;
  verifyStageDispatch(env);
  requireEvidence(env.SMV_STAGE_REQUESTED === "true", "Explicit staging request is required.");
  requireEvidence(process.platform === "linux" && process.arch === "x64", "Staging requires Linux x64.");
  const controllerDirectory = fileURLToPath(new URL("../", import.meta.url));
  const git = (args) => execFileSync("git", args, {
    cwd: controllerDirectory, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    env: { PATH: "/usr/bin:/bin" },
  }).trim();
  const github = githubStageApi(env.GITHUB_TOKEN);
  const revalidate = () => checkReleasePreflight({
    ref: env.GITHUB_REF, candidate: env.RELEASE_COMMIT_SHA, workflowSha: env.GITHUB_SHA,
    repositoryId: Number(env.GITHUB_REPOSITORY_ID), git, api: github.api,
  });
  async function api(path) {
    const response = await fetch(`https://api.vercel.com${path}`, {
      headers: { Authorization: `Bearer ${env.VERCEL_TOKEN}`, Accept: "application/json" },
      redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    requireEvidence(response.ok, `Vercel metadata request failed with HTTP ${response.status}.`);
    return response.json();
  }

  const evidence = await revalidate();
  const handoff = await readStageArtifact({ env, commit: evidence.candidate, tree: evidence.tree, ...github });
  const working = mkdtempSync(join(env.RUNNER_TEMP, "smv-stage-"));
  let verified;
  let stagingFailure;
  try {
    const candidateDirectory = join(working, "candidate");
    const configDirectory = join(working, "cli-config");
    extractVerifiedPayload(handoff, candidateDirectory);
    mkdirSync(configDirectory, { mode: 0o700 });
    const upload = ({ sha, tree, attempt }) => {
      requireEvidence(sha === evidence.candidate && tree === evidence.tree, "Candidate no longer matches verified artifact.");
      const executable = verifyNativeCli(join(env.RUNNER_TEMP, "smv-vercel-cli"));
      const command = prebuiltUploadCommand({ executable, candidateDirectory, configDirectory, controllerDirectory, env, sha, tree, attempt });
      return spawnSync(command.executable, command.args, command.options);
    };
    verified = await stageProduction({ env, git, api, upload, revalidate });
  } catch (error) {
    stagingFailure = error;
    throw error;
  } finally {
    try {
      rmSync(working, { recursive: true, force: true });
    } catch (cleanupError) {
      const cleanupMessage = "Unable to clean the isolated staging workspace.";
      const context = stagingFailure?.message ??
        (verified ? `Staged ${verified.id}. No automatic retry.` : "");
      throw new AggregateError([stagingFailure, cleanupError].filter(Boolean),
        [context, cleanupMessage].filter(Boolean).join(" "));
    }
  }
  const summary = `Staged ${verified.id} from candidate ${verified.sha} (Git tree ${verified.tree}). Both live aliases still resolve to ${verified.baselineId}. Candidate metadata was supplied by the uploader. Runtime key names matched the live artifact.`;
  console.log(summary);
  if (verified.uploadWarning) console.warn(`Recovered staging through verified API evidence. ${verified.uploadWarning}`);
  if (env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import("node:fs");
    appendFileSync(env.GITHUB_STEP_SUMMARY, summary + "\n");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    let message = error instanceof Error ? error.message : "Staging verification failed.";
    for (const credential of [process.env.VERCEL_TOKEN, process.env.GITHUB_TOKEN]) {
      if (credential) message = message.split(credential).join("[redacted]");
    }
    console.error(message);
    process.exitCode = 1;
  });
}
