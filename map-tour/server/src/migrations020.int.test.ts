import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from './db.js';
import { MIGRATIONS_DIR } from './test/pgHarness.js';

const MIGRATION_020_PATH = path.join(MIGRATIONS_DIR, '020_tourism_resources.sql');

// Exact rollback SQL documented in docs/module-4.2-4.4/HANDOVER.md §Rollback 020
const ROLLBACK_020_SQL = `
BEGIN;
DROP TABLE IF EXISTS tourism_resource_events;
DROP TABLE IF EXISTS tourism_resource_survey_links;
DROP TABLE IF EXISTS tourism_resource_category_assignments;
DROP TRIGGER IF EXISTS trg_tourism_resources_updated_at ON tourism_resources;
DROP TABLE IF EXISTS tourism_resources;
DROP SEQUENCE IF EXISTS tourism_resource_code_seq;
DELETE FROM media WHERE owner_entity_type = 'tourism_resources';
ALTER TABLE media DROP CONSTRAINT IF EXISTS media_owner_entity_type_check;
ALTER TABLE media ADD CONSTRAINT media_owner_entity_type_check CHECK (
  owner_entity_type IN (
    'villages',
    'sites',
    'heritage_buildings',
    'history_stories',
    'decorative_art_items',
    'intangible_heritage_items',
    'craft_products',
    'survey_records'
  )
);
DELETE FROM schema_migrations WHERE filename = '020_tourism_resources.sql';
COMMIT;
`;

async function withRollback<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    return await fn(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

async function expectPgErrorCode(
  client: PoolClient,
  sql: string,
  params: unknown[],
  expectedCode: string,
): Promise<void> {
  await client.query('SAVEPOINT sp_expect_err');
  let caught: unknown;
  try {
    await client.query(sql, params);
  } catch (error) {
    caught = error;
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT sp_expect_err');
    await client.query('RELEASE SAVEPOINT sp_expect_err');
  }
  expect(caught, `Expected PostgreSQL error ${expectedCode}, but query succeeded`).toBeDefined();
  expect((caught as { code?: string }).code).toBe(expectedCode);
}

function stripSqlCommentsAndStrings(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''");
}

describe('Migration 020: tourism resources registry (Module 4.4, expand-only)', () => {
  afterAll(async () => {
    await pool.end();
  });

  it('creates all 4 tables, sequence, defaults, trigger, and extends media CHECK with tourism_resources', async () => {
    const ledger = await pool.query<{ filename: string }>(
      `SELECT filename FROM schema_migrations WHERE filename = '020_tourism_resources.sql'`,
    );
    expect(ledger.rowCount).toBe(1);

    const tablesRes = await pool.query<{ tablename: string }>(
      `SELECT tablename
         FROM pg_tables
        WHERE schemaname = 'public'
          AND tablename IN (
            'tourism_resources',
            'tourism_resource_category_assignments',
            'tourism_resource_survey_links',
            'tourism_resource_events'
          )
        ORDER BY tablename`,
    );
    expect(tablesRes.rows.map((r) => r.tablename)).toEqual([
      'tourism_resource_category_assignments',
      'tourism_resource_events',
      'tourism_resource_survey_links',
      'tourism_resources',
    ]);

    const colsRes = await pool.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'tourism_resources'`,
    );
    const colMap = new Map(colsRes.rows.map((r) => [r.column_name, r.is_nullable]));
    for (const col of [
      'id',
      'code',
      'village_id',
      'resource_group',
      'status',
      'source_type',
      'attributes',
      'revision',
      'created_at',
      'updated_at',
    ]) {
      expect(colMap.get(col), `Column ${col} must be NOT NULL`).toBe('NO');
    }
    for (const col of [
      'name',
      'name_key',
      'short_description',
      'description',
      'address_text',
      'position_lat',
      'position_lng',
      'linked_site_id',
      'linked_heritage_building_id',
      'linked_decorative_art_item_id',
      'linked_intangible_heritage_item_id',
      'linked_craft_product_id',
      'archived_from_status',
      'archive_reason',
      'source_name',
      'source_note',
      'external_ref',
      'import_batch_id',
      'attributes_form_version',
      'cover_media_id',
    ]) {
      expect(colMap.get(col), `Column ${col} must be nullable`).toBe('YES');
    }

    const villageRes = await pool.query<{ id: string }>(
      'SELECT id FROM villages ORDER BY created_at ASC LIMIT 1',
    );
    const villageId = villageRes.rows[0].id;

    await withRollback(async (client) => {
      const ins1 = await client.query<{
        id: string;
        code: string;
        status: string;
        source_type: string;
        revision: number;
        attributes: Record<string, unknown>;
        updated_at: Date;
      }>(
        `INSERT INTO tourism_resources (village_id, resource_group, name, name_key)
         VALUES ($1, 'kien_truc', 'Đình kiểm thử 1', 'dinh kiem thu 1')
         RETURNING id, code, status, source_type, revision, attributes, updated_at`,
        [villageId],
      );
      expect(ins1.rows[0].code).toMatch(/^TN-\d{6}$/);
      expect(ins1.rows[0].status).toBe('draft');
      expect(ins1.rows[0].source_type).toBe('manual');
      expect(ins1.rows[0].revision).toBe(1);
      expect(ins1.rows[0].attributes).toEqual({});

      const ins2 = await client.query<{ code: string }>(
        `INSERT INTO tourism_resources (village_id, resource_group, name)
         VALUES ($1, 'tu_nhien', 'Đầm sen kiểm thử')
         RETURNING code`,
        [villageId],
      );
      expect(ins2.rows[0].code).toMatch(/^TN-\d{6}$/);
      expect(ins2.rows[0].code).not.toBe(ins1.rows[0].code);

      // updated_at trigger fires on UPDATE
      await client.query(
        `UPDATE tourism_resources SET updated_at = now() - interval '1 hour' WHERE id = $1`,
        [ins1.rows[0].id],
      );
      const before = await client.query<{ updated_at: Date }>(
        `SELECT updated_at FROM tourism_resources WHERE id = $1`,
        [ins1.rows[0].id],
      );
      await client.query(`UPDATE tourism_resources SET short_description = 'Mô tả' WHERE id = $1`, [
        ins1.rows[0].id,
      ]);
      const after = await client.query<{ updated_at: Date }>(
        `SELECT updated_at FROM tourism_resources WHERE id = $1`,
        [ins1.rows[0].id],
      );
      expect(after.rows[0].updated_at.getTime()).toBeGreaterThanOrEqual(
        before.rows[0].updated_at.getTime(),
      );

      // media.owner_entity_type accepts all 8 values from 016 + 'tourism_resources'
      const dummyId = crypto.randomUUID();
      for (const ownerType of [
        'villages',
        'sites',
        'heritage_buildings',
        'history_stories',
        'decorative_art_items',
        'intangible_heritage_items',
        'craft_products',
        'survey_records',
        'tourism_resources',
      ]) {
        const m = await client.query<{ id: string }>(
          `INSERT INTO media (url, kind, owner_entity_type, owner_entity_id)
           VALUES ($1, 'anh', $2, $3) RETURNING id`,
          [`/test/${ownerType}.jpg`, ownerType, dummyId],
        );
        expect(m.rows[0].id).toBeTruthy();
      }

      await expectPgErrorCode(
        client,
        `INSERT INTO media (url, kind, owner_entity_type, owner_entity_id)
         VALUES ('/test/bad.jpg', 'anh', 'invalid_owner', $1)`,
        [dummyId],
        '23514',
      );
    });
  });

  it('enforces CHECK, UNIQUE, and FK constraints across all 4 tables', async () => {
    const villageRes = await pool.query<{ id: string }>(
      'SELECT id FROM villages ORDER BY created_at ASC LIMIT 1',
    );
    const villageId = villageRes.rows[0].id;
    const siteRes = await pool.query<{ id: string }>(
      'SELECT id FROM sites WHERE village_id = $1 LIMIT 1',
      [villageId],
    );
    const siteId = siteRes.rows[0].id;
    const hbRes = await pool.query<{ id: string }>(
      'SELECT id FROM heritage_buildings WHERE village_id = $1 LIMIT 1',
      [villageId],
    );
    const hbId = hbRes.rows[0].id;

    await withRollback(async (client) => {
      // Invalid resource_group -> 23514
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resources (village_id, resource_group, name)
         VALUES ($1, 'invalid_group', 'Test')`,
        [villageId],
        '23514',
      );

      // Standalone without name -> 23514 (name IS NOT NULL OR one linked_* not null)
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resources (village_id, resource_group, name)
         VALUES ($1, 'kien_truc', NULL)`,
        [villageId],
        '23514',
      );

      // Linked entity with NULL name -> allowed!
      const linked = await client.query<{ id: string }>(
        `INSERT INTO tourism_resources (village_id, resource_group, linked_site_id, source_type)
         VALUES ($1, 'kien_truc', $2, 'linked_entity') RETURNING id`,
        [villageId, siteId],
      );
      const linkedId = linked.rows[0].id;

      // Double-linking same entity -> 23505 (UNIQUE)
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resources (village_id, resource_group, linked_site_id, source_type)
         VALUES ($1, 'kien_truc', $2, 'linked_entity')`,
        [villageId, siteId],
        '23505',
      );

      // Two linked_* columns simultaneously -> 23514 (num_nonnulls <= 1)
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resources (village_id, resource_group, linked_site_id, linked_heritage_building_id, source_type)
         VALUES ($1, 'kien_truc', $2, $3, 'linked_entity')`,
        [villageId, siteId, hbId],
        '23514',
      );

      // Lat without lng -> 23514
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resources (village_id, resource_group, name, position_lat)
         VALUES ($1, 'kien_truc', 'Only lat', 20.82)`,
        [villageId],
        '23514',
      );

      // Lat/lng out of WGS84 range -> 23514
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resources (village_id, resource_group, name, position_lat, position_lng)
         VALUES ($1, 'kien_truc', 'Bad lat', 91.0, 105.8)`,
        [villageId],
        '23514',
      );
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resources (village_id, resource_group, name, position_lat, position_lng)
         VALUES ($1, 'kien_truc', 'Bad lng', 20.8, 181.0)`,
        [villageId],
        '23514',
      );

      // Invalid status ('published' must be rejected) -> 23514
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resources (village_id, resource_group, name, status)
         VALUES ($1, 'kien_truc', 'Bad status', 'published')`,
        [villageId],
        '23514',
      );

      // Partial UNIQUE (source_name, external_ref) WHERE external_ref IS NOT NULL
      await client.query(
        `INSERT INTO tourism_resources (village_id, resource_group, name, source_name, external_ref)
         VALUES ($1, 'kien_truc', 'Ext 1', 'Sở VHTTDL', 'EXT-001')`,
        [villageId],
      );
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resources (village_id, resource_group, name, source_name, external_ref)
         VALUES ($1, 'kien_truc', 'Ext 2', 'Sở VHTTDL', 'EXT-001')`,
        [villageId],
        '23505',
      );
      // Multiple rows with NULL external_ref under same source_name are allowed
      await client.query(
        `INSERT INTO tourism_resources (village_id, resource_group, name, source_name, external_ref)
         VALUES ($1, 'kien_truc', 'Null ext 1', 'Sở VHTTDL', NULL),
                ($1, 'kien_truc', 'Null ext 2', 'Sở VHTTDL', NULL)`,
        [villageId],
      );

      // Non-object attributes -> 23514
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resources (village_id, resource_group, name, attributes)
         VALUES ($1, 'kien_truc', 'Bad attrs', '[]'::jsonb)`,
        [villageId],
        '23514',
      );

      // Category assignments: non-leaf rejected (23503 on composite FK (code, is_leaf))
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_category_assignments (resource_id, category_code, is_primary)
         VALUES ($1, '1.1', true)`,
        [linkedId],
        '23503',
      );
      // Leaf primary allowed; second primary rejected (23505)
      await client.query(
        `INSERT INTO tourism_resource_category_assignments (resource_id, category_code, is_primary)
         VALUES ($1, '1.1.1.1', true)`,
        [linkedId],
      );
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_category_assignments (resource_id, category_code, is_primary)
         VALUES ($1, '1.1.1.2', true)`,
        [linkedId],
        '23505',
      );
      // Secondary leaves allowed
      await client.query(
        `INSERT INTO tourism_resource_category_assignments (resource_id, category_code, is_primary)
         VALUES ($1, '1.1.1.2', false), ($1, '1.1.1.3', false)`,
        [linkedId],
      );

      // Survey links: ON DELETE RESTRICT on survey_records
      const sr = await client.query<{ id: string }>(
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at, reviewed_at)
         VALUES ('kien_truc', '4.1.1-v1', $1, 'Hồ sơ duyệt', 'approved', now(), now()) RETURNING id`,
        [villageId],
      );
      await client.query(
        `INSERT INTO tourism_resource_survey_links (resource_id, survey_record_id)
         VALUES ($1, $2)`,
        [linkedId, sr.rows[0].id],
      );
      await expectPgErrorCode(
        client,
        'DELETE FROM survey_records WHERE id = $1',
        [sr.rows[0].id],
        '23001',
      );

      // Events: all 12 actions accepted; invalid action/actor/jsonb rejected
      const allActions = [
        'created',
        'registered',
        'updated',
        'status_changed',
        'archived',
        'restored',
        'categorized',
        'survey_linked',
        'survey_unlinked',
        'media_added',
        'media_removed',
        'imported',
      ];
      for (const action of allActions) {
        await client.query(
          `INSERT INTO tourism_resource_events (resource_id, action, actor, request_id, before, after, note)
           VALUES ($1, $2, 'admin', 'req-1', '{"k":1}'::jsonb, '{"k":2}'::jsonb, 'note')`,
          [linkedId, action],
        );
      }
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_events (resource_id, action, actor)
         VALUES ($1, 'deleted', 'admin')`,
        [linkedId],
        '23514',
      );
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_events (resource_id, action, actor)
         VALUES ($1, 'created', 'contributor')`,
        [linkedId],
        '23514',
      );
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_events (resource_id, action, actor, before)
         VALUES ($1, 'updated', 'admin', '[]'::jsonb)`,
        [linkedId],
        '23514',
      );
    });
  });

  it('is expand-only and idempotent on re-run without touching 019 tables', async () => {
    const sql = await fs.readFile(MIGRATION_020_PATH, 'utf-8');
    const strippedSql = stripSqlCommentsAndStrings(sql);
    const statements = strippedSql
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    for (const stmt of statements) {
      expect(stmt).not.toMatch(/^(?:DELETE|TRUNCATE|UPDATE)\b/i);
      expect(stmt).not.toMatch(/\bDELETE\s+FROM\b/i);
      expect(stmt).not.toMatch(/\bTRUNCATE\b/i);
      expect(stmt).not.toMatch(/\bDROP\s+TABLE\b/i);
      expect(stmt).not.toMatch(/\bDROP\s+COLUMN\b/i);
    }

    const catCountBefore = await pool.query<{ cnt: number }>(
      'SELECT COUNT(*)::int AS cnt FROM tourism_resource_categories',
    );
    const catEventsBefore = await pool.query<{ cnt: number }>(
      'SELECT COUNT(*)::int AS cnt FROM tourism_resource_category_events',
    );

    // Re-run 020 cleanly
    await pool.query(sql);

    const catCountAfter = await pool.query<{ cnt: number }>(
      'SELECT COUNT(*)::int AS cnt FROM tourism_resource_categories',
    );
    const catEventsAfter = await pool.query<{ cnt: number }>(
      'SELECT COUNT(*)::int AS cnt FROM tourism_resource_category_events',
    );
    expect(catCountAfter.rows[0].cnt).toBe(catCountBefore.rows[0].cnt);
    expect(catEventsAfter.rows[0].cnt).toBe(catEventsBefore.rows[0].cnt);
  });

  it('supports documented rollback SQL (restores 016 media CHECK, leaves 019 untouched) and cleanly re-applies', async () => {
    const migration020Sql = await fs.readFile(MIGRATION_020_PATH, 'utf-8');
    const migration021Path = path.join(MIGRATIONS_DIR, '021_resource_imports.sql');
    const has021 = await pool
      .query<{ filename: string }>(
        `SELECT filename FROM schema_migrations WHERE filename = '021_resource_imports.sql'`,
      )
      .then((r) => (r.rowCount ?? 0) > 0);
    const migration021Sql = has021 ? await fs.readFile(migration021Path, 'utf-8') : null;
    const migration025Path = path.join(MIGRATIONS_DIR, '025_heritage_work_media.sql');
    const has025 = await pool
      .query<{ filename: string }>(
        `SELECT filename FROM schema_migrations WHERE filename = '025_heritage_work_media.sql'`,
      )
      .then((r) => (r.rowCount ?? 0) > 0);
    const migration025Sql = has025 ? await fs.readFile(migration025Path, 'utf-8') : null;
    const villageRes = await pool.query<{ id: string }>(
      'SELECT id FROM villages ORDER BY created_at ASC LIMIT 1',
    );
    const villageId = villageRes.rows[0].id;

    // Seed temporary resource + media row to confirm rollback removes them
    const tmpRes = await pool.query<{ id: string }>(
      `INSERT INTO tourism_resources (village_id, resource_group, name)
       VALUES ($1, 'kien_truc', 'Tài nguyên tạm rollback 020') RETURNING id`,
      [villageId],
    );
    const tmpId = tmpRes.rows[0].id;
    await pool.query(
      `INSERT INTO media (url, kind, owner_entity_type, owner_entity_id)
       VALUES ('/api/uploads/resources/tmp-rollback.jpg', 'anh', 'tourism_resources', $1)`,
      [tmpId],
    );

    try {
      if (has025) {
        await pool.query(`
          BEGIN;
          DROP TABLE IF EXISTS work_search_documents;
          DROP TABLE IF EXISTS work_revision_events;
          ALTER TABLE IF EXISTS heritage_works DROP CONSTRAINT IF EXISTS fk_heritage_works_published_revision;
          DROP TABLE IF EXISTS work_revisions;
          DROP TABLE IF EXISTS work_geo_features;
          DROP TABLE IF EXISTS work_media_links;
          DROP TABLE IF EXISTS work_narratives;
          DROP TABLE IF EXISTS media_derivatives;
          DROP TABLE IF EXISTS media_asset_versions;
          DROP TABLE IF EXISTS media_assets;
          DROP TABLE IF EXISTS work_sections;
          DROP TABLE IF EXISTS source_references;
          DROP TABLE IF EXISTS work_import_items;
          DROP TABLE IF EXISTS work_import_batches;
          DROP TABLE IF EXISTS heritage_works;
          DELETE FROM schema_migrations WHERE filename = '025_heritage_work_media.sql';
          COMMIT;
        `);
      }

      if (has021) {
        await pool.query(`
          BEGIN;
          DROP INDEX IF EXISTS idx_tourism_resources_import_batch_id;
          ALTER TABLE tourism_resources DROP CONSTRAINT IF EXISTS fk_tourism_resources_import_batch;
          DROP TABLE IF EXISTS resource_import_rows;
          DROP TABLE IF EXISTS resource_import_batches;
          DELETE FROM schema_migrations WHERE filename = '021_resource_imports.sql';
          COMMIT;
        `);
      }

      await pool.query(ROLLBACK_020_SQL);

      const remainingTables = await pool.query<{ tablename: string }>(
        `SELECT tablename
           FROM pg_tables
          WHERE schemaname = 'public'
            AND tablename IN (
              'tourism_resources',
              'tourism_resource_category_assignments',
              'tourism_resource_survey_links',
              'tourism_resource_events'
            )`,
      );
      expect(remainingTables.rows).toHaveLength(0);

      // 019 tables remain completely intact
      const cats = await pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM tourism_resource_categories WHERE origin = 'standard'`,
      );
      expect(cats.rows[0].cnt).toBe(49);
      const catEventsTable = await pool.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tourism_resource_category_events'`,
      );
      expect(catEventsTable.rows).toHaveLength(1);

      // 016 media CHECK restored: 'tourism_resources' rejected, 'survey_records' accepted
      await withRollback(async (client) => {
        const dummyId = crypto.randomUUID();
        await expectPgErrorCode(
          client,
          `INSERT INTO media (url, kind, owner_entity_type, owner_entity_id)
           VALUES ('/test/tr.jpg', 'anh', 'tourism_resources', $1)`,
          [dummyId],
          '23514',
        );
        const ok = await client.query<{ id: string }>(
          `INSERT INTO media (url, kind, owner_entity_type, owner_entity_id)
           VALUES ('/test/sr.jpg', 'anh', 'survey_records', $1) RETURNING id`,
          [dummyId],
        );
        expect(ok.rows[0].id).toBeTruthy();
      });
    } finally {
      await pool.query(migration020Sql);
      await pool.query(
        `INSERT INTO schema_migrations (filename) VALUES ('020_tourism_resources.sql')
         ON CONFLICT (filename) DO NOTHING`,
      );
      if (migration021Sql) {
        await pool.query(migration021Sql);
        await pool.query(
          `INSERT INTO schema_migrations (filename) VALUES ('021_resource_imports.sql')
           ON CONFLICT (filename) DO NOTHING`,
        );
      }
      if (migration025Sql) {
        await pool.query(migration025Sql);
        await pool.query(
          `INSERT INTO schema_migrations (filename) VALUES ('025_heritage_work_media.sql')
           ON CONFLICT (filename) DO NOTHING`,
        );
      }
    }

    // Verify 020 works again after re-apply
    await withRollback(async (client) => {
      const ok = await client.query<{ id: string }>(
        `INSERT INTO media (url, kind, owner_entity_type, owner_entity_id)
         VALUES ('/test/tr-restored.jpg', 'anh', 'tourism_resources', $1) RETURNING id`,
        [crypto.randomUUID()],
      );
      expect(ok.rows[0].id).toBeTruthy();
    });
  });
});
