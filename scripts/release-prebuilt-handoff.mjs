import assert from "node:assert/strict";
import { createHash, ECDH } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

export const workflowPath = ".github/workflows/release-preflight.yml";
export const toolchain = "vercel@69.2.0/linux-x64";
export const maxPayloadBytes = 256 * 1024 * 1024;
const sha1 = /^[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const positive = (value) => Number.isSafeInteger(value) && value > 0;

export function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function publicVapidDigest(value) {
  assert(typeof value === "string" && /^[A-Za-z0-9_-]{87}$/.test(value), "Missing approved public VAPID key");
  const bytes = Buffer.from(value, "base64url");
  assert(bytes.toString("base64url") === value && bytes.length === 65 && bytes[0] === 4,
    "Invalid approved public VAPID key");
  ECDH.convertKey(bytes, "prime256v1");
  return digest(bytes);
}

export function assertApprovedPublicVapid(value) {
  const reviewedDigest = "0f645d0ff70e1398c2be6eb3fadc6cf4b09fc913f8035a6fb9d0dfcc8427b06a";
  const actual = publicVapidDigest(value);
  assert(actual === reviewedDigest, "Public VAPID key does not match the reviewed digest");
  return actual;
}

export function readBounded(file, limit) {
  const fd = openSync(file, "r");
  try {
    const stat = fstatSync(fd);
    assert(stat.isFile() && stat.size <= limit, "Invalid file type or size");
    const bytes = Buffer.alloc(stat.size);
    assert.equal(readSync(fd, bytes, 0, bytes.length, 0), bytes.length, "Incomplete file read");
    assert.equal(readSync(fd, Buffer.alloc(1), 0, 1, bytes.length), 0, "Unexpected trailing data");
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function artifactName(runId, runAttempt) {
  return `smv-prebuilt-${runId}-${runAttempt}`;
}

export function createManifest(identity, payload) {
  const { repository, repositoryId, commit, tree, workflow, runId, runAttempt, builder, vapidDigest } = identity;
  assert(typeof repository === "string" && /^[\w.-]+\/[\w.-]+$/.test(repository), "Invalid repository");
  assert(positive(repositoryId) && positive(runId) && positive(runAttempt), "Invalid workflow identity");
  assert(typeof commit === "string" && sha1.test(commit) && typeof tree === "string" && sha1.test(tree),
    "Invalid commit or tree");
  assert.equal(workflow, workflowPath);
  assert.equal(builder, toolchain);
  assert(typeof vapidDigest === "string" && sha256.test(vapidDigest), "Invalid public build configuration digest");
  assert(payload.length > 0 && payload.length <= maxPayloadBytes, "Invalid payload size");
  return {
    version: 2, repository, repositoryId, commit, tree, workflow, runId, runAttempt, builder, vapidDigest,
    payload: { sha256: digest(payload), size: payload.length },
  };
}

// The caller must obtain run/artifact from the authenticated GitHub API, use
// the actual download bytes for the transport digest, and select the expected
// candidate, attempt and artifact ID independently of the downloaded files.
export function verifyArtifactEvidence({ expected, run, artifact }) {
  assert(positive(expected.workflowId) && positive(expected.artifactId), "Missing trusted workflow or artifact ID");
  assert(run.id === expected.runId && run.run_attempt === expected.runAttempt &&
    run.workflow_id === expected.workflowId && run.path === expected.workflow &&
    run.event === "workflow_dispatch" && run.head_branch === "main" &&
    run.head_sha === expected.commit && run.status === "completed" && run.conclusion === "success" &&
    run.repository?.id === expected.repositoryId && run.repository?.full_name === expected.repository &&
    run.head_repository?.id === expected.repositoryId, "Untrusted workflow run");
  const origin = artifact.workflow_run;
  assert(artifact.id === expected.artifactId &&
    artifact.name === artifactName(expected.runId, expected.runAttempt) && artifact.expired === false &&
    origin?.id === run.id && origin.repository_id === expected.repositoryId &&
    origin.head_repository_id === expected.repositoryId && origin.head_branch === "main" &&
    origin.head_sha === expected.commit, "Untrusted artifact identity");
  assert(positive(artifact.size_in_bytes) && artifact.size_in_bytes <= maxPayloadBytes + 1024 * 1024 &&
    typeof artifact.digest === "string" && artifact.digest.startsWith("sha256:") &&
    sha256.test(artifact.digest.slice(7)), "Missing GitHub artifact transport digest");
}

export function verifyHandoff({ payload, manifest, expected, run, artifact, downloadedZipSha256 }) {
  verifyArtifactEvidence({ expected, run, artifact });
  assert.deepEqual(manifest, createManifest(expected, payload), "Manifest or payload digest mismatch");
  assert(typeof downloadedZipSha256 === "string" && sha256.test(downloadedZipSha256) &&
    artifact.digest === `sha256:${downloadedZipSha256}`, "GitHub artifact transport digest mismatch");
}
