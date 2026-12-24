/**
 * TEST-ONLY cleanup helper for WP 3.4.6 integration tests.
 * NEVER import this module from production/runtime server code.
 *
 * Integration test files run sequentially against a shared embedded-postgres database
 * (`vitest.config.ts`: `fileParallelism: false`). WP 3.4.6 tests create `tourism_resources`,
 * `heritage_works`, `work_import_batches`, `media_assets`, append-only provenance/version/event
 * rows, and private files on disk. If left behind, downstream Module 4.2 tests such as
 * `resourcePerformance.int.test.ts` (which seeds exactly 5,000 `tourism_resources` and exports
 * them under the 5,000-row cap) exceed the limit and return 413.
 *
 * Usage in every WP 3.4.6 `*.int.test.ts`:
 *   let cleanupSnapshot: HeritageTestCleanupSnapshot;
 *   beforeAll(async () => {
 *     cleanupSnapshot = await captureHeritageTestSnapshot(pool);
 *     ...
 *   });
 *   afterAll(async () => {
 *     await ctx.cleanup(); // if using startIamTestServer
 *     const cleaned = await cleanupHeritageTestArtifacts(pool, cleanupSnapshot);
 *     expect(cleaned.remainingTourismResources).toBe(0);
 *     await pool.end();
 *   });
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from 'pg';
import { env } from '../env.js';
import { createTestAdminPool, usesSeparateTestAdmin } from '../test/testAdmin.js';

const MIGRATION_025_UUID_TABLES = [
  'work_revision_events',
  'work_revisions',
  'work_geo_features',
  'work_media_links',
  'work_narratives',
  'media_derivatives',
  'media_asset_versions',
  'media_assets',
  'work_sections',
  'source_references',
  'work_import_items',
  'work_import_batches',
  'heritage_works',
] as const;

type Migration025UuidTable = (typeof MIGRATION_025_UUID_TABLES)[number];

export interface HeritageTestCleanupSnapshot {
  tourismResourceIds: string[];
  userIds: string[];
  workSearchDocWorkIds: string[];
  tableIds: Record<Migration025UuidTable, string[]>;
}

export interface HeritageTestCleanupOptions {
  /** Additional private uploads directories to remove collected storage_key files from. */
  extraUploadsDirs?: readonly string[];
  /** Explicit extra IDs to ensure are deleted even if created outside normal tracking. */
  extraTourismResourceIds?: readonly string[];
  extraUserIds?: readonly string[];
}

export interface HeritageTestCleanupResult {
  deletedTourismResources: number;
  deleted025Rows: Record<string, number>;
  deletedUsers: number;
  deletedFiles: number;
  remainingTourismResources: number;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function safeResolveUnderRoot(rootDir: string, storageKey: string): string | null {
  if (
    !storageKey ||
    storageKey.includes('\u0000') ||
    storageKey.includes('\\') ||
    storageKey.startsWith('/') ||
    /^[A-Za-z]:/.test(storageKey)
  ) {
    return null;
  }
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, storageKey);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return resolvedTarget;
}

/**
 * Captures existing IDs across `tourism_resources`, `users`, and all 14 migration-025 tables
 * before a WP 3.4.6 integration test file creates any data.
 */
export async function captureHeritageTestSnapshot(
  pool: Pool,
): Promise<HeritageTestCleanupSnapshot> {
  const [trRes, userRes, searchRes] = await Promise.all([
    pool.query<{ id: string }>('SELECT id FROM tourism_resources'),
    pool.query<{ id: string }>('SELECT id FROM users'),
    pool.query<{ work_id: string }>('SELECT work_id FROM work_search_documents'),
  ]);

  const tableIds = {} as Record<Migration025UuidTable, string[]>;
  for (const table of MIGRATION_025_UUID_TABLES) {
    const res = await pool.query<{ id: string }>(`SELECT id FROM ${quoteIdent(table)}`);
    tableIds[table] = res.rows.map((r) => r.id);
  }

  return {
    tourismResourceIds: trRes.rows.map((r) => r.id),
    userIds: userRes.rows.map((r) => r.id),
    workSearchDocWorkIds: searchRes.rows.map((r) => r.work_id),
    tableIds,
  };
}

/**
 * Deletes every migration-025 row, `tourism_resources` row, leftover test `users` row,
 * and private media/import file created since `snapshot`.
 *
 * Runs inside ONE transaction with `SET LOCAL session_replication_role = 'replica'` so
 * append-only triggers (`source_references`, `media_asset_versions`, `work_revision_events`),
 * immutability triggers (`work_revisions`, `work_narratives`), and circular FKs are cleanly
 * bypassed for test teardown only.
 */
export async function cleanupHeritageTestArtifacts(
  pool: Pool,
  snapshot: HeritageTestCleanupSnapshot,
  options?: HeritageTestCleanupOptions,
): Promise<HeritageTestCleanupResult> {
  const deleted025Rows: Record<string, number> = {};
  const storageKeys = new Set<string>();
  let deletedTourismResources = 0;
  let deletedUsers = 0;

  // Trigger bypass needs a superuser: use the operator pool when the app runs as a least-privilege role.
  const adminPool = usesSeparateTestAdmin() ? createTestAdminPool() : null;
  const client = await (adminPool ?? pool).connect();
  let createdResourceIds: string[] = [];

  try {
    await client.query('BEGIN');

    // Collect storage_keys of newly created media/import files BEFORE deleting rows
    // (run sequentially on the transaction client to avoid pg's concurrent-query deprecation warning)
    const assetKeys = await client.query<{ storage_key: string }>(
      `SELECT storage_key FROM media_assets
        WHERE storage_key IS NOT NULL
          AND NOT (id = ANY($1::uuid[]))`,
      [snapshot.tableIds.media_assets],
    );
    const versionKeys = await client.query<{ storage_key: string }>(
      `SELECT storage_key FROM media_asset_versions
        WHERE storage_key IS NOT NULL
          AND NOT (id = ANY($1::uuid[]))`,
      [snapshot.tableIds.media_asset_versions],
    );
    const derivKeys = await client.query<{ storage_key: string }>(
      `SELECT storage_key FROM media_derivatives
        WHERE storage_key IS NOT NULL
          AND NOT (id = ANY($1::uuid[]))`,
      [snapshot.tableIds.media_derivatives],
    );
    const batchKeys = await client.query<{ storage_key: string }>(
      `SELECT storage_key FROM work_import_batches
        WHERE storage_key IS NOT NULL
          AND NOT (id = ANY($1::uuid[]))`,
      [snapshot.tableIds.work_import_batches],
    );

    for (const r of [...assetKeys.rows, ...versionKeys.rows, ...derivKeys.rows, ...batchKeys.rows]) {
      if (r.storage_key) storageKeys.add(r.storage_key);
    }

    // Collect tourism_resources created during this test file
    const newResourcesRes = await client.query<{ id: string }>(
      `SELECT id FROM tourism_resources WHERE NOT (id = ANY($1::uuid[]))`,
      [snapshot.tourismResourceIds],
    );
    const resourceIdSet = new Set<string>(newResourcesRes.rows.map((r) => r.id));
    for (const extraId of options?.extraTourismResourceIds ?? []) {
      resourceIdSet.add(extraId);
    }
    createdResourceIds = Array.from(resourceIdSet);

    // Collect any leftover users created during this test file
    const newUsersRes = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE NOT (id = ANY($1::uuid[]))`,
      [snapshot.userIds],
    );
    const userIdSet = new Set<string>(newUsersRes.rows.map((r) => r.id));
    for (const extraId of options?.extraUserIds ?? []) {
      userIdSet.add(extraId);
    }
    const createdUserIds = Array.from(userIdSet);

    // Bypass append-only / immutability / FK triggers within this cleanup transaction ONLY
    await client.query(`SET LOCAL session_replication_role = 'replica'`);

    const searchDel = await client.query(
      `DELETE FROM work_search_documents WHERE NOT (work_id = ANY($1::uuid[]))`,
      [snapshot.workSearchDocWorkIds],
    );
    deleted025Rows.work_search_documents = searchDel.rowCount ?? 0;

    for (const table of MIGRATION_025_UUID_TABLES) {
      const del = await client.query(
        `DELETE FROM ${quoteIdent(table)} WHERE NOT (id = ANY($1::uuid[]))`,
        [snapshot.tableIds[table]],
      );
      deleted025Rows[table] = del.rowCount ?? 0;
    }

    if (createdResourceIds.length > 0) {
      const trDel = await client.query(
        `DELETE FROM tourism_resources WHERE id = ANY($1::uuid[])`,
        [createdResourceIds],
      );
      deletedTourismResources = trDel.rowCount ?? 0;
    }

    await client.query(`SET LOCAL session_replication_role = 'origin'`);

    // Delete any leftover test users with triggers/FK cascades enabled so IAM child rows cascade cleanly
    if (createdUserIds.length > 0) {
      const uDel = await client.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
        createdUserIds,
      ]);
      deletedUsers = uDel.rowCount ?? 0;
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await adminPool?.end();
  }

  // Delete collected private files from disk
  const roots = [env.resourceUploadsDir, ...(options?.extraUploadsDirs ?? [])];
  let deletedFiles = 0;
  for (const key of storageKeys) {
    for (const root of roots) {
      const target = safeResolveUnderRoot(root, key);
      if (!target) continue;
      try {
        await fs.unlink(target);
        deletedFiles += 1;
      } catch {
        // File may already be missing or live in another root
      }
    }
  }

  // Verify count(*) of tourism_resources created by this test file is 0
  const verifyRes = await pool.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt
       FROM tourism_resources
      WHERE NOT (id = ANY($1::uuid[]))`,
    [snapshot.tourismResourceIds],
  );
  const remainingTourismResources = verifyRes.rows[0]?.cnt ?? 0;

  return {
    deletedTourismResources,
    deleted025Rows,
    deletedUsers,
    deletedFiles,
    remainingTourismResources,
  };
}
