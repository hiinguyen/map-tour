#!/usr/bin/env bash
# WP 3.4.6 — migration 025 rehearsal on an isolated, throwaway PostgreSQL 16 container (production major version).
# Only creates/removes resources prefixed wp346-; touches nothing else on this Docker host. No ports published.
set -uo pipefail
# Usage: WP346_REHEARSAL_DIR=<work dir containing src/ = `git archive <commit>` output> bash rehearse-migration-025.sh
# Requires image maptour-wp346/api:d43620f built from map-tour/server/Dockerfile.production.
S=${WP346_REHEARSAL_DIR:?set WP346_REHEARSAL_DIR}
SRC=$S/src; OUT=$S/rehearsal; mkdir -p "$OUT"; chmod 700 "$S"
NET=wp346-net; DB=wp346-pg16; API=wp346-api
ENVF=$S/wp346.env
umask 077
PW=$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24)
printf 'POSTGRES_USER=maptour\nPOSTGRES_DB=maptour\nPOSTGRES_PASSWORD=%s\n' "$PW" > "$ENVF"; unset PW
log(){ echo "[$(date +%T)] $*"; }
q(){ docker exec -i "$DB" psql -U maptour -d "${2:-maptour}" -v ON_ERROR_STOP=1 -qtAX -c "$1"; }
cleanup(){ docker rm -f "$API" "$DB" >/dev/null 2>&1; docker network rm "$NET" >/dev/null 2>&1; rm -f "$ENVF"; }
trap cleanup EXIT

docker network create --internal --subnet 10.234.46.0/24 "$NET" >/dev/null || { echo "network create failed"; exit 1; }
docker run -d --rm --name "$DB" --network "$NET" --env-file "$ENVF" -v "$SRC/init:/docker-entrypoint-initdb.d:ro" postgres:16-alpine >/dev/null
for i in $(seq 1 90); do [ "$(docker logs "$DB" 2>&1 | grep -c "ready to accept connections")" -ge 2 ] && break; sleep 1; done
log "init schema: villages table present=$(q "SELECT to_regclass('public.villages') IS NOT NULL")"
log "server: $(q 'SHOW server_version')"
docker cp "$SRC/migrations" "$DB:/migrations" >/dev/null

apply(){ # $1 file name
  docker exec -i "$DB" psql -U maptour -d maptour -v ON_ERROR_STOP=1 -q -f "/migrations/$1" >/dev/null 2>"$OUT/err-$1.txt" || { log "FAIL $1"; cat "$OUT/err-$1.txt"; return 1; }
  q "INSERT INTO schema_migrations (filename) VALUES ('$1') ON CONFLICT (filename) DO NOTHING" >/dev/null
}
docker exec -i "$DB" psql -U maptour -d maptour -v ON_ERROR_STOP=1 -q -f /migrations/000_migration_ledger.sql >/dev/null
for f in $(cd "$SRC/migrations" && ls [0-9]*.sql | grep -v '^000_' | grep -v '^025_'); do apply "$f" || exit 1; done
log "applied 001..024; ledger rows=$(q 'SELECT count(*) FROM schema_migrations')"

# Representative non-seed data in tables later referenced by 025 (users, tourism_resources)
q "INSERT INTO users (email,email_normalized,full_name,password_hash,status) VALUES ('rehearsal@example.invalid','rehearsal@example.invalid','Rehearsal','x','active')" >/dev/null
VID=$(q "SELECT id FROM villages ORDER BY slug LIMIT 1")
q "INSERT INTO tourism_resources (village_id, resource_group, name) VALUES ('$VID','kien_truc','Rehearsal architecture'),('$VID','my_thuat','Rehearsal art')" >/dev/null
log "seed village id present: $([ -n "$VID" ] && echo yes)"

checksums(){ # per-table row count + md5 over all rows of pre-existing tables
  q "SELECT string_agg(format('%s %s', t, n), E'\n' ORDER BY t) FROM (
       SELECT c.relname t, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', c.relname), false, true, '')))[1]::text n
       FROM pg_class c JOIN pg_namespace s ON s.oid=c.relnamespace WHERE s.nspname='public' AND c.relkind='r' AND c.relname NOT IN (
       'heritage_works','work_sections','work_narratives','media_assets','media_asset_versions','media_derivatives','work_media_links','work_geo_features',
       'source_references','work_import_batches','work_import_items','work_revisions','work_revision_events','work_search_documents','schema_migrations')) x"
}
md5s(){
  for t in $(q "SELECT c.relname FROM pg_class c JOIN pg_namespace s ON s.oid=c.relnamespace WHERE s.nspname='public' AND c.relkind='r' AND c.relname NOT LIKE 'work\_%' AND c.relname NOT IN ('heritage_works','media_assets','media_asset_versions','media_derivatives','source_references','schema_migrations') ORDER BY 1"); do
    echo "$t $(q "SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text),'')) FROM public.\"$t\" x")"
  done
}
schema(){ docker exec "$DB" pg_dump -U maptour -d maptour --schema-only --no-owner | grep -vE '^(--|SET |SELECT pg_catalog|\\(un)?restrict )' ; }

checksums > "$OUT/counts-before.txt"; md5s > "$OUT/md5-before.txt"; schema > "$OUT/schema-before.sql"
docker exec "$DB" pg_dump -U maptour -d maptour -Fc -f /tmp/pre025.dump && log "backup pre-025: $(docker exec "$DB" stat -c %s /tmp/pre025.dump) bytes"

T0=$(date +%s%N); apply 025_heritage_work_media.sql || exit 1; T1=$(date +%s%N)
log "UPGRADE 025 OK in $(( (T1-T0)/1000000 )) ms; ledger rows=$(q 'SELECT count(*) FROM schema_migrations')"
log "025 tables: $(q "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('heritage_works','work_sections','work_narratives','media_assets','media_asset_versions','media_derivatives','work_media_links','work_geo_features','source_references','work_import_batches','work_import_items','work_revisions','work_revision_events','work_search_documents')")/14"
checksums > "$OUT/counts-after.txt"; md5s > "$OUT/md5-after.txt"
diff -q "$OUT/md5-before.txt" "$OUT/md5-after.txt" >/dev/null && log "existing data unchanged by 025: YES ($(wc -l < "$OUT/md5-after.txt") tables, row content md5)" || { log "existing data CHANGED"; diff "$OUT/md5-before.txt" "$OUT/md5-after.txt"; }
schema > "$OUT/schema-after.sql"
# every line of the pre-025 schema must still be present (025 must not alter existing objects)
missing=$(grep -vxFf "$OUT/schema-after.sql" "$OUT/schema-before.sql" | grep -v '^\s*$' | wc -l); log "pre-existing schema lines missing after 025: $missing"
log "re-apply 025 idempotent: $(docker exec -i "$DB" psql -U maptour -d maptour -v ON_ERROR_STOP=1 -q -f /migrations/025_heritage_work_media.sql >/dev/null 2>&1 && echo OK || echo FAIL)"

# Constraint probes (each in its own rolled-back transaction)
probe(){ local name=$1 sql=$2; if docker exec -i "$DB" psql -U maptour -d maptour -v ON_ERROR_STOP=1 -qtAX >/dev/null 2>"$OUT/probe.err" <<<"BEGIN; $sql; ROLLBACK;"; then log "PROBE $name: accepted (UNEXPECTED)"; else log "PROBE $name: rejected — $(grep -oE 'ERROR: .{0,90}' "$OUT/probe.err" | head -1)"; fi; }
RID_OTHER=$(q "SELECT id FROM tourism_resources WHERE resource_group <> 'kien_truc' LIMIT 1")
probe "heritage_work bad work_code" "INSERT INTO heritage_works (resource_id, work_code) SELECT id, 'bad code' FROM tourism_resources WHERE resource_group = 'kien_truc' LIMIT 1"
probe "heritage_work non-architecture resource" "INSERT INTO heritage_works (resource_id, work_code) SELECT id, 'LC-KT-999' FROM tourism_resources WHERE resource_group <> 'kien_truc' LIMIT 1"
okprobe(){ local name=$1 sql=$2; if docker exec -i "$DB" psql -U maptour -d maptour -v ON_ERROR_STOP=1 -qtAX >/dev/null 2>"$OUT/probe.err" <<<"BEGIN; $sql; ROLLBACK;"; then log "PROBE $name: accepted (expected)"; else log "PROBE $name: rejected (UNEXPECTED) — $(grep -oE 'ERROR: .{0,90}' "$OUT/probe.err" | head -1)"; fi; }
okprobe "valid heritage_work on architecture resource" "INSERT INTO heritage_works (resource_id, work_code) SELECT id, 'LC-KT-001' FROM tourism_resources WHERE resource_group = 'kien_truc' LIMIT 1"
probe "duplicate heritage_work for same resource" "INSERT INTO heritage_works (resource_id, work_code) SELECT id, 'LC-KT-001' FROM tourism_resources WHERE resource_group = 'kien_truc' LIMIT 1; INSERT INTO heritage_works (resource_id, work_code) SELECT id, 'LC-KT-002' FROM tourism_resources WHERE resource_group = 'kien_truc' LIMIT 1"
probe "media_assets invalid availability" "INSERT INTO media_assets (asset_code, village_id, media_type, availability, rights_status) SELECT 'LC-KT-001-GT-IMG-0001', id, 'IMAGE', 'bogus', 'pending' FROM villages LIMIT 1"
probe "truncate append-only source_references" "TRUNCATE source_references"
log "tourism_resources by group: $(q "SELECT string_agg(resource_group||'='||n, ',') FROM (SELECT resource_group, count(*) n FROM tourism_resources GROUP BY 1) x")"
log "tourism_resources rows available for probes: $(q 'SELECT count(*) FROM tourism_resources') (non-architecture: $([ -n "$RID_OTHER" ] && echo yes || echo none))"

# App runtime health against the PG16 database with 025 applied
docker run -d --rm --name "$API" --network "$NET" --env-file "$ENVF" -e POSTGRES_HOST="$DB" -e POSTGRES_PORT=5432 -e NODE_ENV=production -e API_PORT=8787 -e CORS_ORIGIN=http://127.0.0.1 maptour-wp346/api:d43620f >/dev/null
for i in $(seq 1 40); do docker exec "$API" wget -qO- http://127.0.0.1:8787/api/health >/dev/null 2>&1 && break; sleep 1; done
log "api health: $(docker exec "$API" wget -qO- http://127.0.0.1:8787/api/health 2>&1 | head -c 200)"
SLUG=$(q "SELECT slug FROM villages ORDER BY slug LIMIT 1")
log "public heritage-works ($SLUG): $(docker exec "$API" wget -qO- "http://127.0.0.1:8787/api/v1/villages/$SLUG/heritage-works" 2>&1 | head -c 200)"
log "blocked /resources stays 404: $(docker exec "$API" wget -S -qO- "http://127.0.0.1:8787/api/v1/villages/$SLUG/resources" 2>&1 | grep -m1 -oE 'HTTP/1.1 [0-9]+')"
log "signed media without HERITAGE_MEDIA_SIGNING_KEY (expect 503): $(docker exec "$API" wget -S -qO- "http://127.0.0.1:8787/api/v1/media-files/invalid-token" 2>&1 | grep -m1 -oE 'HTTP/1.1 [0-9]+')"
log "sharp in container: $(docker exec "$API" node -e "import('sharp').then(async m=>{const s=m.default;const b=await s({create:{width:40,height:20,channels:3,background:'#c00'}}).webp().toBuffer();const md=await s(b).metadata();console.log('ok',md.format,md.width+'x'+md.height, s.versions.vips)}).catch(e=>console.log('FAIL',e.message))" 2>&1)"
log "api image user/node: $(docker exec "$API" sh -c 'id -un; node -v')"
docker logs "$API" 2>&1 | tail -5 > "$OUT/api-tail.log"

# Backup / restore of the upgraded DB
docker exec "$DB" pg_dump -U maptour -d maptour -Fc -f /tmp/post025.dump
q "CREATE DATABASE maptour_restore" >/dev/null
docker exec "$DB" pg_restore -U maptour -d maptour_restore --no-owner --exit-on-error /tmp/post025.dump 2>"$OUT/restore.err" && log "pg_restore post-025: OK" || { log "pg_restore post-025: FAIL"; head "$OUT/restore.err"; }
a=$(q "SELECT string_agg(table_name,',' ORDER BY table_name) FROM information_schema.tables WHERE table_schema='public'"); b=$(q "SELECT string_agg(table_name,',' ORDER BY table_name) FROM information_schema.tables WHERE table_schema='public'" maptour_restore)
log "restored table set identical: $([ "$a" = "$b" ] && echo YES || echo NO) ($(echo "$a" | tr ',' '\n' | wc -l) tables)"
log "restored ledger rows: $(q 'SELECT count(*) FROM schema_migrations' maptour_restore); triggers on 025 tables: src=$(q "SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal") restored=$(q "SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal" maptour_restore)"

# Rollback path A: down-SQL (drop only 025 objects) — schema and data must equal pre-025
sed -n '/^const ROLLBACK_025_SQL = `/,/^`;/p' "$SRC/map-tour/server/src/migrations025.int.test.ts" | sed '1d;$d' > "$OUT/rollback-025.sql"
docker cp "$OUT/rollback-025.sql" "$DB:/tmp/rollback-025.sql" >/dev/null
docker exec -i "$DB" psql -U maptour -d maptour -v ON_ERROR_STOP=1 -q -f /tmp/rollback-025.sql >/dev/null 2>"$OUT/rb.err" && log "ROLLBACK (down-SQL): OK" || { log "ROLLBACK FAIL"; cat "$OUT/rb.err"; }
schema > "$OUT/schema-rolledback.sql"; md5s > "$OUT/md5-rolledback.txt"
log "schema after rollback == pre-025: $(diff -q "$OUT/schema-before.sql" "$OUT/schema-rolledback.sql" >/dev/null && echo YES || echo NO)"
log "data after rollback == pre-025: $(diff -q "$OUT/md5-before.txt" "$OUT/md5-rolledback.txt" >/dev/null && echo YES || echo NO); ledger rows=$(q 'SELECT count(*) FROM schema_migrations')"
log "re-upgrade after rollback: $(apply 025_heritage_work_media.sql && echo OK || echo FAIL)"

# Rollback path B: restore the pre-025 backup into a fresh DB
q "CREATE DATABASE maptour_pre" >/dev/null
docker exec "$DB" pg_restore -U maptour -d maptour_pre --no-owner --exit-on-error /tmp/pre025.dump 2>/dev/null && log "pg_restore pre-025 backup: OK; 025 tables present: $(q "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='heritage_works'" maptour_pre); ledger rows=$(q 'SELECT count(*) FROM schema_migrations' maptour_pre)" || log "pg_restore pre-025: FAIL"
log "DONE"
