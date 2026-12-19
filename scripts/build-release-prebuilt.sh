#!/usr/bin/env bash
set -euo pipefail

test "$(uname -sm)" = 'Linux x86_64'
candidate="${1:?Expected the full candidate SHA}"
[[ "$candidate" =~ ^[0-9a-f]{40}$ ]]
test "$(git rev-parse HEAD)" = "$candidate"
tree="$(git rev-parse 'HEAD^{tree}')"
root="$(pwd -P)"
node "$root/tools/vercel-cli/verify.mjs" linux-x64
cli="$PWD/tools/vercel-cli/node_modules/@vercel/vc-native-linux-x64/bin/vercel"
proof="$(mktemp -d "$RUNNER_TEMP/smv-prebuilt-proof.XXXXXX")"
mkdir -p "$proof/source/.vercel" "$proof/home" "$proof/global"
git archive "$candidate" -- src public prisma package.json package-lock.json tsconfig.json \
  next.config.ts prisma.config.ts postcss.config.mjs | tar -xf - -C "$proof/source"
cd "$proof/source"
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
touch .vercel/.env.production.local "$proof/empty.npmrc" "$proof/empty-global.npmrc"
public_key="$(node -e 'const key = require("node:crypto").createECDH("prime256v1"); key.generateKeys(); console.log(key.getPublicKey().toString("base64url"))')"
inert_database="postgresql://ci:ci@127.0.0.1:1/pelada_dev"
time env -i PATH="$PATH" HOME="$proof/home" XDG_CONFIG_HOME="$proof/home" \
  CI=true VERCEL_TELEMETRY_DISABLED=1 NEXT_TELEMETRY_DISABLED=1 \
  NPM_CONFIG_USERCONFIG="$proof/empty.npmrc" NPM_CONFIG_GLOBALCONFIG="$proof/empty-global.npmrc" \
  NPM_CONFIG_REGISTRY=https://registry.npmjs.org \
  DATABASE_URL="$inert_database" DIRECT_URL="$inert_database" SMV_DB_TARGET=local \
  PUSH_DISPATCH_ENABLED=false NEXT_PUBLIC_VAPID_PUBLIC_KEY="$public_key" \
  "$cli" build --prod --global-config "$proof/global"
node "$root/scripts/verify-release-prebuilt.cjs"
node "$root/scripts/package-release-prebuilt.mjs" "$PWD" "$proof/package" "$candidate" "$tree"
