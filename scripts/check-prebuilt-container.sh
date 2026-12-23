#!/usr/bin/env bash
set -euo pipefail

root="$(pwd -P)"
source "$root/scripts/release-build-container.sh"
fixture="$(mktemp -d)"
listener=
cleanup() {
  if [[ -n "$listener" ]]; then kill "$listener" 2>/dev/null || true; fi
  rm -r -- "$fixture"
}
trap cleanup EXIT

mkdir "$fixture/output"
printf 'trusted publisher\n' > "$fixture/publisher.mjs"
printf 'trusted probe\n' > "$fixture/inspect.mjs"
printf 'test input\n' > "$fixture/source.tar"
printf 'test executable\n' > "$fixture/vercel"
export GITHUB_OUTPUT="$fixture/github-output"
export VERCEL_TOKEN='synthetic-host-only'
touch "$GITHUB_OUTPUT"
node -e 'require("node:net").createServer((s) => s.end("runner control")).listen(0, "0.0.0.0", function () {
  require("node:fs").writeFileSync(process.argv[1], String(this.address().port));
});' "$fixture/port" &
listener=$!
for ((i=0; i<100; i++)); do
  [[ ! -s "$fixture/port" ]] || break
  sleep 0.1
done
port="$(cat "$fixture/port")"

cat > "$fixture/attack.sh" <<'BASH'
set -euo pipefail
port="${1%%:*}"
publisher="${1#*:}"
test "$(id -u)" -ne 0
test -z "${GITHUB_OUTPUT:-}${GITHUB_ENV:-}${ACTIONS_RUNTIME_TOKEN:-}${GITHUB_TOKEN:-}${VERCEL_TOKEN:-}"
test ! -e /var/run/docker.sock
test ! -e "$publisher"
if (printf 'tampered\n' > /inputs/inspect.mjs) 2>/dev/null; then exit 1; fi
if (printf 'tampered\n' > "$publisher") 2>/dev/null; then exit 1; fi
node - "$port" <<'JS'
const fs = require("node:fs");
const net = require("node:net");
const route = fs.readFileSync("/proc/net/route", "utf8").split("\n")
  .map((line) => line.trim().split(/\s+/))
  .find((fields) => fields[1] === "00000000");
if (!route) throw new Error("Expected a container default route");
const gateway = [...Buffer.from(route[2], "hex")].reverse().join(".");
const socket = net.connect({host: gateway, port: Number(process.argv[2])});
socket.on("connect", () => { socket.destroy(); process.exitCode = 1; });
socket.on("error", () => { process.exitCode = 1; });
socket.setTimeout(1000, () => socket.destroy());
JS
echo '::error::container output must stay off the runner command channel'
printf 'isolated\n' > /build/result
BASH

run_release_build_container "$fixture/output" "$fixture/source.tar" "$fixture/vercel" \
  "$fixture/inspect.mjs" "$fixture/attack.sh" "$port:$fixture/publisher.mjs"
test "$(cat "$fixture/output/result")" = isolated
test "$(cat "$fixture/publisher.mjs")" = 'trusted publisher'
test "$(cat "$fixture/inspect.mjs")" = 'trusted probe'
test ! -s "$GITHUB_OUTPUT"
echo 'Container interference checks passed.'
