import assert from "node:assert/strict";

export const releaseNodeVersion = "24.x";

// Exact names observed on the production baseline outside the project's
// configured environment. An unfamiliar name requires explicit review.
const platformKeys = new Set([
  "NX_DAEMON", "TURBO_CACHE", "TURBO_DOWNLOAD_LOCAL_ENABLED", "TURBO_PLATFORM_ENV",
  "TURBO_REMOTE_ONLY", "TURBO_RUN_SUMMARY", "VERCEL", "VERCEL_AUTOMATION_BYPASS_SECRET",
  "VERCEL_CACHE_HANDLER_MEMORY_CACHE", "VERCEL_CONNECT_GUARD", "VERCEL_DEPLOYMENT_ID",
  "VERCEL_DEPLOYMENT_KEY", "VERCEL_ENABLE_PQC_TLS", "VERCEL_ENV", "VERCEL_FLUID",
  "VERCEL_GIT_COMMIT_AUTHOR_LOGIN", "VERCEL_GIT_COMMIT_AUTHOR_NAME", "VERCEL_GIT_COMMIT_MESSAGE",
  "VERCEL_GIT_COMMIT_REF", "VERCEL_GIT_COMMIT_SHA", "VERCEL_GIT_PREVIOUS_SHA",
  "VERCEL_GIT_PROVIDER", "VERCEL_GIT_PULL_REQUEST_ID", "VERCEL_GIT_REPO_ID",
  "VERCEL_GIT_REPO_OWNER", "VERCEL_GIT_REPO_SLUG", "VERCEL_PROJECT_ID", "VERCEL_PROJECT_NAME",
  "VERCEL_PROJECT_PRODUCTION_URL", "VERCEL_TARGET_ENV", "VERCEL_URL", "VERCEL_VDC_REMOTE_CACHE_ENABLED",
]);
const validKey = (key) => typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key);

export function readRuntimeInventory(response) {
  assert(Array.isArray(response.envs) && !response.pagination?.next,
    "Production environment metadata is unavailable or incomplete.");
  const entries = response.envs.filter(({ target }) => Array.isArray(target) && target.includes("production"));
  assert(entries.every(({ key, id, updatedAt, createdAt }) =>
    validKey(key) && !platformKeys.has(key) && typeof id === "string" && id.length > 0 &&
    Number.isFinite(updatedAt ?? createdAt)), "Production environment configuration is ambiguous.");
  const keys = new Set(entries.map(({ key }) => key));
  assert(keys.has("DATABASE_URL") && keys.size === entries.length &&
    new Set(entries.map(({ id }) => id)).size === entries.length,
  "Production environment configuration is ambiguous.");
  const revision = entries.map(({ key, id, updatedAt, createdAt }) =>
    JSON.stringify([key, id, updatedAt ?? createdAt])).sort().join("\n");
  return { keys, revision };
}

export function verifyDeploymentRuntime(deployment, expectedKeys, nodeVersion) {
  const keys = deployment.env;
  assert(Array.isArray(keys) && keys.every(validKey) && new Set(keys).size === keys.length,
    "Production runtime key evidence is missing or ambiguous.");
  const bindings = keys.filter((key) => !platformKeys.has(key));
  assert(bindings.length === expectedKeys.size && bindings.every((key) => expectedKeys.has(key)),
    "Deployment runtime application keys differ from the reviewed production bindings.");
  assert(deployment.projectSettings?.nodeVersion === nodeVersion,
    "Deployment Node runtime metadata does not match the approved version.");
}
