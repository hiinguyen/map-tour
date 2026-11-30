#!/usr/bin/env bash
# Independent IAM security probes (Coordinator G6 + policy closure 2026-11-30). Runs ONLY against throw-away ephemeral local servers:
#   8797 legacy key enabled · 8798 legacy key disabled · 8799 policy probe · 8800 short admin session limits (130 s idle / 200 s absolute)
# Usage (from repo root): bash docs/iam/acceptance/run_security_probes.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ACC="$ROOT/docs/iam/acceptance"
TMP="$(mktemp -d)"
cleanup() {
  for p in 8797 8798 8799 8800; do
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
start 8799 "$TMP/keyC.txt" "$TMP/ownerC.txt" "AUTH_LOGIN_RATE_LIMIT_MAX=300 AUTH_REGISTER_RATE_LIMIT_MAX=300 AUTH_MFA_VERIFY_RATE_LIMIT_MAX=40"
start 8800 "$TMP/keyD.txt" "$TMP/ownerD.txt" "AUTH_ADMIN_IDLE_SECONDS=130 AUTH_ADMIN_ABSOLUTE_SECONDS=200"

(cd "$ROOT/map-tour/server" && npx tsx "$ACC/list_admin_routes.mts" "$ROOT/map-tour/server/src/app.ts") > "$TMP/routes.txt"
echo "admin routes: $(wc -l < "$TMP/routes.txt")"

export PROBE_STATE_DIR="$TMP" BASE=http://127.0.0.1:8797 BASE_DISABLED=http://127.0.0.1:8798
export KEY_FILE="$TMP/keyA.txt" KEY_FILE_DISABLED="$TMP/keyB.txt" ROUTES_FILE="$TMP/routes.txt"
OWNER_FILE="$TMP/ownerA.txt" node "$ACC/auth_jwt_probe.mjs" || true
node "$ACC/route_matrix_probe.mjs" || true
OWNER_FILE="$TMP/ownerA.txt" node "$ACC/governance_probe.mjs" || true
BASE_POLICY=http://127.0.0.1:8799 OWNER_FILE_POLICY="$TMP/ownerC.txt" BASE_SESSION=http://127.0.0.1:8800 OWNER_FILE_SESSION="$TMP/ownerD.txt" node "$ACC/policy_probe.mjs" || true
