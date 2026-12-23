#!/usr/bin/env bash
set -euo pipefail

public_key="${1:?Expected approved public VAPID key}"
test "$(node -p 'process.versions.node.split(".")[0]')" = 24
node --input-type=module <<'JS'
for (const origin of ["https://registry.npmjs.org/-/ping", "https://api.vercel.com/"]) {
  try {
    const response = await fetch(origin, { signal: AbortSignal.timeout(10000), redirect: "manual" });
    await response.body?.cancel();
  } catch (error) {
    console.error(`Build connectivity check could not reach ${origin} (${error.cause?.code ?? error.name}).`);
    process.exit(1);
  }
}
JS
cd /build
tar -xf /inputs/source.tar
# Vercel resolves open-ended engines ranges to its newest supported runtime.
# Pin only the temporary build manifest to the reviewed container/runtime major.
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const file = "package.json";
const manifest = JSON.parse(readFileSync(file, "utf8"));
if (!["24.x", ">=22.12.0"].includes(manifest.engines?.node)) {
  throw new Error("Candidate Node engine declaration requires release review");
}
manifest.engines.node = "24.x";
writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
JS
mkdir -p .vercel /tmp/smv-home /tmp/smv-global
cat > .vercel/project.json <<'JSON'
{
  "projectId": "prj_smv_local_proof",
  "orgId": "team_smv_local_proof",
  "projectName": "smv-local-proof",
  "settings": {
    "framework": "nextjs",
    "nodeVersion": "24.x",
    "rootDirectory": null,
    "installCommand": "npm ci",
    "buildCommand": "npm run build",
    "outputDirectory": null
  }
}
JSON
touch .vercel/.env.production.local /tmp/empty.npmrc /tmp/empty-global.npmrc
inert_database="postgresql://ci:ci@127.0.0.1:1/pelada_dev"
env -i PATH="$PATH" HOME=/tmp/smv-home XDG_CONFIG_HOME=/tmp/smv-home \
  CI=true VERCEL_TELEMETRY_DISABLED=1 NEXT_TELEMETRY_DISABLED=1 \
  NPM_CONFIG_USERCONFIG=/tmp/empty.npmrc NPM_CONFIG_GLOBALCONFIG=/tmp/empty-global.npmrc \
  NPM_CONFIG_REGISTRY=https://registry.npmjs.org \
  DATABASE_URL="$inert_database" DIRECT_URL="$inert_database" SMV_DB_TARGET=local \
  PUSH_DISPATCH_ENABLED=false NEXT_PUBLIC_VAPID_PUBLIC_KEY="$public_key" \
  /inputs/vercel build --prod --global-config /tmp/smv-global
env -i PATH="$PATH" HOME=/tmp/smv-home node /inputs/inspect.mjs
