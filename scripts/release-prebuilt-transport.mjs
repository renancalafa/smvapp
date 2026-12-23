import assert from "node:assert/strict";
import { crc32, inflateRawSync } from "node:zlib";
import { digest, maxPayloadBytes, verifyHandoff } from "./release-prebuilt-handoff.mjs";
import { maxEncryptedPayloadBytes } from "./release-artifact-cms.mjs";

const members = new Map([["output.smv.cms", maxEncryptedPayloadBytes], ["manifest.json", 16 * 1024]]);

// Read the small, fixed GitHub transport envelope in memory. ZIP64, comments,
// encryption, multipart archives, and entries other than the two files fail
// closed. No ZIP paths are ever passed to a filesystem extractor.
export function verifyDownloadedHandoff({ zip, expected, run, artifact, decrypt }) {
  assert(Buffer.isBuffer(zip) && zip.length >= 22 && zip.length <= maxPayloadBytes + 1024 * 1024,
    "Invalid artifact transport size");
  assert.equal(zip.length, artifact.size_in_bytes, "GitHub artifact length mismatch");
  const downloadedZipSha256 = digest(zip);
  assert.equal(artifact.digest, `sha256:${downloadedZipSha256}`, "GitHub artifact transport digest mismatch");
  const end = zip.length - 22;
  assert(zip.readUInt32LE(end) === 0x06054b50 && zip.readUInt32LE(end + 4) === 0 &&
    zip.readUInt16LE(end + 8) === 2 && zip.readUInt16LE(end + 10) === 2 &&
    zip.readUInt16LE(end + 20) === 0, "Unexpected artifact ZIP directory");
  const start = zip.readUInt32LE(end + 16);
  assert.equal(start + zip.readUInt32LE(end + 12), end, "Invalid ZIP directory range");

  const files = new Map();
  const ranges = [];
  let offset = start;
  for (let i = 0; i < members.size; i++) {
    assert(offset + 46 <= end && zip.readUInt32LE(offset) === 0x02014b50, "Invalid ZIP member header");
    const flags = zip.readUInt16LE(offset + 8);
    const method = zip.readUInt16LE(offset + 10);
    const crc = zip.readUInt32LE(offset + 16);
    const compressed = zip.readUInt32LE(offset + 20);
    const length = zip.readUInt32LE(offset + 24);
    const nameSize = zip.readUInt16LE(offset + 28);
    const extraSize = zip.readUInt16LE(offset + 30);
    const commentSize = zip.readUInt16LE(offset + 32);
    const disk = zip.readUInt16LE(offset + 34);
    const unixType = (zip.readUInt32LE(offset + 38) >>> 16) & 0o170000;
    const local = zip.readUInt32LE(offset + 42);
    const nameBytes = zip.subarray(offset + 46, offset + 46 + nameSize);
    const name = nameBytes.toString("utf8");
    offset += 46 + nameSize + extraSize + commentSize;
    assert(offset <= end && members.has(name) && !files.has(name) &&
      disk === 0 && [0, 0o100000].includes(unixType) &&
      (flags & ~0x808) === 0 && [0, 8].includes(method) && length > 0 &&
      length <= members.get(name), "Unexpected ZIP member");
    assert(local + 30 <= start && zip.readUInt32LE(local) === 0x04034b50 &&
      zip.readUInt16LE(local + 6) === flags && zip.readUInt16LE(local + 8) === method &&
      zip.readUInt16LE(local + 26) === nameSize, "Inconsistent ZIP local header");
    const data = local + 30 + nameSize + zip.readUInt16LE(local + 28);
    assert(data + compressed <= start && zip.subarray(local + 30, local + 30 + nameSize).equals(nameBytes),
      "Invalid ZIP member bounds");
    let after = data + compressed;
    if (flags & 8) {
      if (after + 4 <= start && zip.readUInt32LE(after) === 0x08074b50) after += 4;
      assert(after + 12 <= start && zip.readUInt32LE(after) === crc &&
        zip.readUInt32LE(after + 4) === compressed && zip.readUInt32LE(after + 8) === length,
      "Invalid ZIP data descriptor");
      after += 12;
    } else {
      assert(zip.readUInt32LE(local + 14) === crc && zip.readUInt32LE(local + 18) === compressed &&
        zip.readUInt32LE(local + 22) === length, "Inconsistent ZIP member sizes");
    }
    ranges.push([local, after]);
    const body = zip.subarray(data, data + compressed);
    const bytes = method === 0 ? body : inflateRawSync(body, { maxOutputLength: length });
    assert(bytes.length === length && crc32(bytes) === crc, "ZIP member integrity mismatch");
    files.set(name, bytes);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  assert(offset === end && ranges[0][0] === 0 && ranges[0][1] === ranges[1][0] &&
    ranges[1][1] === start, "Unexpected or overlapping ZIP data");
  const handoff = {
    payload: decrypt(files.get("output.smv.cms")), manifest: JSON.parse(files.get("manifest.json").toString("utf8")),
    expected, run, artifact, downloadedZipSha256,
  };
  verifyHandoff(handoff);
  return handoff;
}
