import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, X509Certificate } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maxPayloadBytes } from "./release-prebuilt-handoff.mjs";

export const maxEncryptedPayloadBytes = maxPayloadBytes + 16 * 1024;
// Independently reviewed SHA-256 of the dedicated recipient's DER SPKI.
const releaseRecipientFingerprint = "aa982781f3ccd4bf0b65361d56dce31f30881e6d7a150aea76d38c4c70a524e6";

function runCms(args, data, credential, openssl) {
  const workspace = mkdtempSync(join(tmpdir(), "smv-release-cms-"));
  try {
    const file = join(workspace, "recipient.pem");
    writeFileSync(file, credential, { flag: "wx", mode: 0o600 });
    const result = spawnSync(openssl, ["cms", "-binary", ...args(file)], {
      input: data, cwd: workspace, env: {}, timeout: 90_000, maxBuffer: maxEncryptedPayloadBytes,
    });
    assert(result.status === 0 && !result.error, "Release artifact CMS operation failed");
    return result.stdout;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

function assertRecipientKey(key) {
  assert(key.asymmetricKeyType === "rsa" && key.asymmetricKeyDetails.modulusLength >= 3072,
    "Release artifact recipient requires an RSA key of at least 3072 bits");
}

function assertPinnedRecipient(publicKey, fingerprint) {
  assert(typeof fingerprint === "string" && /^[a-f0-9]{64}$/.test(fingerprint),
    "Reviewed release artifact recipient fingerprint is not configured");
  assertRecipientKey(publicKey);
  const actual = createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex");
  assert(actual === fingerprint, "Release artifact recipient does not match the reviewed fingerprint");
}

export function assertReleaseCertificate(certificate, fingerprint = releaseRecipientFingerprint) {
  assert(typeof certificate === "string" && certificate.startsWith("-----BEGIN CERTIFICATE-----"),
    "Missing public release artifact recipient certificate");
  const recipient = new X509Certificate(certificate);
  assertPinnedRecipient(recipient.publicKey, fingerprint);
  return recipient.toString();
}

export function assertReleasePrivateKey(key, fingerprint = releaseRecipientFingerprint) {
  assert(typeof key === "string" && key.startsWith("-----BEGIN PRIVATE KEY-----"),
    "Missing release artifact decryption key");
  const recipient = createPrivateKey(key);
  assertPinnedRecipient(createPublicKey(recipient), fingerprint);
  return recipient;
}

export function encryptReleasePayload(data, certificate, { openssl = "/usr/bin/openssl", fingerprint } = {}) {
  const recipient = assertReleaseCertificate(certificate, fingerprint);
  assert(data.length > 0 && data.length <= maxPayloadBytes, "Invalid release payload size");
  return runCms((file) => ["-encrypt", "-aes-256-gcm", "-outform", "DER", "-recip", file,
    "-keyopt", "rsa_padding_mode:oaep", "-keyopt", "rsa_oaep_md:sha256"], data, recipient, openssl);
}

export function decryptReleasePayload(data, key, { openssl = "/usr/bin/openssl", fingerprint } = {}) {
  const recipient = assertReleasePrivateKey(key, fingerprint);
  assert(data.length > 0 && data.length <= maxEncryptedPayloadBytes, "Invalid encrypted release payload size");
  return runCms((file) => ["-decrypt", "-inform", "DER", "-inkey", file], data,
    recipient.export({ type: "pkcs8", format: "pem" }), openssl);
}
