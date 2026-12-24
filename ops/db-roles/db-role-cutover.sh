#!/usr/bin/env bash
# map-tour — staged switch of services to least-privilege PostgreSQL roles, and password rotation.
# Replaces the older rotate-db-roles.sh. Every step is separate and can be run, verified and rolled back alone.
#
#   db-role-cutover.sh [--dry-run] --config FILE <command> [args]
#
#   preflight                 read-only checks (target cluster, containers, compose labels, env files, roles)
#   create-roles              apply 10_apply.sql + 20_verify.sql (no service is touched)
#   set-password ROLE         new random secret for map_tour_api | map_tour_chatbot_ro | map_tour_migrator
#   switch-chatbot            point the chatbot at map_tour_chatbot_ro, recreate ONLY the chatbot service
#   switch-api                point the API at map_tour_api,            recreate ONLY the API service
#   rollback-chatbot          restore the chatbot env saved by switch-chatbot, recreate ONLY the chatbot service
#   rollback-api              recreate ONLY the API service with its original compose files
#   rotate-admin              new secret for the superuser role; refused while any TCP client still uses it
#   verify                    run 20_verify.sql (read-only)
#   status                    roles and sessions (read-only)
#
# Guarantees: secrets are generated on the host, never printed, never on a command line or in shell history,
# written only to 0600 files; PostgreSQL receives a SCRAM verifier, not the cleartext. Locked roles
# (NOLOGIN) are never re-enabled. Only the one named compose service is recreated (--no-deps --no-build);
# PostgreSQL and every other container are untouched. Target identity comes from the config file and from
# the compose labels of the running containers.
#
# The config file (root-owned, mode 0600, kept OUTSIDE the repository) is a bash fragment, see
# db-role-cutover.conf.example.
set -euo pipefail
umask 077

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DRY=0; CONFIG=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY=1; shift;;
    --config) CONFIG="${2:-}"; shift 2;;
    -h|--help) sed -n '2,25p' "$0"; exit 0;;
    *) break;;
  esac
done
CMD="${1:-}"; shift || true
[[ -n "$CMD" && -n "$CONFIG" ]] || { echo "usage: $0 [--dry-run] --config FILE <command> [args]" >&2; exit 2; }

die() { echo "ABORT: $*" >&2; exit 1; }
log() { echo "[$(date -u +%H:%M:%S)] $*"; }
run() { if [[ $DRY == 1 ]]; then echo "DRY-RUN: $*"; else "$@"; fi; }

# ---------- configuration ----------
[[ -f "$CONFIG" ]] || die "config not found"
cfg_mode=$(stat -c '%a' "$CONFIG"); cfg_owner=$(stat -c '%u' "$CONFIG")
[[ "$cfg_mode" == 600 || "$cfg_mode" == 400 ]] || die "config must be mode 600/400 (is $cfg_mode)"
[[ "$cfg_owner" == "$(id -u)" ]] || die "config must be owned by the user running this script"
# shellcheck source=/dev/null
source "$CONFIG"
: "${PG_CONTAINER:?}" "${EXPECT_SYSTEM_IDENTIFIER:?}" "${EXPECT_DATABASE:?}" "${SUPERUSER_ROLE:?}"
: "${API_CONTAINER:?}" "${API_SERVICE:?}" "${API_HEALTH_URLS:?}" "${API_ROLES_OVERLAY:=$HERE/compose.db-roles.yml}"
: "${CHAT_CONTAINER:?}" "${CHAT_SERVICE:?}" "${CHAT_ENV_FILE:?}" "${CHAT_USER_KEY:=LIVE_DB_USER}" "${CHAT_PASSWORD_KEY:=LIVE_DB_PASSWORD}"
: "${SECRETS_DIR:?}" "${STATE_DIR:?}" "${HEALTH_TIMEOUT_S:=120}"
API_ROLE=map_tour_api; CHAT_ROLE=map_tour_chatbot_ro
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
WORK=$(mktemp -d); trap 'find "$WORK" -type f -exec shred -u {} + 2>/dev/null || true; rm -rf -- "$WORK"' EXIT

# ---------- database helpers (socket inside the PostgreSQL container; SQL on stdin) ----------
psql_su() { docker exec -i "$PG_CONTAINER" sh -c 'psql -X -q -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'; }
q() { printf '%s\n' "$1" | psql_su; }
try_login() { # $1 role, password on stdin -> ok|fail  (TCP + SCRAM, never the trusted socket)
  docker exec -i "$PG_CONTAINER" sh -c 'IFS= read -r P; ip=$(hostname -i | cut -d" " -f1);
    PGPASSWORD="$P" PGCONNECT_TIMEOUT=5 psql -X -h "$ip" -U "$1" -d "$POSTGRES_DB" -Atc "select 1" >/dev/null 2>&1 && echo ok || echo fail' -- "$1"; }
scram() { python3 -c '
import sys,os,hashlib,hmac,base64
p=sys.stdin.readline().rstrip("\n").encode(); s=os.urandom(16); i=4096
k=hashlib.pbkdf2_hmac("sha256",p,s,i); ck=hmac.new(k,b"Client Key","sha256").digest()
sk=hmac.new(k,b"Server Key","sha256").digest(); b=lambda x: base64.b64encode(x).decode()
print("SCRAM-SHA-256$%d:%s$%s:%s"%(i,b(s),b(hashlib.sha256(ck).digest()),b(sk)))'; }

# ---------- env-file helpers (value read from a file, atomic replace, mode/owner kept) ----------
set_kv() { # file key value-file ; replaces the single KEY= line or appends it
  local f=$1 k=$2 vf=$3 n t
  n=$(grep -c "^$k=" "$f" || true); [[ "$n" -le 1 ]] || die "$f has $n $k= lines"
  t=$(mktemp "$f.tmp.XXXXXX"); chmod --reference="$f" "$t"; chown --reference="$f" "$t" 2>/dev/null || true
  KEY="$k" VF="$vf" python3 -c '
import os,sys
k=os.environ["KEY"]; v=open(os.environ["VF"]).read().rstrip("\n"); seen=False
for l in sys.stdin:
    if l.startswith(k+"="): sys.stdout.write(k+"="+v+"\n"); seen=True
    else: sys.stdout.write(l)
if not seen: sys.stdout.write(k+"="+v+"\n")' < "$f" > "$t"
  mv -f "$t" "$f"; }
del_kv() { local f=$1 k=$2 t; t=$(mktemp "$f.tmp.XXXXXX"); chmod --reference="$f" "$t"; grep -v "^$k=" "$f" > "$t" || true; mv -f "$t" "$f"; }
fp() { sha256sum | cut -c1-12; }   # fingerprint for comparisons only

# ---------- compose helpers (everything comes from the running container's labels) ----------
label() { docker inspect -f "{{index .Config.Labels \"$2\"}}" "$1"; }
compose_for() { # container [extra -f files...] -> prints the compose argv, NUL separated
  local c=$1; shift
  local proj wd files envf; proj=$(label "$c" com.docker.compose.project); wd=$(label "$c" com.docker.compose.project.working_dir)
  files=$(label "$c" com.docker.compose.project.config_files); envf=$(label "$c" com.docker.compose.project.environment_file)
  [[ -n "$proj" && -n "$wd" && -n "$files" ]] || die "$c has no compose labels"
  printf '%s\0' docker compose -p "$proj" --project-directory "$wd"
  [[ -n "$envf" && "$envf" != "<no value>" ]] && printf '%s\0' --env-file "$envf"
  local IFS=,; for f in $files; do printf '%s\0' -f "$f"; done
  for f in "$@"; do printf '%s\0' -f "$f"; done; }
recreate() { # container service [extra -f files...]
  local c=$1 s=$2; shift 2; local -a argv; mapfile -d '' argv < <(compose_for "$c" "$@")
  run "${argv[@]}" up -d --no-deps --no-build --force-recreate "$s"; }
wait_api() { local t0=$SECONDS u code
  while (( SECONDS - t0 < HEALTH_TIMEOUT_S )); do local ok=1
    for u in $API_HEALTH_URLS; do code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$u" || true); [[ "$code" == 200 ]] || ok=0; done
    [[ $ok == 1 ]] && { log "API healthy after $((SECONDS - t0)) s"; return 0; }; sleep 1; done; return 1; }
wait_chat() { local t0=$SECONDS st
  while (( SECONDS - t0 < HEALTH_TIMEOUT_S )); do st=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$CHAT_CONTAINER" 2>/dev/null || true)
    [[ "$st" == healthy ]] && { log "chatbot healthy after $((SECONDS - t0)) s"; return 0; }; sleep 2; done; return 1; }

# ---------- guards ----------
guard_target() {
  [[ "$(q "select system_identifier from pg_control_system()")" == "$EXPECT_SYSTEM_IDENTIFIER" ]] || die "wrong PostgreSQL cluster"
  [[ "$(q "select current_database()")" == "$EXPECT_DATABASE" ]] || die "wrong database"
  [[ "$(q "select rolsuper from pg_roles where rolname=current_user")" == t ]] || die "container POSTGRES_USER is not a superuser"
  [[ "$(docker inspect -f '{{.State.Health.Status}}' "$PG_CONTAINER")" == healthy ]] || die "PostgreSQL not healthy"; }
guard_roles_exist() { [[ "$(q "select count(*) from pg_roles where rolname in ('map_tour_owner','map_tour_migrator','$API_ROLE','$CHAT_ROLE')")" == 4 ]] || die "roles missing: run create-roles"; }
secret_file() { echo "$SECRETS_DIR/$1.password"; }
need_secret() { local f; f=$(secret_file "$1"); [[ -s "$f" && "$(stat -c %a "$f")" == 600 ]] || die "no 0600 secret for $1: run set-password $1"
  [[ "$(try_login "$1" < "$f")" == ok ]] || die "stored secret for $1 does not log in"; }

# after rotate-admin, a restored env must carry the CURRENT superuser secret, never the retired one
refresh_admin_secret() { local f k; f=$1; k=$2; local s; s=$(secret_file "$SUPERUSER_ROLE")
  [[ -s "$s" ]] && { run set_kv "$f" "$k" "$s"; log "restored env uses the rotated $SUPERUSER_ROLE secret"; } || true; }

# ---------- commands ----------
cmd_preflight() {
  guard_target
  for c in "$PG_CONTAINER" "$API_CONTAINER" "$CHAT_CONTAINER"; do [[ "$(docker inspect -f '{{.State.Running}}' "$c")" == true ]] || die "$c not running"; done
  local -a a; mapfile -d '' a < <(compose_for "$API_CONTAINER"); "${a[@]}" config --quiet || die "API compose config invalid"
  mapfile -d '' a < <(compose_for "$API_CONTAINER" "$API_ROLES_OVERLAY"); POSTGRES_PASSWORD=x API_DB_USER=x API_DB_PASSWORD=x "${a[@]}" config --quiet || die "API compose + overlay invalid"
  mapfile -d '' a < <(compose_for "$CHAT_CONTAINER"); "${a[@]}" config --quiet || die "chatbot compose config invalid"
  [[ -f "$CHAT_ENV_FILE" ]] || die "chatbot env file missing"
  [[ "$(grep -c "^$CHAT_USER_KEY=" "$CHAT_ENV_FILE")" == 1 && "$(grep -c "^$CHAT_PASSWORD_KEY=" "$CHAT_ENV_FILE")" == 1 ]] || die "chatbot env must have one $CHAT_USER_KEY and one $CHAT_PASSWORD_KEY line"
  for u in $API_HEALTH_URLS; do log "health $u $(curl -s -o /dev/null -m 5 -w '%{http_code}' "$u")"; done
  log "chatbot health: $(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' "$CHAT_CONTAINER")"
  psql_su < "$HERE/00_preflight.sql"
  log "preflight OK (nothing changed)"; }

cmd_create_roles() {
  guard_target
  [[ $DRY == 1 ]] && { log "DRY-RUN: would apply 10_apply.sql and 20_verify.sql"; return; }
  local t0=$SECONDS; psql_su < "$HERE/10_apply.sql" >/dev/null; psql_su < "$HERE/20_verify.sql" 2>&1 | grep -E 'VERIFY|FAIL' || true
  log "roles created/verified in $((SECONDS - t0)) s"; }

cmd_set_password() {
  local role=${1:-}; case "$role" in map_tour_api|map_tour_chatbot_ro|map_tour_migrator) ;; *) die "set-password supports map_tour_api, map_tour_chatbot_ro, map_tour_migrator";; esac
  guard_target; guard_roles_exist
  [[ "$(q "select rolcanlogin from pg_roles where rolname='$role'")" == t ]] || die "$role is NOLOGIN — never re-enabled by this tool"
  local f; f=$(secret_file "$role")
  [[ $DRY == 1 ]] && { log "DRY-RUN: would write a new 0600 secret for $role and ALTER ROLE with a SCRAM verifier"; return; }
  install -d -m 700 "$SECRETS_DIR"; openssl rand -hex 32 > "$WORK/new"; scram < "$WORK/new" > "$WORK/v"
  printf "ALTER ROLE %s PASSWORD '%s';\n" "$role" "$(cat "$WORK/v")" | psql_su >/dev/null
  [[ -f "$f" ]] && cp -p "$f" "$f.previous"
  install -m 600 "$WORK/new" "$f"
  [[ "$(try_login "$role" < "$f")" == ok ]] || die "new secret for $role does not log in"
  log "$role secret set (fingerprint $(fp < "$f"))"; }

cmd_switch_chatbot() {
  guard_target; guard_roles_exist; need_secret "$CHAT_ROLE"
  grep -q "^$CHAT_USER_KEY=$CHAT_ROLE$" "$CHAT_ENV_FILE" && die "chatbot already uses $CHAT_ROLE (nothing to do; rollback-chatbot first to redo)"
  local st="$STATE_DIR/chatbot-$STAMP"; [[ $DRY == 1 ]] || { install -d -m 700 "$st"; cp -p "$CHAT_ENV_FILE" "$st/env.before"; }
  printf '%s' "$CHAT_ROLE" > "$WORK/user"
  log "switching chatbot to $CHAT_ROLE"
  if [[ $DRY == 0 ]]; then set_kv "$CHAT_ENV_FILE" "$CHAT_USER_KEY" "$WORK/user"; set_kv "$CHAT_ENV_FILE" "$CHAT_PASSWORD_KEY" "$(secret_file "$CHAT_ROLE")"; fi
  local t0=$SECONDS; recreate "$CHAT_CONTAINER" "$CHAT_SERVICE"; [[ $DRY == 1 ]] && return
  if ! wait_chat; then log "chatbot unhealthy — automatic rollback"; cp -p "$st/env.before" "$CHAT_ENV_FILE"; recreate "$CHAT_CONTAINER" "$CHAT_SERVICE"; wait_chat || true; die "switch-chatbot failed and was rolled back"; fi
  log "chatbot switched in $((SECONDS - t0)) s (env backup: $st)"; }

cmd_rollback_chatbot() {
  local last; last=$(find "$STATE_DIR" -maxdepth 1 -type d -name 'chatbot-2*' | sort | tail -n 1); [[ -n "$last" ]] || die "no chatbot state to restore"
  grep -q "^$CHAT_USER_KEY=$CHAT_ROLE$" "$CHAT_ENV_FILE" || die "chatbot does not use $CHAT_ROLE — nothing to roll back"
  log "restoring chatbot env from $last"; local t0=$SECONDS
  run cp -p "$last/env.before" "$CHAT_ENV_FILE"; refresh_admin_secret "$CHAT_ENV_FILE" "$CHAT_PASSWORD_KEY"
  recreate "$CHAT_CONTAINER" "$CHAT_SERVICE"; [[ $DRY == 1 ]] && return
  wait_chat || die "chatbot unhealthy after rollback"; log "chatbot rolled back in $((SECONDS - t0)) s"; }

cmd_switch_api() {
  guard_target; guard_roles_exist; need_secret "$API_ROLE"
  docker inspect "$API_CONTAINER" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -q "^POSTGRES_USER=$API_ROLE$" \
    && die "API already runs as $API_ROLE (nothing to do; rollback-api first to redo)"
  local envf; envf=$(label "$API_CONTAINER" com.docker.compose.project.environment_file); [[ -f "$envf" ]] || die "API env file (from compose label) missing"
  local st="$STATE_DIR/api-$STAMP"
  if [[ $DRY == 0 ]]; then install -d -m 700 "$st"; cp -p "$envf" "$st/env.before"; label "$API_CONTAINER" com.docker.compose.project.config_files > "$st/config_files"; fi
  printf '%s' "$API_ROLE" > "$WORK/user"
  if [[ $DRY == 0 ]]; then set_kv "$envf" API_DB_USER "$WORK/user"; set_kv "$envf" API_DB_PASSWORD "$(secret_file "$API_ROLE")"; fi
  log "switching API to $API_ROLE (overlay $(basename "$API_ROLES_OVERLAY"))"; local t0=$SECONDS
  recreate "$API_CONTAINER" "$API_SERVICE" "$API_ROLES_OVERLAY"; [[ $DRY == 1 ]] && return
  if ! wait_api; then log "API unhealthy — automatic rollback"; rollback_api_from "$st"; die "switch-api failed and was rolled back"; fi
  [[ "$(docker inspect "$API_CONTAINER" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -c "^POSTGRES_USER=$API_ROLE$")" == 1 ]] || { rollback_api_from "$st"; die "API container does not run as $API_ROLE — rolled back"; }
  log "API switched in $((SECONDS - t0)) s (state: $st)"; }

rollback_api_from() { # state dir: recreate the API with exactly its original compose files and env
  local st=$1 envf; envf=$(label "$API_CONTAINER" com.docker.compose.project.environment_file)
  run cp -p "$st/env.before" "$envf"; refresh_admin_secret "$envf" POSTGRES_PASSWORD
  local -a orig; IFS=, read -r -a orig < "$st/config_files"
  local proj wd; proj=$(label "$API_CONTAINER" com.docker.compose.project); wd=$(label "$API_CONTAINER" com.docker.compose.project.working_dir)
  local -a argv=(docker compose -p "$proj" --project-directory "$wd" --env-file "$envf"); for f in "${orig[@]}"; do argv+=(-f "$f"); done
  run "${argv[@]}" up -d --no-deps --no-build --force-recreate "$API_SERVICE"; [[ $DRY == 1 ]] || wait_api || die "API unhealthy after rollback"; }

cmd_rollback_api() {
  local last; last=$(find "$STATE_DIR" -maxdepth 1 -type d -name 'api-2*' | sort | tail -n 1); [[ -n "$last" ]] || die "no API state to restore"
  docker inspect "$API_CONTAINER" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -q "^POSTGRES_USER=$API_ROLE$" \
    || die "API does not run as $API_ROLE — nothing to roll back"
  log "restoring API from $last"; local t0=$SECONDS; rollback_api_from "$last"; log "API rolled back in $((SECONDS - t0)) s"; }

cmd_rotate_admin() {
  guard_target
  [[ "$(q "select rolcanlogin from pg_roles where rolname='$SUPERUSER_ROLE'")" == t ]] || die "$SUPERUSER_ROLE missing or NOLOGIN"
  local tcp; tcp=$(q "select count(*) from pg_stat_activity where usename='$SUPERUSER_ROLE' and client_addr is not null")
  [[ "$tcp" == 0 ]] || die "$tcp TCP session(s) still use $SUPERUSER_ROLE — switch the services first"
  for c in $(docker ps -q); do
    docker inspect "$c" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -qE "^(POSTGRES_USER|LIVE_DB_USER|DB_USER)=$SUPERUSER_ROLE$" \
      && [[ "$(docker inspect -f '{{.Name}}' "$c")" != "/$PG_CONTAINER" ]] && die "container $(docker inspect -f '{{.Name}}' "$c") is still configured with $SUPERUSER_ROLE"
  done
  [[ $DRY == 1 ]] && { log "DRY-RUN: would set a new secret for $SUPERUSER_ROLE (no restart needed)"; return; }
  local f; f=$(secret_file "$SUPERUSER_ROLE"); install -d -m 700 "$SECRETS_DIR"
  openssl rand -hex 32 > "$WORK/new"; scram < "$WORK/new" > "$WORK/v"
  printf "ALTER ROLE %s PASSWORD '%s';\n" "$SUPERUSER_ROLE" "$(cat "$WORK/v")" | psql_su >/dev/null
  install -m 600 "$WORK/new" "$f"
  [[ "$(try_login "$SUPERUSER_ROLE" < "$f")" == ok ]] || die "new superuser secret does not log in over TCP"
  local envf; envf=$(label "$API_CONTAINER" com.docker.compose.project.environment_file)
  [[ -f "$envf" ]] && { cp -p "$envf" "$STATE_DIR/rotate-admin-api-env-$STAMP"; set_kv "$envf" POSTGRES_PASSWORD "$f"; }
  log "$SUPERUSER_ROLE rotated (fingerprint $(fp < "$f")); socket access unchanged"; }

cmd_verify() { guard_target; psql_su < "$HERE/20_verify.sql" 2>&1 | grep -E 'VERIFY|FAIL|ERROR'; }
cmd_status() { guard_target
  q "select 'role', rolname, rolcanlogin, rolsuper from pg_roles where rolname ~ '^(map_tour|lang_uoc)' order by 2"
  q "select 'session', usename, (client_addr is null) as socket, count(*) from pg_stat_activity where backend_type='client backend' group by 2,3 order by 2,3"; }

case "$CMD" in
  preflight) cmd_preflight;; create-roles) cmd_create_roles;; set-password) cmd_set_password "$@";;
  switch-chatbot) cmd_switch_chatbot;; switch-api) cmd_switch_api;; rollback-chatbot) cmd_rollback_chatbot;;
  rollback-api) cmd_rollback_api;; rotate-admin) cmd_rotate_admin;; verify) cmd_verify;; status) cmd_status;;
  *) die "unknown command $CMD";;
esac
