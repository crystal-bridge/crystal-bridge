#!/usr/bin/env bash
# Crystal Bridge preflight: checks this machine is ready to run `pnpm dev`.
#
# Must work on both macOS's shipped bash (3.2) and Linux bash, so this avoids
# bash-4+-only features (no associative arrays, no `${var,,}`, no `read -d`, etc).
# It never reads any credential file; it only runs `node -v`, `pnpm -v` and
# `claude --version`.

set -eu

fail() {
  echo "preflight: FAIL - $1" >&2
  exit 1
}

# --- node: inside the packages' engines range -------------------------------
# ^22.22.2 || ^24.15.0 || >=26.0.0, the NODE_RANGE in apps/crystal/src/join.ts: what the sigstore packages need. Change both.

need="Node 22.22.2 or newer on 22, 24.15.0 or newer on 24, or 26 and later"

if ! command -v node >/dev/null 2>&1; then
  fail "node not found on PATH. Install $need, then try again."
fi

node_version_raw=$(node -v 2>/dev/null) || fail "'node -v' did not run cleanly."
node_version=${node_version_raw#v}
node_major=$(echo "$node_version" | cut -d. -f1)
node_minor=$(echo "$node_version" | cut -d. -f2)
node_patch=$(echo "$node_version" | cut -d. -f3 | sed -E 's/[^0-9].*//')

case "$node_major$node_minor$node_patch" in
  ''|*[!0-9]*)
    fail "could not parse a version from 'node -v' output ($node_version_raw)."
    ;;
esac

node_ok=no
if [ "$node_major" -ge 26 ]; then
  node_ok=yes
elif [ "$node_major" -eq 24 ] && [ "$node_minor" -ge 15 ]; then
  node_ok=yes
elif [ "$node_major" -eq 22 ] && { [ "$node_minor" -gt 22 ] || { [ "$node_minor" -eq 22 ] && [ "$node_patch" -ge 2 ]; }; }; then
  node_ok=yes
fi
if [ "$node_ok" != yes ]; then
  fail "node $node_version_raw found, but this needs $need. Install a newer Node.js and try again."
fi
echo "preflight: node $node_version_raw OK"

# --- pnpm: just needs to run --------------------------------------------------

if ! command -v pnpm >/dev/null 2>&1; then
  fail "pnpm not found on PATH. Run 'npm install -g pnpm' (or 'corepack enable', where your Node has corepack), then try again."
fi

pnpm_version=$(pnpm -v 2>/dev/null) || fail "'pnpm -v' did not run cleanly. Reinstall pnpm with 'npm install -g pnpm', then try again."
echo "preflight: pnpm $pnpm_version OK"

# --- claude: just needs to run -----------------------------------------------

if ! command -v claude >/dev/null 2>&1; then
  fail "claude not found on PATH. Install Claude Code (native installer, or 'npm i -g @anthropic-ai/claude-code'), then try again."
fi

claude_version=$(claude --version 2>/dev/null) || fail "'claude --version' did not run cleanly. Reinstall Claude Code and try again."
echo "preflight: claude $claude_version OK"

echo "preflight: all checks passed."
echo "preflight: if you haven't signed in yet, run 'claude' once by itself and finish its login flow before 'pnpm dev' -"
echo "preflight: this script never reads credential files, so it can't check sign-in status for you."
