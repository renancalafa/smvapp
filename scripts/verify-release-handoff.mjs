import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { checkReleasePreflight } from "./check-release-preflight.mjs";
import { githubReleaseApi, readReleaseArtifact, verifyReleaseDispatch } from "./read-release-artifact.mjs";
import { assertReleasePrivateKey, decryptReleasePayload } from "./release-artifact-cms.mjs";
import { assertApprovedPublicVapid } from "./release-prebuilt-handoff.mjs";
import { inspectPayload } from "./release-prebuilt-payload.mjs";
import { verifyDownloadedHandoff } from "./release-prebuilt-transport.mjs";

export async function verifyReleaseHandoff({
  env, git, github, assertKey = assertReleasePrivateKey, assertVapid = assertApprovedPublicVapid,
  decrypt = decryptReleasePayload, progress = () => {},
}) {
  verifyReleaseDispatch(env);
  assert.equal(env.SMV_HANDOFF_MODE, "verify", "Explicit handoff verification dispatch is required");
  assert(![env.VERCEL_TOKEN, env.DATABASE_URL, env.DIRECT_URL].some(Boolean),
    "Unexpected deployment or database credential in handoff verifier");

  progress("Verify recipient and public build configuration.");
  assertKey(env.SMV_RELEASE_ARTIFACT_KEY);
  assertVapid(env.SMV_RELEASE_PUBLIC_VAPID_KEY);
  progress("Revalidate main, exact source and trusted CI after approval.");
  const evidence = await checkReleasePreflight({
    ref: env.GITHUB_REF, candidate: env.RELEASE_COMMIT_SHA, workflowSha: env.GITHUB_SHA,
    repositoryId: Number(env.GITHUB_REPOSITORY_ID), git, api: github.api,
  });
  progress("Verify GitHub producer run, attempt and selected artifact before download.");
  const selected = await readReleaseArtifact({ env, commit: evidence.candidate, tree: evidence.tree, ...github });
  progress("Check ZIP digest, authenticate and decrypt CMS, and validate manifest and payload in memory.");
  const handoff = verifyDownloadedHandoff({
    ...selected, decrypt: (bytes) => decrypt(bytes, env.SMV_RELEASE_ARTIFACT_KEY),
  });
  const entries = inspectPayload(handoff.payload).length;
  return {
    candidate: evidence.candidate, tree: evidence.tree, ciRun: evidence.runId, ciAttempt: evidence.attempt,
    artifactId: selected.artifact.id, producerRun: selected.run.id, producerAttempt: selected.run.run_attempt,
    zipDigest: handoff.downloadedZipSha256, payloadDigest: handoff.manifest.payload.sha256,
    bytes: handoff.manifest.payload.size, vapidDigest: handoff.manifest.vapidDigest, entries,
  };
}

async function main() {
  const env = process.env;
  const github = githubReleaseApi(env.GITHUB_TOKEN);
  const git = (args) => execFileSync("/usr/bin/git", args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin" },
  }).trim();
  const result = await verifyReleaseHandoff({ env, git, github, progress: console.log });
  const summary = [
    "## Encrypted handoff verified",
    "",
    `- Candidate \`${result.candidate}\`, tree \`${result.tree}\``,
    `- Trusted CI run ${result.ciRun}, attempt ${result.ciAttempt}`,
    `- Producer run ${result.producerRun}, attempt ${result.producerAttempt}, artifact ${result.artifactId}`,
    `- ZIP SHA-256 \`${result.zipDigest}\``,
    `- Payload SHA-256 \`${result.payloadDigest}\`, ${result.bytes} bytes, ${result.entries} entries`,
    `- Public VAPID SHA-256 \`${result.vapidDigest}\``,
    "",
  ].join("\n");
  console.log(summary);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    // Parser and subprocess errors can contain artifact content or credentials.
    console.error("Encrypted handoff verification failed. Check the last verification phase above.");
    process.exitCode = 1;
  });
}
