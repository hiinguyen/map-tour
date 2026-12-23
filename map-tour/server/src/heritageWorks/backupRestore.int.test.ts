import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import ExcelJS from 'exceljs';
import { Client, Pool } from 'pg';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';
import { env } from '../env.js';
import { applyInitAndMigrations, REPO_ROOT } from '../test/pgHarness.js';
import { createTestAdminPool, testAdminCredentials, usesSeparateTestAdmin } from '../test/testAdmin.js';
import { commitImport, stageImport } from './import/service.js';
import { updateMediaMetadata, uploadMediaVersion, verifyMediaFixity } from './media/service.js';
import { resolvePrivateMediaPath } from './media/storage.js';
import { getPublicWorkSections } from './publicApi/service.js';
import {
  captureHeritageTestSnapshot,
  cleanupHeritageTestArtifacts,
  type HeritageTestCleanupSnapshot,
} from './testCleanup.js';
import {
  approveRevision,
  getAdminWorkDetail,
  patchWorkDraft,
  publishRevision,
  startReviewRevision,
  submitRevision,
} from './workflow/service.js';

const execFileAsync = promisify(execFile);

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(THIS_DIR, '../..');

const MIGRATION_025_TABLES = [
  'heritage_works',
  'work_import_batches',
  'work_import_items',
  'source_references',
  'work_sections',
  'media_assets',
  'media_asset_versions',
  'media_derivatives',
  'work_narratives',
  'work_media_links',
  'work_geo_features',
  'work_revisions',
  'work_revision_events',
  'work_search_documents',
] as const;

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function sha256File(filePath: string): Promise<string> {
  const buf = await fs.readFile(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function fileExistsExecutable(candidate: string): Promise<boolean> {
  try {
    await fs.access(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Major version reported by `<bin> --version` (e.g. "pg_dump (PostgreSQL) 16.4" -> 16), or null. */
async function clientMajorVersion(bin: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(bin, ['--version']);
    const match = /(\d+)(?:\.\d+)?/.exec(stdout.replace(/^[^)]*\)/, ''));
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

/**
 * Searches `node_modules/@embedded-postgres` and PATH for `pg_dump` + `pg_restore`.
 * Returns null if unavailable or older than the server (pg_dump refuses to dump a newer
 * server), in which case we fall back to logical COPY export/import.
 */
async function findPgDumpBinaries(
  serverMajor: number,
): Promise<{ pgDump: string; pgRestore: string } | null> {
  const candidates: Array<{ pgDump: string; pgRestore: string }> = [
    {
      pgDump: path.join(SERVER_ROOT, 'node_modules/@embedded-postgres/linux-x64/native/bin/pg_dump'),
      pgRestore: path.join(SERVER_ROOT, 'node_modules/@embedded-postgres/linux-x64/native/bin/pg_restore'),
    },
    {
      pgDump: path.join(SERVER_ROOT, 'node_modules/@embedded-postgres/linux-arm64/native/bin/pg_dump'),
      pgRestore: path.join(SERVER_ROOT, 'node_modules/@embedded-postgres/linux-arm64/native/bin/pg_restore'),
    },
  ];
  for (const pair of candidates) {
    if ((await fileExistsExecutable(pair.pgDump)) && (await fileExistsExecutable(pair.pgRestore))) {
      return pair;
    }
  }
  try {
    const [{ stdout: dumpPath }, { stdout: restorePath }] = await Promise.all([
      execFileAsync('which', ['pg_dump']),
      execFileAsync('which', ['pg_restore']),
    ]);
    const pgDump = dumpPath.trim();
    const pgRestore = restorePath.trim();
    if (pgDump && pgRestore) {
      const [dumpMajor, restoreMajor] = await Promise.all([
        clientMajorVersion(pgDump),
        clientMajorVersion(pgRestore),
      ]);
      if (dumpMajor !== null && restoreMajor !== null && dumpMajor >= serverMajor && restoreMajor >= serverMajor) {
        return { pgDump, pgRestore };
      }
    }
  } catch {
    // Not on PATH
  }
  return null;
}

async function buildSyntheticFixtureXlsx(tag: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Kiến trúc công trình');
  ws.getCell('E1').value = `Đình sao lưu khôi phục (${tag})`;
  ws.getCell('A2').value = 'Hạng mục';
  ws.getCell('B2').value = 'Tiểu mục';
  ws.getCell('C2').value = 'text (kèm video thuyết minh)';
  ws.getCell('D2').value = 'Ảnh';
  ws.getCell('E2').value = 'Ảnh';
  ws.getCell('F2').value = 'text';

  ws.getCell('A3').value = 'Giới thiệu chung';
  ws.getCell('C3').value = `Câu hỏi khảo sát ${tag}?`;
  ws.getCell('E3').value = `https://drive.google.com/file/d/T28_COVER_${tag}/view`;
  ws.getCell('F3').value = `Đình sao lưu mẫu ${tag}, dựng theo lối chữ Đinh.`;

  ws.getCell('A4').value = 'Công trình';
  ws.getCell('B4').value = 'Mái đình';
  ws.getCell('E4').value = `https://drive.google.com/file/d/T28_ROOF_${tag}/view`;
  ws.getCell('F4').value = `Mái lợp ngói mũi hài cổ truyền, tàu đao cong nhẹ (${tag}).`;

  ws.getCell('A5').value = 'Chi tiết kiến trúc';
  ws.getCell('B5').value = 'Vì nách';
  ws.getCell('E5').value = `https://drive.google.com/file/d/T28_COVER_${tag}/view`;
  ws.getCell('F5').value = `Hệ vì nách chạm nổi hoa văn vân mây (${tag}).`;

  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab);
}

async function makeSyntheticJpeg(width: number, height: number, rgb: [number, number, number]): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: rgb[0], g: rgb[1], b: rgb[2] },
    },
  })
    .jpeg({ quality: 86 })
    .toBuffer();
}

async function createTempUser(db: Pool, prefix: string): Promise<{ id: string; email: string }> {
  const email = `${prefix}.${crypto.randomBytes(4).toString('hex')}@t28.local`;
  const res = await db.query<{ id: string }>(
    `INSERT INTO users (email, email_normalized, full_name, password_hash, status)
     VALUES ($1, $2, $3, '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', 'active')
     RETURNING id`,
    [email, email.toLowerCase(), `T28 ${prefix}`],
  );
  return { id: res.rows[0].id, email };
}

async function get025RowCounts(db: Pool | Client): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of MIGRATION_025_TABLES) {
    const res = await db.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM ${quoteIdent(table)}`);
    counts[table] = Number.parseInt(res.rows[0].cnt, 10);
  }
  return counts;
}

interface ExportedTableManifest {
  table: string;
  columns: string[];
  filePath: string;
}

/**
 * Logical backup of all non-ledger public tables using PostgreSQL COPY (CSV with HEADER),
 * excluding GENERATED ALWAYS columns (e.g. work_search_documents.tsv) which PostgreSQL
 * automatically recomputes on COPY FROM.
 */
async function logicalCopyExport(db: Pool, outDir: string): Promise<ExportedTableManifest[]> {
  await fs.mkdir(outDir, { recursive: true, mode: 0o700 });
  const tablesRes = await db.query<{ tablename: string }>(
    `SELECT tablename
       FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename <> 'schema_migrations'
      ORDER BY tablename`,
  );

  const manifest: ExportedTableManifest[] = [];
  for (const { tablename } of tablesRes.rows) {
    const colsRes = await db.query<{ column_name: string }>(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = $1
          AND is_generated = 'NEVER'
        ORDER BY ordinal_position`,
      [tablename],
    );
    const columns = colsRes.rows.map((r) => r.column_name);
    if (columns.length === 0) continue;

    const filePath = path.join(outDir, `${tablename}.csv`);
    const colList = columns.map(quoteIdent).join(', ');
    await db.query(
      `COPY ${quoteIdent(tablename)} (${colList}) TO ${quoteLiteral(filePath)} WITH (FORMAT csv, HEADER true)`,
    );
    manifest.push({ table: tablename, columns, filePath });
  }
  return manifest;
}

async function logicalCopyRestore(targetClient: Client, manifest: ExportedTableManifest[]): Promise<void> {
  await targetClient.query('BEGIN');
  try {
    // Equivalent to pg_restore --disable-triggers: lets us restore exact UUIDs across
    // circular FKs (heritage_works <-> work_revisions) and append-only triggers cleanly.
    await targetClient.query(`SET LOCAL session_replication_role = 'replica'`);

    const allTablesSql = manifest.map((m) => quoteIdent(m.table)).join(', ');
    await targetClient.query(`TRUNCATE TABLE ${allTablesSql} RESTART IDENTITY CASCADE`);

    for (const entry of manifest) {
      const colList = entry.columns.map(quoteIdent).join(', ');
      await targetClient.query(
        `COPY ${quoteIdent(entry.table)} (${colList}) FROM ${quoteLiteral(entry.filePath)} WITH (FORMAT csv, HEADER true)`,
      );
    }

    await targetClient.query(`SET LOCAL session_replication_role = 'origin'`);

    // Mirror pg_restore behavior: advance every sequence/identity in public schema past restored max values
    // so subsequent inserts on the restored DB (e.g. iam_audit_events) never collide on primary keys.
    const seqRes = await targetClient.query<{
      seq_name: string;
      table_name: string;
      column_name: string;
    }>(
      `SELECT pg_get_serial_sequence(format('%I.%I', c.table_schema, c.table_name), c.column_name) AS seq_name,
              c.table_name,
              c.column_name
         FROM information_schema.columns c
        WHERE c.table_schema = 'public'
          AND pg_get_serial_sequence(format('%I.%I', c.table_schema, c.table_name), c.column_name) IS NOT NULL`,
    );
    for (const row of seqRes.rows) {
      await targetClient.query(
        `SELECT setval(
           $1,
           COALESCE((SELECT MAX(${quoteIdent(row.column_name)}) FROM ${quoteIdent(row.table_name)}), 1),
           EXISTS (SELECT 1 FROM ${quoteIdent(row.table_name)})
         )`,
        [row.seq_name],
      );
    }

    await targetClient.query('COMMIT');
  } catch (error) {
    await targetClient.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

async function listenEphemeral(app: ReturnType<typeof createApp>): Promise<{ server: http.Server; baseUrl: string }> {
  const server = await new Promise<http.Server>((resolve, reject) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.on('error', reject);
  });
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function closeServer(server: http.Server | null): Promise<void> {
  if (!server) return;
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections?.();
  });
}

describe('WP 3.4.6 — T28 Backup & Restore verification (AT-346-021)', () => {
  const createdUserIds: string[] = [];
  const tempDirs: string[] = [];
  const adminPool = createTestAdminPool();
  let restoredDbName: string | null = null;
  let restoredPool: Pool | null = null;
  let restoredAppPool: Pool | null = null;
  let sourceServer: http.Server | null = null;
  let restoredServer: http.Server | null = null;

  const origPostgresDb = process.env.POSTGRES_DB;
  const origResourceUploadsDir = process.env.RESOURCE_UPLOADS_DIR;
  let cleanupSnapshot: HeritageTestCleanupSnapshot;

  beforeAll(async () => {
    cleanupSnapshot = await captureHeritageTestSnapshot(pool);
  });

  afterAll(async () => {
    process.env.POSTGRES_DB = origPostgresDb;
    process.env.RESOURCE_UPLOADS_DIR = origResourceUploadsDir;

    await closeServer(restoredServer).catch(() => undefined);
    await closeServer(sourceServer).catch(() => undefined);
    if (restoredAppPool) {
      await restoredAppPool.end().catch(() => undefined);
    }
    if (restoredPool) {
      await restoredPool.end().catch(() => undefined);
    }
    if (restoredDbName) {
      await adminPool
        .query(
          `SELECT pg_terminate_backend(pid)
             FROM pg_stat_activity
            WHERE datname = $1
              AND pid <> pg_backend_pid()`,
          [restoredDbName],
        )
        .catch(() => undefined);
      await adminPool.query(`DROP DATABASE IF EXISTS ${quoteIdent(restoredDbName)}`).catch(() => undefined);
    }
    const cleaned = await cleanupHeritageTestArtifacts(pool, cleanupSnapshot, {
      extraUserIds: createdUserIds,
    });
    expect(cleaned.remainingTourismResources).toBe(0);
    for (const dir of tempDirs) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
    await adminPool.end();
    await pool.end();
  });

  it('backs up DB + private media, restores into fresh DB & dir, verifies counts, hashes, fixity, and identical public sections JSON', async () => {
    const tag = crypto.randomBytes(4).toString('hex');

    // 1. Build a published heritage work through the real services (import -> media -> draft -> review -> publish)
    const villageRes = await pool.query<{ id: string }>(`SELECT id FROM villages WHERE slug = 'cu-da'`);
    expect(villageRes.rowCount).toBe(1);
    const villageId = villageRes.rows[0].id;

    const editor = await createTempUser(pool, 't28.editor');
    const reviewer = await createTempUser(pool, 't28.reviewer');
    createdUserIds.push(editor.id, reviewer.id);

    const editorActor = { userId: editor.id, actorLabel: editor.email };
    const reviewerActor = { userId: reviewer.id, actorLabel: reviewer.email };

    const xlsxBuf = await buildSyntheticFixtureXlsx(tag);
    const staged = await stageImport(pool, {
      buffer: xlsxBuf,
      fileName: `t28-fixture-${tag}.xlsx`,
      profile: 'A',
      sheet: 'Kiến trúc công trình',
      villageId,
      actor: editorActor,
    });
    const committed = await commitImport(pool, staged.batch.id, editorActor);
    const workId = committed.work.id;

    const adminDetail = await getAdminWorkDetail(pool, workId);
    expect(adminDetail).not.toBeNull();
    const rev1Id = adminDetail!.revisions[0].id;

    // Flatten sections to find intro, roof, and vi nach
    const flatSections: Array<{ id: string; section_type: string; title: string }> = [];
    const walkSections = (nodes: typeof adminDetail.sections) => {
      for (const n of nodes) {
        flatSections.push({ id: n.id, section_type: n.section_type, title: n.title });
        if (n.children?.length) walkSections(n.children);
      }
    };
    walkSections(adminDetail!.sections);
    const introSection = flatSections.find((s) => s.section_type === 'general_intro')!;
    const roofSection = flatSections.find((s) => s.title.toLowerCase().includes('mái'))!;
    const viNachSection = flatSections.find((s) => s.title.toLowerCase().includes('vì nách'))!;
    expect(introSection).toBeTruthy();
    expect(roofSection).toBeTruthy();
    expect(viNachSection).toBeTruthy();

    // Distinct assets linked to this work
    const distinctAssetIds = Array.from(new Set(adminDetail!.mediaLinks.map((l) => l.asset_id)));
    expect(distinctAssetIds.length).toBeGreaterThanOrEqual(2);

    // Upload real synthetic JPEG masters (and a v2 on the first asset so media_asset_versions has multi-version history)
    for (let i = 0; i < distinctAssetIds.length; i += 1) {
      const assetId = distinctAssetIds[i];
      const jpgV1 = await makeSyntheticJpeg(800, 600, [130 + i * 20, 95, 70]);
      await uploadMediaVersion(pool, {
        assetId,
        file: {
          kind: 'buffer',
          buffer: jpgV1,
          originalName: `t28-asset-${i}-v1.jpg`,
          declaredMime: 'image/jpeg',
          byteSize: jpgV1.byteLength,
        },
        reason: 'T28 initial synthetic master',
        actor: editorActor,
      });

      if (i === 0) {
        const jpgV2 = await makeSyntheticJpeg(1024, 768, [160, 110, 85]);
        await uploadMediaVersion(pool, {
          assetId,
          file: {
            kind: 'buffer',
            buffer: jpgV2,
            originalName: `t28-asset-${i}-v2.jpg`,
            declaredMime: 'image/jpeg',
            byteSize: jpgV2.byteLength,
          },
          reason: 'T28 updated synthetic master v2',
          actor: editorActor,
        });
      }

      await updateMediaMetadata(pool, {
        assetId,
        patch: {
          title: `Ảnh khảo sát T28 #${i + 1}`,
          alt_text: `Ảnh kiến trúc đình mẫu T28 số ${i + 1}`,
          creator: 'Nhóm khảo sát T28',
          rights_holder: 'Sở Văn hóa Hà Nội',
          license: 'CC-BY-4.0',
          rights_status: 'granted',
        },
        canUpdateMetadata: true,
        canApproveRights: true,
        actor: editorActor,
      });
    }

    // Patch verified narratives + citation + verified geo feature (so ALL 14 tables of 025 have rows)
    await patchWorkDraft(
      pool,
      workId,
      {
        narratives: [
          {
            sectionId: introSection.id,
            language: 'vi',
            verifiedText: `Đình sao lưu mẫu ${tag} đã kiểm chứng, dựng theo lối chữ Đinh truyền thống.`,
            citation: 'Hồ sơ kiểm kê di tích T28, 2026',
          },
          {
            sectionId: roofSection.id,
            language: 'vi',
            verifiedText: `Mái lợp ngói mũi hài cổ truyền, tàu đao cong nhẹ (${tag}).`,
            citation: 'Hồ sơ kiểm kê di tích T28, 2026',
          },
          {
            sectionId: viNachSection.id,
            language: 'vi',
            verifiedText: `Hệ vì nách chạm nổi hoa văn vân mây (${tag}).`,
            citation: 'Hồ sơ kiểm kê di tích T28, 2026',
          },
        ],
        geoFeatures: {
          add: [
            {
              sectionId: introSection.id,
              geometry: { type: 'Point', coordinates: [105.7834, 20.9285] },
              source: 'Khảo sát GPS thực địa T28',
              precisionM: 5,
              verification: 'verified',
              displayPermission: 'public',
            },
          ],
        },
      },
      editorActor,
    );

    // Run real workflow: draft -> submitted -> in_review -> approved -> published
    await submitRevision(pool, rev1Id, editorActor);
    await startReviewRevision(pool, rev1Id, reviewerActor);
    await approveRevision(pool, rev1Id, 'Đủ điều kiện kiểm chứng T28', reviewerActor);
    const published = await publishRevision(pool, rev1Id, reviewerActor);

    expect(published.work.published_revision_id).toBe(rev1Id);
    expect(published.revision.content_sha256).toMatch(/^[0-9a-f]{64}$/);

    // Capture source DB facts & live HTTP response from GET /api/v1/works/:workId/sections
    const sourceCounts = await get025RowCounts(pool);
    for (const table of MIGRATION_025_TABLES) {
      expect(sourceCounts[table], `Expected >= 1 row in source table ${table}`).toBeGreaterThanOrEqual(1);
    }

    const sourceWorkRow = await pool.query<{
      published_revision_id: string | null;
      content_sha256: string | null;
    }>(
      `SELECT w.published_revision_id, r.content_sha256
         FROM heritage_works w
         JOIN work_revisions r ON r.id = w.published_revision_id
        WHERE w.id = $1`,
      [workId],
    );
    expect(sourceWorkRow.rowCount).toBe(1);
    const expectedPublishedRevId = sourceWorkRow.rows[0].published_revision_id!;
    const expectedContentSha256 = sourceWorkRow.rows[0].content_sha256!;

    const srcHttp = await listenEphemeral(createApp({ apiV1RateLimitMax: 5000 }));
    sourceServer = srcHttp.server;
    const sourceSectionsRes = await fetch(`${srcHttp.baseUrl}/api/v1/works/${workId}/sections`);
    expect(sourceSectionsRes.status).toBe(200);
    const sourceSectionsText = await sourceSectionsRes.text();
    const sourceSectionsJson = JSON.parse(sourceSectionsText);
    await closeServer(sourceServer);
    sourceServer = null;

    // 2. Backup DB + private media directory
    const backupRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-t28-backup-'));
    const restoredMediaDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-t28-restored-media-'));
    tempDirs.push(backupRoot, restoredMediaDir);

    const backupMediaDir = path.join(backupRoot, 'media');
    await fs.cp(env.resourceUploadsDir, backupMediaDir, { recursive: true });

    const serverVersionNum = Number(
      (await pool.query<{ server_version_num: string }>('SHOW server_version_num')).rows[0].server_version_num,
    );
    const pgBins = await findPgDumpBinaries(Math.floor(serverVersionNum / 10000));
    const backupMethod = pgBins ? 'pg_dump-custom' : 'logical-copy';
    restoredDbName = `mt_t28_restore_${crypto.randomBytes(6).toString('hex')}`;
    await adminPool.query(`CREATE DATABASE ${quoteIdent(restoredDbName)}`);

    if (pgBins) {
      const dumpFile = path.join(backupRoot, 'backup.dump');
      await execFileAsync(
        pgBins.pgDump,
        [
          '-h',
          env.postgresHost,
          '-p',
          String(env.postgresPort),
          '-U',
          testAdminCredentials().user,
          '-Fc',
          '-f',
          dumpFile,
          env.postgresDb,
        ],
        { env: { ...process.env, PGPASSWORD: testAdminCredentials().password } },
      );
      await execFileAsync(
        pgBins.pgRestore,
        [
          '-h',
          env.postgresHost,
          '-p',
          String(env.postgresPort),
          '-U',
          testAdminCredentials().user,
          '-d',
          restoredDbName,
          '--no-owner',
          '--no-privileges',
          dumpFile,
        ],
        { env: { ...process.env, PGPASSWORD: testAdminCredentials().password } },
      );
    } else {
      // @embedded-postgres/linux-x64 only ships initdb/pg_ctl/postgres (no pg_dump/pg_restore).
      // Fall back to logical PostgreSQL COPY export/import across all non-ledger public tables.
      const dbBackupDir = path.join(backupRoot, 'db-copy');
      const manifest = await logicalCopyExport(adminPool, dbBackupDir);

      const initClient = new Client({
        host: env.postgresHost,
        port: env.postgresPort,
        database: restoredDbName,
        user: testAdminCredentials().user,
        password: testAdminCredentials().password,
      });
      await initClient.connect();
      try {
        await applyInitAndMigrations(initClient);
        await logicalCopyRestore(initClient, manifest);
      } finally {
        await initClient.end();
      }
    }

    // Restore private media dir into a completely fresh directory
    await fs.cp(backupMediaDir, restoredMediaDir, { recursive: true });

    // 3. Verify restored DB & restored media directory
    restoredPool = new Pool({
      host: env.postgresHost,
      port: env.postgresPort,
      database: restoredDbName,
      user: testAdminCredentials().user,
      password: testAdminCredentials().password,
    });

    // 3a. Row counts of ALL 14 migration-025 tables must be strictly equal
    const restoredCounts = await get025RowCounts(restoredPool);
    expect(restoredCounts).toEqual(sourceCounts);

    // 3b. published_revision_id & snapshot content_sha256 must match
    const restoredWorkRow = await restoredPool.query<{
      published_revision_id: string | null;
      content_sha256: string | null;
    }>(
      `SELECT w.published_revision_id, r.content_sha256
         FROM heritage_works w
         JOIN work_revisions r ON r.id = w.published_revision_id
        WHERE w.id = $1`,
      [workId],
    );
    expect(restoredWorkRow.rowCount).toBe(1);
    expect(restoredWorkRow.rows[0].published_revision_id).toBe(expectedPublishedRevId);
    expect(restoredWorkRow.rows[0].content_sha256).toBe(expectedContentSha256);

    // Confirm generated tsv column in work_search_documents is populated after restore
    const searchDocRes = await restoredPool.query<{ has_tsv: boolean }>(
      `SELECT (tsv IS NOT NULL) AS has_tsv FROM work_search_documents WHERE work_id = $1`,
      [workId],
    );
    expect(searchDocRes.rows[0]?.has_tsv).toBe(true);

    // 3c. Every master, version, and derivative file of our published work (and all available assets)
    // must exist in restoredMediaDir and re-hash to its recorded sha256
    const restoredMasters = await restoredPool.query<{
      id: string;
      storage_key: string;
      sha256: string;
    }>(
      `SELECT id, storage_key, sha256
         FROM media_assets
        WHERE storage_key IS NOT NULL
          AND (id = ANY($1::uuid[]) OR availability = 'available')`,
      [distinctAssetIds],
    );
    expect(restoredMasters.rowCount).toBeGreaterThanOrEqual(distinctAssetIds.length);
    for (const row of restoredMasters.rows) {
      const absPath = resolvePrivateMediaPath(restoredMediaDir, row.storage_key);
      const actualSha = await sha256File(absPath);
      expect(actualSha, `Master sha256 mismatch for ${row.storage_key}`).toBe(row.sha256.trim());
    }

    const restoredVersions = await restoredPool.query<{
      asset_id: string;
      version: number;
      storage_key: string;
      sha256: string;
    }>(
      `SELECT v.asset_id, v.version, v.storage_key, v.sha256
         FROM media_asset_versions v
         JOIN media_assets a ON a.id = v.asset_id
        WHERE v.asset_id = ANY($1::uuid[]) OR a.availability = 'available'`,
      [distinctAssetIds],
    );
    expect(restoredVersions.rowCount).toBeGreaterThanOrEqual(distinctAssetIds.length + 1);
    for (const row of restoredVersions.rows) {
      const absPath = resolvePrivateMediaPath(restoredMediaDir, row.storage_key);
      const actualSha = await sha256File(absPath);
      expect(actualSha, `Version v${row.version} sha256 mismatch for ${row.storage_key}`).toBe(
        row.sha256.trim(),
      );
    }

    const restoredDerivatives = await restoredPool.query<{
      asset_id: string;
      asset_version: number;
      current_version: number;
      variant: string;
      storage_key: string;
      sha256: string;
    }>(
      `SELECT d.asset_id, d.asset_version, a.current_version, d.variant, d.storage_key, d.sha256
         FROM media_derivatives d
         JOIN media_assets a ON a.id = d.asset_id
        WHERE d.asset_id = ANY($1::uuid[]) OR a.availability = 'available'`,
      [distinctAssetIds],
    );
    expect(restoredDerivatives.rowCount).toBeGreaterThanOrEqual(distinctAssetIds.length * 3);
    for (const row of restoredDerivatives.rows) {
      const absPath = resolvePrivateMediaPath(restoredMediaDir, row.storage_key);
      const actualSha = await sha256File(absPath);
      expect(actualSha, `Derivative ${row.variant} sha256 mismatch for ${row.storage_key}`).toBe(
        row.sha256.trim(),
      );
    }

    // Run real fixity verification service against restored DB + restored media dir
    for (const assetId of distinctAssetIds) {
      const fixity = await verifyMediaFixity(restoredPool, {
        assetId,
        actor: reviewerActor,
        uploadsDir: restoredMediaDir,
      });
      expect(fixity.ok).toBe(true);
      expect(fixity.actualSha256).toBe(fixity.expectedSha256);
    }

    // 3d. Public sections service AND live HTTP endpoint against the restored DB must return identical JSON
    const restoredServiceSections = await getPublicWorkSections(restoredPool, workId);
    expect(restoredServiceSections).toEqual(sourceSectionsJson);

    // A restore is made without privileges (--no-privileges / logical copy): when the API runs as a
    // least-privilege role, the operator re-applies ops/db-roles/10_apply.sql before the app connects.
    if (usesSeparateTestAdmin()) {
      const rolesSql = (await fs.readFile(path.join(REPO_ROOT, 'ops', 'db-roles', '10_apply.sql'), 'utf8')).replace(/^\\set .*$/gm, '');
      await restoredPool.query(rolesSql);
    }

    // Boot a fresh Express app instance wired to the restored DB + restored media directory
    process.env.POSTGRES_DB = restoredDbName;
    process.env.RESOURCE_UPLOADS_DIR = restoredMediaDir;
    vi.resetModules();
    const [{ createApp: createRestoredApp }, { pool: importedRestoredPool }] = await Promise.all([
      import('../app.js'),
      import('../db.js'),
    ]);
    restoredAppPool = importedRestoredPool;

    const restoredHttp = await listenEphemeral(createRestoredApp({ apiV1RateLimitMax: 5000 }));
    restoredServer = restoredHttp.server;

    const restoredSectionsRes = await fetch(`${restoredHttp.baseUrl}/api/v1/works/${workId}/sections`);
    expect(restoredSectionsRes.status).toBe(200);
    const restoredSectionsText = await restoredSectionsRes.text();
    expect(JSON.parse(restoredSectionsText)).toEqual(sourceSectionsJson);
    expect(restoredSectionsText).toBe(sourceSectionsText);

    // Also verify public derivative delivery works from the restored private media dir
    const restoredDerivRes = await fetch(
      `${restoredHttp.baseUrl}/api/v1/media/${distinctAssetIds[0]}/web`,
    );
    expect(restoredDerivRes.status).toBe(200);
    const restoredDerivBuf = Buffer.from(await restoredDerivRes.arrayBuffer());
    const expectedWebDeriv = restoredDerivatives.rows.find(
      (d) =>
        d.asset_id === distinctAssetIds[0] &&
        d.variant === 'web' &&
        d.asset_version === d.current_version,
    )!;
    expect(crypto.createHash('sha256').update(restoredDerivBuf).digest('hex')).toBe(
      expectedWebDeriv.sha256.trim(),
    );

    console.info(
      `[T28] Backup/restore PASS (method=${backupMethod}, 025 tables=${MIGRATION_025_TABLES.length}, masters=${restoredMasters.rowCount}, versions=${restoredVersions.rowCount}, derivatives=${restoredDerivatives.rowCount})`,
    );
  });
});
