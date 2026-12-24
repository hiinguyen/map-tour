import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pool } from '../../db.js';
import { getWorkSectionsTree, listWorkMediaLinks, listWorkNarratives } from '../db/index.js';
import {
  captureHeritageTestSnapshot,
  cleanupHeritageTestArtifacts,
  type HeritageTestCleanupSnapshot,
} from '../testCleanup.js';
import { parseProfileA } from './parseProfileA.js';
import { parseProfileB } from './parseProfileB.js';
import {
  commitImport,
  discardImport,
  getImportBatchDetail,
  stageImport,
  updateItemMapping,
  type ImportActorContext,
} from './service.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_A_PATH = path.resolve(
  THIS_DIR,
  '../../../test/fixtures/wp346/profileA.synthetic.xlsx',
);
const FIXTURE_B_PATH = path.resolve(
  THIS_DIR,
  '../../../test/fixtures/wp346/profileB.synthetic.xlsx',
);

async function buildXlsxBuffer(configure: (wb: ExcelJS.Workbook) => void): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  configure(wb);
  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab);
}

describe('WP 3.4.6 — Import staging & commit service integration tests (T01/T02/T04/T07)', () => {
  let tmpUploadsDir: string;
  let actor: ImportActorContext;
  let createdUserId: string;
  let villageBySlug: Map<string, string>;
  let cleanupSnapshot: HeritageTestCleanupSnapshot;

  beforeAll(async () => {
    cleanupSnapshot = await captureHeritageTestSnapshot(pool);
    tmpUploadsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-wp346-svc-'));
    const suffix = crypto.randomBytes(4).toString('hex');
    const email = `wp346.svc.${suffix}@test.local`;
    const uRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, email_normalized, full_name, password_hash, status)
       VALUES ($1, $2, 'WP346 Service Tester', 'hash', 'active')
       RETURNING id`,
      [email, email.toLowerCase()],
    );
    createdUserId = uRes.rows[0].id;
    actor = {
      userId: createdUserId,
      actorLabel: email,
      ip: '127.0.0.1',
      correlationId: crypto.randomUUID(),
      httpMethod: 'POST',
      route: '/api/v1/imports',
    };

    const vRes = await pool.query<{ id: string; slug: string }>('SELECT id, slug FROM villages');
    villageBySlug = new Map(vRes.rows.map((r) => [r.slug, r.id]));
  });

  afterAll(async () => {
    const cleaned = await cleanupHeritageTestArtifacts(pool, cleanupSnapshot, {
      extraUploadsDirs: tmpUploadsDir ? [tmpUploadsDir] : [],
      extraUserIds: createdUserId ? [createdUserId] : [],
    });
    expect(cleaned.remainingTourismResources).toBe(0);
    await fs.rm(tmpUploadsDir, { recursive: true, force: true }).catch(() => undefined);
    await pool.end();
  });

  it('T01/T04/T07: stages profileA.synthetic.xlsx, reuses identical upload, commits exact counts, dedupes E5/E14, keeps verified_text NULL and rights_status pending, with zero outbound HTTP', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('Outbound HTTP is forbidden during import stage/commit');
    });

    try {
      const villageId = villageBySlug.get('lang-cuu')!;
      const buffer = await fs.readFile(FIXTURE_A_PATH);
      const expectedParsed = await parseProfileA(buffer, { sheet: 'Kiến trúc công trình' });

      // Stage 1: creates batch + private file + items
      const staged1 = await stageImport(pool, {
        buffer,
        fileName: 'profileA.synthetic.xlsx',
        profile: 'A',
        sheet: 'Kiến trúc công trình',
        villageId,
        actor,
        uploadsDir: tmpUploadsDir,
      });
      expect(staged1.reused).toBe(false);
      expect(staged1.batch.status).toBe('staged');
      expect(staged1.batch.storage_key).toBe(`works/imports/${staged1.batch.id}.xlsx`);
      expect(staged1.items).toHaveLength(expectedParsed.items.length);

      // Private file exists on disk with exact sha256 (never user-supplied filename)
      const storedBytes = await fs.readFile(path.join(tmpUploadsDir, staged1.batch.storage_key));
      expect(storedBytes.equals(buffer)).toBe(true);

      // T07: Staging identical (sha256, sheet, profile, village) reuses existing batch
      const staged2 = await stageImport(pool, {
        buffer,
        fileName: 'renamed-copy.xlsx',
        profile: 'A',
        sheet: 'Kiến trúc công trình',
        villageId,
        actor,
        uploadsDir: tmpUploadsDir,
      });
      expect(staged2.reused).toBe(true);
      expect(staged2.batch.id).toBe(staged1.batch.id);

      // Commit staged batch
      const committed = await commitImport(pool, staged1.batch.id, actor);
      expect(committed.alreadyCommitted).toBe(false);
      expect(committed.batch.status).toBe('committed');
      expect(committed.work.work_code).toMatch(/^LCU-KT-[0-9]{3}$/);

      // Exact counts match parser output
      const expectedNonIssueItems = expectedParsed.items.filter((i) => i.item_kind !== 'issue');
      expect(committed.summary.sections).toBe(expectedParsed.qualityReport.sections);
      expect(committed.summary.narratives).toBe(expectedParsed.qualityReport.narratives);
      expect(committed.summary.sourceReferences).toBe(expectedNonIssueItems.length);
      expect(committed.summary.links).toBe(expectedParsed.qualityReport.mediaRefs);
      expect(committed.summary.assetsCreated + committed.summary.assetsReused).toBe(
        expectedParsed.qualityReport.mediaRefs,
      );

      // Verify tree, survey_prompt on sections, narratives have original_text only (verified_text NULL)
      const tree = await getWorkSectionsTree(pool, committed.work.id);
      expect(tree.map((n) => n.section_code)).toEqual(['GT', 'KV', 'CT', 'KG', 'CTI']);
      expect(tree[0].survey_prompt).toContain('Câu hỏi khảo sát tổng hợp');

      const narratives = await listWorkNarratives(pool, committed.work.id);
      expect(narratives).toHaveLength(expectedParsed.qualityReport.narratives);
      for (const n of narratives) {
        expect(n.original_text).toBeTruthy();
        expect(n.verified_text).toBeNull();
      }

      // E5 and E14 deduped into ONE media_assets row with TWO work_media_links rows
      const sharedAssetRes = await pool.query<{
        id: string;
        availability: string;
        rights_status: string;
        asset_code: string;
      }>(
        `SELECT id, availability, rights_status, asset_code
           FROM media_assets
          WHERE external_key = 'gdrive:SYNTHETIC_05'`,
      );
      expect(sharedAssetRes.rowCount).toBe(1);
      expect(sharedAssetRes.rows[0].availability).toBe('external_unverified');
      expect(sharedAssetRes.rows[0].rights_status).toBe('pending');
      expect(sharedAssetRes.rows[0].asset_code).toMatch(
        /^LCU-KT-[0-9]{3}-[A-Z]{2,3}-IMG-[0-9]{4}$/,
      );

      const links = await listWorkMediaLinks(pool, committed.work.id);
      const sharedLinks = links.filter((l) => l.asset_id === sharedAssetRes.rows[0].id);
      expect(sharedLinks).toHaveLength(2);

      // T04: E7 filename asset has availability='missing', rights_status='pending'; D17/D18 created NO assets
      const filenameAssetRes = await pool.query<{ availability: string; rights_status: string }>(
        `SELECT availability, rights_status
           FROM media_assets
          WHERE external_kind = 'filename'
            AND external_ref = 'Khuon vien san dinh tong hop.jpg'`,
      );
      expect(filenameAssetRes.rowCount).toBe(1);
      expect(filenameAssetRes.rows[0]).toEqual({
        availability: 'missing',
        rights_status: 'pending',
      });

      // T07: Re-committing committed batch returns same result with ZERO new rows
      const countsBefore = await pool.query<{
        sec: number;
        nar: number;
        src: number;
        links: number;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM work_sections WHERE work_id = $1) AS sec,
           (SELECT COUNT(*)::int FROM work_narratives n JOIN work_sections s ON s.id = n.section_id WHERE s.work_id = $1) AS nar,
           (SELECT COUNT(*)::int FROM source_references WHERE batch_id = $2) AS src,
           (SELECT COUNT(*)::int FROM work_media_links WHERE work_id = $1) AS links`,
        [committed.work.id, staged1.batch.id],
      );

      const recommitted = await commitImport(pool, staged1.batch.id, actor);
      expect(recommitted.alreadyCommitted).toBe(true);
      expect(recommitted.work.id).toBe(committed.work.id);

      const countsAfter = await pool.query<{
        sec: number;
        nar: number;
        src: number;
        links: number;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM work_sections WHERE work_id = $1) AS sec,
           (SELECT COUNT(*)::int FROM work_narratives n JOIN work_sections s ON s.id = n.section_id WHERE s.work_id = $1) AS nar,
           (SELECT COUNT(*)::int FROM source_references WHERE batch_id = $2) AS src,
           (SELECT COUNT(*)::int FROM work_media_links WHERE work_id = $1) AS links`,
        [committed.work.id, staged1.batch.id],
      );
      expect(countsAfter.rows[0]).toEqual(countsBefore.rows[0]);

      // Audit events recorded for stage + commit without leaking file contents
      const auditRes = await pool.query<{ action: string }>(
        `SELECT action
           FROM iam_audit_events
          WHERE target_id = $1
            AND action IN ('heritage_import.stage', 'heritage_import.commit')
          ORDER BY id ASC`,
        [staged1.batch.id],
      );
      expect(auditRes.rows.map((r) => r.action)).toContain('heritage_import.stage');
      expect(auditRes.rows.map((r) => r.action)).toContain('heritage_import.commit');

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('T02: stages and commits profileB.synthetic.xlsx with cover role, GT alias, and empty_row skipped', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('Outbound HTTP is forbidden');
    });

    try {
      const villageId = villageBySlug.get('cu-da')!;
      const buffer = await fs.readFile(FIXTURE_B_PATH);
      const expectedParsed = await parseProfileB(buffer, { sheet: 'Công trình mẫu B' });

      const staged = await stageImport(pool, {
        buffer,
        fileName: 'profileB.synthetic.xlsx',
        profile: 'B',
        sheet: 'Công trình mẫu B',
        villageId,
        actor,
        uploadsDir: tmpUploadsDir,
      });
      expect(staged.reused).toBe(false);

      const committed = await commitImport(pool, staged.batch.id, actor);
      expect(committed.work.work_code).toMatch(/^CD-KT-[0-9]{3}$/);
      expect(committed.summary.sections).toBe(expectedParsed.qualityReport.sections);
      expect(committed.summary.narratives).toBe(expectedParsed.qualityReport.narratives);
      // B6 and B7 reference the same Drive ID in the same section+role (KV/gallery),
      // so unique (section_id, asset_id, role) collapses them to 7 distinct links (1 asset reused)
      expect(committed.summary.assetsCreated).toBe(7);
      expect(committed.summary.assetsReused).toBe(1);
      expect(committed.summary.links).toBe(7);

      const links = await listWorkMediaLinks(pool, committed.work.id);
      const coverLinks = links.filter((l) => l.role === 'cover');
      expect(coverLinks).toHaveLength(1);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('supports mapping edits (section_code, role, skip) while staged and rejects edits after commit or discard', async () => {
    const villageId = villageBySlug.get('ha-thai')!;
    const suffix = crypto.randomBytes(4).toString('hex');
    const buf = await buildXlsxBuffer((wb) => {
      const ws = wb.addWorksheet('Mapping Test');
      ws.getCell('A1').value = 'Hạng mục';
      ws.getCell('B1').value = 'Ảnh';
      ws.getCell('C1').value = 'Mô tả';

      ws.getCell('A2').value = 'Giới thiệu chung';
      ws.getCell('B2').value = `https://drive.google.com/file/d/SYNTHETIC_MAP_${suffix}_1/view`;
      ws.getCell('C2').value = 'Mô tả GT tổng hợp';

      ws.getCell('A3').value = 'Công trình';
      ws.getCell('B3').value = `https://drive.google.com/file/d/SYNTHETIC_MAP_${suffix}_2/view`;
      ws.getCell('C3').value = 'Ảnh bị đánh dấu skip';

      ws.getCell('B4').value = `https://drive.google.com/file/d/SYNTHETIC_MAP_${suffix}_3/view`;
      ws.getCell('C4').value = 'Ảnh sẽ chuyển vai trò evidence';
    });

    const staged = await stageImport(pool, {
      buffer: buf,
      fileName: `map-${suffix}.xlsx`,
      profile: 'B',
      sheet: 'Mapping Test',
      villageId,
      actor,
      uploadsDir: tmpUploadsDir,
    });

    const mediaItems = staged.items.filter((i) => i.item_kind === 'media_ref');
    expect(mediaItems).toHaveLength(3);

    // Invalid mapping rejected with 422
    await expect(
      updateItemMapping(pool, staged.batch.id, mediaItems[1].id, { role: 'not_a_role' }, actor),
    ).rejects.toMatchObject({ status: 422, code: 'invalid_mapping' });

    await expect(
      updateItemMapping(
        pool,
        staged.batch.id,
        mediaItems[1].id,
        { section_code: 'bad lowercase' },
        actor,
      ),
    ).rejects.toMatchObject({ status: 422, code: 'invalid_mapping' });

    // Skip mediaItems[1] and remap mediaItems[2] to role='evidence' on section 'GT'
    const skippedItem = await updateItemMapping(
      pool,
      staged.batch.id,
      mediaItems[1].id,
      { skip: true },
      actor,
    );
    expect(skippedItem.mapping.skip).toBe(true);

    const remappedItem = await updateItemMapping(
      pool,
      staged.batch.id,
      mediaItems[2].id,
      { section_code: 'GT', role: 'evidence' },
      actor,
    );
    expect(remappedItem.mapping).toMatchObject({ section_code: 'GT', role: 'evidence' });

    const committed = await commitImport(pool, staged.batch.id, actor);
    expect(committed.summary.skipped).toBe(1);
    expect(committed.summary.links).toBe(2);

    const links = await listWorkMediaLinks(pool, committed.work.id);
    expect(links.some((l) => l.role === 'evidence')).toBe(true);

    // Mapping edit after commit rejected (409 batch_not_staged)
    await expect(
      updateItemMapping(pool, staged.batch.id, mediaItems[0].id, { skip: true }, actor),
    ).rejects.toMatchObject({ status: 409, code: 'batch_not_staged' });

    // Discard test on a separate batch
    const discardBuf = await buildXlsxBuffer((wb) => {
      const ws = wb.addWorksheet('Discard Sheet');
      ws.getCell('A1').value = 'Hạng mục';
      ws.getCell('B1').value = 'Ảnh';
      ws.getCell('C1').value = 'Mô tả';
      ws.getCell('A2').value = 'Giới thiệu chung';
      ws.getCell('C2').value = `Nội dung sẽ bị huỷ ${suffix}`;
    });

    const stagedDiscard = await stageImport(pool, {
      buffer: discardBuf,
      fileName: `discard-${suffix}.xlsx`,
      profile: 'B',
      sheet: 'Discard Sheet',
      villageId,
      actor,
      uploadsDir: tmpUploadsDir,
    });

    const discarded = await discardImport(pool, stagedDiscard.batch.id, actor);
    expect(discarded.batch.status).toBe('discarded');

    const detail = await getImportBatchDetail(pool, stagedDiscard.batch.id);
    expect(detail.batch.status).toBe('discarded');

    // Committing a discarded batch fails with 409
    await expect(commitImport(pool, stagedDiscard.batch.id, actor)).rejects.toMatchObject({
      status: 409,
      code: 'batch_not_staged',
    });

    // Audit row for discard exists
    const discardAudit = await pool.query<{ action: string }>(
      `SELECT action FROM iam_audit_events WHERE target_id = $1 AND action = 'heritage_import.discard'`,
      [stagedDiscard.batch.id],
    );
    expect(discardAudit.rowCount).toBeGreaterThanOrEqual(1);
  });
});
