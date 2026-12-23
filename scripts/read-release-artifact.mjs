import assert from "node:assert/strict";
import { publicVapidDigest, toolchain, verifyArtifactEvidence, workflowPath } from "./release-prebuilt-handoff.mjs";

const repository = "renancalafa/smvapp";
const repositoryId = 1403532562;

function inputId(value) {
  assert(typeof value === "string" && /^[1-9]\d*$/.test(value) &&
    Number.isSafeInteger(Number(value)), "Missing or invalid release artifact selection");
  return Number(value);
}

export function verifyReleaseDispatch(env) {
  assert(env.GITHUB_ACTIONS === "true" && env.GITHUB_REF === "refs/heads/main" &&
    env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_REPOSITORY === repository &&
    env.GITHUB_REPOSITORY_ID === String(repositoryId) &&
    env.GITHUB_WORKFLOW_REF === `${repository}/${workflowPath}@refs/heads/main` &&
    env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA,
  "Production release requires manual dispatch from the official repository main branch.");
}

export async function readReleaseArtifact({ env, commit, tree, api, download }) {
  verifyReleaseDispatch(env);
  assert(commit === env.GITHUB_SHA && /^[a-f0-9]{40}$/.test(commit) && /^[a-f0-9]{40}$/.test(tree),
    "Invalid release candidate identity");
  const runId = inputId(env.SMV_PRODUCER_RUN_ID);
  const runAttempt = inputId(env.SMV_PRODUCER_RUN_ATTEMPT);
  const artifactId = inputId(env.SMV_PREBUILT_ARTIFACT_ID);
  assert.notEqual(runId, inputId(env.GITHUB_RUN_ID), "Select a separate completed producer run");

  const workflow = await api("/actions/workflows/release-preflight.yml");
  assert(workflow.path === workflowPath && workflow.state === "active" &&
    Number.isSafeInteger(workflow.id) && workflow.id > 0, "Untrusted artifact producer workflow");
  const expected = {
    repository, repositoryId, commit, tree, workflow: workflowPath, workflowId: workflow.id,
    runId, runAttempt, artifactId, builder: toolchain,
    vapidDigest: publicVapidDigest(env.SMV_RELEASE_PUBLIC_VAPID_KEY),
  };
  const run = await api(`/actions/runs/${runId}`);
  const artifact = await api(`/actions/artifacts/${artifactId}`);
  verifyArtifactEvidence({ expected, run, artifact });

  const result = await api(`/actions/runs/${runId}/attempts/${runAttempt}/jobs?per_page=100`);
  assert(Array.isArray(result.jobs) && result.jobs.length === result.total_count,
    "Incomplete artifact producer job evidence");
  const builds = result.jobs.filter(({ name }) => name === "prebuilt");
  const [build] = builds;
  assert(builds.length === 1 && build.run_id === runId && build.run_attempt === runAttempt &&
    build.head_sha === commit && build.status === "completed" && build.conclusion === "success",
  "Prebuilt producer job did not succeed in the selected attempt");
  const publication = build.steps?.filter(({ name }) => name === "Publish encrypted release candidate");
  assert(publication?.length === 1 && publication[0].conclusion === "success",
    "Explicit producer publication did not succeed in the selected attempt");

  const zip = await download(artifactId, artifact.size_in_bytes);
  return { zip, expected, run, artifact };
}

export function githubReleaseApi(token, request = fetch) {
  assert(token, "GitHub read token is unavailable");
  const origin = `https://api.github.com/repos/${repository}`;
  const headers = {
    Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  return {
    async api(path) {
      const response = await request(origin + path, { headers, redirect: "error", signal: AbortSignal.timeout(15_000) });
      assert(response.ok, `GitHub metadata request failed with HTTP ${response.status}`);
      return response.json();
    },
    async download(id, size) {
      const response = await request(`${origin}/actions/artifacts/${id}/zip`, {
        headers, redirect: "manual", signal: AbortSignal.timeout(15_000),
      });
      assert.equal(response.status, 302, "Unexpected artifact download response");
      assert(response.headers.get("location"), "Missing artifact download location");
      const location = new URL(response.headers.get("location"));
      assert(location.protocol === "https:" && !location.port && !location.username && !location.password &&
        (location.hostname.endsWith(".blob.core.windows.net") ||
          location.hostname.endsWith(".actions.githubusercontent.com")), "Unexpected artifact download host");
      // A signed storage URL needs no repository or Vercel credential.
      const body = await request(location, { redirect: "error", signal: AbortSignal.timeout(120_000) });
      assert(body.ok && body.body, "Artifact storage download failed");
      const bytes = Buffer.alloc(size);
      let offset = 0;
      for await (const chunk of body.body) {
        assert(offset + chunk.length <= size, "Artifact download exceeded its expected size");
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      assert.equal(offset, size, "Artifact download was incomplete");
      return bytes;
    },
  };
}
