#!/usr/bin/env bash
# PostgreSQL 16 migration 025 rehearsal script (CI and local compatible).
#
# Talks to PostgreSQL ONLY via command templates supplied in environment variables:
#   PSQL        (required)           e.g. "docker exec -i <ctr> psql -U user -d db"
#   PG_DUMP     (required in full)   e.g. "docker exec -i <ctr> pg_dump -U user -d db"
#   PG_RESTORE  (required in full)   e.g. "docker exec -i <ctr> pg_restore -U user"
#   CREATEDB    (required in full)   e.g. "docker exec -i <ctr> createdb -U user"
#
# Optional environment variables:
#   REHEARSAL_MODE        "full" (default) | "apply-only"
#   REHEARSAL_RESTORE_DB  target database name for pg_restore check (default: rehearsal_restore_025)
#   REPO_ROOT             repository root directory (default: two levels above this script)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${REPO_ROOT:-$(cd "$SCRIPT_DIR/../.." && pwd)}"
INIT_DIR="$REPO_ROOT/init"
MIGRATIONS_DIR="$REPO_ROOT/migrations"
ROLLBACK_025_SQL="$REPO_ROOT/docs/workpackages/3.4.6/deploy/025_rollback.sql"

REHEARSAL_MODE="${REHEARSAL_MODE:-full}"
RESTORE_DB="${REHEARSAL_RESTORE_DB:-rehearsal_restore_025}"

if [[ ! "$RESTORE_DB" =~ ^[a-zA-Z0-9_]+$ ]]; then
  echo "[FAIL] Invalid REHEARSAL_RESTORE_DB='$RESTORE_DB' (expected [a-zA-Z0-9_]+)" >&2
  exit 1
fi

case "$REHEARSAL_MODE" in
  full|apply-only) ;;
  *)
    echo "[FAIL] Invalid REHEARSAL_MODE='$REHEARSAL_MODE' (expected 'full' or 'apply-only')" >&2
    exit 1
    ;;
esac

if [[ -z "${PSQL:-}" ]]; then
  echo "[FAIL] PSQL environment variable is required (e.g. 'docker exec -i <ctr> psql -U user -d db')" >&2
  exit 1
fi
read -r -a PSQL_CMD <<< "$PSQL"

if [[ "$REHEARSAL_MODE" == "full" ]]; then
  if [[ -z "${PG_DUMP:-}" || -z "${PG_RESTORE:-}" || -z "${CREATEDB:-}" ]]; then
    echo "[FAIL] PG_DUMP, PG_RESTORE, and CREATEDB environment variables are required in full mode" >&2
    exit 1
  fi
  read -r -a PG_DUMP_CMD <<< "$PG_DUMP"
  read -r -a PG_RESTORE_CMD <<< "$PG_RESTORE"
  read -r -a CREATEDB_CMD <<< "$CREATEDB"
fi

WORK_DIR="$(mktemp -d)"
cleanup() {
  rm -f "$WORK_DIR"/* 2>/dev/null || true
  rmdir "$WORK_DIR" 2>/dev/null || true
}
trap cleanup EXIT

PASS_COUNT=0
FAIL_COUNT=0
SUMMARY_ROWS=()

record_pass() {
  local name="$1"
  local detail="${2:-ok}"
  PASS_COUNT=$((PASS_COUNT + 1))
  SUMMARY_ROWS+=("PASS|${name}|${detail}")
  printf '[PASS] %s — %s\n' "$name" "$detail"
}

record_fail() {
  local name="$1"
  local detail="${2:-failed}"
  FAIL_COUNT=$((FAIL_COUNT + 1))
  SUMMARY_ROWS+=("FAIL|${name}|${detail}")
  printf '[FAIL] %s — %s\n' "$name" "$detail" >&2
}

print_summary() {
  echo ""
  echo "================================================================================"
  printf 'Migration Rehearsal Summary (mode=%s): %d PASS, %d FAIL\n' "$REHEARSAL_MODE" "$PASS_COUNT" "$FAIL_COUNT"
  echo "--------------------------------------------------------------------------------"
  printf '%-6s | %-44s | %s\n' "STATUS" "CHECK" "DETAIL"
  echo "-------+----------------------------------------------+-------------------------"
  local row status name detail
  for row in "${SUMMARY_ROWS[@]}"; do
    IFS='|' read -r status name detail <<< "$row"
    printf '%-6s | %-44s | %s\n' "$status" "$name" "$detail"
  done
  echo "================================================================================"
}

fatal() {
  record_fail "$1" "$2"
  print_summary
  exit 1
}

q() {
  local sql="$1"
  local db_override="${2:-}"
  if [[ -n "$db_override" ]]; then
    "${PSQL_CMD[@]}" -d "$db_override" -v ON_ERROR_STOP=1 -qtAX -c "$sql"
  else
    "${PSQL_CMD[@]}" -v ON_ERROR_STOP=1 -qtAX -c "$sql"
  fi
}

run_sql_file() {
  local filepath="$1"
  local errfile="$2"
  "${PSQL_CMD[@]}" -v ON_ERROR_STOP=1 -q < "$filepath" >/dev/null 2>"$errfile"
}

apply_migration() {
  local filename="$1"
  local filepath="$MIGRATIONS_DIR/$filename"
  local errfile="$WORK_DIR/err-${filename}.txt"
  if ! run_sql_file "$filepath" "$errfile"; then
    cat "$errfile" >&2
    return 1
  fi
  q "INSERT INTO schema_migrations (filename) VALUES ('${filename}') ON CONFLICT (filename) DO NOTHING" >/dev/null
}

# Exact list of the 14 tables introduced by migration 025.
TABLES_025_SQL="'heritage_works','work_sections','work_narratives','media_assets','media_asset_versions','media_derivatives','work_media_links','work_geo_features','source_references','work_import_batches','work_import_items','work_revisions','work_revision_events','work_search_documents'"

snapshot_md5() {
  local outfile="$1"
  : > "$outfile"
  local tables t hash
  mapfile -t tables < <(q "SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace s ON s.oid = c.relnamespace
    WHERE s.nspname = 'public'
      AND c.relkind = 'r'
      AND c.relname NOT IN (${TABLES_025_SQL}, 'schema_migrations')
    ORDER BY c.relname")
  for t in "${tables[@]}"; do
    [[ -z "$t" ]] && continue
    hash="$(q "SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM public.\"${t}\" x")"
    printf '%s %s\n' "$t" "$hash" >> "$outfile"
  done
}

snapshot_schema() {
  local outfile="$1"
  # Exclude comments, SET/config lines, and pg_dump 16 random \restrict / \unrestrict tokens.
  "${PG_DUMP_CMD[@]}" --schema-only --no-owner \
    | grep -vE '^(--|SET |SELECT pg_catalog|\\(un)?restrict )' \
    > "$outfile"
}

probe_expect_reject() {
  local name="$1"
  local sql="$2"
  local errfile="$WORK_DIR/probe.err"
  if "${PSQL_CMD[@]}" -v ON_ERROR_STOP=1 -qtAX >/dev/null 2>"$errfile" <<<"BEGIN; ${sql}; ROLLBACK;"; then
    record_fail "Probe: ${name}" "unexpectedly accepted"
  else
    local reason
    reason="$({ grep -oE 'ERROR: .{0,90}' "$errfile" || true; } | head -n 1)"
    record_pass "Probe: ${name}" "rejected (${reason:-error})"
  fi
}

probe_expect_accept() {
  local name="$1"
  local sql="$2"
  local errfile="$WORK_DIR/probe.err"
  if "${PSQL_CMD[@]}" -v ON_ERROR_STOP=1 -qtAX >/dev/null 2>"$errfile" <<<"BEGIN; ${sql}; ROLLBACK;"; then
    record_pass "Probe: ${name}" "accepted in rolled-back transaction"
  else
    local reason
    reason="$({ grep -oE 'ERROR: .{0,90}' "$errfile" || true; } | head -n 1)"
    record_fail "Probe: ${name}" "unexpectedly rejected (${reason:-error})"
  fi
}

# Verify PostgreSQL connectivity and report server version.
SERVER_VERSION="$(q 'SHOW server_version')" || fatal "PostgreSQL connection" "unable to query server_version"
record_pass "PostgreSQL connection" "server_version=${SERVER_VERSION}"

# Step 1: Apply init/*.sql in deterministic sorted order.
shopt -s nullglob
init_paths=("$INIT_DIR"/*.sql)
if (( ${#init_paths[@]} == 0 )); then
  fatal "Apply init/*.sql" "no SQL files found in $INIT_DIR"
fi
INIT_FILES=()
for p in "${init_paths[@]}"; do
  INIT_FILES+=("$(basename "$p")")
done
mapfile -t INIT_FILES < <(printf '%s\n' "${INIT_FILES[@]}" | LC_ALL=C sort)
for f in "${INIT_FILES[@]}"; do
  if ! run_sql_file "$INIT_DIR/$f" "$WORK_DIR/err-init-${f}.txt"; then
    cat "$WORK_DIR/err-init-${f}.txt" >&2
    fatal "Apply init/*.sql" "failed on $f"
  fi
done
villages_present="$(q "SELECT to_regclass('public.villages') IS NOT NULL")"
if [[ "$villages_present" == "t" ]]; then
  record_pass "Apply init/*.sql" "${#INIT_FILES[@]} files applied; public.villages present"
else
  fatal "Apply init/*.sql" "public.villages missing after init"
fi

# Step 2: Apply migration ledger 000_migration_ledger.sql.
if ! run_sql_file "$MIGRATIONS_DIR/000_migration_ledger.sql" "$WORK_DIR/err-000.txt"; then
  cat "$WORK_DIR/err-000.txt" >&2
  fatal "Apply 000_migration_ledger.sql" "failed to create schema_migrations"
fi
record_pass "Apply 000_migration_ledger.sql" "schema_migrations ready"

mig_paths=("$MIGRATIONS_DIR"/[0-9]*.sql)
ALL_MIG_NAMES=()
for p in "${mig_paths[@]}"; do
  base="$(basename "$p")"
  [[ "$base" == 000_* ]] && continue
  ALL_MIG_NAMES+=("$base")
done
if (( ${#ALL_MIG_NAMES[@]} == 0 )); then
  fatal "Discover migrations" "no numbered migration files found in $MIGRATIONS_DIR"
fi
mapfile -t ALL_MIGRATIONS < <(printf '%s\n' "${ALL_MIG_NAMES[@]}" | LC_ALL=C sort)

# apply-only mode: apply all migrations 001..latest and exit.
if [[ "$REHEARSAL_MODE" == "apply-only" ]]; then
  for f in "${ALL_MIGRATIONS[@]}"; do
    if ! apply_migration "$f"; then
      fatal "Apply all migrations" "failed on $f"
    fi
  done
  ledger_total="$(q 'SELECT count(*) FROM schema_migrations')"
  if [[ "$ledger_total" == "${#ALL_MIGRATIONS[@]}" ]]; then
    record_pass "Apply all migrations" "${#ALL_MIGRATIONS[@]} applied; ledger=${ledger_total}"
  else
    record_fail "Apply all migrations" "expected ledger=${#ALL_MIGRATIONS[@]}, got ${ledger_total}"
  fi
  hw_present="$(q "SELECT to_regclass('public.heritage_works') IS NOT NULL")"
  if [[ "$hw_present" == "t" ]]; then
    record_pass "Verify heritage_works table" "public.heritage_works present"
  else
    record_fail "Verify heritage_works table" "public.heritage_works missing"
  fi
  print_summary
  if (( FAIL_COUNT > 0 )); then
    exit 1
  fi
  exit 0
fi

# Full rehearsal mode:
# Apply migrations 001..024 with ledger rows.
PRE025_MIGRATIONS=()
for f in "${ALL_MIGRATIONS[@]}"; do
  prefix="${f%%_*}"
  if (( 10#$prefix < 25 )); then
    PRE025_MIGRATIONS+=("$f")
  fi
done
if (( ${#PRE025_MIGRATIONS[@]} != 24 )); then
  fatal "Apply migrations 001..024" "expected 24 pre-025 migrations, found ${#PRE025_MIGRATIONS[@]}"
fi
for f in "${PRE025_MIGRATIONS[@]}"; do
  if ! apply_migration "$f"; then
    fatal "Apply migrations 001..024" "failed on $f"
  fi
done
ledger_pre="$(q 'SELECT count(*) FROM schema_migrations')"
if [[ "$ledger_pre" == "24" ]]; then
  record_pass "Apply migrations 001..024" "24 migrations applied; ledger=${ledger_pre}"
else
  fatal "Apply migrations 001..024" "expected ledger=24, got ${ledger_pre}"
fi

# Step 3: Insert representative pre-existing rows (1 user, 1 kien_truc + 1 my_thuat tourism_resource on first village).
q "INSERT INTO users (email, email_normalized, full_name, password_hash, status)
   VALUES ('rehearsal@example.invalid', 'rehearsal@example.invalid', 'Rehearsal User', 'x', 'active')" >/dev/null
FIRST_VILLAGE_ID="$(q "SELECT id FROM villages ORDER BY slug LIMIT 1")"
if [[ -z "$FIRST_VILLAGE_ID" ]]; then
  fatal "Insert representative rows" "no village found in public.villages"
fi
q "INSERT INTO tourism_resources (village_id, resource_group, name)
   VALUES ('${FIRST_VILLAGE_ID}', 'kien_truc', 'Rehearsal architecture'),
          ('${FIRST_VILLAGE_ID}', 'my_thuat', 'Rehearsal art')" >/dev/null
kt_count="$(q "SELECT count(*) FROM tourism_resources WHERE resource_group = 'kien_truc'")"
mt_count="$(q "SELECT count(*) FROM tourism_resources WHERE resource_group = 'my_thuat'")"
if (( kt_count >= 1 && mt_count >= 1 )); then
  record_pass "Insert representative rows" "1 user + kien_truc(${kt_count}) + my_thuat(${mt_count}) on first village"
else
  fatal "Insert representative rows" "expected kien_truc>=1 & my_thuat>=1, got ${kt_count}/${mt_count}"
fi

# Step 4: Snapshot pre-025 per-table MD5 and schema-only dump.
snapshot_md5 "$WORK_DIR/md5-before.txt"
snapshot_schema "$WORK_DIR/schema-before.sql"
pre_table_count="$(wc -l < "$WORK_DIR/md5-before.txt" | tr -d ' ')"
pre_schema_lines="$(wc -l < "$WORK_DIR/schema-before.sql" | tr -d ' ')"
if (( pre_table_count > 0 && pre_schema_lines > 0 )); then
  record_pass "Pre-025 snapshot" "${pre_table_count} tables MD5 + ${pre_schema_lines} schema lines"
else
  fatal "Pre-025 snapshot" "empty snapshot (tables=${pre_table_count}, schema_lines=${pre_schema_lines})"
fi

# Step 5: Apply migration 025.
if apply_migration "025_heritage_work_media.sql"; then
  record_pass "Apply 025_heritage_work_media.sql" "migration 025 applied cleanly"
else
  fatal "Apply 025_heritage_work_media.sql" "migration 025 failed"
fi

# Step 6: Assert 14 new tables created.
new_tables_count="$(q "SELECT count(*) FROM information_schema.tables
  WHERE table_schema = 'public' AND table_name IN (${TABLES_025_SQL})")"
if [[ "$new_tables_count" == "14" ]]; then
  record_pass "Assert 14 new 025 tables" "14/14 tables present"
else
  record_fail "Assert 14 new 025 tables" "expected 14, got ${new_tables_count}"
fi

# Step 7: Assert ledger count == 25.
ledger_post="$(q 'SELECT count(*) FROM schema_migrations')"
if [[ "$ledger_post" == "25" ]]; then
  record_pass "Assert ledger count after 025" "ledger=${ledger_post}"
else
  record_fail "Assert ledger count after 025" "expected 25, got ${ledger_post}"
fi

# Step 8: Assert pre-existing data MD5 identical.
snapshot_md5 "$WORK_DIR/md5-after.txt"
if diff -q "$WORK_DIR/md5-before.txt" "$WORK_DIR/md5-after.txt" >/dev/null 2>&1; then
  record_pass "Pre-existing data MD5 after 025" "identical across ${pre_table_count} tables"
else
  diff -u "$WORK_DIR/md5-before.txt" "$WORK_DIR/md5-after.txt" >&2 || true
  record_fail "Pre-existing data MD5 after 025" "table data checksums changed"
fi

# Step 9: Assert no pre-existing schema line lost.
snapshot_schema "$WORK_DIR/schema-after.sql"
missing_lines="$({ grep -vxFf "$WORK_DIR/schema-after.sql" "$WORK_DIR/schema-before.sql" || true; } | { grep -v '^[[:space:]]*$' || true; } | wc -l | tr -d ' ')"
if [[ "$missing_lines" == "0" ]]; then
  record_pass "Pre-existing schema preserved" "0 pre-existing schema lines lost"
else
  record_fail "Pre-existing schema preserved" "${missing_lines} pre-existing schema lines missing"
fi

# Step 10: Re-apply 025 (idempotency check).
if run_sql_file "$MIGRATIONS_DIR/025_heritage_work_media.sql" "$WORK_DIR/err-025-reapply.txt"; then
  record_pass "Re-apply 025 (idempotent)" "025_heritage_work_media.sql re-applied with exit 0"
else
  cat "$WORK_DIR/err-025-reapply.txt" >&2
  record_fail "Re-apply 025 (idempotent)" "re-apply failed"
fi

# Step 11: Constraint probes in rolled-back transactions.
probe_expect_reject "bad work_code rejected" \
  "INSERT INTO heritage_works (resource_id, work_code) SELECT id, 'bad code' FROM tourism_resources WHERE resource_group = 'kien_truc' LIMIT 1"

probe_expect_reject "non-kien_truc resource rejected" \
  "INSERT INTO heritage_works (resource_id, work_code) SELECT id, 'LC-KT-999' FROM tourism_resources WHERE resource_group <> 'kien_truc' LIMIT 1"

probe_expect_accept "valid insert accepted" \
  "INSERT INTO heritage_works (resource_id, work_code) SELECT id, 'LC-KT-001' FROM tourism_resources WHERE resource_group = 'kien_truc' LIMIT 1"

probe_expect_reject "duplicate resource rejected" \
  "INSERT INTO heritage_works (resource_id, work_code) SELECT id, 'LC-KT-001' FROM tourism_resources WHERE resource_group = 'kien_truc' LIMIT 1; INSERT INTO heritage_works (resource_id, work_code) SELECT id, 'LC-KT-002' FROM tourism_resources WHERE resource_group = 'kien_truc' LIMIT 1"

probe_expect_reject "invalid availability rejected" \
  "INSERT INTO media_assets (asset_code, village_id, media_type, availability, rights_status) SELECT 'LC-KT-001-GT-IMG-0001', id, 'IMAGE', 'bogus', 'pending' FROM villages LIMIT 1"

# Step 12: Custom-format dump -> restore into a new database -> identical table list and ledger.
if "${PG_DUMP_CMD[@]}" -Fc > "$WORK_DIR/post025.dump" && [[ -s "$WORK_DIR/post025.dump" ]]; then
  dump_bytes="$(wc -c < "$WORK_DIR/post025.dump" | tr -d ' ')"
  record_pass "Custom-format pg_dump post-025" "${dump_bytes} bytes"
else
  record_fail "Custom-format pg_dump post-025" "dump failed or empty"
fi

q "DROP DATABASE IF EXISTS \"${RESTORE_DB}\"" >/dev/null
: > "$WORK_DIR/restore.err"
if "${CREATEDB_CMD[@]}" "$RESTORE_DB" 2>>"$WORK_DIR/restore.err" \
  && "${PG_RESTORE_CMD[@]}" -d "$RESTORE_DB" --no-owner --exit-on-error < "$WORK_DIR/post025.dump" 2>>"$WORK_DIR/restore.err"; then
  record_pass "pg_restore into new database" "restored into ${RESTORE_DB}"

  src_tables="$(q "SELECT string_agg(table_name, ',' ORDER BY table_name) FROM information_schema.tables WHERE table_schema = 'public'")"
  dst_tables="$(q "SELECT string_agg(table_name, ',' ORDER BY table_name) FROM information_schema.tables WHERE table_schema = 'public'" "$RESTORE_DB")"
  if [[ "$src_tables" == "$dst_tables" && -n "$src_tables" ]]; then
    tbl_cnt="$(echo "$src_tables" | tr ',' '\n' | wc -l | tr -d ' ')"
    record_pass "Restored DB table list identical" "${tbl_cnt} public tables match"
  else
    record_fail "Restored DB table list identical" "table lists differ"
  fi

  src_ledger="$(q "SELECT string_agg(filename, ',' ORDER BY filename) FROM schema_migrations")"
  dst_ledger="$(q "SELECT string_agg(filename, ',' ORDER BY filename) FROM schema_migrations" "$RESTORE_DB")"
  dst_ledger_cnt="$(q "SELECT count(*) FROM schema_migrations" "$RESTORE_DB")"
  if [[ "$src_ledger" == "$dst_ledger" && "$dst_ledger_cnt" == "25" ]]; then
    record_pass "Restored DB ledger identical" "ledger=${dst_ledger_cnt} matches source"
  else
    record_fail "Restored DB ledger identical" "ledger mismatch (restored count=${dst_ledger_cnt})"
  fi
else
  cat "$WORK_DIR/restore.err" >&2 || true
  record_fail "pg_restore into new database" "createdb or pg_restore failed"
fi

# Step 13: Rollback with 025_rollback.sql -> schema & data MD5 identical to pre-025, ledger == 24.
if [[ ! -f "$ROLLBACK_025_SQL" ]]; then
  fatal "Rollback 025" "rollback SQL not found at $ROLLBACK_025_SQL"
fi
if run_sql_file "$ROLLBACK_025_SQL" "$WORK_DIR/err-rollback.txt"; then
  record_pass "Apply 025_rollback.sql" "rollback SQL executed cleanly"
else
  cat "$WORK_DIR/err-rollback.txt" >&2
  record_fail "Apply 025_rollback.sql" "rollback SQL failed"
fi

snapshot_schema "$WORK_DIR/schema-rolledback.sql"
if diff -q "$WORK_DIR/schema-before.sql" "$WORK_DIR/schema-rolledback.sql" >/dev/null 2>&1; then
  record_pass "Schema after rollback == pre-025" "identical schema dump"
else
  diff -u "$WORK_DIR/schema-before.sql" "$WORK_DIR/schema-rolledback.sql" | head -n 40 >&2 || true
  record_fail "Schema after rollback == pre-025" "schema differs from pre-025"
fi

snapshot_md5 "$WORK_DIR/md5-rolledback.txt"
if diff -q "$WORK_DIR/md5-before.txt" "$WORK_DIR/md5-rolledback.txt" >/dev/null 2>&1; then
  record_pass "Data MD5 after rollback == pre-025" "identical across ${pre_table_count} tables"
else
  diff -u "$WORK_DIR/md5-before.txt" "$WORK_DIR/md5-rolledback.txt" >&2 || true
  record_fail "Data MD5 after rollback == pre-025" "data checksums differ from pre-025"
fi

ledger_rb="$(q 'SELECT count(*) FROM schema_migrations')"
if [[ "$ledger_rb" == "24" ]]; then
  record_pass "Ledger count after rollback" "ledger=${ledger_rb}"
else
  record_fail "Ledger count after rollback" "expected 24, got ${ledger_rb}"
fi

# Step 14: Re-apply 025 after rollback.
if apply_migration "025_heritage_work_media.sql"; then
  final_tables="$(q "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN (${TABLES_025_SQL})")"
  final_ledger="$(q 'SELECT count(*) FROM schema_migrations')"
  if [[ "$final_tables" == "14" && "$final_ledger" == "25" ]]; then
    record_pass "Re-apply 025 after rollback" "14/14 tables restored; ledger=${final_ledger}"
  else
    record_fail "Re-apply 025 after rollback" "expected 14 tables & ledger 25, got ${final_tables}/${final_ledger}"
  fi
else
  record_fail "Re-apply 025 after rollback" "failed to re-apply 025"
fi

print_summary
if (( FAIL_COUNT > 0 )); then
  exit 1
fi
exit 0
