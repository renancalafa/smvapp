import assert from "node:assert/strict";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { readRuntimeInventory, releaseNodeVersion, verifyDeploymentRuntime } from "./release-runtime-evidence.mjs";

const projectId = "prj_PqybLKRI8MuSMkMuOQJIBhcZ8lQH";
const orgId = "team_YLX0Y7AJ4v2MR6OvzLQsIFNG";
const aliases = ["smvapp-orcin.vercel.app", "smvapp-renan-calafanges-projects.vercel.app"];
const [baselineId, baselineSha, baselineNode, unrelatedProject] = process.argv.slice(2);
const projectPath = `/v9/projects/${projectId}`;

async function main() {
  assert(/^dpl_[A-Za-z0-9]+$/.test(baselineId ?? "") && /^[a-f0-9]{40}$/.test(baselineSha ?? "") &&
    [releaseNodeVersion, "26.x"].includes(baselineNode), "Supply the verified baseline ID, SHA and Node version.");
  assert(!unrelatedProject || (/^prj_[A-Za-z0-9]+$/.test(unrelatedProject) && unrelatedProject !== projectId),
    "Invalid out-of-scope comparison project.");
  assert(process.stdin.isTTY && process.stdout.isTTY, "A local interactive terminal is required.");
  process.stdout.write("Enter the dedicated SMV Vercel token (hidden): ");
  const silentOutput = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const prompt = createInterface({ input: process.stdin, output: silentOutput, terminal: true });
  let token;
  try {
    token = (await prompt.question("")).trim();
  } finally {
    prompt.close();
    process.stdout.write("\n");
  }
  assert(token.length > 0, "Token is required.");
  const request = (path, credential = token) => fetch(`https://api.vercel.com${path}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${credential}`, Accept: "application/json" },
    redirect: "error", signal: AbortSignal.timeout(15000),
  });
  const get = async (path) => {
    const response = await request(path);
    assert(response.ok, `Read-only Vercel request returned HTTP ${response.status}.`);
    return response.json();
  };
  const negative = await request(projectPath, "invalid-smv-token-negative-control");
  assert([401, 403].includes(negative.status), "Invalid-token negative control was not denied.");
  console.log("Invalid-token negative control denied.");
  if (unrelatedProject) {
    const other = await request(`/v9/projects/${unrelatedProject}`);
    assert([401, 403, 404].includes(other.status), "Out-of-scope project denial could not be verified.");
    console.log("Out-of-scope project denied.");
  }
  const project = await get(projectPath);
  assert(project.id === projectId && project.accountId === orgId && project.name === "smvapp" &&
    project.framework === "nextjs" && !project.rootDirectory &&
    project.commandForIgnoringBuildStep === "exit 0" && project.nodeVersion === releaseNodeVersion,
  "Official project identity or configuration changed.");
  const { keys } = readRuntimeInventory(await get(`/v10/projects/${projectId}/env?decrypt=false`));
  for (const alias of aliases) {
    const deployment = await get(`/v13/deployments/${alias}`);
    const shas = [deployment.gitSource?.sha, deployment.meta?.gitCommitSha, deployment.meta?.smvCandidateSha]
      .filter((value) => value !== undefined);
    assert(deployment.id === baselineId && deployment.projectId === projectId &&
      deployment.readyState === "READY" && deployment.target === "production" &&
      shas.length > 0 && shas.every((sha) => sha === baselineSha), `Unexpected target for ${alias}.`);
    verifyDeploymentRuntime(deployment, keys, baselineNode);
    console.log(`${alias}: approved READY baseline, Node ${baselineNode}, ${keys.size} application binding names.`);
  }
}

main().catch((error) => {
  console.error(error instanceof assert.AssertionError ? error.message : "Read-only token verification failed.");
  process.exitCode = 1;
});
