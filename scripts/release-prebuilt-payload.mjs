import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { maxPayloadBytes } from "./release-prebuilt-handoff.mjs";
import { verifyDownloadedHandoff } from "./release-prebuilt-transport.mjs";
import { releaseNodeVersion } from "./release-runtime-evidence.mjs";

const magic = Buffer.from("SMVPREBUILT1\n");
const maxEntries = 30_000;
const maxHeader = 8 * 1024 * 1024;
export const maxFile = 64 * 1024 * 1024;
const roots = new Set(["functions", "static", "prerenders", "_smv_files"]);
const forbiddenPath = /^(?:\.env(?:\.|$)|\.git$|\.npmrc$|\.netrc$|\.vercel$|auth\.json$|credentials(?:\.json)?$)|\.(?:pem|key|pfx|p12)$/i;

export function safePath(name) {
  assert(typeof name === "string" && name.length <= 512, "Invalid archive path");
  const parts = name.split("/");
  assert(parts.length <= 40 && parts.every((part) =>
    /^[a-z0-9_.@+()[\]%-]+$/i.test(part) && part !== "." && part !== ".." &&
    !part.endsWith(".") && !forbiddenPath.test(part) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)), "Unsafe archive path");
  return name;
}

const noCredentials = [
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[A-Z0-9]{16})\b/,
  /\b(?:postgres(?:ql)?|mysql|redis):\/\/[^\s:/@"']+:[^\s/@"']+@[^\s/"']+/gi,
];

function scanBytes(bytes) {
  const text = bytes.toString("utf8");
  for (const pattern of noCredentials.slice(0, 2)) {
    assert(!pattern.test(text), "Credential-like content in payload");
  }
  for (const [url] of text.matchAll(noCredentials[2])) {
    assert(url === "postgresql://ci:ci@127.0.0.1:1", "Credential-like database URL in payload");
  }
}

function noRuntimeOverrides(value) {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (/^(?:env|environment|environmentVariables|envVarsInUse|buildEnv|runtimeEnv|secrets|crons?|schedules?)$/i.test(key)) {
      assert(child && typeof child === "object" && Object.keys(child).length === 0,
        "Unauthorized runtime configuration");
    } else {
      noRuntimeOverrides(child);
    }
  }
}

function validateRecords(records) {
  assert(records.length > 0 && records.length <= maxEntries, "Invalid archive entry count");
  const index = new Map();
  const folded = new Set();
  for (const record of records) {
    const { name, type, size } = record;
    safePath(name);
    assert(!folded.has(name.toLowerCase()), "Duplicate archive path");
    folded.add(name.toLowerCase());
    assert(name === "config.json" || roots.has(name.split("/")[0]), "Unexpected payload path");
    assert(["file", "dir", "link"].includes(type), "Unsupported archive entry type");
    assert(Number.isSafeInteger(size) && size >= 0 && size <= maxFile, "Invalid archive entry size");
    assert(type === "file" || size === 0, "Unexpected archive entry data");
    assert(type === "link" ? typeof record.target === "string" : record.target === undefined,
      "Unexpected link target");
    assert(type === "file" ? [false, true].includes(record.executable) : record.executable === undefined,
      "Unexpected archive file mode");
    index.set(name, record);
  }
  const linkedTarget = (record) => {
    const target = safePath(record.target);
    const leaf = index.get(target);
    assert(leaf && leaf.type !== "link", "Dangling or chained archive link");
    assert(!record.name.startsWith(target + "/"), "Cyclic archive link");
    const root = record.name.split("/")[0];
    assert(root === "functions" && target.startsWith("functions/"), "Unexpected link scope");
    assert(!record.name.endsWith("/.vc-config.json") && !target.endsWith("/.vc-config.json"),
      "Unexpected function config link");
    if (leaf.type === "dir") {
      assert(record.name.endsWith(".func") && target.endsWith(".func") &&
        record.name.split(".func/").length === 1 && target.split(".func/").length === 1,
      "Unexpected function directory alias");
    }
    return leaf;
  };
  for (const record of records) {
    if (record.type === "link") linkedTarget(record);
    const parent = posix.dirname(record.name);
    assert(parent === "." || index.get(parent)?.type === "dir", "Invalid archive parent");
  }
  assert(index.get("config.json")?.type === "file" && index.get("functions")?.type === "dir" &&
    index.get("static")?.type === "dir", "Incomplete Vercel output");
  for (const file of ["static/sw.js", "static/offline.html"]) {
    assert(index.get(file)?.type === "file", "Missing required static asset");
  }
  assert(records.some(({ name, type }) => name.startsWith("static/_next/static/") && type === "file"),
    "Missing Next.js static assets");

  const parseConfig = (record) => {
    assert(record.size <= 4 * 1024 * 1024, "Oversized Vercel configuration");
    const value = JSON.parse(record.bytes.toString("utf8"));
    assert(value && typeof value === "object", "Invalid Vercel configuration");
    noRuntimeOverrides(value);
    return value;
  };
  assert.equal(parseConfig(index.get("config.json")).version, 3, "Unsupported Build Output API version");
  const configs = records.filter(({ name, type }) => type === "file" &&
    name.startsWith("functions/") && name.endsWith(".func/.vc-config.json"));
  assert(configs.length > 0, "Missing Vercel functions");
  const mapped = new Set();
  for (const record of configs) {
    const config = parseConfig(record);
    assert.equal(config.runtime, `nodejs${releaseNodeVersion}`, "Unexpected runtime");
    const mount = posix.dirname(record.name);
    assert(config.filePathMap === undefined || (config.filePathMap &&
      typeof config.filePathMap === "object" && !Array.isArray(config.filePathMap)), "Invalid function file map");
    const files = config.filePathMap ?? {};
    const handler = safePath(config.handler);
    const entry = index.get(`${mount}/${handler}`);
    assert(Object.hasOwn(files, handler) || entry?.type === "file" ||
      (entry?.type === "link" && linkedTarget(entry).type === "file"), "Missing function handler");
    const destinations = new Set();
    for (const [name, source] of Object.entries(files)) {
      safePath(name);
      assert(!destinations.has(name.toLowerCase()), "Duplicate function file destination");
      destinations.add(name.toLowerCase());
      assert(typeof source === "string" && source.startsWith(".vercel/output/_smv_files/"),
        "Unexpected function file source");
      const local = safePath(source.slice(".vercel/output/".length));
      assert(["file", "dir"].includes(index.get(local)?.type), "Missing mapped function file");
      mapped.add(local);
    }
  }
  for (const record of records) {
    if (record.type !== "file") continue;
    if (record.name.startsWith("_smv_files/")) assert(mapped.has(record.name), "Unreferenced mapped file");
    if (record.name.endsWith(".prerender-config.json")) parseConfig(record);
    if (record.name.endsWith("/.vc-config.json")) assert(configs.includes(record), "Unexpected function config");
    scanBytes(record.bytes);
  }
}

// Uncompressed, length-prefixed header + consecutive file bytes. The same
// parser validates all sizes, metadata and bytes before any filesystem writes.
export function encodePayload(records) {
  validateRecords(records);
  const header = Buffer.from(JSON.stringify(records.map(({ name, type, size, target, executable }) =>
    ({ name, type, size, target, executable }))));
  assert(header.length <= maxHeader, "Oversized archive header");
  const size = Buffer.alloc(4);
  size.writeUInt32BE(header.length);
  const chunks = [magic, size, header, ...records.filter((entry) => entry.type === "file").map((entry) => {
    assert.equal(entry.bytes.length, entry.size, "Archive entry size mismatch");
    return entry.bytes;
  })];
  assert(chunks.reduce((total, bytes) => total + bytes.length, 0) <= maxPayloadBytes, "Oversized archive");
  return Buffer.concat(chunks);
}

export function inspectPayload(bytes) {
  assert(bytes.length <= maxPayloadBytes && bytes.subarray(0, magic.length).equals(magic) &&
    bytes.length >= magic.length + 4, "Invalid payload format");
  const headerSize = bytes.readUInt32BE(magic.length);
  const offset = magic.length + 4;
  let end = offset + headerSize;
  assert(headerSize <= maxHeader && end <= bytes.length, "Invalid archive header size");
  const header = JSON.parse(bytes.subarray(offset, end).toString("utf8"));
  assert(Array.isArray(header) && header.length <= maxEntries, "Invalid archive header");
  const records = header.map((record) => {
    assert(record && Object.keys(record).every((key) =>
      ["name", "type", "size", "target", "executable"].includes(key)), "Unexpected archive metadata");
    assert(Number.isSafeInteger(record.size) && record.size >= 0 && record.size <= maxFile &&
      end + record.size <= bytes.length, "Invalid archive entry size");
    const data = bytes.subarray(end, end + record.size);
    end += record.size;
    return { ...record, bytes: data };
  });
  assert.equal(end, bytes.length, "Unexpected trailing payload bytes");
  validateRecords(records);
  return records;
}

export function extractVerifiedPayload(handoff, destination) {
  const { payload } = verifyDownloadedHandoff(handoff);
  return extractPrebuiltPayload(payload, destination);
}

// Also used to rehearse extraction from the producer's freshly validated bytes.
export function extractPrebuiltPayload(payload, destination) {
  const records = inspectPayload(payload);
  // The caller owns the destination parent. Require a new private workspace.
  mkdirSync(destination, { mode: 0o700 });
  const output = join(destination, ".vercel", "output");
  mkdirSync(output, { recursive: true, mode: 0o700 });
  const directories = records.filter(({ type }) => type === "dir").sort((a, b) => a.name.length - b.name.length);
  for (const { name } of directories) mkdirSync(join(output, name), { mode: 0o700 });
  for (const record of records) {
    if (record.type === "file") {
      writeFileSync(join(output, record.name), record.bytes, { flag: "wx", mode: record.executable ? 0o700 : 0o600 });
    }
  }
  for (const record of records) {
    if (record.type === "link") {
      symlinkSync(posix.relative(posix.dirname(record.name), record.target), join(output, record.name));
    }
  }
  return output;
}
