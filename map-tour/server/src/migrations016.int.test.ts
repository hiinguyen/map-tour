import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from './db.js';
import { MIGRATIONS_DIR } from './test/pgHarness.js';

const MIGRATION_016_PATH = path.join(MIGRATIONS_DIR, '016_survey_records.sql');

const PRE_EXISTING_TABLES = [
  'villages',
  'sites',
  'heritage_buildings',
  'heritage_building_technical_details',
  'history_stories',
  'decorative_art_items',
  'intangible_heritage_items',
  'craft_products',
  'craft_products_internal',
  'media',
] as const;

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

async function getSeededVillageId(): Promise<string> {
  const res = await pool.query<{ id: string }>('SELECT id FROM villages ORDER BY created_at ASC LIMIT 1');
  expect(res.rows.length).toBeGreaterThan(0);
  return res.rows[0].id;
}

async function getTableRowCounts(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of PRE_EXISTING_TABLES) {
    const res = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM ${table}`);
    counts[table] = Number.parseInt(res.rows[0].count, 10);
  }
  return counts;
}

async function getConstraintsForTables(tables: string[]): Promise<Array<{ table: string; name: string; def: string }>> {
  const res = await pool.query<{ table: string; name: string; def: string }>(
    `SELECT t.relname AS table, c.conname AS name, pg_get_constraintdef(c.oid) AS def
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = 'public' AND t.relname = ANY($1::text[])
      ORDER BY t.relname, c.conname`,
    [tables],
  );
  return res.rows;
}

function stripSqlCommentsAndStrings(sql: string): string {
  // Remove /* ... */ block comments, -- line comments, and '...' single-quoted literals
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''");
}

describe('Migration 016: survey_records (expand-only)', () => {
  afterAll(async () => {
    await pool.end();
  });

  it('expands media CHECK constraints to accept all legacy and new values while rejecting unknown values', async () => {
    const mediaCheckConstraints = await pool.query<{ conname: string; def: string }>(
      `SELECT c.conname, pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public' AND t.relname = 'media' AND c.contype = 'c'
        ORDER BY c.conname`,
    );

    expect(mediaCheckConstraints.rows.map((r) => r.conname)).toEqual([
      'media_kind_check',
      'media_owner_entity_type_check',
    ]);

    const allowedOwnerTypes = [
      'villages',
      'sites',
      'heritage_buildings',
      'history_stories',
      'decorative_art_items',
      'intangible_heritage_items',
      'craft_products',
      'survey_records',
    ];
    const allowedKinds = ['anh', 'ban_ve', 'panorama', 'video', 'tai_lieu'];

    await withRollback(async (client) => {
      const dummyOwnerId = crypto.randomUUID();

      for (const ownerType of allowedOwnerTypes) {
        const res = await client.query<{ id: string }>(
          `INSERT INTO media (url, kind, owner_entity_type, owner_entity_id)
           VALUES ($1, 'anh', $2, $3) RETURNING id`,
          [`/test/${ownerType}.jpg`, ownerType, dummyOwnerId],
        );
        expect(res.rows[0].id).toBeTruthy();
      }

      for (const kind of allowedKinds) {
        const res = await client.query<{ id: string }>(
          `INSERT INTO media (url, kind, owner_entity_type, owner_entity_id)
           VALUES ($1, $2, 'survey_records', $3) RETURNING id`,
          [`/test/${kind}.dat`, kind, dummyOwnerId],
        );
        expect(res.rows[0].id).toBeTruthy();
      }

      await expectPgErrorCode(
        client,
        `INSERT INTO media (url, kind, owner_entity_type, owner_entity_id)
         VALUES ('/test/bad.jpg', 'anh', 'unknown_entity', $1)`,
        [dummyOwnerId],
        '23514',
      );

      await expectPgErrorCode(
        client,
        `INSERT INTO media (url, kind, owner_entity_type, owner_entity_id)
         VALUES ('/test/bad.bin', 'unknown_kind', 'survey_records', $1)`,
        [dummyOwnerId],
        '23514',
      );
    });
  });

  it('inserts minimal valid survey_records with expected defaults and advances updated_at via trigger', async () => {
    const villageId = await getSeededVillageId();
    const inserted = await pool.query<{
      id: string;
      status: string;
      revision: number;
      answers: Record<string, unknown>;
      restricted_answers: Record<string, unknown>;
      submitted_at: Date | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO survey_records (form_key, form_version, village_id, title)
       VALUES ('kien_truc', '4.1.1-v1', $1, 'Hồ sơ khảo sát thử nghiệm')
       RETURNING id, status, revision, answers, restricted_answers, submitted_at, created_at, updated_at`,
      [villageId],
    );

    const row = inserted.rows[0];
    try {
      expect(row.id).toBeTruthy();
      expect(row.status).toBe('draft');
      expect(row.revision).toBe(1);
      expect(row.answers).toEqual({});
      expect(row.restricted_answers).toEqual({});
      expect(row.submitted_at).toBeNull();
      expect(row.created_at).toBeInstanceOf(Date);
      expect(row.updated_at).toBeInstanceOf(Date);

      // Brief pause so a subsequent transaction's now() is strictly greater than initial updated_at
      await new Promise((resolve) => setTimeout(resolve, 20));

      const updated = await pool.query<{ updated_at: Date }>(
        `UPDATE survey_records SET title = 'Hồ sơ đã cập nhật', revision = revision + 1
          WHERE id = $1
         RETURNING updated_at`,
        [row.id],
      );
      expect(updated.rows[0].updated_at.getTime()).toBeGreaterThan(row.updated_at.getTime());
    } finally {
      await pool.query('DELETE FROM survey_records WHERE id = $1', [row.id]);
    }
  });

  it('rejects all CHECK constraint violations on survey_records', async () => {
    const villageId = await getSeededVillageId();

    await withRollback(async (client) => {
      // Valid submitted record with submitted_at set and boundary title length = 200
      const validSubmitted = await client.query<{ id: string }>(
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at)
         VALUES ('san_pham', '4.1.5-v1', $1, $2, 'submitted', now()) RETURNING id`,
        [villageId, 'a'.repeat(200)],
      );
      expect(validSubmitted.rows[0].id).toBeTruthy();

      // Bad form_key
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title)
         VALUES ('khong_hop_le', '1.0', $1, 'Test')`,
        [villageId],
        '23514',
      );

      // Bad status
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'archived')`,
        [villageId],
        '23514',
      );

      // Empty title
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title)
         VALUES ('kien_truc', '1.0', $1, '')`,
        [villageId],
        '23514',
      );

      // Space-only title
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title)
         VALUES ('kien_truc', '1.0', $1, '     ')`,
        [villageId],
        '23514',
      );

      // Whitespace-only title (tabs / newlines)
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title)
         VALUES ('kien_truc', '1.0', $1, '   \t\n  ')`,
        [villageId],
        '23514',
      );

      // Title > 200 chars
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title)
         VALUES ('kien_truc', '1.0', $1, $2)`,
        [villageId, 'a'.repeat(201)],
        '23514',
      );

      // answers = JSON array
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, answers)
         VALUES ('kien_truc', '1.0', $1, 'Test', '[]'::jsonb)`,
        [villageId],
        '23514',
      );

      // restricted_answers = JSON array
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, restricted_answers)
         VALUES ('kien_truc', '1.0', $1, 'Test', '[]'::jsonb)`,
        [villageId],
        '23514',
      );

      // status = 'submitted' with submitted_at NULL
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'submitted', NULL)`,
        [villageId],
        '23514',
      );

      // status = 'draft' with submitted_at set
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'draft', now())`,
        [villageId],
        '23514',
      );

      // revision = 0
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, revision)
         VALUES ('kien_truc', '1.0', $1, 'Test', 0)`,
        [villageId],
        '23514',
      );
    });
  });

  it('enforces ON DELETE RESTRICT on village_id and ON DELETE SET NULL on linked_heritage_building_id', async () => {
    await withRollback(async (client) => {
      const villageRes = await client.query<{ id: string }>(
        `INSERT INTO villages (name, slug) VALUES ('Làng thử nghiệm 016', $1) RETURNING id`,
        [`lang-test-016-${crypto.randomBytes(4).toString('hex')}`],
      );
      const villageId = villageRes.rows[0].id;

      const buildingRes = await client.query<{ id: string }>(
        `INSERT INTO heritage_buildings (name) VALUES ('Công trình thử nghiệm 016') RETURNING id`,
      );
      const buildingId = buildingRes.rows[0].id;

      const recordRes = await client.query<{ id: string }>(
        `INSERT INTO survey_records (form_key, form_version, village_id, title, linked_heritage_building_id)
         VALUES ('kien_truc', '4.1.1-v1', $1, 'Hồ sơ gắn làng và công trình', $2) RETURNING id`,
        [villageId, buildingId],
      );
      const recordId = recordRes.rows[0].id;

      // Deleting village with survey record must fail (ON DELETE RESTRICT -> 23001 restrict_violation)
      await expectPgErrorCode(client, 'DELETE FROM villages WHERE id = $1', [villageId], '23001');

      // Deleting linked heritage building must succeed and null out the link
      await client.query('DELETE FROM heritage_buildings WHERE id = $1', [buildingId]);
      const afterDelete = await client.query<{ linked_heritage_building_id: string | null }>(
        'SELECT linked_heritage_building_id FROM survey_records WHERE id = $1',
        [recordId],
      );
      expect(afterDelete.rows[0].linked_heritage_building_id).toBeNull();
    });
  });

  it('is idempotent and expand-only: re-running 016 changes no row counts or constraints and SQL has no destructive statements', async () => {
    const sql = await fs.readFile(MIGRATION_016_PATH, 'utf-8');

    // Static expand-only check on SQL outside comments and string literals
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
      expect(stmt).not.toMatch(/^UPDATE\b|\bUPDATE\s+\w+\s+SET\b/i);
    }

    // Dynamic idempotency + expand-only check: record counts & constraints before and after re-running 016
    const migration020Path = path.join(MIGRATIONS_DIR, '020_tourism_resources.sql');
    const has020 = await pool
      .query<{ filename: string }>(
        `SELECT filename FROM schema_migrations WHERE filename = '020_tourism_resources.sql'`,
      )
      .then((r) => (r.rowCount ?? 0) > 0);
    const migration020Sql = has020 ? await fs.readFile(migration020Path, 'utf-8') : null;

    const countsBefore = await getTableRowCounts();
    const constraintsBefore = await getConstraintsForTables(['media', 'survey_records']);
    const surveyCountBefore = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM survey_records');

    try {
      // Re-execute 016_survey_records.sql on the same DB; when 020 is present, re-apply 020
      // afterward because 016 re-creates media_owner_entity_type_check with its own 8-value list.
      await pool.query(sql);
      const constraintsAfterFirst016 = await getConstraintsForTables(['media', 'survey_records']);
      await pool.query(sql);
      const constraintsAfterSecond016 = await getConstraintsForTables(['media', 'survey_records']);
      expect(constraintsAfterSecond016).toEqual(constraintsAfterFirst016);

      if (migration020Sql) {
        await pool.query(migration020Sql);
      }

      const countsAfter = await getTableRowCounts();
      const constraintsAfter = await getConstraintsForTables(['media', 'survey_records']);
      const surveyCountAfter = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM survey_records');

      expect(countsAfter).toEqual(countsBefore);
      expect(constraintsAfter).toEqual(constraintsBefore);
      expect(surveyCountAfter.rows[0].count).toBe(surveyCountBefore.rows[0].count);
      // Sanity check that seeded legacy data is still intact
      expect(countsAfter.villages).toBeGreaterThan(0);
      expect(countsAfter.sites).toBeGreaterThan(0);
      expect(countsAfter.media).toBeGreaterThan(0);
    } finally {
      if (migration020Sql) {
        await pool.query(migration020Sql);
      }
    }
  });
});
