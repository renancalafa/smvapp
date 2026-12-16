import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const fullSha = /^[0-9a-f]{40}$/;
const mainRef = "refs/heads/main";
const workflowPath = ".github/workflows/ci.yml";
const requiredJobs = ["validate", "integration"];

function requireEvidence(condition, message) {
  if (!condition) throw new Error(message);
}

export async function checkReleasePreflight({ ref, candidate, workflowSha, repositoryId, git, api }) {
  requireEvidence(ref === mainRef, "Release preflight must run on refs/heads/main.");
  requireEvidence(typeof candidate === "string" && candidate.length === 40 && fullSha.test(candidate), "Supply a full lowercase 40-character commit SHA.");
  requireEvidence(candidate === workflowSha, "Requested SHA does not match the workflow SHA.");
  requireEvidence(git(["rev-parse", "HEAD"]) === candidate, "Checkout does not match the requested SHA.");
  requireEvidence(git(["status", "--porcelain=v1", "--untracked-files=all"]) === "", "Release checkout is dirty.");
  const tree = git(["rev-parse", "HEAD^{tree}"]);
  requireEvidence(fullSha.test(tree), "Checkout source-tree hash is unavailable.");

  async function checkMain() {
    const main = await api("/git/ref/heads/main");
    requireEvidence(main.ref === mainRef && main.object?.type === "commit" && main.object.sha === candidate,
      "Requested SHA is not the current remote main commit.");
  }

  await checkMain();
  const workflow = await api("/actions/workflows/ci.yml");
  requireEvidence(workflow.path === workflowPath && Number.isSafeInteger(workflow.id), "Could not identify the trusted CI workflow.");
  const params = new URLSearchParams({ branch: "main", event: "push", head_sha: candidate, per_page: "1" });
  const result = await api(`/actions/workflows/${workflow.id}/runs?${params}`);
  const run = result.workflow_runs?.[0];
  requireEvidence(run, "No trusted CI push run exists for the requested SHA.");
  requireEvidence(run.workflow_id === workflow.id && run.path === workflowPath &&
    run.event === "push" && run.head_branch === "main" && run.head_sha === candidate &&
    run.repository?.id === repositoryId && run.head_repository?.id === repositoryId &&
    Number.isSafeInteger(run.id) && Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0,
  "CI run provenance does not match this repository, workflow, and commit.");
  requireEvidence(run.status === "completed" && run.conclusion === "success", "The latest trusted CI push run did not complete successfully.");

  const jobResult = await api(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
  const jobs = jobResult.jobs;
  requireEvidence(Array.isArray(jobs) && jobResult.total_count === jobs.length, "CI job evidence is incomplete.");
  const evidence = requiredJobs.map((name) => {
    const matching = jobs.filter((job) => job.name === name);
    const [job] = matching;
    requireEvidence(matching.length === 1 && job.run_id === run.id && job.run_attempt === run.run_attempt &&
      job.head_sha === candidate && job.status === "completed" && job.conclusion === "success" && Number.isSafeInteger(job.id),
    `Required CI job ${name} is missing or did not succeed in this run attempt.`);
    return { name, id: job.id };
  });

  await checkMain();
  return { candidate, tree, runId: run.id, attempt: run.run_attempt, jobs: evidence };
}

async function main() {
  const { GITHUB_REF, GITHUB_SHA, GITHUB_REPOSITORY, GITHUB_REPOSITORY_ID, GITHUB_TOKEN,
    RELEASE_COMMIT_SHA, GITHUB_STEP_SUMMARY } = process.env;
  const repositoryId = Number(GITHUB_REPOSITORY_ID);
  requireEvidence(GITHUB_TOKEN && /^[\w.-]+\/[\w.-]+$/.test(GITHUB_REPOSITORY ?? "") &&
    Number.isSafeInteger(repositoryId) && repositoryId > 0, "GitHub workflow identity or read token is unavailable.");

  const git = (args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  async function api(path) {
    const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}${path}`, {
      headers: {
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    requireEvidence(response.ok, `GitHub evidence request failed with HTTP ${response.status}.`);
    return response.json();
  }

  const result = await checkReleasePreflight({
    ref: GITHUB_REF, candidate: RELEASE_COMMIT_SHA, workflowSha: GITHUB_SHA, repositoryId, git, api,
  });
  const runUrl = `https://github.com/${GITHUB_REPOSITORY}/actions/runs/${result.runId}`;
  const summary = [
    "## Release preflight passed",
    "",
    `- Candidate commit \`${result.candidate}\``,
    `- Source tree \`${result.tree}\``,
    `- Trusted CI [run ${result.runId}, attempt ${result.attempt}](${runUrl}/attempts/${result.attempt})`,
    ...result.jobs.map(({ name, id }) => `- [${name}](${runUrl}/job/${id}) passed`),
    "",
    "Production staging requires verification of the trusted live deployment baseline and comparison of the Prisma schema and migrations.",
    "",
  ].join("\n");
  console.log(summary);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, summary);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Release preflight failed: ${error.message}`);
    process.exitCode = 1;
  });
}
