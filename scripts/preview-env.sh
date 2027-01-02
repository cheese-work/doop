#!/bin/sh
# Disposable Doop preview of this checkout's HEAD, run by `multica env start preview` (.multica/environments.toml, RC-257).
#
# - Exactly the committed HEAD: a clean `git archive` export, installed and built inside the instance. Uncommitted
#   edits, the checkout's own dist/ and node_modules/, and every other preview's build never reach it.
# - One instance per reserved port: its own source, build, empty database, assets and store under
#   .preview/env-$MULTICA_PORT, wiped when it starts and when it stops. Never production data, never the permanent
#   C00 dogfood.
# - /healthz `revision` is the full commit SHA; /api/version (Settings footer) shows the same commit.
# - Listens on 127.0.0.1 only. The Multica daemon's tailnet bridge (RC-244) is what publishes it to other devices on
#   the tailnet; this script opens nothing to the LAN or the internet.
set -eu

: "${MULTICA_PORT:?set by multica env start}"
case "$MULTICA_PORT" in
  *[!0-9]*) echo "preview: invalid MULTICA_PORT" >&2; exit 1 ;;
esac
ROOT=$(cd "$(dirname "$0")/.." && pwd -P)
PREVIEWS="$ROOT/.preview"
DIR="$PREVIEWS/env-$MULTICA_PORT"

cleanup() {
  if [ -L "$PREVIEWS" ]; then
    echo "preview: refusing to clean through a symlinked .preview directory" >&2
    return 1
  fi
  rm -rf "$DIR"
}

# Multica runs this hook on TTL expiry and manual stop, before signalling the process group.
# The EXIT trap below also cleans up build failures and any writes during shutdown.
case "${1:-start}" in
  stop) cleanup; exit ;;
  start) ;;
  *) echo "usage: $0 [start|stop]" >&2; exit 2 ;;
esac
SRC="$DIR/src"
RUN="$DIR/run"
PORT_LOCAL="http://localhost:$MULTICA_PORT"

# the daemon's PATH may not carry the toolchain a login shell would
PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"
export PATH
for tool in bun node git tar; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "preview: $tool not found on PATH ($PATH)" >&2
    exit 127
  }
done

# the server is TypeScript run by Node's own type stripping (package.json engines)
node_major=$(node -p 'process.versions.node.split(".")[0]')
if [ "$node_major" -lt 26 ]; then
  echo "preview: node $(node -v) is too old; the server needs Node 26 (package.json engines)" >&2
  exit 127
fi

cleanup
trap cleanup EXIT
trap 'exit 1' TERM INT HUP
mkdir -p "$SRC" "$RUN"

revision=$(git -C "$ROOT" rev-parse HEAD)
commit_time=$(git -C "$ROOT" show -s --format=%cI "$revision")
echo "preview: revision $revision"
if [ -n "$(git -C "$ROOT" status --porcelain)" ]; then
  echo "preview: the checkout has uncommitted changes; they are NOT in this preview (commit them to preview them)"
fi

git -C "$ROOT" archive --format=tar "$revision" | tar -x -C "$SRC"
cd "$SRC"
bun install --frozen-lockfile
VITE_POSTHOG_KEY= bun run build
# the fork build stamp, computed once for this build where the revision has the script (RC-256)
build_stamp=''
if [ -f scripts/build-stamp.mjs ]; then
  build_stamp=$(node scripts/build-stamp.mjs | sed -n 's/^build=//p')
fi

# The origin people open: the tailnet name the daemon's bridge serves (same port), else localhost.
public_host=${DOOP_PREVIEW_PUBLIC_HOST:-}
if [ -z "$public_host" ] && command -v tailscale >/dev/null 2>&1; then
  public_host=$(tailscale status --json 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{try{process.stdout.write((JSON.parse(s).Self?.DNSName??"").replace(/\.$/,""))}catch{}})' || true)
fi
origins="$PORT_LOCAL,http://127.0.0.1:$MULTICA_PORT"
if [ -n "$public_host" ]; then
  public="http://$public_host:$MULTICA_PORT"
  tailnet_ip=$(tailscale ip -4 2>/dev/null | head -n 1 || true)
  [ -n "$tailnet_ip" ] && origins="$origins,http://$tailnet_ip:$MULTICA_PORT"
else
  public=$PORT_LOCAL
fi
echo "preview: origin $public"

# the server keeps everything under its working directory's data/ and serves dist/ from there
ln -s "$SRC/dist" "$RUN/dist"
cd "$RUN"

secret=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')
env NODE_ENV=production \
  HOST=127.0.0.1 \
  PORT="$MULTICA_PORT" \
  SHUTDOWN_LIMIT_MS=5000 \
  DATABASE_URL='' \
  BETTER_AUTH_URL="$public" \
  TRUSTED_ORIGINS="$origins" \
  BETTER_AUTH_SECRET="$secret" \
  DOOP_REVISION="$revision" \
  DOOP_COMMIT_TIME="$commit_time" \
  DOOP_BUILD="$build_stamp" \
  POSTHOG_KEY='' \
  VITE_POSTHOG_KEY='' \
  node "$SRC/server/index.ts" &
server=$!
# Wait for the server within Multica's 10-second SIGKILL grace period, then run the EXIT trap.
trap 'kill -TERM "$server" 2>/dev/null || true' TERM INT HUP
wait "$server" || wait "$server" || true
