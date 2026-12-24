import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from './db.js';
import { MIGRATIONS_DIR } from './test/pgHarness.js';

const MIGRATION_024_PATH = path.join(MIGRATIONS_DIR, '024_iam_mfa_sessions.sql');

const ROLLBACK_024_SQL = `
BEGIN;
DROP INDEX IF EXISTS idx_auth_sessions_privileged_activity;
ALTER TABLE auth_sessions
  DROP COLUMN IF EXISTS last_activity_at,
  DROP COLUMN IF EXISTS privileged,
  DROP COLUMN IF EXISTS mfa_verified_at;
DROP TABLE IF EXISTS auth_mfa_challenges;
DROP TABLE IF EXISTS user_mfa_recovery_codes;
DROP TABLE IF EXISTS user_mfa_factors;
DELETE FROM schema_migrations WHERE filename = '024_iam_mfa_sessions.sql';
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

async function expectPgError(
  client: PoolClient,
  sql: string,
  params: unknown[],
  expectedCode?: string,
): Promise<unknown> {
  await client.query('SAVEPOINT sp_024_err');
  let caught: unknown;
  try {
    await client.query(sql, params);
  } catch (error) {
    caught = error;
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT sp_024_err');
    await client.query('RELEASE SAVEPOINT sp_024_err');
  }
  expect(caught, 'Expected PostgreSQL error, but query succeeded').toBeDefined();
  if (expectedCode) {
    expect((caught as { code?: string }).code).toBe(expectedCode);
  }
  return caught;
}

describe('Migration 024: MFA (TOTP) & privileged session lifetime (AT-IAM-07)', () => {
  afterAll(async () => {
    await pool.end();
  });

  it('creates MFA tables, auth_sessions columns, and enforces CHECK/unique constraints', async () => {
    const ledger = await pool.query<{ filename: string }>(
      `SELECT filename FROM schema_migrations WHERE filename = '024_iam_mfa_sessions.sql'`,
    );
    expect(ledger.rowCount).toBe(1);

    const tablesRes = await pool.query<{ tablename: string }>(
      `SELECT tablename
         FROM pg_tables
        WHERE schemaname = 'public'
          AND tablename IN ('user_mfa_factors', 'user_mfa_recovery_codes', 'auth_mfa_challenges')
        ORDER BY tablename ASC`,
    );
    expect(tablesRes.rows.map((r) => r.tablename)).toEqual([
      'auth_mfa_challenges',
      'user_mfa_factors',
      'user_mfa_recovery_codes',
    ]);

    const colsRes = await pool.query<{ column_name: string }>(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'auth_sessions'
          AND column_name IN ('mfa_verified_at', 'privileged', 'last_activity_at')
        ORDER BY column_name ASC`,
    );
    expect(colsRes.rows.map((r) => r.column_name)).toEqual([
      'last_activity_at',
      'mfa_verified_at',
      'privileged',
    ]);

    await withRollback(async (client) => {
      const uRes = await client.query<{ id: string }>(
        `INSERT INTO users (email, email_normalized, full_name, password_hash)
         VALUES ('mig024@example.com', 'mig024@example.com', 'Mig 024', 'hash')
         RETURNING id`,
      );
      const userId = uRes.rows[0].id;
      const iv = crypto.randomBytes(12);
      const tag = crypto.randomBytes(16);
      const cipher = crypto.randomBytes(32);

      // Invalid IV length (not 12 bytes) => 23514
      await expectPgError(
        client,
        `INSERT INTO user_mfa_factors (user_id, type, secret_ciphertext, secret_iv, secret_tag, key_id, status)
         VALUES ($1, 'totp', $2, $3, $4, 'deadbeef', 'pending')`,
        [userId, cipher, crypto.randomBytes(8), tag],
        '23514',
      );

      // Invalid key_id (not 8 hex chars) => 23514
      await expectPgError(
        client,
        `INSERT INTO user_mfa_factors (user_id, type, secret_ciphertext, secret_iv, secret_tag, key_id, status)
         VALUES ($1, 'totp', $2, $3, $4, 'BAD', 'pending')`,
        [userId, cipher, iv, tag],
        '23514',
      );

      // Valid pending factor inserted; second live factor for same user/type rejected (23505)
      await client.query(
        `INSERT INTO user_mfa_factors (user_id, type, secret_ciphertext, secret_iv, secret_tag, key_id, status)
         VALUES ($1, 'totp', $2, $3, $4, 'deadbeef', 'pending')`,
        [userId, cipher, iv, tag],
      );
      await expectPgError(
        client,
        `INSERT INTO user_mfa_factors (user_id, type, secret_ciphertext, secret_iv, secret_tag, key_id, status)
         VALUES ($1, 'totp', $2, $3, $4, 'deadbeef', 'active')`,
        [userId, cipher, iv, tag],
        '23505',
      );

      // Recovery code hash must be 64 hex chars
      await expectPgError(
        client,
        `INSERT INTO user_mfa_recovery_codes (user_id, code_hash) VALUES ($1, 'too-short')`,
        [userId],
        '23514',
      );

      // Challenge attempts must be 0..5
      const validHash = crypto.createHash('sha256').update('ch').digest('hex');
      await expectPgError(
        client,
        `INSERT INTO auth_mfa_challenges (user_id, challenge_hash, expires_at, attempts)
         VALUES ($1, $2, now() + interval '5 minutes', 6)`,
        [userId, validHash],
        '23514',
      );
    });
  });

  it('is idempotent on re-run and supports clean rollback + re-apply', async () => {
    const sql024 = await fs.readFile(MIGRATION_024_PATH, 'utf-8');

    // Idempotent re-run
    await pool.query(sql024);

    try {
      await pool.query(ROLLBACK_024_SQL);

      const remaining = await pool.query<{ tablename: string }>(
        `SELECT tablename
           FROM pg_tables
          WHERE schemaname = 'public'
            AND tablename IN ('user_mfa_factors', 'user_mfa_recovery_codes', 'auth_mfa_challenges')`,
      );
      expect(remaining.rows).toHaveLength(0);

      const colsAfter = await pool.query(
        `SELECT column_name
           FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'auth_sessions'
            AND column_name IN ('mfa_verified_at', 'privileged', 'last_activity_at')`,
      );
      expect(colsAfter.rowCount).toBe(0);
    } finally {
      await pool.query(sql024);
      await pool.query(
        `INSERT INTO schema_migrations (filename)
         VALUES ('024_iam_mfa_sessions.sql')
         ON CONFLICT (filename) DO NOTHING`,
      );
    }
  });
});
