import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { createECDH } from "node:crypto";
import { crc32, deflateRawSync } from "node:zlib";
import { artifactName, createManifest, digest, publicVapidDigest, toolchain, verifyHandoff, workflowPath } from "./release-prebuilt-handoff.mjs";
import { decryptReleasePayload, encryptReleasePayload } from "./release-artifact-cms.mjs";
import { createHash, X509Certificate } from "node:crypto";
import { verifyReleaseHandoff } from "./verify-release-handoff.mjs";
import { extractVerifiedPayload, inspectPayload } from "./release-prebuilt-payload.mjs";
import { packagePrebuilt } from "./package-release-prebuilt.mjs";
import { verifyDownloadedHandoff } from "./release-prebuilt-transport.mjs";
import { githubReleaseApi, readReleaseArtifact } from "./read-release-artifact.mjs";

const vapid = createECDH("prime256v1");
vapid.generateKeys();
const publicVapid = vapid.getPublicKey().toString("base64url");
const expected = {
  repository: "renancalafa/smvapp", repositoryId: 700, commit: "a".repeat(40),
  tree: "b".repeat(40), workflow: workflowPath, runId: 12, runAttempt: 2,
  builder: toolchain, workflowId: 3, artifactId: 8, vapidDigest: publicVapidDigest(publicVapid),
};

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "smv-package-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "source");
  function write(name, bytes) {
    const file = join(source, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }
  const output = ".vercel/output";
  write(`${output}/config.json`, JSON.stringify({ version: 3 }));
  write(`${output}/static/sw.js`, "service worker");
  write(`${output}/static/offline.html`, "offline");
  write(`${output}/static/_next/static/chunk.js`, "static chunk");
  write(`${output}/diagnostics/build.log`, "not payload");
  write(`${output}/builds.json`, "{}");
  const functionConfig = `${output}/functions/account.func/.vc-config.json`;
  const config = {
    runtime: "nodejs24.x", handler: ".next/server/handler.js",
    filePathMap: {
      ".next/server/handler.js": ".next/server/handler.js",
      "node_modules/pg": "node_modules/pg",
      "node_modules/pg/lib/index.js": "node_modules/pg/lib/index.js",
    },
  };
  write(functionConfig, JSON.stringify(config));
  write(".next/server/handler.js", "adapter implementation");
  write("node_modules/pg/lib/index.js", "driver implementation");
  const run = {
    id: 12, run_attempt: 2, workflow_id: 3, path: workflowPath,
    event: "workflow_dispatch", head_branch: "main", head_sha: expected.commit,
    status: "completed", conclusion: "success",
    repository: { id: 700, full_name: expected.repository }, head_repository: { id: 700 },
  };
  const downloadedZipSha256 = digest(Buffer.from("test transport"));
  const artifact = {
    id: 8, name: artifactName(12, 2), expired: false, size_in_bytes: 800,
    digest: `sha256:${downloadedZipSha256}`,
    workflow_run: { id: 12, repository_id: 700, head_repository_id: 700, head_branch: "main",
      head_sha: expected.commit },
  };
  const pack = () => packagePrebuilt(source, expected);
  const handoff = () => ({ ...pack(), expected, run, artifact, downloadedZipSha256 });
  return { root, source, write, functionConfig, config, pack, handoff };
}

function editHeader(payload, edit) {
  const lengthOffset = Buffer.byteLength("SMVPREBUILT1\n");
  const start = lengthOffset + 4;
  const end = start + payload.readUInt32BE(lengthOffset);
  const header = JSON.parse(payload.subarray(start, end));
  edit(header);
  const bytes = Buffer.from(JSON.stringify(header));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  return Buffer.concat([payload.subarray(0, lengthOffset), size, bytes, payload.subarray(end)]);
}

function transport(input, memberName = "output.smv.cms", encrypted = input.payload) {
  const locals = [];
  const headers = [];
  let offset = 0;
  for (const [path, bytes] of [[memberName, encrypted], ["manifest.json", Buffer.from(JSON.stringify(input.manifest))]]) {
    const name = Buffer.from(path);
    const body = deflateRawSync(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(8, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(name.length, 26);
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50);
    descriptor.writeUInt32LE(crc32(bytes), 4);
    descriptor.writeUInt32LE(body.length, 8);
    descriptor.writeUInt32LE(bytes.length, 12);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(8, 10);
    header.writeUInt32LE(crc32(bytes), 16);
    header.writeUInt32LE(body.length, 20);
    header.writeUInt32LE(bytes.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    locals.push(local, name, body, descriptor);
    headers.push(header, name);
    offset += local.length + name.length + body.length + descriptor.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(2, 8);
  end.writeUInt16LE(2, 10);
  end.writeUInt32LE(headers.reduce((sum, bytes) => sum + bytes.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  const zip = Buffer.concat([...locals, ...headers, end]);
  return { ...input, zip, decrypt: (bytes) => bytes, artifact: {
    ...input.artifact, size_in_bytes: zip.length, digest: `sha256:${digest(zip)}`,
  } };
}

test("packages only output and materializes explicit function maps under output", (t) => {
  const f = fixture(t);
  const input = f.handoff();
  const destination = join(f.root, "verified");
  const output = extractVerifiedPayload(transport(input), destination);
  const config = JSON.parse(readFileSync(join(output, "functions/account.func/.vc-config.json")));
  assert.deepEqual(config.filePathMap, {
    ".next/server/handler.js": ".vercel/output/_smv_files/.next/server/handler.js",
    "node_modules/pg/lib/index.js": ".vercel/output/_smv_files/node_modules/pg/lib/index.js",
  });
  assert.equal(readFileSync(join(output, "_smv_files/node_modules/pg/lib/index.js"), "utf8"), "driver implementation");
  assert(!inspectPayload(input.payload).some(({ name }) => /diagnostics|builds\.json/.test(name)));
});

test("preserves a safe internal function alias", (t) => {
  const f = fixture(t);
  const input = f.handoff();
  input.payload = editHeader(input.payload, (entries) => entries.push({
    name: "functions/alias.func", type: "link", target: "functions/account.func", size: 0,
  }));
  assert(inspectPayload(input.payload).some(({ name, type }) => name === "functions/alias.func" && type === "link"));
  if (process.platform !== "win32") {
    input.manifest = createManifest(expected, input.payload);
    const output = extractVerifiedPayload(transport(input), join(f.root, "linked"));
    assert.equal(JSON.parse(readFileSync(join(output, "functions/alias.func/.vc-config.json"))).runtime, "nodejs24.x");
  }
});

for (const [label, change, message] of [
  ["traversal", (header) => { header[0].name = "functions/../../config.json"; }, /Unsafe archive path/],
  ["absolute path", (header) => { header[0].name = "/config.json"; }, /Unsafe archive path/],
  ["oversize", (header) => { header[0].size = 999_999_999; }, /Invalid archive entry size/],
  ["special entry", (header) => { header[0].type = "fifo"; }, /Unsupported archive entry type/],
  ["unexpected file", (header) => { header[0].name = "project.json"; }, /Unexpected payload path/],
  ["unsafe link", (header) => header.push({ name: "functions/bad.func", type: "link",
    target: "../config.json", size: 0 }), /Unsafe archive path/],
  ["archive duplicates", (header) => header.push({ ...header[0], size: 0 }), /Duplicate archive path/],
]) {
  test(`rejects ${label} before extraction`, (t) => {
    const f = fixture(t);
    assert.throws(() => inspectPayload(editHeader(f.pack().payload, change)), message);
  });
}

test("rejects tampered payload bytes even when archive layout is unchanged", (t) => {
  const input = fixture(t).handoff();
  input.payload[input.payload.length - 1] ^= 1;
  assert.throws(() => verifyHandoff(input), /payload digest mismatch/);
});

test("binds inner payload and manifest to the GitHub ZIP bytes", (t) => {
  const input = fixture(t).handoff();
  const wrapped = transport(input);
  const verified = verifyDownloadedHandoff(wrapped);
  assert.deepEqual(verified.payload, input.payload);
  wrapped.zip[40] ^= 1;
  assert.throws(() => verifyDownloadedHandoff(wrapped), /transport digest mismatch/);
  assert.throws(() => verifyDownloadedHandoff(transport(input, "../output.smv")), /Unexpected ZIP member/);
  input.payload[input.payload.length - 1] ^= 1;
  assert.throws(() => verifyDownloadedHandoff(transport(input)), /payload digest mismatch/);
});

for (const [label, change, message] of [
  ["self-asserted tree", (input) => { input.manifest.tree = "c".repeat(40); }, /Manifest/],
  ["public runtime key changed since build", (input) => { input.expected = { ...input.expected,
    vapidDigest: "d".repeat(64) }; }, /Manifest/],
  ["run attempt", (input) => { input.run.run_attempt = 1; }, /Untrusted workflow run/],
  ["wrong workflow", (input) => { input.run.workflow_id = 25; }, /Untrusted workflow run/],
  ["fork head", (input) => { input.run.head_repository.id = 9; }, /Untrusted workflow run/],
  ["artifact id", (input) => { input.artifact.id = 9; }, /Untrusted artifact identity/],
  ["attempt-specific artifact name", (input) => { input.artifact.name = artifactName(12, 1); }, /Untrusted artifact identity/],
  ["outer download digest", (input) => { input.downloadedZipSha256 = "c".repeat(64); }, /transport digest mismatch/],
]) {
  test(`rejects ${label}`, (t) => {
    const input = fixture(t).handoff();
    change(input);
    assert.throws(() => verifyHandoff(input), message);
  });
}

test("rejects runtime env overrides, new schedules, and unapproved map sources", (t) => {
  const f = fixture(t);
  f.write(f.functionConfig, JSON.stringify({ ...f.config, environment: { DATABASE_URL: "changed" } }));
  assert.throws(f.pack, /Unauthorized runtime configuration/);
  f.write(f.functionConfig, JSON.stringify(f.config));
  f.write(".vercel/output/config.json", JSON.stringify({ version: 3, crons: [{ path: "/api/cron/push" }] }));
  assert.throws(f.pack, /Unauthorized runtime configuration/);
  f.write(".vercel/output/config.json", JSON.stringify({ version: 3 }));
  f.config.filePathMap["unrelated.js"] = "scripts/unrelated.js";
  f.write(f.functionConfig, JSON.stringify(f.config));
  assert.throws(f.pack, /Unexpected mapped source path/);
});

test("rejects credential paths and recognizable credential content", (t) => {
  const f = fixture(t);
  f.write(".vercel/output/static/sw.js", "postgresql://user:password@external.invalid/database");
  assert.throws(f.pack, /Credential-like database URL/);
  f.write(".vercel/output/static/sw.js", "service worker");
  f.write(".vercel/output/static/.env", "secret binding");
  assert.throws(f.pack, /Unsafe archive path/);
});

test("rejects a producer filesystem link outside output", (t) => {
  const f = fixture(t);
  symlinkSync(join(f.source, ".next/server"), join(f.source, ".vercel/output/functions/escape"),
    process.platform === "win32" ? "junction" : "dir");
  assert.throws(f.pack, /escapes its root/);
});

function uploaderEvidence(t) {
  const f = fixture(t);
  const fixtureInput = f.handoff();
  const repositoryId = 1403532562;
  const producer = { ...expected, repositoryId };
  const wrapped = transport({
    ...fixtureInput,
    manifest: createManifest(producer, fixtureInput.payload),
    run: { ...fixtureInput.run, repository: { id: repositoryId, full_name: expected.repository },
      head_repository: { id: repositoryId } },
    artifact: { ...fixtureInput.artifact, workflow_run: { ...fixtureInput.artifact.workflow_run,
      repository_id: repositoryId, head_repository_id: repositoryId } },
  });
  const calls = [];
  const responses = {
    "/actions/workflows/release-preflight.yml": { id: 3, path: workflowPath, state: "active" },
    "/actions/runs/12": wrapped.run,
    "/actions/artifacts/8": wrapped.artifact,
    "/actions/runs/12/attempts/2/jobs?per_page=100": {
      total_count: 1, jobs: [{ name: "prebuilt", run_id: 12, run_attempt: 2,
        head_sha: producer.commit, status: "completed", conclusion: "success",
        steps: [{ name: "Publish encrypted release candidate", conclusion: "success" }] }],
    },
  };
  const input = {
    env: {
      GITHUB_ACTIONS: "true", GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REPOSITORY: producer.repository, GITHUB_REPOSITORY_ID: String(repositoryId),
      GITHUB_WORKFLOW_REF: `${producer.repository}/${workflowPath}@refs/heads/main`,
      GITHUB_SHA: producer.commit, GITHUB_WORKFLOW_SHA: producer.commit, GITHUB_RUN_ID: "13",
      SMV_PRODUCER_RUN_ID: "12", SMV_PRODUCER_RUN_ATTEMPT: "2", SMV_PREBUILT_ARTIFACT_ID: "8",
      SMV_RELEASE_PUBLIC_VAPID_KEY: publicVapid,
    },
    commit: producer.commit, tree: producer.tree,
    api: async (path) => { calls.push(path); assert(Object.hasOwn(responses, path)); return responses[path]; },
    download: async (id, size) => {
      calls.push("download");
      assert.equal(id, 8);
      assert.equal(size, wrapped.zip.length);
      return wrapped.zip;
    },
  };
  return { input, responses, calls, f };
}

test("prebuilt payload requires Node 24 and rejects a Node 26 function", (t) => {
  const f = fixture(t);
  assert.doesNotThrow(f.pack);
  f.config.runtime = "nodejs26.x";
  f.write(f.functionConfig, JSON.stringify(f.config));
  assert.throws(f.pack, /Unexpected runtime/);
});

test("function maps accept reviewed hashed runtime packages and reject unrelated Next dependencies", (t) => {
  const f = fixture(t);
  for (const mapped of [
    ".next/node_modules/@prisma/client-2c3a283f134fdcb6",
    ".next/node_modules/pg-587764f78a6c7a9c",
    ".next/node_modules/@aws-sdk/client-s3-ecbef8e33fd0b8f0",
  ]) {
    f.write(mapped + "/package.json", "{}");
    f.config.filePathMap[mapped] = mapped;
  }
  f.write(f.functionConfig, JSON.stringify(f.config));
  const output = extractVerifiedPayload(transport(f.handoff()), join(f.root, "expanded"));
  const { filePathMap } = JSON.parse(readFileSync(join(output, "functions/account.func/.vc-config.json")));
  for (const name of Object.keys(f.config.filePathMap).filter((name) => name.startsWith(".next/node_modules/"))) {
    assert.equal(filePathMap[name + "/package.json"], ".vercel/output/_smv_files/" + name + "/package.json");
  }

  f.config.filePathMap["unexpected.js"] = ".next/node_modules/unreviewed-ecbef8e33fd0b8f0/index.js";
  f.write(".next/node_modules/unreviewed-ecbef8e33fd0b8f0/index.js", "");
  f.write(f.functionConfig, JSON.stringify(f.config));
  assert.throws(f.pack, /Unexpected mapped source path/);
});

test("uploader selects artifact through authenticated metadata and verifies the same ZIP", async (t) => {
  const { input, calls, f } = uploaderEvidence(t);
  const selected = await readReleaseArtifact(input);
  assert.equal(calls.at(-1), "download");
  const handoff = { ...selected, decrypt: (bytes) => bytes };
  assert.equal(verifyDownloadedHandoff(handoff).manifest.tree, input.tree);
  extractVerifiedPayload(handoff, join(f.root, "uploader-output"));
});

test("mapped directory descendants reject credentials, conflicting targets, and links", (t) => {
  const f = fixture(t);
  f.write("node_modules/pg/.env", "fixture");
  assert.throws(f.pack, /Unsafe archive path/);
  rmSync(join(f.source, "node_modules/pg/.env"));
  f.write("node_modules/alternate/index.js", "another dependency");
  f.config.filePathMap["node_modules/pg/lib/index.js"] = "node_modules/alternate/index.js";
  f.write(f.functionConfig, JSON.stringify(f.config));
  assert.throws(f.pack, /Conflicting mapped function destination/);
  f.config.filePathMap["node_modules/pg/lib/index.js"] = "node_modules/pg/lib/index.js";
  f.write(f.functionConfig, JSON.stringify(f.config));
  symlinkSync(join(f.source, ".next/server"), join(f.source, "node_modules/pg/link"),
    process.platform === "win32" ? "junction" : "dir");
  assert.throws(f.pack, /Invalid mapped source type/);
});

test("only a matching CMS private key exposes the release payload", (t) => {
  const f = fixture(t);
  const openssl = process.platform === "win32" ? "C:/Program Files/Git/usr/bin/openssl.exe" : "/usr/bin/openssl";
  function recipient(prefix) {
    const key = join(f.root, prefix + ".key");
    const cert = join(f.root, prefix + ".pem");
    const config = join(f.root, "openssl.cnf");
    writeFileSync(config, "[req]\ndistinguished_name=dn\n[dn]\n");
    const result = spawnSync(openssl, ["req", "-x509", "-newkey", "rsa:3072", "-noenc",
      "-config", config, "-subj", "/CN=SMV test build", "-days", "1", "-keyout", key, "-out", cert],
    { env: {}, encoding: "utf8", timeout: 15_000 });
    assert.equal(result.status, 0, "Could not create ephemeral CMS test recipient");
    return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
  }
  const { key, cert } = recipient("expected");
  const wrong = recipient("wrong");
  const fingerprint = createHash("sha256").update(
    new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" }),
  ).digest("hex");
  const options = { openssl, fingerprint };
  const input = f.handoff();
  assert.throws(() => encryptReleasePayload(input.payload, cert, { openssl, fingerprint: null }), /fingerprint is not configured/);
  assert.throws(() => encryptReleasePayload(input.payload, cert, { openssl }), /reviewed fingerprint/);
  assert.throws(() => encryptReleasePayload(input.payload, wrong.cert, options), /reviewed fingerprint/);
  const encrypted = encryptReleasePayload(input.payload, cert, options);
  const wrapped = transport(input, "output.smv.cms", encrypted);
  assert.deepEqual(verifyDownloadedHandoff({
    ...wrapped, decrypt: (bytes) => decryptReleasePayload(bytes, key, options),
  }).payload, input.payload);
  assert.throws(() => decryptReleasePayload(encrypted, wrong.key, options), /reviewed fingerprint/);
  encrypted[encrypted.length - 1] ^= 1;
  assert.throws(() => decryptReleasePayload(encrypted, key, options), /CMS operation failed/);
});

for (const [label, change, error] of [
  ["ambiguous artifact selection", ({ input }) => { input.env.SMV_PREBUILT_ARTIFACT_ID = "08"; }, /artifact selection/],
  ["same producer and uploader run", ({ input }) => { input.env.GITHUB_RUN_ID = "12"; }, /separate completed/],
  ["unauthorized branch", ({ input }) => { input.env.GITHUB_REF = "refs/heads/topic"; }, /manual dispatch/],
  ["stale producer SHA", ({ responses }) => { responses["/actions/runs/12"].head_sha = "d".repeat(40); }, /Untrusted workflow run/],
  ["stale producer attempt", ({ responses }) => { responses["/actions/runs/12"].run_attempt = 3; }, /Untrusted workflow run/],
  ["artifact from a different run", ({ responses }) => { responses["/actions/artifacts/8"].workflow_run.id = 99; }, /Untrusted artifact/],
  ["wrong artifact ID in GitHub metadata", ({ responses }) => { responses["/actions/artifacts/8"].id = 77; }, /Untrusted artifact/],
  ["wrong workflow", ({ responses }) => { responses["/actions/workflows/release-preflight.yml"].path = ".github/workflows/other.yml"; }, /Untrusted artifact producer/],
  ["failed producer build", ({ responses }) => { responses["/actions/runs/12/attempts/2/jobs?per_page=100"].jobs[0].conclusion = "failure"; }, /did not succeed/],
  ["skipped producer publication", ({ responses }) => {
    responses["/actions/runs/12/attempts/2/jobs?per_page=100"].jobs[0].steps[0].conclusion = "skipped";
  }, /Explicit producer publication/],
]) {
  test(`uploader rejects ${label} before download`, async (t) => {
    const fixture = uploaderEvidence(t);
    change(fixture);
    await assert.rejects(readReleaseArtifact(fixture.input), error);
    assert(!fixture.calls.includes("download"));
  });
}

function rehearsal(t) {
  const f = uploaderEvidence(t);
  const { input, responses } = f;
  const sha = input.commit;
  const repository = { id: Number(input.env.GITHUB_REPOSITORY_ID) };
  const ci = { id: 80, run_attempt: 1, workflow_id: 41, path: ".github/workflows/ci.yml",
    event: "push", head_branch: "main", head_sha: sha, repository, head_repository: repository,
    status: "completed", conclusion: "success" };
  responses["/git/ref/heads/main"] = { ref: "refs/heads/main", object: { type: "commit", sha } };
  responses["/actions/workflows/ci.yml"] = { id: 41, path: ci.path };
  responses[`/actions/workflows/41/runs?branch=main&event=push&head_sha=${sha}&per_page=1`] = { workflow_runs: [ci] };
  responses["/actions/runs/80/attempts/1/jobs?per_page=100"] = {
    total_count: 2, jobs: ["validate", "integration"].map((name, index) => ({
      id: 81 + index, name, run_id: 80, run_attempt: 1, head_sha: sha, status: "completed", conclusion: "success",
    })),
  };
  return { ...f, ci, options: {
    env: { ...input.env, RELEASE_COMMIT_SHA: sha, SMV_HANDOFF_MODE: "verify", SMV_RELEASE_ARTIFACT_KEY: "test-only" },
    git: ([command, ref]) => command === "status" ? "" : ref === "HEAD^{tree}" ? input.tree : sha,
    github: { api: input.api, download: input.download },
    assertKey: (key) => assert.equal(key, "test-only"),
    assertVapid: publicVapidDigest,
    decrypt: (bytes) => bytes,
  } };
}

test("verification-only dispatch revalidates exact CI and returns only trusted handoff evidence", async (t) => {
  const { options, calls } = rehearsal(t);
  const result = await verifyReleaseHandoff(options);
  assert.equal(result.artifactId, 8);
  assert.equal(result.ciRun, 80);
  assert.equal(result.vapidDigest, publicVapidDigest(publicVapid));
  assert(calls.indexOf("/actions/runs/80/attempts/1/jobs?per_page=100") < calls.indexOf("download"));
  assert(!("payload" in result));
});

for (const [name, change, expectedError] of [
  ["default dispatch", ({ options }) => { options.env.SMV_HANDOFF_MODE = "off"; }, /Explicit handoff/],
  ["non-main dispatch", ({ options }) => { options.env.GITHUB_REF = "refs/heads/topic"; }, /official repository main/],
  ["failed CI", ({ ci }) => { ci.conclusion = "failure"; }, /CI push run did not complete successfully/],
  ["unexpected remote main", ({ responses }) => {
    responses["/git/ref/heads/main"].object.sha = "0".repeat(40);
  }, /current remote main/],
  ["deployment credential present", ({ options }) => { options.env.VERCEL_TOKEN = "test"; }, /Unexpected deployment/],
  ["unapproved VAPID key", ({ options }) => { delete options.assertVapid; }, /does not match the reviewed digest/],
  ["wrong recipient key", ({ options }) => { delete options.assertKey; }, /Missing release artifact decryption key/],
  ["incorrect artifact ID", ({ responses }) => { responses["/actions/artifacts/8"].id = 19; }, /Untrusted artifact/],
]) {
  test(`handoff rehearsal blocks ${name} before download`, async (t) => {
    const f = rehearsal(t);
    change(f);
    await assert.rejects(verifyReleaseHandoff(f.options), expectedError);
    assert(!f.calls.includes("download"));
  });
}

test("artifact storage receives no GitHub authorization and unexpected hosts fail", async () => {
  let calls = 0;
  const response = (location) => new Response(null, { status: 302, headers: { location } });
  const github = githubReleaseApi("synthetic", async (url, options) => {
    calls++;
    if (calls === 1) {
      assert.equal(options.headers.Authorization, "Bearer synthetic");
      assert.equal(options.redirect, "manual");
      return response("https://example.blob.core.windows.net/fixture");
    }
    assert.equal(options.headers, undefined);
    assert.equal(options.redirect, "error");
    return new Response(Buffer.from([1, 2, 3]));
  });
  assert.deepEqual(await github.download(8, 3), Buffer.from([1, 2, 3]));
  const denied = githubReleaseApi("synthetic", async () => response("https://example.invalid/fixture"));
  await assert.rejects(denied.download(8, 3), /Unexpected artifact download host/);
});
