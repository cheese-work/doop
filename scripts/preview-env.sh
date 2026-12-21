#!/bin/sh
# Disposable Doop preview of this checkout, run by `multica env start preview` (.multica/environments.toml, RC-257).
#
# - One instance per reserved port: its own empty database, assets and store under .preview/env-$MULTICA_PORT,
#   wiped when it starts and when it stops. Never production data, never the permanent C00 dogfood.
# - Production build of exactly this checkout's HEAD: /api/version (Settings footer) shows the commit.
# - Listens on 127.0.0.1 only. The Multica daemon's tailnet bridge (RC-244) is what publishes it to other
#   devices on the tailnet; this script opens nothing to the LAN or the internet.
set -eu

: "${MULTICA_PORT:?set by multica env start}"
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DIR="$ROOT/.preview/env-$MULTICA_PORT"
PORT_LOCAL="http://localhost:$MULTICA_PORT"

# the daemon's PATH may not carry the toolchain a login shell would
PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"
export PATH
for tool in bun node git; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "preview: $tool not found on PATH ($PATH)" >&2
    exit 127
  }
done

cd "$ROOT"
rm -rf "$DIR"
mkdir -p "$DIR"
cleanup() { rm -rf "$DIR"; }
trap cleanup EXIT

revision=$(git rev-parse HEAD)
echo "preview: revision $revision"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "preview: WARNING uncommitted changes are included; the preview is not exactly $revision"
fi

bun install --frozen-lockfile
VITE_POSTHOG_KEY= bun run build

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
ln -s "$ROOT/dist" "$DIR/dist"
cd "$DIR"

secret=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')
env NODE_ENV=production \
  HOST=127.0.0.1 \
  PORT="$MULTICA_PORT" \
  DATABASE_URL='' \
  BETTER_AUTH_URL="$public" \
  TRUSTED_ORIGINS="$origins" \
  BETTER_AUTH_SECRET="$secret" \
  DOOP_REVISION="$revision" \
  DOOP_COMMIT_TIME="$(git -C "$ROOT" show -s --format=%cI HEAD)" \
  POSTHOG_KEY='' \
  VITE_POSTHOG_KEY='' \
  "$ROOT/node_modules/.bin/tsx" "$ROOT/server/index.ts" &
server=$!
# stopping the environment signals the whole process group; wait for the server, then the EXIT trap wipes the data
trap 'kill -TERM "$server" 2>/dev/null || true' TERM INT HUP
wait "$server" || wait "$server" || true
