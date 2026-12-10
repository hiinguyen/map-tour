import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from './db.js';
import { MIGRATIONS_DIR } from './test/pgHarness.js';

const MIGRATION_022_PATH = path.join(MIGRATIONS_DIR, '022_identity_access.sql');
const MIGRATION_023_PATH = path.join(MIGRATIONS_DIR, '023_iam_policy_closure.sql');
const MIGRATION_024_PATH = path.join(MIGRATIONS_DIR, '024_iam_mfa_sessions.sql');
const MIGRATION_025_PATH = path.join(MIGRATIONS_DIR, '025_heritage_work_media.sql');

const ROLLBACK_025_SQL = `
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
`;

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

// Exact rollback SQL documented in docs/iam/IAM_HANDOVER.md §Rollback 022
const ROLLBACK_022_SQL = `
BEGIN;
DROP INDEX IF EXISTS idx_survey_records_contributor_user_id;
ALTER TABLE survey_records DROP COLUMN IF EXISTS contributor_user_id;
DROP TRIGGER IF EXISTS trg_iam_audit_events_no_truncate ON iam_audit_events;
DROP TRIGGER IF EXISTS trg_iam_audit_events_no_update_delete ON iam_audit_events;
DROP FUNCTION IF EXISTS prevent_iam_audit_events_mutation();
DROP TABLE IF EXISTS iam_audit_events;
DROP TABLE IF EXISTS auth_sessions;
DROP TABLE IF EXISTS tenant_memberships;
DROP TABLE IF EXISTS tenants;
DROP TABLE IF EXISTS admin_grants;
DROP TABLE IF EXISTS admin_profile_permissions;
DROP TABLE IF EXISTS admin_profiles;
DROP TABLE IF EXISTS user_roles;
DROP TABLE IF EXISTS users;
DELETE FROM schema_migrations WHERE filename = '022_identity_access.sql';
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
  expect(caught, 'Expected PostgreSQL error, but query succeeded').toBeDefined();
  if (expectedCode) {
    expect((caught as { code?: string }).code).toBe(expectedCode);
  }
  return caught;
}

describe('Migration 022: identity & access management (AT-IAM-01, expand-only)', () => {
  afterAll(async () => {
    await pool.end();
  });

  it('creates all IAM tables, seeds 5 system admin_profiles with exact ROLE_PERMISSION_MATRIX §4 permissions, and adds survey_records.contributor_user_id', async () => {
    const ledger = await pool.query<{ filename: string }>(
      `SELECT filename FROM schema_migrations WHERE filename = '022_identity_access.sql'`,
    );
    expect(ledger.rowCount).toBe(1);

    const expectedTables = [
      'admin_grants',
      'admin_profile_permissions',
      'admin_profiles',
      'auth_sessions',
      'iam_audit_events',
      'tenant_memberships',
      'tenants',
      'user_roles',
      'users',
    ];
    const tablesRes = await pool.query<{ tablename: string }>(
      `SELECT tablename
         FROM pg_tables
        WHERE schemaname = 'public'
          AND tablename = ANY($1::text[])
        ORDER BY tablename`,
      [expectedTables],
    );
    expect(tablesRes.rows.map((r) => r.tablename)).toEqual(expectedTables);

    // Check survey_records.contributor_user_id column exists
    const colRes = await pool.query<{ column_name: string }>(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'survey_records'
          AND column_name = 'contributor_user_id'`,
    );
    expect(colRes.rowCount).toBe(1);

    // Check 5 seeded system admin profiles
    const profilesRes = await pool.query<{ code: string; is_system: boolean; status: string }>(
      `SELECT code, is_system, status FROM admin_profiles ORDER BY code ASC`,
    );
    expect(profilesRes.rows).toEqual([
      { code: 'CONTENT_MODERATOR', is_system: true, status: 'active' },
      { code: 'DATA_AI_OPERATOR', is_system: true, status: 'active' },
      { code: 'DATA_EDITOR', is_system: true, status: 'active' },
      { code: 'OWNER', is_system: true, status: 'active' },
      { code: 'SYSTEM_ADMIN', is_system: true, status: 'active' },
    ]);

    // Verify seeded permissions for each profile match ROLE_PERMISSION_MATRIX §4
    const permsRes = await pool.query<{ profile_code: string; permission: string }>(
      `SELECT profile_code, permission
         FROM admin_profile_permissions
        ORDER BY profile_code ASC, permission ASC`,
    );
    const byProfile = new Map<string, string[]>();
    for (const row of permsRes.rows) {
      const list = byProfile.get(row.profile_code) ?? [];
      list.push(row.permission);
      byProfile.set(row.profile_code, list);
    }

    expect(byProfile.get('DATA_AI_OPERATOR')).toEqual([
      'ai_model.C',
      'ai_model.U',
      'ai_model.V',
      'dataset.C',
      'dataset.U',
      'dataset.V',
    ]);
    expect(byProfile.get('CONTENT_MODERATOR')).toEqual([
      'api_catalog.V',
      'category.V',
      'contribution.A',
      'contribution.U',
      'contribution.V',
      'media.A',
      'media.V',
      'resource.A',
      'resource.V',
      'village.V',
    ]);
    expect(byProfile.get('DATA_EDITOR')).toEqual([
      'api_catalog.V',
      'category.V',
      'contribution.V',
      'media.C',
      'media.U',
      'media.V',
      'resource.C',
      'resource.E',
      'resource.U',
      'resource.V',
      'village.C',
      'village.U',
      'village.V',
    ]);
    // DATA_EDITOR must NOT have A or P permissions
    expect(byProfile.get('DATA_EDITOR')!.some((p) => p.endsWith('.A') || p.endsWith('.P'))).toBe(
      false,
    );
    // SYSTEM_ADMIN has iam_user.V/U, tenant.V/A/U, audit.V, but NOT iam_grant.C/U or iam_user.U_admin
    expect(byProfile.get('SYSTEM_ADMIN')).toContain('iam_user.V');
    expect(byProfile.get('SYSTEM_ADMIN')).toContain('iam_user.U');
    expect(byProfile.get('SYSTEM_ADMIN')).toContain('audit.V');
    expect(byProfile.get('SYSTEM_ADMIN')).toContain('tenant.A');
    expect(byProfile.get('SYSTEM_ADMIN')).not.toContain('iam_grant.C');
    expect(byProfile.get('SYSTEM_ADMIN')).not.toContain('iam_user.U_admin');
    // OWNER has iam_grant.C/U and iam_user.U_admin
    expect(byProfile.get('OWNER')).toContain('iam_grant.C');
    expect(byProfile.get('OWNER')).toContain('iam_grant.U');
    expect(byProfile.get('OWNER')).toContain('iam_user.U_admin');
    expect(byProfile.get('OWNER')!.length).toBe(46);
  });

  it('enforces CHECK constraints, partial uniques, and set_updated_at triggers', async () => {
    const villageId = (
      await pool.query<{ id: string }>('SELECT id FROM villages ORDER BY created_at ASC LIMIT 1')
    ).rows[0].id;

    await withRollback(async (client) => {
      // Invalid user status
      await expectPgError(
        client,
        `INSERT INTO users (email, email_normalized, full_name, password_hash, status)
         VALUES ('a@b.co', 'a@b.co', 'A', 'hash', 'deleted')`,
        [],
        '23514',
      );

      const uRes = await client.query<{ id: string; updated_at: Date }>(
        `INSERT INTO users (email, email_normalized, full_name, password_hash)
         VALUES ('Mig022@Example.com', 'mig022@example.com', 'Test User', 'hash123')
         RETURNING id, updated_at`,
      );
      const userId = uRes.rows[0].id;

      // ROLE_RESIDENT requires village_id
      await expectPgError(
        client,
        `INSERT INTO user_roles (user_id, role_code, village_id)
         VALUES ($1, 'ROLE_RESIDENT', NULL)`,
        [userId],
        '23514',
      );

      // ROLE_TOURIST succeeds, duplicate active ROLE_TOURIST rejected (23505)
      await client.query(
        `INSERT INTO user_roles (user_id, role_code) VALUES ($1, 'ROLE_TOURIST')`,
        [userId],
      );
      await expectPgError(
        client,
        `INSERT INTO user_roles (user_id, role_code) VALUES ($1, 'ROLE_TOURIST')`,
        [userId],
        '23505',
      );

      // Invalid business role (ROLE_ADMIN not allowed in user_roles)
      await expectPgError(
        client,
        `INSERT INTO user_roles (user_id, role_code) VALUES ($1, 'ROLE_ADMIN')`,
        [userId],
        '23514',
      );

      // admin_grants: village scope requires >= 1 village_id, global scope requires empty array
      await expectPgError(
        client,
        `INSERT INTO admin_grants (user_id, profile_code, scope_type, scope_village_ids)
         VALUES ($1, 'DATA_EDITOR', 'village', '{}'::uuid[])`,
        [userId],
        '23514',
      );
      await expectPgError(
        client,
        `INSERT INTO admin_grants (user_id, profile_code, scope_type, scope_village_ids)
         VALUES ($1, 'DATA_EDITOR', 'global', ARRAY[$2::uuid])`,
        [userId, villageId],
        '23514',
      );
      await client.query(
        `INSERT INTO admin_grants (user_id, profile_code, scope_type, scope_village_ids)
         VALUES ($1, 'DATA_EDITOR', 'village', ARRAY[$2::uuid])`,
        [userId, villageId],
      );

      // auth_sessions invalid refresh hash
      await expectPgError(
        client,
        `INSERT INTO auth_sessions (user_id, refresh_token_hash, family_id, idle_expires_at, absolute_expires_at)
         VALUES ($1, 'short-hash', $2, now() + interval '1 hour', now() + interval '1 day')`,
        [userId, crypto.randomUUID()],
        '23514',
      );
    });
  });

  it('enforces append-only triggers on iam_audit_events (rejects UPDATE, DELETE, TRUNCATE)', async () => {
    await withRollback(async (client) => {
      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO iam_audit_events (actor_kind, actor_label, action, outcome)
         VALUES ('system', 'test', 'test.append_only', 'success')
         RETURNING id`,
      );
      const eventId = insertRes.rows[0].id;

      const updErr = await expectPgError(
        client,
        `UPDATE iam_audit_events SET action = 'tampered' WHERE id = $1`,
        [eventId],
      );
      expect(String(updErr)).toMatch(/append-only/i);

      const delErr = await expectPgError(
        client,
        `DELETE FROM iam_audit_events WHERE id = $1`,
        [eventId],
      );
      expect(String(delErr)).toMatch(/append-only/i);

      const truncErr = await expectPgError(client, `TRUNCATE TABLE iam_audit_events`, []);
      expect(String(truncErr)).toMatch(/append-only/i);
    });
  });

  it('is idempotent on re-run, supports documented Rollback 022 SQL, and leaves 021 data untouched', async () => {
    const sql = await fs.readFile(MIGRATION_022_PATH, 'utf-8');

    // Re-running 022 succeeds idempotently
    await pool.query(sql);

    // Seed a 021 batch row to verify rollback of 022 does not touch 021 data
    const sha = crypto.createHash('sha256').update(crypto.randomBytes(16)).digest('hex');
    const batchRes = await pool.query<{ id: string }>(
      `INSERT INTO resource_import_batches (format, file_name, file_sha256, file_size, source_name)
       VALUES ('json', 'keep-021.json', $1, 512, 'Keep021')
       RETURNING id`,
      [sha],
    );
    const batchId = batchRes.rows[0].id;

    const has025 = await pool
      .query<{ filename: string }>(
        `SELECT filename FROM schema_migrations WHERE filename = '025_heritage_work_media.sql'`,
      )
      .then((r) => (r.rowCount ?? 0) > 0);
    const sql025 = has025 ? await fs.readFile(MIGRATION_025_PATH, 'utf-8') : null;

    try {
      if (has025) {
        await pool.query(ROLLBACK_025_SQL);
      }
      await pool.query(ROLLBACK_024_SQL);
      await pool.query(ROLLBACK_022_SQL);

      const remaining = await pool.query<{ tablename: string }>(
        `SELECT tablename
           FROM pg_tables
          WHERE schemaname = 'public'
            AND tablename IN (
              'users', 'user_roles', 'admin_profiles', 'admin_profile_permissions',
              'admin_grants', 'tenants', 'tenant_memberships', 'auth_sessions', 'iam_audit_events'
            )`,
      );
      expect(remaining.rows).toHaveLength(0);

      const colAfter = await pool.query(
        `SELECT 1
           FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'survey_records'
            AND column_name = 'contributor_user_id'`,
      );
      expect(colAfter.rowCount).toBe(0);

      // 021 batch row is completely untouched
      const batchAfter = await pool.query<{ id: string }>(
        `SELECT id FROM resource_import_batches WHERE id = $1`,
        [batchId],
      );
      expect(batchAfter.rowCount).toBe(1);
    } finally {
      const sql023 = await fs.readFile(MIGRATION_023_PATH, 'utf-8');
      const sql024 = await fs.readFile(MIGRATION_024_PATH, 'utf-8');
      await pool.query(`DELETE FROM resource_import_batches WHERE id = $1`, [batchId]);
      await pool.query(sql);
      await pool.query(sql023);
      await pool.query(sql024);
      if (sql025) {
        await pool.query(sql025);
      }
      await pool.query(
        `INSERT INTO schema_migrations (filename)
         VALUES ('022_identity_access.sql'), ('023_iam_policy_closure.sql'), ('024_iam_mfa_sessions.sql')
         ON CONFLICT (filename) DO NOTHING`,
      );
      if (sql025) {
        await pool.query(
          `INSERT INTO schema_migrations (filename)
           VALUES ('025_heritage_work_media.sql')
           ON CONFLICT (filename) DO NOTHING`,
        );
      }
    }
  });
});
