import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkReleasePreflight } from "./check-release-preflight.mjs";
import { githubReleaseApi, readReleaseArtifact, verifyReleaseDispatch } from "./read-release-artifact.mjs";
import { extractVerifiedPayload } from "./release-prebuilt-payload.mjs";
import { deploymentHost, deploymentIdPattern, readUploadResult } from "./release-upload-result.mjs";
import { assertReleasePrivateKey, decryptReleasePayload } from "./release-artifact-cms.mjs";
import { assertApprovedPublicVapid, workflowPath } from "./release-prebuilt-handoff.mjs";
import { readRuntimeInventory, releaseNodeVersion, verifyDeploymentRuntime } from "./release-runtime-evidence.mjs";
import {
  OFFICIAL_VERCEL_PROJECT_ID, OFFICIAL_VERCEL_PROJECT_NAME, runDeployPreflight,
} from "../src/domain/deploy/production-deploy-safety.ts";

const orgId = "team_YLX0Y7AJ4v2MR6OvzLQsIFNG";
const aliases = ["smvapp-orcin.vercel.app", "smvapp-renan-calafanges-projects.vercel.app"];
export const cliVersion = "69.2.0";
const shaPattern = /^[0-9a-f]{40}$/;
const attemptPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function requireEvidence(condition, message) {
  if (!condition) throw new Error(message);
}

export function verifyProductionDispatch(env) {
  verifyReleaseDispatch(env);
  requireEvidence(env.SMV_RELEASE_REQUESTED === "true", "Explicit production release request is required.");
  requireEvidence(env.SMV_BUILD_PREBUILT === "false" && env.SMV_HANDOFF_MODE === "off",
    "Production release cannot build or run a handoff rehearsal.");
  requireEvidence(env.GITHUB_REF_PROTECTED === "true" && env.GITHUB_JOB === "production_release",
    "Production release requires the protected main workflow's production_release job.");
}

export async function verifyActiveProductionRun(env, api) {
  verifyProductionDispatch(env);
  await verifyActiveUploadRun(env, api, "production_release");
}

export function verifyPreviewDispatch(env) {
  verifyReleaseDispatch(env);
  requireEvidence(env.SMV_RELEASE_REQUESTED === "false" && env.SMV_BUILD_PREBUILT === "false" &&
    env.SMV_HANDOFF_MODE === "preview" && env.GITHUB_REF_PROTECTED === "true" &&
    env.GITHUB_JOB === "preview_release", "Preview upload requires explicit dispatch and the protected preview_release job.");
}

async function verifyActiveUploadRun(env, api, jobName) {
  const ids = [env.GITHUB_RUN_ID, env.GITHUB_RUN_ATTEMPT, env.GITHUB_REPOSITORY_ID];
  requireEvidence(ids.every((id) => typeof id === "string" && /^[1-9][0-9]*$/.test(id) &&
    Number.isSafeInteger(Number(id))), "Missing active production job identity.");
  const [runId, attempt, repositoryId] = ids.map(Number);
  const workflow = await api("/actions/workflows/release-preflight.yml");
  const run = await api(`/actions/runs/${runId}`);
  requireEvidence(workflow.path === workflowPath && workflow.state === "active" &&
    Number.isSafeInteger(workflow.id) && workflow.id > 0 && run.workflow_id === workflow.id &&
    run.id === runId && run.run_attempt === attempt && run.path === workflowPath &&
    run.event === "workflow_dispatch" && run.head_branch === "main" && run.head_sha === env.GITHUB_SHA &&
    run.repository?.id === repositoryId && run.head_repository?.id === repositoryId &&
    run.status === "in_progress", "GitHub did not verify an active official production workflow run.");

  const result = await api(`/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`);
  requireEvidence(Array.isArray(result.jobs) && result.jobs.length === result.total_count,
    "Production workflow job evidence is incomplete.");
  const jobs = result.jobs.filter(({ name }) => name === jobName);
  const [job] = jobs;
  requireEvidence(jobs.length === 1 && job.run_id === runId && job.run_attempt === attempt &&
    job.head_sha === env.GITHUB_SHA && job.status === "in_progress",
  `GitHub did not verify a running ${jobName} job for this attempt.`);
}

function productionDeployment(deployment) {
  requireEvidence(deploymentIdPattern.test(deployment.id ?? "") &&
    deployment.projectId === OFFICIAL_VERCEL_PROJECT_ID &&
    deployment.target === "production" && deployment.readyState === "READY",
  "Vercel did not identify a READY production deployment for the official project.");
  return deployment;
}

function targetArgs({ sha, tree, attempt, configDirectory }, target) {
  requireEvidence(typeof attempt === "string" && attempt.length === 36 && attemptPattern.test(attempt),
    "Missing or invalid upload attempt ID.");
  return [
    "deploy", "--prebuilt", ...target, "--non-interactive", "--json",
    "--global-config", configDirectory,
    "--project", OFFICIAL_VERCEL_PROJECT_ID,
    "--meta", `smvCandidateSha=${sha}`,
    "--meta", `smvSourceTree=${tree}`,
    "--meta", `smvReleaseAttempt=${attempt}`,
  ];
}

export const productionArgs = (options) => targetArgs(options, ["--prod"]);

const previewBindings = {
  DATABASE_URL: "postgresql://ci:ci@127.0.0.1:1/pelada_dev",
  PUSH_DISPATCH_ENABLED: "false",
};

export function previewArgs(options) {
  return [
    ...targetArgs(options, ["--environment", "preview"]),
    ...Object.entries(previewBindings).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
  ];
}

export function verifyPreviewIsolation(project, inventory, shared) {
  requireEvidence(project.id === OFFICIAL_VERCEL_PROJECT_ID && project.name === OFFICIAL_VERCEL_PROJECT_NAME &&
    project.accountId === orgId && project.nodeVersion === releaseNodeVersion &&
    project.framework === "nextjs" && !project.rootDirectory && project.commandForIgnoringBuildStep === "exit 0",
  "Official Preview project settings could not be verified.");
  requireEvidence(["all", "all_except_custom_domains"].includes(project.ssoProtection?.deploymentType),
    "Vercel Authentication must protect the generated Preview URL.");
  requireEvidence(!project.previewDeploymentsDisabled &&
    (project.protectionBypass == null || (typeof project.protectionBypass === "object" &&
      !Array.isArray(project.protectionBypass) && Object.keys(project.protectionBypass).length === 0)),
  "Preview is disabled or project protection bypass credentials may be injected into its runtime.");
  const excludesPreview = ({ target }) => Array.isArray(target) && target.length > 0 &&
    target.every((item) => item === "production" || item === "development");
  requireEvidence(Array.isArray(inventory.envs) && !inventory.pagination?.next && inventory.envs.every(excludesPreview) &&
    Array.isArray(shared.data) && shared.pagination && !shared.pagination.next && shared.data.every(excludesPreview),
  "Preview runtime inventory contains inherited bindings or incomplete scope evidence.");
}

export async function releasePreview({ env, git, api, revalidate, upload, verifyProtection, attempt = randomUUID() }) {
  verifyPreviewDispatch(env);
  const sha = env.RELEASE_COMMIT_SHA;
  const tree = git(["rev-parse", "HEAD^{tree}"]);
  requireEvidence(shaPattern.test(sha ?? "") && sha === env.GITHUB_SHA &&
    sha === git(["rev-parse", "HEAD"]) && shaPattern.test(tree) &&
    git(["status", "--porcelain=v1", "--untracked-files=all"]) === "", "Preview requires the exact clean candidate.");
  requireEvidence(env.VERCEL_TOKEN && env.VERCEL_PROJECT_ID === OFFICIAL_VERCEL_PROJECT_ID &&
    env.VERCEL_ORG_ID === orgId, "Official Vercel credentials or identifiers are unavailable.");
  const baseline = { id: env.SMV_BASELINE_ID, sha: env.SMV_BASELINE_SHA };
  requireEvidence(deploymentIdPattern.test(baseline.id ?? "") && shaPattern.test(baseline.sha ?? "") &&
    [releaseNodeVersion, "26.x"].includes(env.SMV_BASELINE_NODE_VERSION), "Invalid live baseline inputs.");
  const baselineTree = git(["rev-parse", `${baseline.sha}^{tree}`]);
  requireEvidence(shaPattern.test(baselineTree), "Production baseline source tree is unavailable.");
  verifyPrismaEquality(git, baseline.sha, sha);

  const checkIsolation = async () => {
    const [project, inventory, shared] = await Promise.all([
      api(`/v9/projects/${OFFICIAL_VERCEL_PROJECT_ID}`),
      api(`/v10/projects/${OFFICIAL_VERCEL_PROJECT_ID}/env?decrypt=false`),
      api(`/v1/env?projectId=${OFFICIAL_VERCEL_PROJECT_ID}&teamId=${orgId}`),
    ]);
    verifyPreviewIsolation(project, inventory, shared);
    return readRuntimeInventory(inventory);
  };
  const checkBaseline = async (keys) => {
    const results = await Promise.allSettled(aliases.map(async (alias) => {
      const deployment = productionDeployment(await api(`/v13/deployments/${alias}`));
      const sources = [deployment.gitSource?.sha, deployment.meta?.gitCommitSha,
        deployment.meta?.smvCandidateSha].filter((value) => value !== undefined);
      requireEvidence(deployment.id === baseline.id && sources.length > 0 &&
        sources.every((source) => source === baseline.sha) &&
        (deployment.meta?.smvSourceTree === undefined
          ? !deployment.meta?.smvCandidateSha : deployment.meta.smvSourceTree === baselineTree),
      `Production alias ${alias} differs from the approved baseline.`);
      verifyDeploymentRuntime(deployment, keys, env.SMV_BASELINE_NODE_VERSION);
    }));
    const failures = results.flatMap((result, index) => result.status === "rejected" ? [aliases[index]] : []);
    requireEvidence(!failures.length, `Unable to verify production aliases: ${failures.join(", ")}.`);
  };

  await revalidate();
  const { keys, revision } = await checkIsolation();
  await checkBaseline(keys);
  let verified;
  let reference;
  let cliIssue;
  let failure;
  try {
    const result = readUploadResult(await upload({ sha, tree, attempt }));
    cliIssue = result.issue;
    reference = result.id ?? result.host;
    requireEvidence(!result.ambiguous && !result.didNotStart && reference &&
      reference !== baseline.id && !aliases.includes(result.host), "CLI did not identify a distinct Preview deployment.");
    const deployment = await api(`/v13/deployments/${reference}`);
    const host = deploymentHost(deployment.url);
    requireEvidence(deploymentIdPattern.test(deployment.id ?? "") && deployment.id !== baseline.id &&
      (!result.id || deployment.id === result.id) && (!result.host || host === result.host) &&
      host?.endsWith(".vercel.app") && !aliases.includes(host) && deployment.projectId === OFFICIAL_VERCEL_PROJECT_ID &&
      (deployment.target === "preview" || deployment.target === null) &&
      !deployment.customEnvironment && !deployment.customEnvironmentId &&
      deployment.source === "cli" &&
      deployment.readyState === "READY" && deployment.meta?.smvCandidateSha === sha &&
      deployment.meta?.smvSourceTree === tree && deployment.meta?.smvReleaseAttempt === attempt,
    "Vercel did not verify a distinct READY Preview deployment for this attempt.");
    reference = deployment.id;
    requireEvidence(!deployment.env?.includes("VERCEL_AUTOMATION_BYPASS_SECRET"),
      "Preview runtime reports a project protection bypass credential.");
    verifyDeploymentRuntime(deployment, new Set(Object.keys(previewBindings)), releaseNodeVersion);
    await verifyProtection(host);
    verified = { id: deployment.id, url: `https://${host}`, sha, tree, baselineId: baseline.id, uploadWarning: cliIssue };
  } catch (error) {
    failure = error;
  }
  const checks = await Promise.allSettled([
    checkBaseline(keys),
    checkIsolation().then((after) => requireEvidence(after.revision === revision, "Production binding metadata changed during Preview upload.")),
  ]);
  const errors = [failure, ...checks.flatMap((result) => result.status === "rejected" ? [result.reason] : [])].filter(Boolean);
  if (errors.length) throw new AggregateError(errors, [
    "Preview verification blocked.", reference ? `Deployment reference: ${reference}.` : "",
    cliIssue, ...errors.map(({ message }) => message), "No automatic retry. Review Vercel deployment and alias history.",
  ].filter(Boolean).join(" "));
  return verified;
}

export function isPreviewProtectionChallenge({ status, headers }, probeUrl) {
  if (status === 401) {
    return headers.get("content-type")?.startsWith("text/html") === true && headers.has("x-vercel-id");
  }
  if (status !== 302) return false;
  const location = URL.parse(headers.get("location") ?? "");
  if (!location || location.origin !== "https://vercel.com" || location.pathname !== "/sso-api" ||
    location.username || location.password || location.hash) return false;
  const returnUrls = location.searchParams.getAll("url");
  return returnUrls.length === 1 && returnUrls[0] === probeUrl;
}

async function verifyPreviewProtection(host) {
  const probeUrl = `https://${host}/api/night-nav`;
  const response = await fetch(probeUrl, {
    redirect: "manual", signal: AbortSignal.timeout(15_000),
  });
  const protectedResponse = isPreviewProtectionChallenge(response, probeUrl);
  await response.body?.cancel();
  requireEvidence(protectedResponse, "Expected anonymous Vercel Authentication challenge was not observed.");
}

function verifyPrismaEquality(git, baselineSha, sha) {
  for (const [path, type] of [["prisma/schema.prisma", "blob"], ["prisma/migrations", "tree"]]) {
    const oldObject = `${baselineSha}:${path}`;
    const newObject = `${sha}:${path}`;
    requireEvidence(git(["cat-file", "-t", oldObject]) === type && git(["cat-file", "-t", newObject]) === type &&
      git(["rev-parse", oldObject]) === git(["rev-parse", newObject]),
    `Staging blocked by an unverifiable or changed ${path}. Handle migrations separately.`);
  }
}

export async function releaseProduction({ env, git, api, revalidate, upload, attempt = randomUUID() }) {
  verifyProductionDispatch(env);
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
  const baseline = { id: env.SMV_BASELINE_ID, sha: env.SMV_BASELINE_SHA };
  requireEvidence(typeof baseline.id === "string" && deploymentIdPattern.test(baseline.id) &&
    typeof baseline.sha === "string" && baseline.sha.length === 40 && shaPattern.test(baseline.sha),
  "Supply the independently verified production baseline deployment ID and SHA.");
  const baselineTree = git(["rev-parse", `${baseline.sha}^{tree}`]);
  requireEvidence(shaPattern.test(baselineTree), "Production baseline source tree is unavailable.");
  const project = await api(`/v9/projects/${OFFICIAL_VERCEL_PROJECT_ID}`);
  requireEvidence(project.id === OFFICIAL_VERCEL_PROJECT_ID && project.name === OFFICIAL_VERCEL_PROJECT_NAME &&
    project.accountId === orgId && project.commandForIgnoringBuildStep === "exit 0" &&
    !project.rootDirectory && project.framework === "nextjs",
  "Official project, owner, build-ignore setting, or application root could not be verified.");
  requireEvidence(project.nodeVersion === releaseNodeVersion, "Official project Node version does not match the prebuilt runtime.");
  const baselineNodeVersion = env.SMV_BASELINE_NODE_VERSION;
  requireEvidence([releaseNodeVersion, "26.x"].includes(baselineNodeVersion),
    "Supply the independently verified live baseline Node version.");

  const readRuntime = async () => readRuntimeInventory(
    await api(`/v10/projects/${OFFICIAL_VERCEL_PROJECT_ID}/env?decrypt=false`),
  );
  const { keys: applicationKeys, revision: runtimeRevision } = await readRuntime();
  const checkAliases = async (target, nodeVersion) => {
    const results = await Promise.allSettled(aliases.map(async (alias) => {
      let deployment;
      try {
        deployment = productionDeployment(await api(`/v13/deployments/${alias}`));
      } catch {
        throw new Error(`Unable to verify production alias ${alias}.`);
      }
      const sourceShas = [deployment.gitSource?.sha, deployment.meta?.gitCommitSha,
        deployment.meta?.smvCandidateSha].filter((value) => value !== undefined);
      const sourceTree = deployment.meta?.smvSourceTree;
      requireEvidence(deployment.id === target.id && sourceShas.length > 0 &&
        sourceShas.every((value) => value === target.sha) &&
        (sourceTree === undefined ? !deployment.meta?.smvCandidateSha : sourceTree === target.tree),
      `Production alias ${alias} does not match the expected deployment and source.`);
      try {
        verifyDeploymentRuntime(deployment, applicationKeys, nodeVersion);
      } catch (error) {
        throw new Error(`${alias}: ${error.message}`);
      }
    }));
    const errors = results.filter(({ status }) => status === "rejected").map(({ reason }) => reason);
    if (errors.length) throw new AggregateError(errors, errors.map(({ message }) => message).join(" "));
  };

  const baselineTarget = { ...baseline, tree: baselineTree };
  await checkAliases(baselineTarget, baselineNodeVersion);
  verifyPrismaEquality(git, baseline.sha, sha);
  await revalidate();
  await Promise.all([
    checkAliases(baselineTarget, baselineNodeVersion),
    readRuntime().then(({ revision }) => requireEvidence(revision === runtimeRevision,
      "Production environment metadata changed before upload.")),
  ]);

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
    const deployment = await api(`/v13/deployments/${reference}`);
    requireEvidence(deployment && deploymentIdPattern.test(deployment.id ?? "") && deployment.id !== baseline.id &&
      (!result.id || deployment.id === result.id) && (!result.host || deploymentHost(deployment.url) === result.host) &&
      deployment.projectId === OFFICIAL_VERCEL_PROJECT_ID && deployment.target === "production" && deployment.source === "cli" &&
      deployment.meta?.smvCandidateSha === sha && deployment.meta?.smvSourceTree === tree &&
      deployment.meta?.smvReleaseAttempt === attempt,
    "Vercel did not verify a distinct official project deployment for this upload attempt.");
    reference = deployment.id;
    if (["ERROR", "CANCELED"].includes(deployment.readyState)) {
      state = "failed";
      throw new Error(`Vercel confirmed terminal deployment state ${deployment.readyState}.`);
    }
    requireEvidence(deployment.readyState === "READY", "Vercel did not confirm READY for this upload attempt.");
    requireEvidence(deployment.readySubstate === "PROMOTED" && deployment.aliasAssigned === true,
      "Vercel did not confirm production alias assignment for this upload attempt.");
    verifyDeploymentRuntime(deployment, applicationKeys, releaseNodeVersion);
    state = "ready";
    verified = { id: deployment.id, sha, tree, baselineId: baseline.id,
      ...(cliIssue ? { uploadWarning: cliIssue.message } : {}) };
  } catch (error) {
    failure = error;
  }
  const checks = await Promise.allSettled([
    checkAliases(verified ?? baselineTarget, verified ? releaseNodeVersion : baselineNodeVersion),
    readRuntime().then(({ revision }) => requireEvidence(revision === runtimeRevision, "Production environment metadata changed after upload.")),
  ]);
  const errors = checks.filter(({ status }) => status === "rejected").map(({ reason }) => reason);
  if (failure || errors.length) {
    const issues = [cliIssue, failure, ...errors].filter(Boolean);
    const result = new AggregateError(issues,
      `Upload outcome: ${state === "ready" ? "READY, but post-upload verification blocked" : state}.` +
      (reference ? ` Deployment reference: ${reference}.` : "") + ` Upload attempt: ${attempt}.` +
      ` ${issues.map(({ message }) => message).join(" ")} No automatic retry. Check Vercel deployment and alias history before another attempt.`);
    result.state = state;
    result.deploymentReference = reference;
    result.attempt = attempt;
    throw result;
  }
  return { ...verified, state: "released" };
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

function uploadCommand({ executable, candidateDirectory, configDirectory, controllerDirectory, env, sha, tree, attempt }, argsForTarget) {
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
    args: argsForTarget({ sha, tree, attempt, configDirectory: independent[1] }),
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

export const prebuiltUploadCommand = (options) => uploadCommand(options, productionArgs);
export const previewUploadCommand = (options) => uploadCommand(options, previewArgs);

async function main() {
  const env = process.env;
  const preview = env.GITHUB_JOB === "preview_release";
  if (preview) verifyPreviewDispatch(env);
  else verifyProductionDispatch(env);
  requireEvidence(process.platform === "linux" && process.arch === "x64", "Production release requires Linux x64.");
  const github = githubReleaseApi(env.GITHUB_TOKEN);
  if (preview) await verifyActiveUploadRun(env, github.api, "preview_release");
  else await verifyActiveProductionRun(env, github.api);
  assertReleasePrivateKey(env.SMV_RELEASE_ARTIFACT_KEY);
  assertApprovedPublicVapid(env.SMV_RELEASE_PUBLIC_VAPID_KEY);
  const controllerDirectory = fileURLToPath(new URL("../", import.meta.url));
  const git = (args) => execFileSync("git", args, {
    cwd: controllerDirectory, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    env: { PATH: "/usr/bin:/bin" },
  }).trim();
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
  const handoff = await readReleaseArtifact({ env, commit: evidence.candidate, tree: evidence.tree, ...github });
  const working = mkdtempSync(join(env.RUNNER_TEMP, "smv-stage-"));
  let verified;
  let stagingFailure;
  try {
    const candidateDirectory = join(working, "candidate");
    const configDirectory = join(working, "cli-config");
    extractVerifiedPayload({
      ...handoff, decrypt: (bytes) => decryptReleasePayload(bytes, env.SMV_RELEASE_ARTIFACT_KEY),
    }, candidateDirectory);
    mkdirSync(configDirectory, { mode: 0o700 });
    const executable = verifyNativeCli(join(env.RUNNER_TEMP, "smv-vercel-cli"));
    const upload = ({ sha, tree, attempt }) => {
      requireEvidence(sha === evidence.candidate && tree === evidence.tree, "Candidate no longer matches verified artifact.");
      const commandForTarget = preview ? previewUploadCommand : prebuiltUploadCommand;
      const command = commandForTarget({ executable, candidateDirectory, configDirectory, controllerDirectory, env, sha, tree, attempt });
      return spawnSync(command.executable, command.args, command.options);
    };
    verified = preview
      ? await releasePreview({ env, git, api, upload, revalidate, verifyProtection: verifyPreviewProtection })
      : await releaseProduction({ env, git, api, upload, revalidate });
  } catch (error) {
    stagingFailure = error;
    throw error;
  } finally {
    try {
      rmSync(working, { recursive: true, force: true });
    } catch (cleanupError) {
      const cleanupMessage = "Unable to clean the isolated staging workspace.";
      const context = stagingFailure?.message ??
        (verified ? `Released ${verified.id}. No automatic retry.` : "");
      throw new AggregateError([stagingFailure, cleanupError].filter(Boolean),
        [context, cleanupMessage].filter(Boolean).join(" "));
    }
  }
  const summary = preview
    ? `Protected Preview ${verified.id} at ${verified.url} from candidate ${verified.sha}. Both production aliases remain on ${verified.baselineId}. Candidate metadata was supplied by the uploader. Preview application binding names matched the synthetic allowlist.`
    : `Released ${verified.id} from candidate ${verified.sha} (Git tree ${verified.tree}). Both live aliases resolve to the new deployment. Previous baseline: ${verified.baselineId}. Candidate metadata was supplied by the uploader. Runtime key names matched the baseline.`;
  console.log(summary);
  if (verified.uploadWarning) console.warn(`Verified release despite a CLI issue. ${verified.uploadWarning}`);
  if (env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import("node:fs");
    appendFileSync(env.GITHUB_STEP_SUMMARY, summary + "\n");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    let message = error instanceof Error ? error.message : "Staging verification failed.";
    for (const credential of [process.env.VERCEL_TOKEN, process.env.GITHUB_TOKEN, process.env.SMV_RELEASE_ARTIFACT_KEY]) {
      if (credential) message = message.split(credential).join("[redacted]");
    }
    console.error(message);
    process.exitCode = 1;
  });
}
