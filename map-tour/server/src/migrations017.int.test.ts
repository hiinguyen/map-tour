import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from './db.js';
import { MIGRATIONS_DIR } from './test/pgHarness.js';

const MIGRATION_017_PATH = path.join(MIGRATIONS_DIR, '017_survey_contributions.sql');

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

async function getConstraintsForTables(
  tables: string[],
): Promise<Array<{ table: string; name: string; def: string }>> {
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
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''");
}

function randomSha256Hex(): string {
  return crypto.createHash('sha256').update(crypto.randomBytes(32)).digest('hex');
}

describe('Migration 017: survey contributions & review events (expand-only)', () => {
  afterAll(async () => {
    await pool.end();
  });

  it('keeps legacy admin-style rows valid and accepts all 5 statuses for public rows', async () => {
    const villageId = await getSeededVillageId();

    await withRollback(async (client) => {
      // Legacy admin draft (defaults: source='admin', contributor/token/review fields NULL)
      const adminDraft = await client.query<{ id: string; source: string; status: string }>(
        `INSERT INTO survey_records (form_key, form_version, village_id, title)
         VALUES ('kien_truc', '4.1.1-v1', $1, 'Hồ sơ quản trị cũ (nháp)')
         RETURNING id, source, status`,
        [villageId],
      );
      expect(adminDraft.rows[0].source).toBe('admin');
      expect(adminDraft.rows[0].status).toBe('draft');

      // Legacy admin submitted
      const adminSubmitted = await client.query<{ id: string; source: string }>(
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at)
         VALUES ('my_thuat', '4.1.2-v1', $1, 'Hồ sơ quản trị cũ (đã gửi)', 'submitted', now())
         RETURNING id, source`,
        [villageId],
      );
      expect(adminSubmitted.rows[0].source).toBe('admin');

      // Valid public rows across all 5 statuses
      const publicDraft = await client.query<{ id: string }>(
        `INSERT INTO survey_records (
           form_key, form_version, village_id, title, source,
           contributor_name, contributor_contact, consent_at, access_token_hash
         )
         VALUES ('kien_truc', '4.1.1-v1', $1, 'Đóng góp nháp', 'public', 'Nguyễn Văn A', '0901234567', now(), $2)
         RETURNING id`,
        [villageId, randomSha256Hex()],
      );
      expect(publicDraft.rows[0].id).toBeTruthy();

      const publicSubmitted = await client.query<{ id: string }>(
        `INSERT INTO survey_records (
           form_key, form_version, village_id, title, source, status, submitted_at,
           contributor_name, consent_at, access_token_hash
         )
         VALUES ('kien_truc', '4.1.1-v1', $1, 'Đóng góp chờ duyệt', 'public', 'submitted', now(), 'Trần Thị B', now(), $2)
         RETURNING id`,
        [villageId, randomSha256Hex()],
      );
      expect(publicSubmitted.rows[0].id).toBeTruthy();

      const publicReturned = await client.query<{ id: string }>(
        `INSERT INTO survey_records (
           form_key, form_version, village_id, title, source, status, submitted_at,
           contributor_name, consent_at, access_token_hash, review_note, reviewed_at
         )
         VALUES ('kien_truc', '4.1.1-v1', $1, 'Đóng góp trả lại', 'public', 'returned', now(), 'Lê Văn C', now(), $2, 'Cần bổ sung ảnh', now())
         RETURNING id`,
        [villageId, randomSha256Hex()],
      );
      expect(publicReturned.rows[0].id).toBeTruthy();

      const publicApproved = await client.query<{ id: string }>(
        `INSERT INTO survey_records (
           form_key, form_version, village_id, title, source, status, submitted_at,
           contributor_name, consent_at, access_token_hash, reviewed_at
         )
         VALUES ('kien_truc', '4.1.1-v1', $1, 'Đóng góp đã duyệt', 'public', 'approved', now(), 'Phạm Thị D', now(), $2, now())
         RETURNING id`,
        [villageId, randomSha256Hex()],
      );
      expect(publicApproved.rows[0].id).toBeTruthy();

      const publicRejected = await client.query<{ id: string }>(
        `INSERT INTO survey_records (
           form_key, form_version, village_id, title, source, status, submitted_at,
           contributor_name, consent_at, access_token_hash, review_note, reviewed_at
         )
         VALUES ('kien_truc', '4.1.1-v1', $1, 'Đóng góp từ chối', 'public', 'rejected', now(), 'Vũ Văn E', now(), $2, 'Không thuộc địa bàn làng', now())
         RETURNING id`,
        [villageId, randomSha256Hex()],
      );
      expect(publicRejected.rows[0].id).toBeTruthy();
    });
  });

  it('rejects every new CHECK constraint and unique token hash violation on survey_records', async () => {
    const villageId = await getSeededVillageId();

    await withRollback(async (client) => {
      const validHash = randomSha256Hex();

      // Bad source
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, source)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'imported')`,
        [villageId],
        '23514',
      );

      // Blank contributor_name
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, contributor_name)
         VALUES ('kien_truc', '1.0', $1, 'Test', '   \t\n  ')`,
        [villageId],
        '23514',
      );

      // contributor_name > 120 chars
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, contributor_name)
         VALUES ('kien_truc', '1.0', $1, 'Test', $2)`,
        [villageId, 'a'.repeat(121)],
        '23514',
      );

      // contributor_contact > 200 chars
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, contributor_contact)
         VALUES ('kien_truc', '1.0', $1, 'Test', $2)`,
        [villageId, 'c'.repeat(201)],
        '23514',
      );

      // source = 'public' missing contributor_name
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, source, consent_at, access_token_hash)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'public', now(), $2)`,
        [villageId, validHash],
        '23514',
      );

      // source = 'public' missing consent_at
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, source, contributor_name, access_token_hash)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'public', 'Người dân', $2)`,
        [villageId, validHash],
        '23514',
      );

      // source = 'public' missing access_token_hash
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, source, contributor_name, consent_at)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'public', 'Người dân', now())`,
        [villageId],
        '23514',
      );

      // Bad access_token_hash format (not 64 lowercase hex)
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, source, contributor_name, consent_at, access_token_hash)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'public', 'Người dân', now(), 'not-a-sha256')`,
        [villageId],
        '23514',
      );

      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, source, contributor_name, consent_at, access_token_hash)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'public', 'Người dân', now(), $2)`,
        [villageId, 'A'.repeat(64)],
        '23514',
      );

      // Duplicate access_token_hash rejected by partial unique index (23505)
      await client.query(
        `INSERT INTO survey_records (form_key, form_version, village_id, title, source, contributor_name, consent_at, access_token_hash)
         VALUES ('kien_truc', '1.0', $1, 'Test 1', 'public', 'Người dân 1', now(), $2)`,
        [villageId, validHash],
      );
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, source, contributor_name, consent_at, access_token_hash)
         VALUES ('kien_truc', '1.0', $1, 'Test 2', 'public', 'Người dân 2', now(), $2)`,
        [villageId, validHash],
        '23505',
      );

      // review_note > 2000 chars
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, review_note)
         VALUES ('kien_truc', '1.0', $1, 'Test', $2)`,
        [villageId, 'n'.repeat(2001)],
        '23514',
      );

      // returned with NULL submitted_at
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at, review_note)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'returned', NULL, 'Bổ sung')`,
        [villageId],
        '23514',
      );

      // approved with NULL reviewed_at
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at, reviewed_at)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'approved', now(), NULL)`,
        [villageId],
        '23514',
      );

      // rejected with NULL reviewed_at
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at, review_note, reviewed_at)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'rejected', now(), 'Lý do', NULL)`,
        [villageId],
        '23514',
      );

      // returned with NULL or blank review_note
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at, review_note)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'returned', now(), NULL)`,
        [villageId],
        '23514',
      );
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at, review_note)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'returned', now(), '   \n\t ')`,
        [villageId],
        '23514',
      );

      // rejected with blank review_note
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at, review_note, reviewed_at)
         VALUES ('kien_truc', '1.0', $1, 'Test', 'rejected', now(), '   ', now())`,
        [villageId],
        '23514',
      );
    });
  });

  it('enforces survey_record_events CHECK constraints and ON DELETE CASCADE', async () => {
    const villageId = await getSeededVillageId();

    await withRollback(async (client) => {
      const recRes = await client.query<{ id: string }>(
        `INSERT INTO survey_records (form_key, form_version, village_id, title)
         VALUES ('kien_truc', '1.0', $1, 'Hồ sơ kiểm thử nhật ký') RETURNING id`,
        [villageId],
      );
      const recordId = recRes.rows[0].id;

      const validActions = [
        'created',
        'saved',
        'submitted',
        'admin_edited',
        'returned',
        'approved',
        'rejected',
        'media_added',
        'media_removed',
      ];
      for (const action of validActions) {
        const snap = action === 'submitted' ? JSON.stringify({ title: 'T', answers: {}, restricted_answers: {} }) : null;
        await client.query(
          `INSERT INTO survey_record_events (record_id, action, actor, note, snapshot)
           VALUES ($1, $2, 'contributor', 'note', $3::jsonb)`,
          [recordId, action, snap],
        );
      }

      // Invalid action
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_record_events (record_id, action, actor)
         VALUES ($1, 'deleted', 'admin')`,
        [recordId],
        '23514',
      );

      // Invalid actor
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_record_events (record_id, action, actor)
         VALUES ($1, 'created', 'system')`,
        [recordId],
        '23514',
      );

      // Non-object snapshot
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_record_events (record_id, action, actor, snapshot)
         VALUES ($1, 'submitted', 'contributor', '[]'::jsonb)`,
        [recordId],
        '23514',
      );

      // ON DELETE CASCADE removes events when survey record is deleted
      await client.query('DELETE FROM survey_records WHERE id = $1', [recordId]);
      const leftRes = await client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM survey_record_events WHERE record_id = $1',
        [recordId],
      );
      expect(leftRes.rows[0].count).toBe('0');
    });
  });

  it('is idempotent and expand-only: re-running 017 changes no row counts or constraints and SQL has no destructive statements', async () => {
    const sql = await fs.readFile(MIGRATION_017_PATH, 'utf-8');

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
      expect(stmt).not.toMatch(/^UPDATE\b|\bUPDATE\s+\w+\s+SET\b/i);
    }

    const countsBefore = await getTableRowCounts();
    const constraintsBefore = await getConstraintsForTables([
      'media',
      'survey_records',
      'survey_record_events',
    ]);
    const surveyCountBefore = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM survey_records',
    );

    // Re-execute 017_survey_contributions.sql a second time on the same DB
    await pool.query(sql);

    const countsAfter = await getTableRowCounts();
    const constraintsAfter = await getConstraintsForTables([
      'media',
      'survey_records',
      'survey_record_events',
    ]);
    const surveyCountAfter = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM survey_records',
    );

    expect(countsAfter).toEqual(countsBefore);
    expect(constraintsAfter).toEqual(constraintsBefore);
    expect(surveyCountAfter.rows[0].count).toBe(surveyCountBefore.rows[0].count);

    // Verify required indexes exist
    const indexesRes = await pool.query<{ indexname: string }>(
      `SELECT indexname
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename IN ('survey_records', 'survey_record_events')`,
    );
    const indexNames = indexesRes.rows.map((r) => r.indexname);
    expect(indexNames).toContain('idx_survey_records_access_token_hash_unique');
    expect(indexNames).toContain('idx_survey_records_status_submitted_at');
    expect(indexNames).toContain('idx_survey_record_events_record_id_created_at');
  });
});
