import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  productionArgs, releaseProduction, cliVersion, prebuiltUploadCommand, verifyNativeCli, verifyActiveProductionRun,
  previewUploadCommand, releasePreview, verifyPreviewDispatch,
  isPreviewProtectionChallenge,
} from "./release-production-prebuilt.mjs";
import { workflowPath } from "./release-prebuilt-handoff.mjs";

const candidate = "a".repeat(40);
const tree = "b".repeat(40);
const projectId = "prj_PqybLKRI8MuSMkMuOQJIBhcZ8lQH";
const orgId = "team_YLX0Y7AJ4v2MR6OvzLQsIFNG";
const baselineId = "dpl_GbKTQ1rv5pF6PPmZfE6o5QPfniav";
const baselineSha = "e40bbdf91ce62af06cf4dafe2dbb27f03b5279ef";
const nonce = "00000000-0000-4000-8000-000000000001";
const deploymentUrl = "https://smvapp-fixture.vercel.app";
const previewProbe = `${deploymentUrl}/api/night-nav`;
const ssoLocation = `https://vercel.com/sso-api?url=${encodeURIComponent(previewProbe)}&nonce=fixture`;

test("Preview protection accepts the original Vercel HTML 401 and the exact SSO 302", () => {
  assert(isPreviewProtectionChallenge(new Response(null, {
    status: 401, headers: { "content-type": "text/html; charset=utf-8", "x-vercel-id": "fixture" },
  }), previewProbe));
  assert(isPreviewProtectionChallenge(new Response(null, {
    status: 302, headers: { location: ssoLocation },
  }), previewProbe));
});

for (const [label, status, headers] of [
  ["app JSON 401", 401, { "content-type": "application/json", "x-vercel-id": "fixture" }],
  ["HTML 401 without Vercel metadata", 401, { "content-type": "text/html" }],
  ["firewall denial", 403, { location: ssoLocation }],
  ["wrong redirect status", 307, { location: ssoLocation }],
  ["missing Location", 302, {}],
  ["relative Location", 302, { location: "/sso-api" }],
  ["lookalike origin", 302, { location: ssoLocation.replace("vercel.com", "vercel.com.example") }],
  ["HTTP origin", 302, { location: ssoLocation.replace("https:", "http:") }],
  ["userinfo", 302, { location: ssoLocation.replace("vercel.com", "account@vercel.com") }],
  ["wrong path", 302, { location: ssoLocation.replace("/sso-api", "/login") }],
  ["missing return URL", 302, { location: "https://vercel.com/sso-api?nonce=fixture" }],
  ["wrong return hostname", 302, { location: ssoLocation.replace("smvapp-fixture", "smvapp-other") }],
  ["wrong return path", 302, { location: ssoLocation.replace("night-nav", "live") }],
  ["duplicate return URL", 302, { location: `${ssoLocation}&url=${encodeURIComponent(previewProbe)}` }],
]) {
  test(`Preview protection rejects ${label}`, () => {
    assert.equal(isPreviewProtectionChallenge(new Response(null, { status, headers }), previewProbe), false);
  });
}

function fixture(options = {}) {
  const calls = [];
  let aliases = 0;
  let runtimeReads = 0;
  let uploads = 0;
  const live = {
    id: baselineId, projectId, target: "production", readyState: "READY",
    meta: { gitCommitSha: baselineSha }, env: ["DATABASE_URL", "OTHER", "VERCEL_GIT_COMMIT_SHA"],
    projectSettings: { nodeVersion: "26.x" },
  };
  const released = {
    ...live, id: "dpl_test", url: deploymentUrl.slice(8), readySubstate: "PROMOTED", source: "cli", aliasAssigned: true,
    env: ["VERCEL_URL", "OTHER", "DATABASE_URL"],
    projectSettings: { nodeVersion: "24.x" },
    meta: { smvCandidateSha: candidate, smvSourceTree: tree, smvReleaseAttempt: nonce },
  };
  return {
    calls,
    get uploads() { return uploads; },
    input: {
      attempt: nonce,
      env: {
        GITHUB_ACTIONS: "true", GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_REF_PROTECTED: "true", GITHUB_JOB: "production_release", GITHUB_RUN_ID: "50", GITHUB_RUN_ATTEMPT: "2",
        GITHUB_REPOSITORY: "renancalafa/smvapp", GITHUB_REPOSITORY_ID: "1403532562",
        GITHUB_SHA: candidate, RELEASE_COMMIT_SHA: candidate, VERCEL_TOKEN: "synthetic",
        GITHUB_WORKFLOW_SHA: candidate,
        GITHUB_WORKFLOW_REF: "renancalafa/smvapp/.github/workflows/release-preflight.yml@refs/heads/main",
        VERCEL_PROJECT_ID: projectId, VERCEL_ORG_ID: orgId,
        SMV_RELEASE_REQUESTED: "true", SMV_BASELINE_ID: baselineId, SMV_BASELINE_SHA: baselineSha,
        SMV_BUILD_PREBUILT: "false", SMV_HANDOFF_MODE: "off",
        SMV_BASELINE_NODE_VERSION: "26.x",
        SMV_ALLOW_PRODUCTION_DEPLOY: "I_UNDERSTAND", ...options.env,
      },
      api: async (path) => {
        calls.push(path);
        if (path.startsWith("/v10/")) {
          runtimeReads++;
          return { envs: [{ id: "env_test", key: "DATABASE_URL", target: ["production"],
            updatedAt: (options.runtimeDrift && runtimeReads > 2) ||
              (options.finalRuntimeDrift && runtimeReads === 2) ? 2 : 1 },
          { id: "other", key: "OTHER", target: ["production"], createdAt: 1 },
          ...options.extraBindings ?? []], ...options.runtime };
        }
        if (path.startsWith("/v9/")) {
          return { id: projectId, name: "smvapp", accountId: orgId, commandForIgnoringBuildStep: "exit 0",
            framework: "nextjs", rootDirectory: null, nodeVersion: "24.x", ...options.project };
        }
        if (path.startsWith("/v1/env?")) {
          return { data: [], pagination: { next: null }, ...options.shared };
        }
        if (path.endsWith("dpl_test") || path.endsWith(deploymentUrl.slice(8))) {
          if (options.lookupFailure) throw new Error("Deployment API unavailable");
          return { ...released, ...options.staged };
        }
        if (path.endsWith(".vercel.app")) {
          aliases++;
          if (uploads && options.aliasRequestFailure && path.includes("smvapp-orcin")) {
            throw new Error("fixture alias request failed");
          }
          return { ...(uploads && !options.uploadError && !options.keepBaseline ? { ...released, ...options.releasedAlias } : live),
            ...(aliases === 2 ? options.secondAlias : {}),
            ...(options.finalAliasDrift && aliases === 4 ? { id: "dpl_unexpected" } : {}),
            ...(uploads && options.aliasDrift && path.includes("smvapp-renan") ? { id: "dpl_unexpected" } : {}) };
        }
        throw new Error("Unexpected API path");
      },
      revalidate: async () => {
        calls.push("revalidate");
        if (options.revalidationError) throw new Error(options.revalidationError);
      },
      upload: async (request) => {
        uploads++;
        calls.push("upload");
        assert.deepEqual(request, { sha: candidate, tree, attempt: nonce });
        if (options.uploadError) throw new Error(options.uploadError);
        return { status: 0, stdout: '{"id":"dpl_test"}', ...options.upload };
      },
    },
  };
}

function setup(options = {}) {
  const f = fixture(options);
  f.input.git = ([command, ref, object]) => {
    if (command === "status") return options.dirty ?? "";
    if (command === "cat-file") {
      if (options.missingSchema && object.endsWith("schema.prisma")) throw new Error("Missing baseline object");
      return object.endsWith("/migrations") ? "tree" : "blob";
    }
    if (ref === "HEAD") return candidate;
    if (ref === "HEAD^{tree}") return tree;
    if (ref.endsWith(options.changedPath ?? "never") && ref.startsWith(candidate)) return "d".repeat(40);
    return "c".repeat(40);
  };
  return f;
}

for (const fixture of ["missing verifier", "tampered verifier", "missing launcher", "tampered launcher"]) {
  test(`locked CLI rejects a ${fixture}`, (t) => {
    const root = mkdtempSync(join(tmpdir(), "smv-cli-test-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const verifier = join(root, "verify.mjs");
    const bin = join(root, "node_modules", "@vercel", "vc-native-linux-x64", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "vercel"), "fixture, never executed");
    if (fixture === "tampered verifier") {
      writeFileSync(verifier, "process.exit(0)");
    } else if (fixture !== "missing verifier") {
      copyFileSync(new URL("../tools/vercel-cli/verify.mjs", import.meta.url), verifier);
    }
    if (fixture !== "missing launcher") {
      const directory = join(root, "node_modules", "vercel", "dist");
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, "vc.js"), "process.exit(0)");
    }
    assert.throws(() => verifyNativeCli(root), /Locked Vercel CLI integrity verification failed/);
  });
}

test("release uses only the pinned direct production prebuilt upload path", () => {
  const args = productionArgs({ sha: candidate, tree, attempt: nonce, configDirectory: "/scratch/config" });
  assert.equal(cliVersion, "69.2.0");
  assert.deepEqual(args.slice(0, 6), ["deploy", "--prebuilt", "--prod", "--non-interactive", "--json", "--global-config"]);
  assert.equal(args.includes("--env"), false);
  assert.equal(args.includes("--token"), false);
  assert.equal(args.includes("--build-env"), false);
  assert.equal(args.includes("--skip-domain"), false);
  assert(args.includes(`smvReleaseAttempt=${nonce}`));
});

test("both production aliases resolve to the exact approved release after upload", async () => {
  const f = setup();
  assert.deepEqual(await releaseProduction(f.input), { state: "released", id: "dpl_test", sha: candidate, tree, baselineId });
  assert.equal(f.uploads, 1);
  const finalChecks = f.calls.slice(f.calls.indexOf("revalidate") + 1, f.calls.indexOf("upload"));
  assert.equal(finalChecks.filter((path) => path.endsWith(".vercel.app")).length, 2);
  assert.equal(finalChecks.filter((path) => path.startsWith("/v10/")).length, 1);
  assert.equal(finalChecks.length, 3);
  assert.equal(f.calls.filter((path) => path.endsWith(".vercel.app")).length, 6);
});

for (const [name, options, error] of [
  ["wrong branch", { env: { GITHUB_REF: "refs/heads/topic" } }, /manual dispatch/],
  ["fork dispatch", { env: { GITHUB_REPOSITORY_ID: "1" } }, /official repository/],
  ["unexpected controller workflow", { env: { GITHUB_WORKFLOW_REF: "other" } }, /official repository/],
  ["default dispatch has no release opt-in", { env: { SMV_RELEASE_REQUESTED: "false" } }, /Explicit production release request/],
  ["push cannot release", { env: { GITHUB_EVENT_NAME: "push" } }, /manual dispatch/],
  ["unprotected main cannot release", { env: { GITHUB_REF_PROTECTED: "false" } }, /protected main/],
  ["preflight job cannot release", { env: { GITHUB_JOB: "preflight" } }, /production_release job/],
  ["rehearsal cannot release", { env: { SMV_HANDOFF_MODE: "verify" } }, /cannot build or run a handoff rehearsal/],
  ["build cannot release", { env: { SMV_BUILD_PREBUILT: "true" } }, /cannot build or run a handoff rehearsal/],
  ["abbreviated SHA", { env: { RELEASE_COMMIT_SHA: "aaaaaaa" } }, /exact workflow commit/],
  ["wrong organization", { env: { VERCEL_ORG_ID: "other" } }, /identifiers/],
  ["no approval flag", { env: { SMV_ALLOW_PRODUCTION_DEPLOY: "" } }, /I_UNDERSTAND/],
  ["missing approved baseline", { env: { SMV_BASELINE_ID: "" } }, /independently verified production baseline/],
  ["dirty checkout", { dirty: "?? unexpected" }, /suja/],
  ["unexpected project settings", { project: { commandForIgnoringBuildStep: "exit 1" } }, /build-ignore/],
  ["project Node runtime drift", { project: { nodeVersion: "26.x" } }, /Official project Node version/],
  ["missing live baseline Node version", { env: { SMV_BASELINE_NODE_VERSION: "" } }, /independently verified live baseline Node version/],
  ["baseline does not match approved Node version", { env: { SMV_BASELINE_NODE_VERSION: "24.x" } }, /Node runtime metadata/],
  ["missing baseline Node runtime metadata", { secondAlias: { projectSettings: {} } }, /Node runtime metadata/],
  ["baseline missing configured binding", { secondAlias: { env: ["DATABASE_URL", "VERCEL_URL"] } }, /application keys differ/],
  ["baseline unexplained platform-prefixed key", { secondAlias: { env: ["DATABASE_URL", "OTHER", "VERCEL_UNKNOWN"] } }, /application keys differ/],
  ["duplicate production binding names", { extraBindings: [{ id: "duplicate", key: "OTHER", target: ["production"], createdAt: 1 }] }, /configuration is ambiguous/],
  ["project binding shadows reviewed platform metadata", { extraBindings: [{ id: "shadow", key: "VERCEL_URL", target: ["production"], createdAt: 1 }] }, /configuration is ambiguous/],
  ["split aliases", { secondAlias: { id: "dpl_split" } }, /expected deployment and source/],
  ["missing live provenance", { secondAlias: { meta: {} } }, /expected deployment and source/],
  ["unknown runtime configuration", { runtime: { envs: [] } }, /configuration is ambiguous/],
  ["schema bytes changed", { changedPath: "schema.prisma" }, /schema.prisma/],
  ["migration tree changed", { changedPath: "/migrations" }, /migrations/],
  ["missing baseline schema", { missingSchema: true }, /Missing baseline object/],
  ["main moved after approval", { revalidationError: "stale main" }, /stale main/],
  ["missing exact CI evidence", { revalidationError: "missing trusted CI" }, /missing trusted CI/],
  ["live alias changed after CI revalidation", { finalAliasDrift: true }, /expected deployment and source/],
  ["runtime metadata changed after CI revalidation", { finalRuntimeDrift: true }, /metadata changed before upload/],
]) {
  test(name, async () => {
    const f = setup(options);
    await assert.rejects(releaseProduction(f.input), error);
    assert.equal(f.uploads, 0);
  });
}

for (const [name, options, error] of [
  ["CLI failure", { uploadError: "fake deployment canceled" }, /canceled/],
  ["missing CLI deployment ID", { upload: { stdout: '{"status":"ok"}' } }, /distinct deployment ID/],
  ["truncated JSON without complete reference", { upload: { stdout: '{"id":"dpl_test",' } }, /distinct deployment ID/],
  ["conflicting CLI deployment identifiers", { upload: { stdout: '{"id":"dpl_test"}\n{"id":"dpl_other"}' } }, /conflicting deployment/],
  ["unexpected runtime keys", { staged: { env: ["DATABASE_URL"] } }, /keys differ/],
  ["duplicated runtime key", { staged: { env: ["DATABASE_URL", "OTHER", "OTHER"] } }, /missing or ambiguous/],
  ["unreviewed new deployment runtime key", { staged: { env: ["DATABASE_URL", "OTHER", "VERCEL_UNKNOWN"] } }, /application keys differ/],
  ["unexpected deployed Node runtime", { staged: { projectSettings: { nodeVersion: "26.x" } } }, /Node runtime metadata/],
  ["unexpected Node runtime reported through a production alias", { releasedAlias: { projectSettings: { nodeVersion: "26.x" } } }, /Node runtime metadata/],
  ["production environment changed", { runtimeDrift: true }, /metadata changed after upload/],
  ["wrong staged project", { staged: { projectId: "other" } }, /official project/],
  ["unexpected artifact state", { staged: { readyState: "BUILDING" } }, /confirm READY/],
  ["deployment remains staged", { staged: { readySubstate: "STAGED" } }, /production alias assignment/],
  ["missing alias-assignment evidence", { staged: { aliasAssigned: undefined } }, /production alias assignment/],
  ["missing uploader metadata", { staged: { meta: {} } }, /this upload attempt/],
  ["stale upload attempt", { staged: { meta: { smvCandidateSha: candidate, smvSourceTree: tree,
    smvReleaseAttempt: "earlier" } } }, /this upload attempt/],
  ["production aliases moved", { aliasDrift: true }, /expected deployment and source/],
  ["READY deployment left aliases on baseline", { keepBaseline: true }, /READY, but post-upload verification blocked/],
]) {
  test(name, async () => {
    const f = setup(options);
    await assert.rejects(releaseProduction(f.input), error);
    assert.equal(f.uploads, 1);
    assert.equal(f.calls.filter((path) => path.endsWith(".vercel.app")).length, 6);
  });
}


test("upload command rejects artifact-controlled executable, config, or controller paths", (t) => {
  const root = mkdtempSync(join(tmpdir(), "smv-upload-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const candidateDirectory = join(root, "candidate");
  const configDirectory = join(root, "config");
  const controllerDirectory = join(root, "controller");
  for (const dir of [candidateDirectory, configDirectory, controllerDirectory]) mkdirSync(dir);
  const executable = join(root, "vercel");
  const candidateFile = join(candidateDirectory, "vercel");
  writeFileSync(executable, "trusted placeholder");
  writeFileSync(candidateFile, "artifact placeholder");
  const input = {
    executable, candidateDirectory, configDirectory, controllerDirectory, sha: candidate, tree, attempt: nonce,
    env: { VERCEL_TOKEN: "synthetic", GITHUB_TOKEN: "other", NODE_OPTIONS: "untrusted", DATABASE_URL: "private" },
  };
  const command = prebuiltUploadCommand(input);
  assert.equal(command.executable, executable);
  assert.equal(command.options.cwd, candidateDirectory);
  assert.equal(command.options.env.VERCEL_TOKEN, "synthetic");
  assert.equal(command.options.env.GITHUB_TOKEN, undefined);
  assert.equal(command.options.env.NODE_OPTIONS, undefined);
  assert.equal(command.options.env.DATABASE_URL, undefined);
  assert(!command.args.includes("synthetic"));
  assert.throws(() => prebuiltUploadCommand({ ...input, executable: candidateFile }), /independent/);
  assert.throws(() => prebuiltUploadCommand({ ...input, configDirectory: candidateDirectory }), /independent/);
  assert.throws(() => prebuiltUploadCommand({ ...input, controllerDirectory: candidateDirectory }), /independent/);
  const preview = previewUploadCommand({
    ...input, target: "production", args: ["--prod"], env: {
      ...input.env, CRON_SECRET: "private", PUSH_DISPATCH_ENABLED: "true",
    },
  });
  assert.deepEqual(preview.args.slice(0, 7),
    ["deploy", "--prebuilt", "--environment", "preview", "--non-interactive", "--json", "--global-config"]);
  assert.deepEqual(preview.args.slice(-4), [
    "--env", "DATABASE_URL=postgresql://ci:ci@127.0.0.1:1/pelada_dev", "--env", "PUSH_DISPATCH_ENABLED=false",
  ]);
  for (const forbidden of ["--prod", "--skip-domain", "--verify", "--build-env", "--token"]) {
    assert(!preview.args.includes(forbidden));
  }
  for (const forbidden of ["CRON_SECRET", "DATABASE_URL", "PUSH_DISPATCH_ENABLED", "GITHUB_TOKEN"]) {
    assert(!Object.hasOwn(preview.options.env, forbidden));
  }
  assert.throws(() => previewUploadCommand({ ...input, executable: candidateFile }), /independent/);
});

test("direct controller invocation is denied even with explicit opt-in and synthetic credentials", () => {
  const result = spawnSync(process.execPath, ["scripts/release-production-prebuilt.mjs"], {
    encoding: "utf8", env: { VERCEL_TOKEN: "synthetic", SMV_RELEASE_REQUESTED: "true" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /manual dispatch.*official repository main/);
});

function activeRun() {
  const { env } = setup().input;
  const repositoryId = Number(env.GITHUB_REPOSITORY_ID);
  const workflow = { id: 70, path: workflowPath, state: "active" };
  const run = { id: 50, run_attempt: 2, workflow_id: workflow.id, path: workflowPath,
    event: "workflow_dispatch", head_branch: "main", head_sha: candidate, status: "in_progress",
    repository: { id: repositoryId }, head_repository: { id: repositoryId } };
  const job = { name: "production_release", run_id: 50, run_attempt: 2, head_sha: candidate, status: "in_progress" };
  const jobs = { jobs: [job], total_count: 1 };
  const responses = new Map([
    ["/actions/workflows/release-preflight.yml", workflow], ["/actions/runs/50", run],
    ["/actions/runs/50/attempts/2/jobs?per_page=100", jobs],
  ]);
  const api = async (path) => {
    assert(responses.has(path));
    return responses.get(path);
  };
  return { env, workflow, run, job, jobs, api };
}

test("authenticated metadata verifies the running production job for the exact dispatch and attempt", async () => {
  const { env, api } = activeRun();
  await verifyActiveProductionRun(env, api);
});

for (const [name, alter, error] of [
  ["missing run ID", ({ env }) => { delete env.GITHUB_RUN_ID; }, /Missing active production job identity/],
  ["different workflow", ({ run }) => { run.workflow_id = 71; }, /active official production workflow run/],
  ["stale attempt", ({ run }) => { run.run_attempt = 1; }, /active official production workflow run/],
  ["different commit", ({ run }) => { run.head_sha = "d".repeat(40); }, /active official production workflow run/],
  ["run from a fork", ({ run }) => { run.head_repository.id = 1; }, /active official production workflow run/],
  ["completed run", ({ run }) => { run.status = "completed"; }, /active official production workflow run/],
  ["job awaiting approval", ({ job }) => { job.status = "waiting"; }, /running production_release job/],
  ["skipped job", ({ job }) => { job.status = "completed"; job.conclusion = "skipped"; }, /running production_release job/],
  ["duplicate production job", ({ jobs, job }) => { jobs.jobs.push(job); jobs.total_count++; }, /running production_release job/],
  ["incomplete job evidence", ({ jobs }) => { jobs.total_count++; }, /job evidence is incomplete/],
]) {
  test(`production entry guard rejects ${name}`, async () => {
    const f = activeRun();
    alter(f);
    await assert.rejects(verifyActiveProductionRun(f.env, f.api), error);
  });
}

test("CLI failure is retained when an alias check also fails", async () => {
  const f = setup({ uploadError: "fake CLI timeout", aliasRequestFailure: true });
  await assert.rejects(releaseProduction(f.input), (error) => {
    assert.match(error.message, /fake CLI timeout/);
    assert.match(error.message, /Unable to verify production alias/);
    assert.equal(error.errors.length, 2);
    return true;
  });
  assert.equal(f.calls.filter((path) => path.endsWith(".vercel.app")).length, 6);
  assert.equal(f.calls.filter((path) => path.startsWith("/v10/")).length, 3);
});

test("a nonzero exit with a complete deployment record can be verified independently", async () => {
  const f = setup({ upload: { status: 1, stdout: '{"deployment":{"id":"dpl_test"}}\n{"truncated":',
    stderr: "untrusted diagnostic SECRET_VALUE" } });
  const verified = await releaseProduction(f.input);
  assert.equal(verified.state, "released");
  assert.equal(verified.id, "dpl_test");
  assert.equal(verified.uploadWarning, "CLI exited with code 1.");
  assert.equal(f.uploads, 1);
  assert.equal(f.calls.filter((path) => path.endsWith(".vercel.app")).length, 6);
});

test("a timeout with a canonical URL recovers if the exact attempt is READY and serving both aliases", async () => {
  const f = setup({ upload: { status: null, error: { code: "ETIMEDOUT", message: "SECRET_VALUE" }, stdout: "",
    stderr: `Production: ${deploymentUrl}` } });
  const verified = await releaseProduction(f.input);
  assert.equal(verified.state, "released");
  assert.equal(verified.uploadWarning, "CLI timed out.");
  assert(f.calls.includes(`/v13/deployments/${deploymentUrl.slice(8)}`));
  assert.equal(f.uploads, 1);
});

for (const [label, options, expectedState, message] of [
  ["timeout without safe URL", { upload: { status: null, error: { code: "ETIMEDOUT" },
    stdout: `${deploymentUrl}?token=SECRET_VALUE`, stderr: "unstructured dpl_test SECRET_VALUE" } },
  "indeterminate", /CLI timed out.*distinct deployment ID or URL/],
  ["nonzero exit and unavailable deployment API", { upload: { status: 1 }, lookupFailure: true },
    "indeterminate", /CLI exited with code 1.*Deployment API unavailable/],
  ["nonzero exit and pending deployment", { upload: { status: 1 }, staged: { readyState: "BUILDING" } },
    "indeterminate", /CLI exited with code 1.*confirm READY/],
  ["terminal deployment failure", { upload: { status: 1 }, staged: { readyState: "ERROR" } },
    "failed", /CLI exited with code 1.*terminal deployment state ERROR/],
  ["native process could not start", { upload: { status: null, stdout: "", pid: 0, error: { code: "ENOENT" } } },
    "failed", /CLI could not start.*process did not start/],
  ["ID and URL resolve to different deployments",
    { upload: { stdout: '{"id":"dpl_test","url":"https://smvapp-different.vercel.app"}' } },
    "indeterminate", /did not verify a distinct official project deployment/],
  ["recovered deployment with post-upload alias drift", { upload: { status: 1 }, aliasDrift: true },
    "ready", /READY, but post-upload verification blocked.*dpl_test.*CLI exited with code 1.*expected deployment/],
]) {
  test(label, async () => {
    const f = setup(options);
    await assert.rejects(releaseProduction(f.input), (error) => {
      assert.equal(error.state, expectedState);
      assert.match(error.message, message);
      assert.match(error.message, /No automatic retry/);
      assert.doesNotMatch(error.message, /SECRET_VALUE/);
      return true;
    });
    assert.equal(f.uploads, 1);
    assert.equal(f.calls.filter((path) => path.endsWith(".vercel.app")).length, 6);
  });
}

test("both aliases are evaluated even when one request fails and the other drifts", async () => {
  const f = setup({ upload: { status: 1 }, aliasRequestFailure: true, aliasDrift: true });
  await assert.rejects(releaseProduction(f.input), (error) => {
    assert.match(error.message, /CLI exited with code 1/);
    assert.match(error.message, /Unable to verify production alias smvapp-orcin\.vercel\.app/);
    assert.match(error.message, /smvapp-renan-calafanges-projects\.vercel\.app does not match/);
    return true;
  });
  assert.equal(f.uploads, 1);
});

function previewSetup(options = {}) {
  const f = setup({
    ...options, keepBaseline: true,
    project: { ssoProtection: { deploymentType: "all_except_custom_domains" }, ...options.project },
    staged: { target: null, env: ["VERCEL_URL", "DATABASE_URL", "PUSH_DISPATCH_ENABLED"], ...options.staged },
    env: { GITHUB_JOB: "preview_release", SMV_RELEASE_REQUESTED: "false", SMV_HANDOFF_MODE: "preview", ...options.env },
  });
  f.input.verifyProtection = async (host) => {
    assert.equal(host, deploymentUrl.slice(8));
    f.calls.push("anonymous protection probe");
    if (options.protectionError) throw new Error("Unauthenticated request was not challenged");
  };
  return f;
}

test("Preview checks the exact artifact's deployment and both production aliases before and after upload", async () => {
  const f = previewSetup();
  const result = await releasePreview(f.input);
  assert.equal(result.url, deploymentUrl);
  assert.equal(result.baselineId, baselineId);
  const aliases = f.calls.filter((path) => path.startsWith("/v13/deployments/smvapp-"));
  assert.equal(aliases.length, 4);
  assert.deepEqual(aliases.slice(0, 2), aliases.slice(2));
  assert(f.calls.includes("anonymous protection probe"));
  assert.equal(f.uploads, 1);
});

for (const [name, options, error] of [
  ["production opt-in", { env: { SMV_RELEASE_REQUESTED: "true" } }, /explicit dispatch/],
  ["nonapproval job", { env: { GITHUB_JOB: "preflight" } }, /preview_release job/],
  ["unprotected branch", { env: { GITHUB_REF_PROTECTED: "false" } }, /protected preview_release/],
  ["preflight-only mode", { env: { SMV_HANDOFF_MODE: "off" } }, /explicit dispatch/],
  ["stale main", { revalidationError: "stale main" }, /stale main/],
  ["schema difference", { changedPath: "schema.prisma" }, /schema.prisma/],
  ["lost authentication protection", { project: { ssoProtection: null } }, /Vercel Authentication/],
  ["project protection bypass", { project: { protectionBypass: { synthetic: {} } } }, /bypass credentials/],
  ["inherited Preview variable", { extraBindings: [{ target: ["preview", "production"] }] }, /inherited bindings/],
  ["unscoped project variable", { extraBindings: [{}] }, /incomplete scope/],
  ["shared Preview binding", { shared: { data: [{ target: ["preview"] }] } }, /inherited bindings/],
  ["unverified shared inventory", { shared: { data: undefined } }, /incomplete scope/],
  ["paginated shared inventory", { shared: { pagination: { next: 123 } } }, /incomplete scope/],
  ["production alias already drifted", { secondAlias: { id: "dpl_other" } }, /production aliases/],
]) {
  test(`Preview denies ${name} before upload`, async () => {
    const f = previewSetup(options);
    await assert.rejects(releasePreview(f.input), error);
    assert.equal(f.uploads, 0);
  });
}

for (const [name, options, error] of [
  ["production target", { staged: { target: "production" } }, /READY Preview/],
  ["missing target", { staged: { target: undefined } }, /READY Preview/],
  ["custom environment", { staged: { customEnvironment: { id: "env_custom" } } }, /READY Preview/],
  ["unexpected cron binding", { staged: { env: ["DATABASE_URL", "PUSH_DISPATCH_ENABLED", "CRON_SECRET"] } }, /keys differ/],
  ["platform bypass credential", { staged: { env: ["DATABASE_URL", "PUSH_DISPATCH_ENABLED",
    "VERCEL_AUTOMATION_BYPASS_SECRET"] } }, /bypass credential/],
  ["missing authentication challenge", { protectionError: true }, /not challenged/],
  ["production alias drift", { aliasDrift: true }, /production aliases.*smvapp-renan/],
  ["CLI failure", { uploadError: "synthetic timeout", aliasRequestFailure: true }, /timeout.*production aliases.*smvapp-orcin/],
]) {
  test(`Preview blocks on ${name} and still checks both aliases`, async () => {
    const f = previewSetup(options);
    await assert.rejects(releasePreview(f.input), error);
    assert.equal(f.calls.filter((path) => path.startsWith("/v13/deployments/smvapp-")).length, 4);
    assert.equal(f.uploads, 1);
  });
}

test("Preview and production controller dispatch modes are mutually exclusive", async () => {
  const f = previewSetup();
  assert.doesNotThrow(() => verifyPreviewDispatch(f.input.env));
  await assert.rejects(releaseProduction(f.input), /Explicit production release request/);
  assert.throws(() => verifyPreviewDispatch(setup().input.env), /explicit dispatch/);
  const result = spawnSync(process.execPath, ["scripts/release-production-prebuilt.mjs"], {
    encoding: "utf8", env: { GITHUB_JOB: "preview_release", SMV_HANDOFF_MODE: "preview", VERCEL_TOKEN: "synthetic" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /manual dispatch.*official repository main/);
});
