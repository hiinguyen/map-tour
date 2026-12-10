import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from './db.js';
import {
  createHeritageWork,
  createWorkRevision,
  createWorkSection,
  deleteWorkSearchDocument,
  getHeritageWorkByCode,
  getHeritageWorkById,
  getHeritageWorkByResourceId,
  getOpenRevisionForWork,
  getPublishedRevisionForWork,
  getWorkSectionsTree,
  insertMediaAsset,
  insertMediaDerivative,
  insertSourceReference,
  insertWorkGeoFeature,
  insertWorkMediaLink,
  listWorkMediaLinks,
  listWorkRevisionEvents,
  recordMediaAssetVersion,
  setHeritageWorkPublishedRevision,
  transitionWorkRevisionState,
  upsertWorkNarrative,
  upsertWorkSearchDocument,
} from './heritageWorks/db/index.js';
import {
  captureHeritageTestSnapshot,
  cleanupHeritageTestArtifacts,
  type HeritageTestCleanupSnapshot,
} from './heritageWorks/testCleanup.js';
import { MIGRATIONS_DIR } from './test/pgHarness.js';

const MIGRATION_025_PATH = path.join(MIGRATIONS_DIR, '025_heritage_work_media.sql');

const EXPECTED_025_TABLES = [
  'heritage_works',
  'media_asset_versions',
  'media_assets',
  'media_derivatives',
  'source_references',
  'work_geo_features',
  'work_import_batches',
  'work_import_items',
  'work_media_links',
  'work_narratives',
  'work_revision_events',
  'work_revisions',
  'work_search_documents',
  'work_sections',
];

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
DROP FUNCTION IF EXISTS prevent_work_revision_content_mutation();
DROP FUNCTION IF EXISTS check_work_geo_feature_section();
DROP FUNCTION IF EXISTS check_media_asset_type_against_links();
DROP FUNCTION IF EXISTS validate_work_media_link();
DROP FUNCTION IF EXISTS prevent_work_narrative_original_text_change();
DROP FUNCTION IF EXISTS check_work_section_hierarchy();
DROP FUNCTION IF EXISTS check_heritage_work_resource_group();
DROP FUNCTION IF EXISTS is_valid_wgs84_geojson(jsonb);
DROP FUNCTION IF EXISTS prevent_heritage_append_only_mutation();
DELETE FROM schema_migrations WHERE filename = '025_heritage_work_media.sql';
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
  await client.query('SAVEPOINT sp_025_err');
  let caught: unknown;
  try {
    await client.query(sql, params);
  } catch (error) {
    caught = error;
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT sp_025_err');
    await client.query('RELEASE SAVEPOINT sp_025_err');
  }
  expect(caught, `Expected PostgreSQL error${expectedCode ? ` ${expectedCode}` : ''}, but query succeeded`).toBeDefined();
  if (expectedCode) {
    expect((caught as { code?: string }).code).toBe(expectedCode);
  }
  return caught;
}

function stripSqlCommentsAndStrings(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''");
}

function sampleSha256(seed?: string): string {
  return crypto
    .createHash('sha256')
    .update(seed ?? crypto.randomBytes(16))
    .digest('hex');
}

async function getFirstVillageId(client: PoolClient): Promise<string> {
  const res = await client.query<{ id: string }>(
    'SELECT id FROM villages ORDER BY created_at ASC LIMIT 1',
  );
  return res.rows[0].id;
}

async function createTestUser(client: PoolClient, suffix: string): Promise<string> {
  const email = `mig025-${suffix}@example.com`;
  const res = await client.query<{ id: string }>(
    `INSERT INTO users (email, email_normalized, full_name, password_hash)
     VALUES ($1, $2, 'Mig 025 Tester', 'hash-placeholder')
     RETURNING id`,
    [email, email.toLowerCase()],
  );
  return res.rows[0].id;
}

async function createTestResource(
  client: PoolClient,
  villageId: string,
  resourceGroup: string,
  name: string,
): Promise<string> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO tourism_resources (village_id, resource_group, name)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [villageId, resourceGroup, name],
  );
  return res.rows[0].id;
}

describe('Migration 025: heritage works & multimedia (WP 3.4.6, expand-only)', () => {
  let cleanupSnapshot: HeritageTestCleanupSnapshot;

  beforeAll(async () => {
    cleanupSnapshot = await captureHeritageTestSnapshot(pool);
  });

  afterAll(async () => {
    const cleaned = await cleanupHeritageTestArtifacts(pool, cleanupSnapshot);
    expect(cleaned.remainingTourismResources).toBe(0);
    await pool.end();
  });

  it('creates all 14 spec tables, GIN index, and partial unique indexes', async () => {
    const ledger = await pool.query<{ filename: string }>(
      `SELECT filename FROM schema_migrations WHERE filename = '025_heritage_work_media.sql'`,
    );
    expect(ledger.rowCount).toBe(1);

    const tablesRes = await pool.query<{ tablename: string }>(
      `SELECT tablename
         FROM pg_tables
        WHERE schemaname = 'public'
          AND tablename = ANY($1::text[])
        ORDER BY tablename ASC`,
      [EXPECTED_025_TABLES],
    );
    expect(tablesRes.rows.map((r) => r.tablename)).toEqual(EXPECTED_025_TABLES);

    const idxRes = await pool.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname IN (
            'uq_work_revisions_one_open_per_work',
            'uq_work_revisions_one_published_per_work',
            'idx_work_search_documents_tsv'
          )
        ORDER BY indexname ASC`,
    );
    expect(idxRes.rows.map((r) => r.indexname)).toEqual([
      'idx_work_search_documents_tsv',
      'uq_work_revisions_one_open_per_work',
      'uq_work_revisions_one_published_per_work',
    ]);
    expect(idxRes.rows[0].indexdef).toMatch(/USING gin/i);
  });

  it('enforces heritage_works.resource_group = kien_truc trigger and work_code regex', async () => {
    await withRollback(async (client) => {
      const villageId = await getFirstVillageId(client);
      const ktResourceId = await createTestResource(client, villageId, 'kien_truc', 'Đình Làng Chuông');
      const cqResourceId = await createTestResource(client, villageId, 'canh_quan', 'Hồ sen');

      // Pass: kien_truc + valid work_code
      const ok = await client.query<{ id: string }>(
        `INSERT INTO heritage_works (resource_id, work_code)
         VALUES ($1, 'LC-KT-001') RETURNING id`,
        [ktResourceId],
      );
      expect(ok.rows[0].id).toBeTruthy();

      // Fail: non-kien_truc resource rejected by trigger (23514)
      await expectPgError(
        client,
        `INSERT INTO heritage_works (resource_id, work_code)
         VALUES ($1, 'LC-KT-002')`,
        [cqResourceId],
        '23514',
      );

      // Fail: invalid work_code regex (23514)
      const kt2 = await createTestResource(client, villageId, 'kien_truc', 'Đền Thượng');
      for (const badCode of ['lc-kt-002', 'LC-MT-002', 'LC-KT-12', 'TOOLONG-KT-002']) {
        await expectPgError(
          client,
          `INSERT INTO heritage_works (resource_id, work_code) VALUES ($1, $2)`,
          [kt2, badCode],
          '23514',
        );
      }

      // Fail: duplicate resource_id (23505)
      await expectPgError(
        client,
        `INSERT INTO heritage_works (resource_id, work_code) VALUES ($1, 'LC-KT-003')`,
        [ktResourceId],
        '23505',
      );
    });
  });

  it('enforces work_sections code/type checks, same-work parent, and cycle prevention', async () => {
    await withRollback(async (client) => {
      const villageId = await getFirstVillageId(client);
      const res1 = await createTestResource(client, villageId, 'kien_truc', 'Công trình 1');
      const res2 = await createTestResource(client, villageId, 'kien_truc', 'Công trình 2');
      const w1 = (await createHeritageWork(client, { resourceId: res1, workCode: 'LC-KT-101' })).id;
      const w2 = (await createHeritageWork(client, { resourceId: res2, workCode: 'LC-KT-102' })).id;

      // Pass: valid root -> child -> grandchild in w1
      const secA = await createWorkSection(client, {
        workId: w1,
        sectionCode: 'CT',
        sectionType: 'building',
        title: 'Công trình chính',
        sortOrder: 1,
      });
      const secB = await createWorkSection(client, {
        workId: w1,
        parentId: secA.id,
        sectionCode: 'CT_MAI',
        sectionType: 'roof',
        title: 'Mái',
        sortOrder: 1,
      });
      const secC = await createWorkSection(client, {
        workId: w1,
        parentId: secB.id,
        sectionCode: 'CT_MAI_NG',
        sectionType: 'detail',
        title: 'Ngói mũi hài',
        sortOrder: 1,
      });
      expect(secC.parent_id).toBe(secB.id);

      // Fail: invalid section_code (lowercase / spaces)
      await expectPgError(
        client,
        `INSERT INTO work_sections (work_id, section_code, section_type, title, sort_order)
         VALUES ($1, 'bad code', 'other', 'Bad', 0)`,
        [w1],
        '23514',
      );

      // Fail: invalid section_type
      await expectPgError(
        client,
        `INSERT INTO work_sections (work_id, section_code, section_type, title, sort_order)
         VALUES ($1, 'BAD_TYPE', 'garden', 'Bad', 0)`,
        [w1],
        '23514',
      );

      // Fail: parent belongs to another work (23514)
      await expectPgError(
        client,
        `INSERT INTO work_sections (work_id, parent_id, section_code, section_type, title, sort_order)
         VALUES ($1, $2, 'X_CROSS', 'detail', 'Cross work', 1)`,
        [w2, secA.id],
        '23514',
      );

      // Fail: self-parent cycle (23514)
      await expectPgError(
        client,
        `UPDATE work_sections SET parent_id = id WHERE id = $1`,
        [secA.id],
        '23514',
      );

      // Fail: 3-node cycle A -> B -> C -> A (23514)
      await expectPgError(
        client,
        `UPDATE work_sections SET parent_id = $1 WHERE id = $2`,
        [secC.id, secA.id],
        '23514',
      );
    });
  });

  it('enforces work_narratives language regex and immutable original_text once non-null', async () => {
    await withRollback(async (client) => {
      const villageId = await getFirstVillageId(client);
      const resId = await createTestResource(client, villageId, 'kien_truc', 'Đình narrative');
      const work = await createHeritageWork(client, { resourceId: resId, workCode: 'LC-KT-103' });
      const sec = await createWorkSection(client, {
        workId: work.id,
        sectionCode: 'GT',
        sectionType: 'general_intro',
        title: 'Giới thiệu chung',
        sortOrder: 0,
      });

      // Pass: insert with NULL original_text, then set original_text, then edit verified_text
      const nRes = await client.query<{ id: string }>(
        `INSERT INTO work_narratives (section_id, language, original_text)
         VALUES ($1, 'vi', NULL) RETURNING id`,
        [sec.id],
      );
      const narrativeId = nRes.rows[0].id;

      await client.query(
        `UPDATE work_narratives SET original_text = 'Văn bản gốc ban đầu' WHERE id = $1`,
        [narrativeId],
      );
      await client.query(
        `UPDATE work_narratives SET verified_text = 'Văn bản đã kiểm chứng', citation = 'Bia đá 1890' WHERE id = $1`,
        [narrativeId],
      );

      // Pass: regional language code 'en-US'
      await client.query(
        `INSERT INTO work_narratives (section_id, language, original_text)
         VALUES ($1, 'en-US', 'Original English')`,
        [sec.id],
      );

      // Fail: mutating non-null original_text to another value (23514)
      await expectPgError(
        client,
        `UPDATE work_narratives SET original_text = 'Đã bị sửa' WHERE id = $1`,
        [narrativeId],
        '23514',
      );

      // Fail: clearing non-null original_text to NULL (23514)
      await expectPgError(
        client,
        `UPDATE work_narratives SET original_text = NULL WHERE id = $1`,
        [narrativeId],
        '23514',
      );

      // Fail: invalid language format (23514)
      await expectPgError(
        client,
        `INSERT INTO work_narratives (section_id, language) VALUES ($1, 'vietnamese')`,
        [sec.id],
        '23514',
      );
    });
  });

  it('enforces media_assets checks, availability/storage_key constraints, and media_asset_versions append-only', async () => {
    await withRollback(async (client) => {
      const villageId = await getFirstVillageId(client);
      const sha1 = sampleSha256('master-v1');
      const shaThumb = sampleSha256('thumb-v1');

      // Pass: missing asset with NULL storage_key/sha256/mime
      const missingAsset = await insertMediaAsset(client, {
        assetCode: 'LC-KT-001-CT-IMG-0001',
        villageId,
        mediaType: 'IMAGE',
        availability: 'missing',
        externalRef: 'anh_dinh.jpg',
        externalKind: 'filename',
      });
      expect(missingAsset.rights_status).toBe('pending');

      // Pass: available asset with storage_key, sha256, mime all non-null
      const availAsset = await insertMediaAsset(client, {
        assetCode: 'LC-KT-001-CT-IMG-0002',
        villageId,
        mediaType: 'IMAGE',
        availability: 'available',
        currentVersion: 1,
        storageKey: 'works/LC-KT-001/master/v1.jpg',
        sha256: sha1,
        mime: 'image/jpeg',
        byteSize: 2048,
        width: 1600,
        height: 1200,
        externalKey: 'gdrive:file123',
      });
      expect(availAsset.availability).toBe('available');

      // Pass: stored master marked broken (keeps storage_key/sha256/mime for fixity audit)
      const brokenAsset = await insertMediaAsset(client, {
        assetCode: 'LC-KT-001-CT-IMG-0007',
        villageId,
        mediaType: 'IMAGE',
        availability: 'broken',
        currentVersion: 1,
        storageKey: 'works/LC-KT-001/master/corrupt.jpg',
        sha256: sha1,
        mime: 'image/jpeg',
        byteSize: 2048,
      });
      expect(brokenAsset.availability).toBe('broken');
      expect(brokenAsset.storage_key).toBe('works/LC-KT-001/master/corrupt.jpg');

      // Pass: transitioning an existing available master to broken keeps storage_key intact
      await client.query(
        `UPDATE media_assets SET availability = 'broken' WHERE id = $1`,
        [availAsset.id],
      );
      await client.query(
        `UPDATE media_assets SET availability = 'available' WHERE id = $1`,
        [availAsset.id],
      );

      // Fail: availability = 'available' without sha256 (23514)
      await expectPgError(
        client,
        `INSERT INTO media_assets (asset_code, village_id, media_type, availability, storage_key, sha256, mime)
         VALUES ('LC-KT-001-CT-IMG-0003', $1, 'IMAGE', 'available', 'works/x.jpg', NULL, 'image/jpeg')`,
        [villageId],
        '23514',
      );

      // Fail: availability = 'available' without mime (23514)
      await expectPgError(
        client,
        `INSERT INTO media_assets (asset_code, village_id, media_type, availability, storage_key, sha256, mime)
         VALUES ('LC-KT-001-CT-IMG-0008', $1, 'IMAGE', 'available', 'works/x.jpg', $2, NULL)`,
        [villageId, sha1],
        '23514',
      );

      // Fail: stored master (storage_key NOT NULL) marked 'missing' (23514)
      await expectPgError(
        client,
        `INSERT INTO media_assets (asset_code, village_id, media_type, availability, storage_key, sha256, mime)
         VALUES ('LC-KT-001-CT-IMG-0004', $1, 'IMAGE', 'missing', 'works/x.jpg', $2, 'image/jpeg')`,
        [villageId, sha1],
        '23514',
      );

      // Fail: stored master (storage_key NOT NULL) marked 'external_unverified' (23514)
      await expectPgError(
        client,
        `INSERT INTO media_assets (asset_code, village_id, media_type, availability, storage_key, sha256, mime)
         VALUES ('LC-KT-001-CT-IMG-0009', $1, 'IMAGE', 'external_unverified', 'works/x.jpg', $2, 'image/jpeg')`,
        [villageId, sha1],
        '23514',
      );

      // Fail: invalid asset_code regex (23514)
      await expectPgError(
        client,
        `INSERT INTO media_assets (asset_code, village_id, media_type)
         VALUES ('BAD-CODE-1', $1, 'IMAGE')`,
        [villageId],
        '23514',
      );

      // Fail: invalid sha256 (uppercase / wrong length) (23514)
      await expectPgError(
        client,
        `INSERT INTO media_assets (asset_code, village_id, media_type, availability, storage_key, sha256, mime)
         VALUES ('LC-KT-001-CT-IMG-0005', $1, 'IMAGE', 'available', 'works/x.jpg', 'NOT_A_VALID_SHA', 'image/jpeg')`,
        [villageId],
        '23514',
      );

      // Fail: duplicate external_key (23505)
      await expectPgError(
        client,
        `INSERT INTO media_assets (asset_code, village_id, media_type, external_key)
         VALUES ('LC-KT-001-CT-IMG-0006', $1, 'IMAGE', 'gdrive:file123')`,
        [villageId],
        '23505',
      );

      // Pass: insert media_asset_versions + media_derivatives
      const ver = await client.query<{ id: string }>(
        `INSERT INTO media_asset_versions (asset_id, version, storage_key, sha256, mime, byte_size, width, height)
         VALUES ($1, 1, 'works/LC-KT-001/master/v1.jpg', $2, 'image/jpeg', 2048, 1600, 1200)
         RETURNING id`,
        [availAsset.id, sha1],
      );
      const verId = ver.rows[0].id;

      await insertMediaDerivative(client, {
        assetId: availAsset.id,
        assetVersion: 1,
        variant: 'thumb',
        mime: 'image/webp',
        width: 320,
        height: 240,
        byteSize: 8192,
        sha256: shaThumb,
        storageKey: 'works/LC-KT-001/deriv/v1-thumb.webp',
      });

      // Fail: invalid derivative variant (23514)
      await expectPgError(
        client,
        `INSERT INTO media_derivatives (asset_id, asset_version, variant, mime, width, height, byte_size, sha256, storage_key)
         VALUES ($1, 1, 'original', 'image/webp', 320, 240, 8192, $2, 'works/bad.webp')`,
        [availAsset.id, shaThumb],
        '23514',
      );

      // Fail: media_asset_versions append-only blocks UPDATE and DELETE
      const updErr = await expectPgError(
        client,
        `UPDATE media_asset_versions SET reason = 'tampered' WHERE id = $1`,
        [verId],
      );
      expect(String(updErr)).toMatch(/append-only/i);

      const delErr = await expectPgError(
        client,
        `DELETE FROM media_asset_versions WHERE id = $1`,
        [verId],
      );
      expect(String(delErr)).toMatch(/append-only/i);
    });
  });

  it('enforces work_media_links role/type trigger, caption length, and same-work section rule', async () => {
    await withRollback(async (client) => {
      const villageId = await getFirstVillageId(client);
      const res1 = await createTestResource(client, villageId, 'kien_truc', 'Đình link 1');
      const res2 = await createTestResource(client, villageId, 'kien_truc', 'Đình link 2');
      const w1 = await createHeritageWork(client, { resourceId: res1, workCode: 'LC-KT-104' });
      const w2 = await createHeritageWork(client, { resourceId: res2, workCode: 'LC-KT-105' });
      const s1 = await createWorkSection(client, {
        workId: w1.id,
        sectionCode: 'GT',
        sectionType: 'general_intro',
        title: 'Giới thiệu',
        sortOrder: 0,
      });
      const s2 = await createWorkSection(client, {
        workId: w2.id,
        sectionCode: 'GT',
        sectionType: 'general_intro',
        title: 'Giới thiệu 2',
        sortOrder: 0,
      });

      const imgAsset = await insertMediaAsset(client, {
        assetCode: 'LC-KT-104-GT-IMG-0001',
        villageId,
        mediaType: 'IMAGE',
      });
      const panAsset = await insertMediaAsset(client, {
        assetCode: 'LC-KT-104-GT-PAN-0001',
        villageId,
        mediaType: 'PANORAMA_360',
      });
      const drwAsset = await insertMediaAsset(client, {
        assetCode: 'LC-KT-104-GT-DRW-0001',
        villageId,
        mediaType: 'DRAWING',
      });

      // Pass: matching role & media_type
      await insertWorkMediaLink(client, {
        workId: w1.id,
        sectionId: s1.id,
        assetId: imgAsset.id,
        role: 'cover',
        caption: 'Ảnh bìa công trình',
        sortOrder: 1,
      });
      await insertWorkMediaLink(client, {
        workId: w1.id,
        sectionId: s1.id,
        assetId: panAsset.id,
        role: 'panorama',
        sortOrder: 2,
      });
      await insertWorkMediaLink(client, {
        workId: w1.id,
        sectionId: s1.id,
        assetId: drwAsset.id,
        role: 'plan',
        sortOrder: 3,
      });
      await insertWorkMediaLink(client, {
        workId: w1.id,
        sectionId: s1.id,
        assetId: drwAsset.id,
        role: 'section_drawing',
        sortOrder: 4,
      });

      // Fail: panorama role with IMAGE asset (23514)
      await expectPgError(
        client,
        `INSERT INTO work_media_links (work_id, section_id, asset_id, role)
         VALUES ($1, $2, $3, 'panorama')`,
        [w1.id, s1.id, imgAsset.id],
        '23514',
      );

      // Fail: plan / section_drawing role with IMAGE / PANORAMA_360 asset (23514)
      await expectPgError(
        client,
        `INSERT INTO work_media_links (work_id, section_id, asset_id, role)
         VALUES ($1, $2, $3, 'plan')`,
        [w1.id, s1.id, imgAsset.id],
        '23514',
      );
      await expectPgError(
        client,
        `INSERT INTO work_media_links (work_id, section_id, asset_id, role)
         VALUES ($1, $2, $3, 'section_drawing')`,
        [w1.id, s1.id, panAsset.id],
        '23514',
      );

      // Fail: mutating linked asset media_type away from DRAWING violates consistency trigger (23514)
      await expectPgError(
        client,
        `UPDATE media_assets SET media_type = 'IMAGE' WHERE id = $1`,
        [drwAsset.id],
        '23514',
      );

      // Fail: section_id does not belong to work_id (23514)
      await expectPgError(
        client,
        `INSERT INTO work_media_links (work_id, section_id, asset_id, role)
         VALUES ($1, $2, $3, 'gallery')`,
        [w1.id, s2.id, imgAsset.id],
        '23514',
      );

      // Fail: caption > 300 chars (23514)
      await expectPgError(
        client,
        `INSERT INTO work_media_links (work_id, section_id, asset_id, role, caption)
         VALUES ($1, $2, $3, 'gallery', $4)`,
        [w1.id, s1.id, imgAsset.id, 'a'.repeat(301)],
        '23514',
      );
    });
  });

  it('enforces work_geo_features GeoJSON Point/Polygon WGS84 check and same-work section rule', async () => {
    await withRollback(async (client) => {
      const villageId = await getFirstVillageId(client);
      const r1 = await createTestResource(client, villageId, 'kien_truc', 'Đình geo 1');
      const r2 = await createTestResource(client, villageId, 'kien_truc', 'Đình geo 2');
      const w1 = await createHeritageWork(client, { resourceId: r1, workCode: 'LC-KT-106' });
      const w2 = await createHeritageWork(client, { resourceId: r2, workCode: 'LC-KT-107' });
      const s2 = await createWorkSection(client, {
        workId: w2.id,
        sectionCode: 'GT',
        sectionType: 'general_intro',
        title: 'GT 2',
        sortOrder: 0,
      });

      // Pass: Point + Polygon within WGS84
      const pt = await insertWorkGeoFeature(client, {
        workId: w1.id,
        geometry: { type: 'Point', coordinates: [105.774, 20.856] },
        source: 'Khảo sát GPS 2026',
        precisionM: 5,
        verification: 'verified',
        displayPermission: 'public',
      });
      expect(pt.crs).toBe('EPSG:4326');

      const poly = await insertWorkGeoFeature(client, {
        workId: w1.id,
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [105.773, 20.855],
              [105.775, 20.855],
              [105.775, 20.857],
              [105.773, 20.855],
            ],
          ],
        },
        source: 'Bản đồ địa chính',
      });
      expect(poly.verification).toBe('unverified');
      expect(poly.display_permission).toBe('hidden');

      // Fail: invalid GeoJSON type (LineString)
      await expectPgError(
        client,
        `INSERT INTO work_geo_features (work_id, geometry, source)
         VALUES ($1, '{"type":"LineString","coordinates":[[105.7,20.8],[105.8,20.9]]}'::jsonb, 'Src')`,
        [w1.id],
        '23514',
      );

      // Fail: Point lon/lat out of WGS84 range
      await expectPgError(
        client,
        `INSERT INTO work_geo_features (work_id, geometry, source)
         VALUES ($1, '{"type":"Point","coordinates":[181, 20.8]}'::jsonb, 'Src')`,
        [w1.id],
        '23514',
      );
      await expectPgError(
        client,
        `INSERT INTO work_geo_features (work_id, geometry, source)
         VALUES ($1, '{"type":"Point","coordinates":[105.7, -91]}'::jsonb, 'Src')`,
        [w1.id],
        '23514',
      );
      // Fail: Point with non-numeric coordinate (returns 23514, not cast error)
      await expectPgError(
        client,
        `INSERT INTO work_geo_features (work_id, geometry, source)
         VALUES ($1, '{"type":"Point","coordinates":["105.7", 20.8]}'::jsonb, 'Src')`,
        [w1.id],
        '23514',
      );

      // Fail: Polygon with fewer than 4 vertices or out-of-range vertex
      await expectPgError(
        client,
        `INSERT INTO work_geo_features (work_id, geometry, source)
         VALUES ($1, '{"type":"Polygon","coordinates":[[[105.7,20.8],[105.8,20.8],[105.8,20.9]]]}'::jsonb, 'Src')`,
        [w1.id],
        '23514',
      );
      await expectPgError(
        client,
        `INSERT INTO work_geo_features (work_id, geometry, source)
         VALUES ($1, '{"type":"Polygon","coordinates":[[[105.7,20.8],[190,20.8],[105.8,20.9],[105.7,20.8]]]}'::jsonb, 'Src')`,
        [w1.id],
        '23514',
      );

      // Fail: section_id belonging to another work (23514)
      await expectPgError(
        client,
        `INSERT INTO work_geo_features (work_id, section_id, geometry, source)
         VALUES ($1, $2, '{"type":"Point","coordinates":[105.77, 20.85]}'::jsonb, 'Src')`,
        [w1.id, s2.id],
        '23514',
      );
    });
  });

  it('enforces source_references append-only & regex, and work_import_batches/items constraints', async () => {
    await withRollback(async (client) => {
      const villageId = await getFirstVillageId(client);
      const sha = sampleSha256('workbook-a');

      // Pass: work_import_batches + work_import_items + source_references
      const batchRes = await client.query<{ id: string }>(
        `INSERT INTO work_import_batches (
           profile, village_id, source_file_name, source_sheet, sha256, byte_size, storage_key
         )
         VALUES ('A', $1, 'lang_chuong.xlsx', 'Kiến trúc công trình', $2, 12345, 'works/imports/b1.xlsx')
         RETURNING id`,
        [villageId, sha],
      );
      const batchId = batchRes.rows[0].id;

      await client.query(
        `INSERT INTO work_import_items (batch_id, item_kind, source_cell, source_row, url_index, parsed, mapping, issues, sort_order)
         VALUES ($1, 'media_ref', 'E19', 19, 1, '{"url":"https://example.com"}'::jsonb, '{"role":"gallery"}'::jsonb, ARRAY['media_missing'], 1)`,
        [batchId],
      );

      const srcRef = await insertSourceReference(client, {
        batchId,
        sourceFileName: 'lang_chuong.xlsx',
        sourceSheet: 'Kiến trúc công trình',
        sourceCell: 'E19',
        sourceRow: 19,
        sourceColumn: 'E',
        urlIndex: 1,
        rawValue: 'https://drive.google.com/file/d/SYNTHETIC1/view',
        linkOrigin: 'cell_text',
      });
      expect(srcRef.id).toBeTruthy();

      // Fail: duplicate (sha256, source_sheet, profile, village_id) (23505)
      await expectPgError(
        client,
        `INSERT INTO work_import_batches (
           profile, village_id, source_file_name, source_sheet, sha256, byte_size, storage_key
         )
         VALUES ('A', $1, 'lang_chuong_copy.xlsx', 'Kiến trúc công trình', $2, 12345, 'works/imports/b2.xlsx')`,
        [villageId, sha],
        '23505',
      );

      // Fail: invalid profile (23514)
      await expectPgError(
        client,
        `INSERT INTO work_import_batches (
           profile, village_id, source_file_name, source_sheet, sha256, byte_size, storage_key
         )
         VALUES ('C', $1, 'x.xlsx', 'S', $2, 100, 'works/imports/x.xlsx')`,
        [villageId, sampleSha256('c')],
        '23514',
      );

      // Fail: invalid source_cell regex on source_references (23514)
      await expectPgError(
        client,
        `INSERT INTO source_references (
           source_file_name, source_sheet, source_cell, source_row, source_column
         )
         VALUES ('x.xlsx', 'S', 'e19', 19, 'E')`,
        [],
        '23514',
      );

      // Fail: source_references append-only blocks UPDATE and DELETE
      const updErr = await expectPgError(
        client,
        `UPDATE source_references SET raw_value = 'tampered' WHERE id = $1`,
        [srcRef.id],
      );
      expect(String(updErr)).toMatch(/append-only/i);

      const delErr = await expectPgError(
        client,
        `DELETE FROM source_references WHERE id = $1`,
        [srcRef.id],
      );
      expect(String(delErr)).toMatch(/append-only/i);
    });
  });

  it('enforces work_revisions partial uniques, immutable content/sha256, work_revision_events append-only, and search tsv', async () => {
    await withRollback(async (client) => {
      const villageId = await getFirstVillageId(client);
      const editorId = await createTestUser(client, 'editor');
      const reviewerId = await createTestUser(client, 'reviewer');
      const resId = await createTestResource(client, villageId, 'kien_truc', 'Đình revision');
      const work = await createHeritageWork(client, {
        resourceId: resId,
        workCode: 'LC-KT-108',
        createdBy: editorId,
      });

      // Create rev 1 (draft)
      const { revision: rev1, event: evt1 } = await createWorkRevision(client, {
        workId: work.id,
        createdBy: editorId,
      });
      expect(rev1.revision_no).toBe(1);
      expect(rev1.state).toBe('draft');
      expect(evt1.from_state).toBeNull();
      expect(evt1.to_state).toBe('draft');

      // Fail: second open revision (draft) for the same work (23505)
      await expectPgError(
        client,
        `INSERT INTO work_revisions (work_id, revision_no, state) VALUES ($1, 2, 'draft')`,
        [work.id],
        '23505',
      );

      // Transition rev 1 draft -> submitted with snapshot content + sha256
      const snapshot1 = { workCode: 'LC-KT-108', sections: [] };
      const snapSha1 = sampleSha256(JSON.stringify(snapshot1));
      const submitted = await transitionWorkRevisionState(client, {
        revisionId: rev1.id,
        expectedFromState: 'draft',
        toState: 'submitted',
        actorUserId: editorId,
        content: snapshot1,
        contentSha256: snapSha1,
        submittedBy: editorId,
        submittedAt: new Date(),
      });
      expect(submitted?.revision.state).toBe('submitted');
      expect(submitted?.event.from_state).toBe('draft');
      expect(submitted?.event.to_state).toBe('submitted');

      // Fail: second open revision (in_review) while rev1 is submitted (23505)
      await expectPgError(
        client,
        `INSERT INTO work_revisions (work_id, revision_no, state) VALUES ($1, 2, 'in_review')`,
        [work.id],
        '23505',
      );

      // Fail: mutating content or content_sha256 once set (23514)
      await expectPgError(
        client,
        `UPDATE work_revisions SET content = '{"tampered":true}'::jsonb WHERE id = $1`,
        [rev1.id],
        '23514',
      );
      await expectPgError(
        client,
        `UPDATE work_revisions SET content_sha256 = $2 WHERE id = $1`,
        [rev1.id, sampleSha256('tampered')],
        '23514',
      );

      // Pass: transition submitted -> in_review -> approved -> published (content unchanged)
      await transitionWorkRevisionState(client, {
        revisionId: rev1.id,
        expectedFromState: 'submitted',
        toState: 'in_review',
        actorUserId: reviewerId,
        reviewStartedBy: reviewerId,
        reviewStartedAt: new Date(),
      });
      await transitionWorkRevisionState(client, {
        revisionId: rev1.id,
        expectedFromState: 'in_review',
        toState: 'approved',
        actorUserId: reviewerId,
        decidedBy: reviewerId,
        decidedAt: new Date(),
      });
      await transitionWorkRevisionState(client, {
        revisionId: rev1.id,
        expectedFromState: 'approved',
        toState: 'published',
        actorUserId: reviewerId,
        publishedBy: reviewerId,
        publishedAt: new Date(),
      });
      await setHeritageWorkPublishedRevision(client, work.id, rev1.id);

      // Fail: second published revision for same work (23505)
      await expectPgError(
        client,
        `INSERT INTO work_revisions (work_id, revision_no, state) VALUES ($1, 2, 'published')`,
        [work.id],
        '23505',
      );

      // Pass: open new draft rev2 while rev1 is published
      const { revision: rev2 } = await createWorkRevision(client, {
        workId: work.id,
        createdBy: editorId,
      });
      expect(rev2.revision_no).toBe(2);
      expect((await getOpenRevisionForWork(client, work.id))?.id).toBe(rev2.id);
      expect((await getPublishedRevisionForWork(client, work.id))?.id).toBe(rev1.id);

      // Supersede rev1 then publish rev2
      await transitionWorkRevisionState(client, {
        revisionId: rev1.id,
        expectedFromState: 'published',
        toState: 'superseded',
        actorUserId: reviewerId,
      });
      await transitionWorkRevisionState(client, {
        revisionId: rev2.id,
        expectedFromState: 'draft',
        toState: 'published',
        actorUserId: reviewerId,
        content: { workCode: 'LC-KT-108', version: 2 },
        contentSha256: sampleSha256('v2'),
        publishedBy: reviewerId,
        publishedAt: new Date(),
      });

      // Fail: work_revision_events append-only blocks UPDATE and DELETE
      const events = await listWorkRevisionEvents(client, rev1.id);
      expect(events.map((e) => e.to_state)).toEqual([
        'draft',
        'submitted',
        'in_review',
        'approved',
        'published',
        'superseded',
      ]);
      const updEvtErr = await expectPgError(
        client,
        `UPDATE work_revision_events SET reason = 'tampered' WHERE id = $1`,
        [events[0].id],
      );
      expect(String(updEvtErr)).toMatch(/append-only/i);
      const delEvtErr = await expectPgError(
        client,
        `DELETE FROM work_revision_events WHERE id = $1`,
        [events[0].id],
      );
      expect(String(delEvtErr)).toMatch(/append-only/i);

      // work_search_documents: generated tsv + FTS query + update + delete
      const doc = await upsertWorkSearchDocument(client, {
        workId: work.id,
        villageId,
        revisionId: rev2.id,
        title: 'Đình làng Chuông',
        titleNorm: 'dinh lang chuong',
        bodyNorm: 'kien truc go co truyen mai cong dau dao',
        workType: 'dinh',
      });
      expect(doc.tsv).toBeTruthy();

      const ftsHit = await client.query<{ work_id: string }>(
        `SELECT work_id
           FROM work_search_documents
          WHERE tsv @@ to_tsquery('simple', 'dinh & chuong & mai')`,
      );
      expect(ftsHit.rows.map((r) => r.work_id)).toContain(work.id);

      // Fail: empty title_norm (23514)
      await expectPgError(
        client,
        `UPDATE work_search_documents SET title_norm = '   ' WHERE work_id = $1`,
        [work.id],
        '23514',
      );

      expect(await deleteWorkSearchDocument(client, work.id)).toBe(true);
    });
  });

  it('exercises heritageWorks/db repository helpers including deterministic section tree ordering', async () => {
    await withRollback(async (client) => {
      const villageId = await getFirstVillageId(client);
      const userId = await createTestUser(client, 'repo');
      const resId = await createTestResource(client, villageId, 'kien_truc', 'Đình Repo Test');

      const created = await createHeritageWork(client, {
        resourceId: resId,
        workCode: 'LC-KT-200',
        createdBy: userId,
      });
      expect((await getHeritageWorkById(client, created.id))?.work_code).toBe('LC-KT-200');
      expect((await getHeritageWorkByCode(client, 'LC-KT-200'))?.id).toBe(created.id);
      expect((await getHeritageWorkByResourceId(client, resId))?.id).toBe(created.id);

      const src = await insertSourceReference(client, {
        sourceFileName: 'synthetic.xlsx',
        sourceSheet: 'Kiến trúc công trình',
        sourceCell: 'A3',
        sourceRow: 3,
        sourceColumn: 'A',
        rawValue: 'Giới thiệu chung',
      });

      // Insert out of order with tied sort_order to verify sort_order ASC, section_code ASC
      const secCT = await createWorkSection(client, {
        workId: created.id,
        sectionCode: 'CT',
        sectionType: 'building',
        title: 'Công trình',
        sortOrder: 20,
      });
      const secKV = await createWorkSection(client, {
        workId: created.id,
        sectionCode: 'KV',
        sectionType: 'courtyard',
        title: 'Khuôn viên',
        sortOrder: 10,
      });
      const secGT = await createWorkSection(client, {
        workId: created.id,
        sectionCode: 'GT',
        sectionType: 'general_intro',
        title: 'Giới thiệu chung',
        sortOrder: 10,
        sourceRefId: src.id,
      });
      await createWorkSection(client, {
        workId: created.id,
        parentId: secCT.id,
        sectionCode: 'CT_B',
        sectionType: 'frame',
        title: 'Bộ khung',
        sortOrder: 5,
      });
      await createWorkSection(client, {
        workId: created.id,
        parentId: secCT.id,
        sectionCode: 'CT_A',
        sectionType: 'roof',
        title: 'Mái',
        sortOrder: 5,
      });

      const tree = await getWorkSectionsTree(client, created.id);
      expect(tree.map((n) => n.section_code)).toEqual(['GT', 'KV', 'CT']);
      expect(tree[2].children.map((c) => c.section_code)).toEqual(['CT_A', 'CT_B']);

      // Upsert narrative preserves original_text on second upsert
      const n1 = await upsertWorkNarrative(client, {
        sectionId: secGT.id,
        originalText: 'Nguyên bản từ khảo sát',
      });
      expect(n1.original_text).toBe('Nguyên bản từ khảo sát');
      const n2 = await upsertWorkNarrative(client, {
        sectionId: secGT.id,
        originalText: 'Cố tình ghi đè',
        verifiedText: 'Bản đã duyệt',
      });
      expect(n2.original_text).toBe('Nguyên bản từ khảo sát');
      expect(n2.verified_text).toBe('Bản đã duyệt');

      // Asset + recordMediaAssetVersion + link
      const asset = await insertMediaAsset(client, {
        assetCode: 'LC-KT-200-KV-IMG-0001',
        villageId,
        mediaType: 'IMAGE',
        availability: 'missing',
        createdBy: userId,
      });
      const recorded = await recordMediaAssetVersion(client, {
        assetId: asset.id,
        version: 1,
        storageKey: 'works/LC-KT-200/master/0001-v1.jpg',
        sha256: sampleSha256('repo-img-v1'),
        mime: 'image/jpeg',
        byteSize: 4096,
        width: 1200,
        height: 800,
        createdBy: userId,
      });
      expect(recorded.asset.availability).toBe('available');
      expect(recorded.asset.current_version).toBe(1);

      await insertWorkMediaLink(client, {
        workId: created.id,
        sectionId: secKV.id,
        assetId: asset.id,
        role: 'gallery',
        caption: 'Sân đình',
        sortOrder: 1,
        sourceRefId: src.id,
      });
      const links = await listWorkMediaLinks(client, created.id);
      expect(links).toHaveLength(1);
      expect(links[0].asset_id).toBe(asset.id);

      // Revision state mismatch returns null without mutating
      const { revision: rev } = await createWorkRevision(client, {
        workId: created.id,
        createdBy: userId,
      });
      const mismatched = await transitionWorkRevisionState(client, {
        revisionId: rev.id,
        expectedFromState: 'submitted',
        toState: 'in_review',
        actorUserId: userId,
      });
      expect(mismatched).toBeNull();
    });
  });

  it('preserves append-only media_asset_versions.created_by and work_revision_events.actor_user_id unchanged when the referenced user is deleted', async () => {
    await withRollback(async (client) => {
      const villageId = await getFirstVillageId(client);
      const actorId = await createTestUser(client, 'deletable-actor');
      const resId = await createTestResource(client, villageId, 'kien_truc', 'Đình keep-actor');
      const work = await createHeritageWork(client, {
        resourceId: resId,
        workCode: 'LC-KT-205',
        createdBy: actorId,
      });

      const asset = await insertMediaAsset(client, {
        assetCode: 'LC-KT-205-GT-IMG-0001',
        villageId,
        mediaType: 'IMAGE',
        availability: 'missing',
        createdBy: actorId,
      });
      const recorded = await recordMediaAssetVersion(client, {
        assetId: asset.id,
        version: 1,
        storageKey: 'works/LC-KT-205/master/v1.jpg',
        sha256: sampleSha256('keep-actor-v1'),
        mime: 'image/jpeg',
        byteSize: 1024,
        createdBy: actorId,
      });

      const { event: revEvent } = await createWorkRevision(client, {
        workId: work.id,
        createdBy: actorId,
      });

      // Deleting the user must succeed without firing UPDATE on append-only tables,
      // and both append-only rows must retain the original actor UUID unchanged.
      await client.query('DELETE FROM users WHERE id = $1', [actorId]);

      const verAfter = await client.query<{ created_by: string | null }>(
        'SELECT created_by FROM media_asset_versions WHERE id = $1',
        [recorded.version.id],
      );
      expect(verAfter.rows[0].created_by).toBe(actorId);

      const evtAfter = await client.query<{ actor_user_id: string | null }>(
        'SELECT actor_user_id FROM work_revision_events WHERE id = $1',
        [revEvent.id],
      );
      expect(evtAfter.rows[0].actor_user_id).toBe(actorId);
    });
  });

  it('is strictly additive, idempotent on second run, and leaves 000–024 tables untouched', async () => {
    const sql025 = await fs.readFile(MIGRATION_025_PATH, 'utf-8');
    const strippedSql = stripSqlCommentsAndStrings(sql025);
    const statements = strippedSql
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    for (const stmt of statements) {
      expect(stmt).not.toMatch(/^(?:DELETE|TRUNCATE|UPDATE)\b/i);
      expect(stmt).not.toMatch(/\bDELETE\s+FROM\b/i);
      if (!/^CREATE\s+TRIGGER\b/i.test(stmt)) {
        expect(stmt).not.toMatch(/\bTRUNCATE\b/i);
      }
      expect(stmt).not.toMatch(/\bDROP\s+TABLE\b/i);
      expect(stmt).not.toMatch(/\bDROP\s+COLUMN\b/i);
      // Only newly created 025 tables may be ALTERed (never 000–024 tables)
      const alterMatch = /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?([a-z0-9_."]+)/i.exec(stmt);
      if (alterMatch) {
        expect(EXPECTED_025_TABLES).toContain(alterMatch[1].replace(/"/g, ''));
      }
    }

    const snapshotExisting = async () => {
      const [mediaCnt, trCnt, villagesCnt, mediaCols, trCols] = await Promise.all([
        pool.query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM media'),
        pool.query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM tourism_resources'),
        pool.query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM villages'),
        pool.query<{ column_name: string; data_type: string; is_nullable: string }>(
          `SELECT column_name, data_type, is_nullable
             FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'media'
            ORDER BY ordinal_position ASC`,
        ),
        pool.query<{ column_name: string; data_type: string; is_nullable: string }>(
          `SELECT column_name, data_type, is_nullable
             FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'tourism_resources'
            ORDER BY ordinal_position ASC`,
        ),
      ]);
      return {
        mediaCount: mediaCnt.rows[0].cnt,
        tourismResourcesCount: trCnt.rows[0].cnt,
        villagesCount: villagesCnt.rows[0].cnt,
        mediaColumns: mediaCols.rows,
        tourismResourcesColumns: trCols.rows,
      };
    };

    const with025First = await snapshotExisting();

    // Idempotent second run of 025 succeeds and changes nothing
    await pool.query(sql025);
    const with025Second = await snapshotExisting();
    expect(with025Second).toEqual(with025First);

    // Compare before-025 baseline vs after-025 apply
    try {
      await pool.query(ROLLBACK_025_SQL);
      const without025 = await snapshotExisting();
      expect(with025First).toEqual(without025);

      const remaining = await pool.query<{ tablename: string }>(
        `SELECT tablename
           FROM pg_tables
          WHERE schemaname = 'public'
            AND tablename = ANY($1::text[])`,
        [EXPECTED_025_TABLES],
      );
      expect(remaining.rows).toHaveLength(0);
    } finally {
      await pool.query(sql025);
      await pool.query(
        `INSERT INTO schema_migrations (filename) VALUES ('025_heritage_work_media.sql')
         ON CONFLICT (filename) DO NOTHING`,
      );
    }

    const afterReapply = await snapshotExisting();
    expect(afterReapply).toEqual(with025First);
  });
});
