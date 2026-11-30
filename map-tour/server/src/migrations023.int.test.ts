import fs from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from './db.js';
import { MIGRATIONS_DIR } from './test/pgHarness.js';

const MIGRATION_023_PATH = path.join(MIGRATIONS_DIR, '023_iam_policy_closure.sql');

const ROLLBACK_023_SQL = `
BEGIN;
ALTER TABLE user_roles DROP CONSTRAINT IF EXISTS chk_user_roles_gov_scope_villages;
UPDATE user_roles
   SET village_id = scope_village_ids[1]
 WHERE role_code = 'ROLE_GOV_OFFICER'
   AND village_id IS NULL
   AND cardinality(scope_village_ids) >= 1;
ALTER TABLE user_roles DROP COLUMN IF EXISTS scope_village_ids;
DELETE FROM admin_profile_permissions
 WHERE profile_code = 'CONTENT_MODERATOR'
   AND permission = 'contribution.U';
INSERT INTO admin_profile_permissions (profile_code, permission)
VALUES ('DATA_EDITOR', 'contribution.U')
ON CONFLICT (profile_code, permission) DO NOTHING;
DELETE FROM schema_migrations WHERE filename = '023_iam_policy_closure.sql';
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

describe('Migration 023: IAM policy closure (AD-02 + OI-11)', () => {
  afterAll(async () => {
    await pool.end();
  });

  it('applies AD-02 permissions and user_roles.scope_village_ids CHECK constraint', async () => {
    const ledger = await pool.query<{ filename: string }>(
      `SELECT filename FROM schema_migrations WHERE filename = '023_iam_policy_closure.sql'`,
    );
    expect(ledger.rowCount).toBe(1);

    const modPerm = await pool.query(
      `SELECT 1 FROM admin_profile_permissions WHERE profile_code = 'CONTENT_MODERATOR' AND permission = 'contribution.U'`,
    );
    expect(modPerm.rowCount).toBe(1);

    const editorPerm = await pool.query(
      `SELECT 1 FROM admin_profile_permissions WHERE profile_code = 'DATA_EDITOR' AND permission = 'contribution.U'`,
    );
    expect(editorPerm.rowCount).toBe(0);

    const villages = (
      await pool.query<{ id: string }>('SELECT id FROM villages ORDER BY name ASC LIMIT 2')
    ).rows.map((r) => r.id);
    expect(villages).toHaveLength(2);

    await withRollback(async (client) => {
      const u = await client.query<{ id: string }>(
        `INSERT INTO users (email, email_normalized, full_name, password_hash)
         VALUES ('mig023@example.com', 'mig023@example.com', 'Mig 023', 'hash')
         RETURNING id`,
      );
      const userId = u.rows[0].id;

      // Non-GOV role with non-empty scope_village_ids MUST fail CHECK (23514)
      await client.query('SAVEPOINT sp_non_gov');
      let nonGovErr: unknown;
      try {
        await client.query(
          `INSERT INTO user_roles (user_id, role_code, scope_village_ids)
           VALUES ($1, 'ROLE_TOURIST', ARRAY[$2::uuid])`,
          [userId, villages[0]],
        );
      } catch (err) {
        nonGovErr = err;
      } finally {
        await client.query('ROLLBACK TO SAVEPOINT sp_non_gov');
        await client.query('RELEASE SAVEPOINT sp_non_gov');
      }
      expect((nonGovErr as { code?: string })?.code).toBe('23514');

      // ROLE_GOV_OFFICER accepts multi-village scope_village_ids
      await client.query(
        `INSERT INTO user_roles (user_id, role_code, village_id, scope_village_ids, verification)
         VALUES ($1, 'ROLE_GOV_OFFICER', $2, $3::uuid[], 'admin_assigned')`,
        [userId, villages[0], villages],
      );
      const saved = await client.query<{ scope_village_ids: string[] }>(
        `SELECT scope_village_ids FROM user_roles WHERE user_id = $1 AND role_code = 'ROLE_GOV_OFFICER'`,
        [userId],
      );
      expect(saved.rows[0].scope_village_ids).toEqual(villages);
    });
  });

  it('is idempotent on re-run, supports rollback + backfill from village_id on re-apply', async () => {
    const sql023 = await fs.readFile(MIGRATION_023_PATH, 'utf-8');
    // Idempotent re-run
    await pool.query(sql023);

    const villageId = (
      await pool.query<{ id: string }>('SELECT id FROM villages ORDER BY name ASC LIMIT 1')
    ).rows[0].id;

    // Rollback 023, seed a pre-023 GOV row with village_id only, re-apply 023, verify backfill
    const uRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, email_normalized, full_name, password_hash)
       VALUES ('mig023-backfill@example.com', 'mig023-backfill@example.com', 'Backfill Gov', 'hash')
       RETURNING id`,
    );
    const userId = uRes.rows[0].id;
    try {
      await pool.query(ROLLBACK_023_SQL);

      await pool.query(
        `INSERT INTO user_roles (user_id, role_code, village_id, verification, status)
         VALUES ($1, 'ROLE_GOV_OFFICER', $2, 'admin_assigned', 'active')`,
        [userId, villageId],
      );

      await pool.query(sql023);
      await pool.query(
        `INSERT INTO schema_migrations (filename) VALUES ('023_iam_policy_closure.sql')
         ON CONFLICT (filename) DO NOTHING`,
      );

      const backfilled = await pool.query<{ scope_village_ids: string[] }>(
        `SELECT scope_village_ids FROM user_roles WHERE user_id = $1 AND role_code = 'ROLE_GOV_OFFICER'`,
        [userId],
      );
      expect(backfilled.rows[0].scope_village_ids).toEqual([villageId]);
    } finally {
      await pool.query(`DELETE FROM users WHERE id = $1`, [userId]);
      await pool.query(sql023);
      await pool.query(
        `INSERT INTO schema_migrations (filename) VALUES ('023_iam_policy_closure.sql')
         ON CONFLICT (filename) DO NOTHING`,
      );
    }
  });
});
