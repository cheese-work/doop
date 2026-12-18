#!/bin/sh
# S4 items 3 to 8 (CHE-13190), one after the other, on the current checkout. Each item prints its values as JSON
# (see its header comment) and exits 1 when a criterion fails. Needs `bun run build` first (the rig serves dist/).
#
#   DOOP_REAL_MOUNT_UPSTREAM_URL=http://127.0.0.1:18910 sh scripts/mount-zoom-s4/run-all.sh [outdir]
#
# Writes <outdir>/itemN-*.json (default: a new temp directory, printed) and a one line verdict per item. Exit 1
# when any item failed. Items 1 and 2 are tests/mountRealComposeBrowser.test.ts (CHE-13067).
set -u
out="${1:-$(mktemp -d "${TMPDIR:-/tmp}/doop-s4-XXXXXX")}"
mkdir -p "$out"
echo "S4 head $(git rev-parse HEAD), results in $out"
failed=0
for item in item3-pan item4-export item5-pointer item6-back-to-100 item7-memory item8-webkit; do
  if npx tsx "scripts/mount-zoom-s4/$item.ts" >"$out/$item.json" 2>"$out/$item.err"; then
    echo "PASS $item"
  else
    echo "FAIL $item (see $out/$item.json and $out/$item.err)"
    failed=1
  fi
done
exit "$failed"
