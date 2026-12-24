import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from './db.js';
import { MIGRATIONS_DIR } from './test/pgHarness.js';

const MIGRATION_021_PATH = path.join(MIGRATIONS_DIR, '021_resource_imports.sql');

// Exact rollback SQL documented in docs/module-4.2-4.4/HANDOVER.md §Rollback 021
const ROLLBACK_021_SQL = `
BEGIN;
DROP INDEX IF EXISTS idx_tourism_resources_import_batch_id;
ALTER TABLE tourism_resources DROP CONSTRAINT IF EXISTS fk_tourism_resources_import_batch;
UPDATE tourism_resources SET import_batch_id = NULL WHERE import_batch_id IS NOT NULL;
DROP TABLE IF EXISTS resource_import_rows;
DROP TABLE IF EXISTS resource_import_batches;
DELETE FROM schema_migrations WHERE filename = '021_resource_imports.sql';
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

function sampleSha256(): string {
  return crypto.createHash('sha256').update(crypto.randomBytes(16)).digest('hex');
}

describe('Migration 021: resource import staging & log (Module 4.2, expand-only)', () => {
  afterAll(async () => {
    await pool.end();
  });

  it('creates resource_import_batches, resource_import_rows, and FK on tourism_resources.import_batch_id', async () => {
    const ledger = await pool.query<{ filename: string }>(
      `SELECT filename FROM schema_migrations WHERE filename = '021_resource_imports.sql'`,
    );
    expect(ledger.rowCount).toBe(1);

    const tablesRes = await pool.query<{ tablename: string }>(
      `SELECT tablename
         FROM pg_tables
        WHERE schemaname = 'public'
          AND tablename IN ('resource_import_batches', 'resource_import_rows')
        ORDER BY tablename`,
    );
    expect(tablesRes.rows.map((r) => r.tablename)).toEqual([
      'resource_import_batches',
      'resource_import_rows',
    ]);

    const villageId = (
      await pool.query<{ id: string }>('SELECT id FROM villages ORDER BY created_at ASC LIMIT 1')
    ).rows[0].id;

    await withRollback(async (client) => {
      const batchRes = await client.query<{ id: string; status: string; actor: string }>(
        `INSERT INTO resource_import_batches (
           format, file_name, file_sha256, file_size,
           template_kind, template_group, template_version, source_name, row_count, counts
         )
         VALUES ('xlsx', 'test.xlsx', $1, 1024, 'group', 'kien_truc', 'TR-1', 'Sở VHTTDL', 1, '{"new":1}'::jsonb)
         RETURNING id, status, actor`,
        [sampleSha256()],
      );
      const batchId = batchRes.rows[0].id;
      expect(batchRes.rows[0].status).toBe('previewed');
      expect(batchRes.rows[0].actor).toBe('admin');

      // Link tourism_resources.import_batch_id to batch
      const trRes = await client.query<{ id: string }>(
        `INSERT INTO tourism_resources (village_id, resource_group, name, status, source_type, import_batch_id)
         VALUES ($1, 'kien_truc', 'Tài nguyên nhập 021', 'pending_review', 'import', $2)
         RETURNING id`,
        [villageId, batchId],
      );
      const resourceId = trRes.rows[0].id;

      // Insert row in resource_import_rows
      await client.query(
        `INSERT INTO resource_import_rows (batch_id, row_no, external_ref, normalized, errors, warnings, outcome, resource_id)
         VALUES ($1, 3, 'EXT-1', '{"name":"A"}'::jsonb, '[]'::jsonb, '[]'::jsonb, 'imported', $2)`,
        [batchId, resourceId],
      );

      // Unknown import_batch_id fails FK (23503)
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resources (village_id, resource_group, name, import_batch_id)
         VALUES ($1, 'kien_truc', 'Bad FK', $2)`,
        [villageId, crypto.randomUUID()],
        '23503',
      );

      // Deleting batch sets tourism_resources.import_batch_id = NULL (ON DELETE SET NULL) and cascades rows
      await client.query('DELETE FROM resource_import_batches WHERE id = $1', [batchId]);
      const trAfter = await client.query<{ import_batch_id: string | null }>(
        'SELECT import_batch_id FROM tourism_resources WHERE id = $1',
        [resourceId],
      );
      expect(trAfter.rows[0].import_batch_id).toBeNull();
      const rowsLeft = await client.query(
        'SELECT 1 FROM resource_import_rows WHERE batch_id = $1',
        [batchId],
      );
      expect(rowsLeft.rowCount).toBe(0);
    });
  });

  it('enforces CHECK constraints on batches and rows', async () => {
    await withRollback(async (client) => {
      const sha = sampleSha256();
      // Invalid format
      await expectPgErrorCode(
        client,
        `INSERT INTO resource_import_batches (format, file_name, file_sha256, file_size, source_name)
         VALUES ('csv', 'a.csv', $1, 100, 'Src')`,
        [sha],
        '23514',
      );
      // Bad sha256
      await expectPgErrorCode(
        client,
        `INSERT INTO resource_import_batches (format, file_name, file_sha256, file_size, source_name)
         VALUES ('json', 'a.json', 'not-a-sha', 100, 'Src')`,
        [],
        '23514',
      );
      // Zero file_size
      await expectPgErrorCode(
        client,
        `INSERT INTO resource_import_batches (format, file_name, file_sha256, file_size, source_name)
         VALUES ('json', 'a.json', $1, 0, 'Src')`,
        [sha],
        '23514',
      );
      // Invalid status
      await expectPgErrorCode(
        client,
        `INSERT INTO resource_import_batches (format, file_name, file_sha256, file_size, source_name, status)
         VALUES ('xml', 'a.xml', $1, 100, 'Src', 'done')`,
        [sha],
        '23514',
      );

      const okBatch = await client.query<{ id: string }>(
        `INSERT INTO resource_import_batches (format, file_name, file_sha256, file_size, source_name)
         VALUES ('json', 'ok.json', $1, 100, 'Src') RETURNING id`,
        [sha],
      );
      const batchId = okBatch.rows[0].id;

      // Invalid outcome
      await expectPgErrorCode(
        client,
        `INSERT INTO resource_import_rows (batch_id, row_no, outcome)
         VALUES ($1, 1, 'unknown')`,
        [batchId],
        '23514',
      );
      // row_no < 1
      await expectPgErrorCode(
        client,
        `INSERT INTO resource_import_rows (batch_id, row_no, outcome)
         VALUES ($1, 0, 'new')`,
        [batchId],
        '23514',
      );
      // errors not array
      await expectPgErrorCode(
        client,
        `INSERT INTO resource_import_rows (batch_id, row_no, outcome, errors)
         VALUES ($1, 1, 'error', '{}'::jsonb)`,
        [batchId],
        '23514',
      );
    });
  });

  it('is expand-only, idempotent on re-run, and supports documented Rollback 021 SQL', async () => {
    const sql = await fs.readFile(MIGRATION_021_PATH, 'utf-8');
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

    // Re-running 021 succeeds idempotently
    await pool.query(sql);

    try {
      await pool.query(ROLLBACK_021_SQL);

      const remaining = await pool.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables
          WHERE schemaname = 'public'
            AND tablename IN ('resource_import_batches', 'resource_import_rows')`,
      );
      expect(remaining.rows).toHaveLength(0);

      // tourism_resources still intact
      const trTable = await pool.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tourism_resources'`,
      );
      expect(trTable.rows).toHaveLength(1);
    } finally {
      await pool.query(sql);
      await pool.query(
        `INSERT INTO schema_migrations (filename) VALUES ('021_resource_imports.sql')
         ON CONFLICT (filename) DO NOTHING`,
      );
    }
  });
});
