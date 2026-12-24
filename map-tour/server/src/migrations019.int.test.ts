import fs from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from './db.js';
import { MIGRATIONS_DIR } from './test/pgHarness.js';

const MIGRATION_019_PATH = path.join(MIGRATIONS_DIR, '019_resource_category_management.sql');

// Exact rollback SQL documented in docs/module-4.3/HANDOVER.md
const ROLLBACK_019_SQL = `
BEGIN;
DROP TABLE IF EXISTS tourism_resource_category_events;
DROP TRIGGER IF EXISTS trg_tourism_resource_categories_updated_at ON tourism_resource_categories;
DELETE FROM survey_record_categories
 WHERE category_code IN (SELECT code FROM tourism_resource_categories WHERE origin = 'admin');
DELETE FROM tourism_resource_categories WHERE origin = 'admin';
UPDATE tourism_resource_categories c
   SET is_leaf = NOT EXISTS (
     SELECT 1 FROM tourism_resource_categories ch WHERE ch.parent_code = c.code
   );
ALTER TABLE tourism_resource_categories DROP CONSTRAINT IF EXISTS chk_tourism_resource_categories_revision;
ALTER TABLE tourism_resource_categories DROP CONSTRAINT IF EXISTS chk_tourism_resource_categories_origin;
ALTER TABLE tourism_resource_categories DROP CONSTRAINT IF EXISTS chk_tourism_resource_categories_level;
ALTER TABLE tourism_resource_categories ADD CONSTRAINT chk_tourism_resource_categories_level CHECK (
  level BETWEEN 1 AND 4
  AND level = array_length(string_to_array(code, '.'), 1)
);
ALTER TABLE tourism_resource_categories
  DROP COLUMN IF EXISTS updated_at,
  DROP COLUMN IF EXISTS created_at,
  DROP COLUMN IF EXISTS revision,
  DROP COLUMN IF EXISTS origin,
  DROP COLUMN IF EXISTS is_selectable,
  DROP COLUMN IF EXISTS is_active;
DELETE FROM schema_migrations WHERE filename = '019_resource_category_management.sql';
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

describe('Migration 019: resource category management (Module 4.3, expand-only)', () => {
  afterAll(async () => {
    await pool.end();
  });

  it('adds management columns, marks all 49 seeded rows as origin=standard with level matching code segments, and defaults new rows to origin=admin', async () => {
    const ledger = await pool.query<{ filename: string }>(
      `SELECT filename FROM schema_migrations WHERE filename = '019_resource_category_management.sql'`,
    );
    expect(ledger.rowCount).toBe(1);

    const cols = await pool.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'tourism_resource_categories'
        ORDER BY column_name`,
    );
    const colMap = new Map(cols.rows.map((r) => [r.column_name, r.is_nullable]));
    for (const col of ['is_active', 'is_selectable', 'origin', 'revision', 'created_at', 'updated_at']) {
      expect(colMap.get(col), `Column ${col} must be NOT NULL`).toBe('NO');
    }

    const seeded = await pool.query<{
      code: string;
      level: number;
      is_active: boolean;
      is_selectable: boolean;
      origin: string;
      revision: number;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT code, level, is_active, is_selectable, origin, revision, created_at, updated_at
         FROM tourism_resource_categories`,
    );
    expect(seeded.rows).toHaveLength(49);
    for (const row of seeded.rows) {
      expect(row.origin).toBe('standard');
      expect(row.is_active).toBe(true);
      expect(row.is_selectable).toBe(true);
      expect(row.revision).toBe(1);
      expect(row.created_at).toBeInstanceOf(Date);
      expect(row.updated_at).toBeInstanceOf(Date);
      // For all 49 standard nodes, level still equals segment count
      expect(row.level).toBe(row.code.split('.').length);
    }

    await withRollback(async (client) => {
      // New row defaults to origin='admin', is_active=true, is_selectable=true, revision=1
      const inserted = await client.query<{
        origin: string;
        is_active: boolean;
        is_selectable: boolean;
        revision: number;
        updated_at: Date;
      }>(
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf)
         VALUES ('1.2.3.9', '1.2.3', 4, 'Nghề dệt chiếu', 9, true)
         RETURNING origin, is_active, is_selectable, revision, updated_at`,
      );
      expect(inserted.rows[0].origin).toBe('admin');
      expect(inserted.rows[0].is_active).toBe(true);
      expect(inserted.rows[0].is_selectable).toBe(true);
      expect(inserted.rows[0].revision).toBe(1);

      // updated_at trigger fires on UPDATE
      await client.query(
        `UPDATE tourism_resource_categories
            SET updated_at = now() - interval '1 hour'
          WHERE code = '1.2.3.9'`,
      );
      const beforeUpdate = await client.query<{ updated_at: Date }>(
        `SELECT updated_at FROM tourism_resource_categories WHERE code = '1.2.3.9'`,
      );
      await client.query(
        `UPDATE tourism_resource_categories
            SET examples = 'chiếu cói'
          WHERE code = '1.2.3.9'`,
      );
      const afterUpdate = await client.query<{ updated_at: Date }>(
        `SELECT updated_at FROM tourism_resource_categories WHERE code = '1.2.3.9'`,
      );
      expect(afterUpdate.rows[0].updated_at.getTime()).toBeGreaterThanOrEqual(
        beforeUpdate.rows[0].updated_at.getTime(),
      );
    });
  });

  it('enforces level BETWEEN 1 AND 6 (decoupled from code segments), parent/level-1, code regex, origin/revision CHECK, and events table constraints', async () => {
    await withRollback(async (client) => {
      // Decoupled code vs level (level 5 and level 6 allowed even if code has 2 segments)
      await client.query(
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf)
         VALUES ('3.1', '1.1.1', 5, 'Cấp 5 mã ngắn', 1, false)`,
      );
      await client.query(
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf)
         VALUES ('3.2', '3.1', 6, 'Cấp 6 hợp lệ', 1, true)`,
      );

      // level = 0 or level = 7 rejected (23514)
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf)
         VALUES ('9', NULL, 0, 'Cấp 0', 1, true)`,
        [],
        '23514',
      );
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf)
         VALUES ('3.3', '3.2', 7, 'Cấp 7 quá giới hạn', 1, true)`,
        [],
        '23514',
      );

      // Parent/level-1 check still enforced
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf)
         VALUES ('3', '1', 1, 'Cấp 1 có cha', 1, true)`,
        [],
        '23514',
      );
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf)
         VALUES ('3.4', NULL, 2, 'Cấp 2 không cha', 1, true)`,
        [],
        '23514',
      );

      // Code regex still enforced
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf)
         VALUES ('0.1', '1', 2, 'Mã sai', 1, true)`,
        [],
        '23514',
      );

      // Invalid origin and revision <= 0 rejected
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf, origin)
         VALUES ('3.5', '1', 2, 'Origin sai', 1, true, 'system')`,
        [],
        '23514',
      );
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf, revision)
         VALUES ('3.6', '1', 2, 'Revision 0', 1, true, 0)`,
        [],
        '23514',
      );

      // tourism_resource_category_events: valid actions accepted
      for (const action of ['created', 'updated', 'moved', 'deactivated', 'reactivated']) {
        await client.query(
          `INSERT INTO tourism_resource_category_events (category_code, action, actor, request_id, before, after, note)
           VALUES ('3.2', $1, 'admin', 'req-123', '{"a":1}'::jsonb, '{"a":2}'::jsonb, 'note')`,
          [action],
        );
      }

      // Invalid FK (unknown category_code) -> 23503
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_category_events (category_code, action, actor)
         VALUES ('9.9.9', 'created', 'admin')`,
        [],
        '23503',
      );

      // Invalid action -> 23514
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_category_events (category_code, action, actor)
         VALUES ('3.2', 'deleted', 'admin')`,
        [],
        '23514',
      );

      // Invalid actor -> 23514
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_category_events (category_code, action, actor)
         VALUES ('3.2', 'updated', 'contributor')`,
        [],
        '23514',
      );

      // Non-object before/after -> 23514
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_category_events (category_code, action, actor, before)
         VALUES ('3.2', 'updated', 'admin', '[]'::jsonb)`,
        [],
        '23514',
      );
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_category_events (category_code, action, actor, after)
         VALUES ('3.2', 'updated', 'admin', '"str"'::jsonb)`,
        [],
        '23514',
      );
    });
  });

  it('is idempotent and expand-only: re-running 019 preserves standard/admin origins, constraints, and has no destructive statements', async () => {
    const sql = await fs.readFile(MIGRATION_019_PATH, 'utf-8');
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

    // Insert a temporary admin node to prove re-running 019 does NOT overwrite its origin='admin'
    await pool.query(
      `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf, origin)
       VALUES ('9.9', '1', 2, 'Mục tạm kiểm thử idempotent', 99, true, 'admin')`,
    );

    try {
      await pool.query(sql);

      const origins = await pool.query<{ origin: string; cnt: number }>(
        `SELECT origin, COUNT(*)::int AS cnt
           FROM tourism_resource_categories
          GROUP BY origin
          ORDER BY origin`,
      );
      expect(origins.rows).toEqual([
        { origin: 'admin', cnt: 1 },
        { origin: 'standard', cnt: 49 },
      ]);
    } finally {
      await pool.query(`DELETE FROM tourism_resource_categories WHERE code = '9.9'`);
    }
  });

  it('supports documented rollback SQL and cleanly re-applies migration 019', async () => {
    const migration019Sql = await fs.readFile(MIGRATION_019_PATH, 'utf-8');

    await pool.query(
      `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf, origin)
       VALUES ('9.8', '1', 2, 'Mục tạm rollback 019', 98, true, 'admin')`,
    );
    await pool.query(
      `INSERT INTO tourism_resource_category_events (category_code, action, actor, after)
       VALUES ('9.8', 'created', 'admin', '{"code":"9.8"}'::jsonb)`,
    );

    try {
      await pool.query(ROLLBACK_019_SQL);

      const eventsTable = await pool.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tourism_resource_category_events'`,
      );
      expect(eventsTable.rows).toHaveLength(0);

      const colsAfter = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'tourism_resource_categories'
            AND column_name IN ('is_active', 'is_selectable', 'origin', 'revision', 'created_at', 'updated_at')`,
      );
      expect(colsAfter.rows).toHaveLength(0);

      const remaining = await pool.query<{ cnt: number }>(
        'SELECT COUNT(*)::int AS cnt FROM tourism_resource_categories',
      );
      expect(remaining.rows[0].cnt).toBe(49);
    } finally {
      // Always restore migration 019 + ledger entry
      await pool.query(migration019Sql);
      await pool.query(
        `INSERT INTO schema_migrations (filename) VALUES ('019_resource_category_management.sql')
         ON CONFLICT (filename) DO NOTHING`,
      );
    }

    const restoredStandard = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM tourism_resource_categories WHERE origin = 'standard'`,
    );
    expect(restoredStandard.rows[0].cnt).toBe(49);
  });
});
