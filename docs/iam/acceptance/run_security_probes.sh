#!/usr/bin/env bash
# Independent IAM security probes (Coordinator G6). Runs ONLY against two throw-away ephemeral local servers.
# Usage (from repo root): bash docs/iam/acceptance/run_security_probes.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ACC="$ROOT/docs/iam/acceptance"
TMP="$(mktemp -d)"
cleanup() {
  for p in 8797 8798; do
    for pid in $(ss -ltnp 2>/dev/null | grep ":$p " | grep -oP 'pid=\K[0-9]+' || true); do kill "$pid" 2>/dev/null || true; done
  done
  rm -rf "$TMP"
}
trap cleanup EXIT

start() { # port keyfile ownerfile [extra env]
  env ${4:-} setsid nohup npm --prefix "$ROOT/map-tour/server" run dev:local -- --ephemeral --port "$1" \
    --key-file "$2" --owner-file "$3" > "$TMP/server-$1.log" 2>&1 < /dev/null &
  for _ in $(seq 1 90); do curl -sf "http://127.0.0.1:$1/api/health" | grep -q ephemeral && return 0; sleep 2; done
  echo "server on $1 did not start" >&2; exit 1
}

start 8797 "$TMP/keyA.txt" "$TMP/ownerA.txt"
start 8798 "$TMP/keyB.txt" "$TMP/ownerB.txt" "AUTH_LEGACY_ADMIN_KEY=disabled"

(cd "$ROOT/map-tour/server" && npx tsx "$ACC/list_admin_routes.mts" "$ROOT/map-tour/server/src/app.ts") > "$TMP/routes.txt"
echo "admin routes: $(wc -l < "$TMP/routes.txt")"

export BASE=http://127.0.0.1:8797 BASE_DISABLED=http://127.0.0.1:8798
export KEY_FILE="$TMP/keyA.txt" KEY_FILE_DISABLED="$TMP/keyB.txt" ROUTES_FILE="$TMP/routes.txt"
OWNER_FILE="$TMP/ownerA.txt" node "$ACC/auth_jwt_probe.mjs"
node "$ACC/route_matrix_probe.mjs"
OWNER_FILE="$TMP/ownerA.txt" node "$ACC/governance_probe.mjs"
