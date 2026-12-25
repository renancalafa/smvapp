#!/usr/bin/env bash
set -euo pipefail

test "$(uname -sm)" = 'Linux x86_64'
candidate="${1:?Expected the full candidate SHA}"
mode="${2:-}"
[[ -z "$mode" || "$mode" == --validate-only ]]
[[ "$candidate" =~ ^[0-9a-f]{40}$ ]]
test "$(git rev-parse HEAD)" = "$candidate"
tree="$(git rev-parse 'HEAD^{tree}')"
root="$(pwd -P)"
node "$root/tools/vercel-cli/verify.mjs" linux-x64
cli="$root/tools/vercel-cli/node_modules/@vercel/vc-native-linux-x64/bin/vercel"
proof="$(mktemp -d "$RUNNER_TEMP/smv-prebuilt-proof.XXXXXX")"
mkdir "$proof/output"
git archive "$candidate" -- src public prisma package.json package-lock.json tsconfig.json \
  next.config.ts prisma.config.ts postcss.config.mjs > "$proof/source.tar"
if [[ "$mode" == --validate-only ]]; then
  public_key="$(node -e 'const key = require("node:crypto").createECDH("prime256v1"); key.generateKeys(); console.log(key.getPublicKey("base64url"));')"
else
  public_key="${SMV_RELEASE_PUBLIC_VAPID_KEY:?Approved public VAPID key is required}"
  node --input-type=module -e 'const {assertApprovedPublicVapid} = await import(process.argv[1]); assertApprovedPublicVapid(process.argv[2]);' \
    "$root/scripts/release-prebuilt-handoff.mjs" "$public_key"
fi
node --input-type=module -e 'const {publicVapidDigest} = await import(process.argv[1]); publicVapidDigest(process.argv[2]);' \
  "$root/scripts/release-prebuilt-handoff.mjs" "$public_key"
source "$root/scripts/release-build-container.sh"
run_release_build_container "$proof/output" "$proof/source.tar" "$cli" \
  "$root/scripts/verify-release-prebuilt.mjs" "$root/scripts/build-release-in-container.sh" "$public_key"

# The container has exited and been removed. Read only package data on the host.
if [[ "$mode" == --validate-only ]]; then
  node --input-type=module - "$proof/output" "$candidate" "$tree" "$public_key" "$proof/extracted" <<'JS'
import { packagePrebuilt } from "./scripts/package-release-prebuilt.mjs";
import { publicVapidDigest, toolchain, workflowPath } from "./scripts/release-prebuilt-handoff.mjs";
import { extractPrebuiltPayload } from "./scripts/release-prebuilt-payload.mjs";
const [output, commit, tree, publicKey, extracted] = process.argv.slice(2);
try {
  const { manifest, payload } = packagePrebuilt(output, {
    repository: "smv/validation", repositoryId: 1, commit, tree,
    workflow: workflowPath, runId: 1, runAttempt: 1, builder: toolchain,
    vapidDigest: publicVapidDigest(publicKey),
  });
  extractPrebuiltPayload(payload, extracted);
  console.log(`Validated prebuilt output structure and packaging (${manifest.payload.size} bytes).`);
} catch (error) {
  console.error("::error::Final package validation failed: " + error.message.replace(/[^ -~]/g, " ").slice(0, 280));
  process.exitCode = 1;
}
JS
  # Execute the packaged code only in a disposable offline container.
  docker_config="$(mktemp -d)"
  trap 'rm -f -- "$docker_config/probe.log"; rmdir -- "$docker_config"' EXIT
  if ! env -i PATH=/usr/bin:/bin HOME="$docker_config" /usr/bin/docker \
    --config "$docker_config" --host unix:///var/run/docker.sock \
    run --rm --platform linux/amd64 --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges --user "$(id -u):$(id -g)" --pids-limit 128 \
    --tmpfs /tmp:rw,nosuid,nodev,mode=1777 \
    --mount "type=bind,src=$proof/output,dst=/original,readonly" \
    --mount "type=bind,src=$proof/extracted,dst=/artifact,readonly" \
    --mount "type=bind,src=$root/scripts/verify-extracted-prebuilt.mjs,dst=/probe.mjs,readonly" \
    --entrypoint /usr/local/bin/node "$release_build_image" /probe.mjs > "$docker_config/probe.log" 2>&1; then
    tail -c 12000 "$docker_config/probe.log" | LC_ALL=C tr -cd '\11\12\40-\176' | sed 's/::/: :/g; s/^/[probe] /'
    detail="$(LC_ALL=C tr -cd '\11\12\40-\176' < "$docker_config/probe.log" | awk '/Error:|Error \[|ERR_|^docker:/{printf "%s ", $0}' | cut -c1-360)"
    printf '::error::Offline function probe failed: %s\n' "$detail"
    exit 1
  fi
  LC_ALL=C tr -cd '\11\12\40-\176' < "$docker_config/probe.log" | sed 's/::/: :/g; s/^/[probe] /'
  exit 0
fi
node "$root/scripts/package-release-prebuilt.mjs" "$proof/output" "$proof/package" "$candidate" "$tree"
printf 'package=%s\n' "$proof/package" >> "${GITHUB_OUTPUT:?GitHub step output is required}"
