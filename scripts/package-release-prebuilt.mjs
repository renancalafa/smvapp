import assert from "node:assert/strict";
import { lstatSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertApprovedPublicVapid, createManifest, maxPayloadBytes, readBounded, toolchain, workflowPath,
} from "./release-prebuilt-handoff.mjs";
import { assertReleaseCertificate, encryptReleasePayload } from "./release-artifact-cms.mjs";
import { encodePayload, inspectPayload, maxFile, safePath } from "./release-prebuilt-payload.mjs";

const toPosix = (name) => name.split(sep).join("/");
const outputName = ".vercel/output";
const payloadRoots = new Set(["config.json", "functions", "static", "prerenders"]);
// Builder logs and build bookkeeping are outside the deployment payload.
const omittedRoots = new Set(["builds.json", "diagnostics"]);
const allowedSource = /^(?:(?:\.next\/server|node_modules|src\/generated\/prisma)\/.+|\.next\/(?:BUILD_ID|package\.json|[a-z-]+-manifest\.json|required-server-files\.json)|package\.json)$/;
// Turbopack assigns these locked runtime packages hashed names under .next.
const mappedRuntimeDependency = /^\.next\/node_modules\/(?:@aws-sdk\/client-s3|@prisma\/(?:adapter-pg|client)|next|pg|react(?:-dom)?|web-push)-[a-f0-9]{16}(?:\/.+)?$/;
const isAllowedSource = (source) => allowedSource.test(source) || mappedRuntimeDependency.test(source);

function resolveInside(root, file) {
  const actual = realpathSync(file);
  assert(actual.startsWith(root + sep), "Build output reference escapes its root");
  return actual;
}

export function packagePrebuilt(buildRoot, identity) {
  const root = realpathSync(buildRoot);
  const output = join(root, outputName);
  assert.equal(resolveInside(root, output), output, "Unexpected output root link");
  const entries = new Map();
  let fileBytes = 0;
  function addDirectory(name) {
    if (name === "." || entries.has(name)) return;
    safePath(name);
    addDirectory(dirname(name).split(sep).join("/"));
    entries.set(name, { name, type: "dir", size: 0 });
  }
  function putFile(name, bytes, executable = false) {
    safePath(name);
    assert(!entries.has(name), "Duplicate package path");
    fileBytes += bytes.length;
    assert(fileBytes <= maxPayloadBytes, "Oversized payload");
    addDirectory(dirname(name).split(sep).join("/"));
    entries.set(name, { name, type: "file", size: bytes.length, bytes, executable });
  }
  function copyMappedSource(actual, canonical, target, mapped) {
    safePath(target);
    const stat = lstatSync(actual);
    if (stat.isDirectory()) {
      for (const child of readdirSync(actual)) {
        safePath(child);
        copyMappedSource(join(actual, child), `${canonical}/${child}`, `${target}/${child}`, mapped);
      }
      return;
    }
    // Root references have already been resolved inside the approved tree.
    // Descendant links and special files never enter a mapped package.
    assert(stat.isFile(), "Invalid mapped source type");
    const destination = `_smv_files/${canonical}`;
    if (!entries.has(destination)) {
      putFile(destination, readBounded(actual, maxFile), Boolean(stat.mode & 0o111));
    }
    const source = `${outputName}/${destination}`;
    assert(!mapped.has(target) || mapped.get(target) === source, "Conflicting mapped function destination");
    mapped.set(target, source);
  }
  function mappedSource(source, target, mapped) {
    assert(typeof source === "string", "Invalid function reference");
    if (source.startsWith(outputName + "/")) {
      const name = safePath(source.slice(outputName.length + 1));
      assert(payloadRoots.has(name.split("/")[0]), "Unexpected mapped output path");
      const actual = resolveInside(output, join(output, name));
      const canonical = safePath(toPosix(relative(output, actual)));
      assert(payloadRoots.has(canonical.split("/")[0]), "Unexpected resolved output source");
      return copyMappedSource(actual, `output/${canonical}`, target, mapped);
    }
    safePath(source);
    assert(isAllowedSource(source), `Unexpected mapped source path: ${source.slice(0, 240)}`);
    const actual = resolveInside(root, join(root, source));
    const canonical = safePath(toPosix(relative(root, actual)));
    assert(isAllowedSource(canonical), `Unexpected resolved mapped source path: ${canonical.slice(0, 240)}`);
    copyMappedSource(actual, canonical, target, mapped);
  }
  function visit(file, name) {
    safePath(name);
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) {
      const target = toPosix(relative(output, resolveInside(output, file)));
      entries.set(name, { name, type: "link", size: 0, target });
      return;
    }
    if (stat.isDirectory()) {
      addDirectory(name);
      for (const child of readdirSync(file)) visit(join(file, child), `${name}/${child}`);
      return;
    }
    assert(stat.isFile(), "Unexpected special file in output");
    let bytes = readBounded(file, maxFile);
    if (name.endsWith(".func/.vc-config.json")) {
      const config = JSON.parse(bytes.toString("utf8"));
      if (config.filePathMap !== undefined) {
        assert(config.filePathMap && typeof config.filePathMap === "object" &&
          !Array.isArray(config.filePathMap), "Invalid function file map");
        const mapped = new Map();
        for (const [target, source] of Object.entries(config.filePathMap)) {
          mappedSource(source, target, mapped);
        }
        config.filePathMap = Object.fromEntries(mapped);
        bytes = Buffer.from(JSON.stringify(config));
      }
    }
    putFile(name, bytes, Boolean(stat.mode & 0o111));
  }
  for (const name of readdirSync(output)) {
    if (omittedRoots.has(name)) continue;
    assert(payloadRoots.has(name), "Unexpected Vercel output root");
    visit(join(output, name), name);
  }
  const payload = encodePayload([...entries.values()].sort((a, b) => a.name.localeCompare(b.name, "en")));
  inspectPayload(payload);
  return { payload, manifest: createManifest(identity, payload) };
}

function main() {
  const [buildRoot, destination, commit, tree] = process.argv.slice(2);
  const env = process.env;
  assert.equal(env.GITHUB_ACTIONS, "true");
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(env.GITHUB_REF, "refs/heads/main");
  assert.equal(env.GITHUB_SHA, commit);
  assert.equal(env.GITHUB_WORKFLOW_SHA, commit);
  assert.equal(env.GITHUB_WORKFLOW_REF, `${env.GITHUB_REPOSITORY}/${workflowPath}@refs/heads/main`);
  assertReleaseCertificate(env.SMV_RELEASE_ARTIFACT_CERT);
  const { manifest, payload } = packagePrebuilt(buildRoot, {
    repository: env.GITHUB_REPOSITORY, repositoryId: Number(env.GITHUB_REPOSITORY_ID),
    commit, tree, workflow: workflowPath, runId: Number(env.GITHUB_RUN_ID),
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT), builder: toolchain,
    vapidDigest: assertApprovedPublicVapid(env.SMV_RELEASE_PUBLIC_VAPID_KEY),
  });
  const encrypted = encryptReleasePayload(payload, env.SMV_RELEASE_ARTIFACT_CERT);
  mkdirSync(resolve(destination), { mode: 0o700 });
  writeFileSync(join(destination, "output.smv.cms"), encrypted, { flag: "wx", mode: 0o600 });
  writeFileSync(join(destination, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n",
    { flag: "wx", mode: 0o600 });
  console.log(`Validated local prebuilt package (${manifest.payload.size} bytes, SHA-256 ${manifest.payload.sha256}).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
