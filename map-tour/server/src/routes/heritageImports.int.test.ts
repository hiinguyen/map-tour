import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { env } from '../env.js';
import {
  captureHeritageTestSnapshot,
  cleanupHeritageTestArtifacts,
  type HeritageTestCleanupSnapshot,
} from '../heritageWorks/testCleanup.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function buildSyntheticXlsx(tag: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Kiến trúc công trình');
  ws.getCell('E1').value = `Dữ liệu tổng hợp HTTP (${tag})`;
  ws.getCell('A2').value = 'Hạng mục';
  ws.getCell('B2').value = 'Tiểu mục';
  ws.getCell('C2').value = 'text (kèm video thuyết minh)';
  ws.getCell('D2').value = 'Ảnh';
  ws.getCell('E2').value = 'Ảnh';
  ws.getCell('F2').value = 'text';

  ws.getCell('A3').value = 'Giới thiệu chung';
  ws.getCell('C3').value = 'Câu hỏi khảo sát HTTP?';
  ws.getCell('E3').value = `https://drive.google.com/file/d/SYNTHETIC_HTTP_${tag}_1/view`;
  ws.getCell('F3').value = `Văn bản tổng hợp HTTP (${tag}) — cao khoảng 5,9m`;

  ws.getCell('A4').value = 'Công trình';
  ws.getCell('B4').value = 'Mái';
  ws.getCell('E4').value = `https://drive.google.com/file/d/SYNTHETIC_HTTP_${tag}_1/view`;
  ws.getCell('F4').value = 'Ảnh dùng lại cùng Drive ID';

  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab);
}

function makeUploadForm(params: {
  buffer: Buffer;
  fileName?: string;
  mime?: string;
  profile?: string;
  sheet?: string;
  villageId?: string;
  resourceId?: string;
}): FormData {
  const form = new FormData();
  const blob = new Blob([new Uint8Array(params.buffer)], { type: params.mime ?? XLSX_MIME });
  form.append('file', blob, params.fileName ?? 'synthetic.xlsx');
  if (params.profile !== undefined) form.append('profile', params.profile);
  if (params.sheet !== undefined) form.append('sheet', params.sheet);
  if (params.villageId !== undefined) form.append('villageId', params.villageId);
  if (params.resourceId !== undefined) form.append('resourceId', params.resourceId);
  return form;
}

describe('WP 3.4.6 — Admin /api/v1/imports HTTP API (RBAC, village scope, lifecycle)', () => {
  let ctx: IamTestContext;
  let villageAId: string;
  let villageBId: string;
  let dataEditorVillageAToken: string;
  let contentModeratorGlobalToken: string;
  let ownerToken: string;
  let cleanupSnapshot: HeritageTestCleanupSnapshot;

  beforeAll(async () => {
    cleanupSnapshot = await captureHeritageTestSnapshot(pool);
    ctx = await startIamTestServer(pool);
    const vRes = await pool.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM villages WHERE slug IN ('phu-vinh', 'lang-uoc-le') ORDER BY slug ASC`,
    );
    const bySlug = new Map(vRes.rows.map((r) => [r.slug, r.id]));
    villageAId = bySlug.get('lang-uoc-le')!;
    villageBId = bySlug.get('phu-vinh')!;

    const editor = await ctx.createUserWithToken({
      prefix: 'imp.editor',
      adminGrant: {
        profileCode: 'DATA_EDITOR',
        scopeType: 'village',
        villageIds: [villageAId],
      },
    });
    dataEditorVillageAToken = editor.token;

    const moderator = await ctx.createUserWithToken({
      prefix: 'imp.mod',
      adminGrant: {
        profileCode: 'CONTENT_MODERATOR',
        scopeType: 'global',
      },
    });
    contentModeratorGlobalToken = moderator.token;

    const owner = await ctx.createUserWithToken({
      prefix: 'imp.owner',
      adminGrant: {
        profileCode: 'OWNER',
        scopeType: 'global',
      },
    });
    ownerToken = owner.token;
  });

  afterAll(async () => {
    await ctx.cleanup();
    const cleaned = await cleanupHeritageTestArtifacts(pool, cleanupSnapshot);
    expect(cleaned.remainingTourismResources).toBe(0);
    await pool.end();
  });

  it('enforces 401 unauthenticated, 403 legacy shared key, 403 CONTENT_MODERATOR cannot stage, and 404 out-of-scope village', async () => {
    const tag = crypto.randomBytes(4).toString('hex');
    const xlsxBuf = await buildSyntheticXlsx(tag);

    // 1. Unauthenticated -> 401
    const unauthRes = await fetch(`${ctx.baseUrl}/api/v1/imports`, {
      method: 'POST',
      body: makeUploadForm({
        buffer: xlsxBuf,
        profile: 'A',
        sheet: 'Kiến trúc công trình',
        villageId: villageAId,
      }),
    });
    expect(unauthRes.status).toBe(401);

    // 2. Legacy shared key (x-admin-key) -> 403 iam_session_required
    const legacyRes = await fetch(`${ctx.baseUrl}/api/v1/imports`, {
      method: 'POST',
      headers: { 'x-admin-key': env.adminImportKey! },
      body: makeUploadForm({
        buffer: xlsxBuf,
        profile: 'A',
        sheet: 'Kiến trúc công trình',
        villageId: villageAId,
      }),
    });
    expect(legacyRes.status).toBe(403);
    const legacyBody = (await legacyRes.json()) as { error?: { code?: string } };
    expect(legacyBody.error?.code).toBe('iam_session_required');

    // 3. CONTENT_MODERATOR (has resource.V/resource.A, NOT resource.C) -> 403 forbidden
    const modRes = await fetch(`${ctx.baseUrl}/api/v1/imports`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${contentModeratorGlobalToken}` },
      body: makeUploadForm({
        buffer: xlsxBuf,
        profile: 'A',
        sheet: 'Kiến trúc công trình',
        villageId: villageAId,
      }),
    });
    expect(modRes.status).toBe(403);
    const modBody = (await modRes.json()) as { error?: { code?: string } };
    expect(modBody.error?.code).toBe('forbidden');

    // 4. Village-A DATA_EDITOR trying to stage into Village B -> 403 out_of_scope
    const outScopeCreate = await fetch(`${ctx.baseUrl}/api/v1/imports`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dataEditorVillageAToken}` },
      body: makeUploadForm({
        buffer: xlsxBuf,
        profile: 'A',
        sheet: 'Kiến trúc công trình',
        villageId: villageBId,
      }),
    });
    expect(outScopeCreate.status).toBe(403);
    const outScopeCreateBody = (await outScopeCreate.json()) as { error?: { code?: string } };
    expect(outScopeCreateBody.error?.code).toBe('out_of_scope');

    // 5. OWNER stages a batch in Village B; Village-A DATA_EDITOR gets 404 (not leaking existence)
    const ownerStage = await fetch(`${ctx.baseUrl}/api/v1/imports`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}` },
      body: makeUploadForm({
        buffer: xlsxBuf,
        profile: 'A',
        sheet: 'Kiến trúc công trình',
        villageId: villageBId,
      }),
    });
    expect(ownerStage.status).toBe(201);
    const ownerStageJson = (await ownerStage.json()) as {
      batch: { id: string };
      items: Array<{ id: string }>;
    };
    const villageBBatchId = ownerStageJson.batch.id;
    const firstItemId = ownerStageJson.items[0].id;

    // Out-of-scope GET / PATCH / commit / discard all return 404 not_found
    const outGet = await fetch(`${ctx.baseUrl}/api/v1/imports/${villageBBatchId}`, {
      headers: { Authorization: `Bearer ${dataEditorVillageAToken}` },
    });
    expect(outGet.status).toBe(404);

    const outPatch = await fetch(
      `${ctx.baseUrl}/api/v1/imports/${villageBBatchId}/items/${firstItemId}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${dataEditorVillageAToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ skip: true }),
      },
    );
    expect(outPatch.status).toBe(404);

    const outCommit = await fetch(`${ctx.baseUrl}/api/v1/imports/${villageBBatchId}/commit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dataEditorVillageAToken}` },
    });
    expect(outCommit.status).toBe(404);

    const outDiscard = await fetch(`${ctx.baseUrl}/api/v1/imports/${villageBBatchId}/discard`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dataEditorVillageAToken}` },
    });
    expect(outDiscard.status).toBe(404);

    // CONTENT_MODERATOR (global resource.V) CAN read GET /api/v1/imports/:id, but CANNOT commit/discard/patch
    const modGet = await fetch(`${ctx.baseUrl}/api/v1/imports/${villageBBatchId}`, {
      headers: { Authorization: `Bearer ${contentModeratorGlobalToken}` },
    });
    expect(modGet.status).toBe(200);

    const modCommit = await fetch(`${ctx.baseUrl}/api/v1/imports/${villageBBatchId}/commit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${contentModeratorGlobalToken}` },
    });
    expect(modCommit.status).toBe(403);

    // Non-.xlsx upload rejected with 415 unsupported_media
    const badFileRes = await fetch(`${ctx.baseUrl}/api/v1/imports`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dataEditorVillageAToken}` },
      body: makeUploadForm({
        buffer: Buffer.from('not an xlsx'),
        fileName: 'notes.txt',
        mime: 'text/plain',
        profile: 'A',
        sheet: 'Kiến trúc công trình',
        villageId: villageAId,
      }),
    });
    expect(badFileRes.status).toBe(415);
    const badFileBody = (await badFileRes.json()) as { error?: { code?: string } };
    expect(badFileBody.error?.code).toBe('unsupported_media');
  });

  it('allows village-scoped DATA_EDITOR to stage, reuse, get, map, commit, idempotently re-commit, and discard within own village with audit events', async () => {
    const tag = crypto.randomBytes(4).toString('hex');
    const xlsxBuf = await buildSyntheticXlsx(tag);

    // 1. Stage
    const stage1 = await fetch(`${ctx.baseUrl}/api/v1/imports`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dataEditorVillageAToken}` },
      body: makeUploadForm({
        buffer: xlsxBuf,
        fileName: `http-${tag}.xlsx`,
        profile: 'A',
        sheet: 'Kiến trúc công trình',
        villageId: villageAId,
      }),
    });
    expect(stage1.status).toBe(201);
    const stage1Json = (await stage1.json()) as {
      batch: { id: string; status: string };
      items: Array<{ id: string; item_kind: string; mapping: Record<string, unknown> }>;
      reused: boolean;
    };
    expect(stage1Json.reused).toBe(false);
    expect(stage1Json.batch.status).toBe('staged');

    // 2. Re-stage identical file => 200 reused: true
    const stage2 = await fetch(`${ctx.baseUrl}/api/v1/imports`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dataEditorVillageAToken}` },
      body: makeUploadForm({
        buffer: xlsxBuf,
        fileName: `http-${tag}-copy.xlsx`,
        profile: 'A',
        sheet: 'Kiến trúc công trình',
        villageId: villageAId,
      }),
    });
    expect(stage2.status).toBe(200);
    const stage2Json = (await stage2.json()) as { batch: { id: string }; reused: boolean };
    expect(stage2Json.reused).toBe(true);
    expect(stage2Json.batch.id).toBe(stage1Json.batch.id);

    // 3. GET batch detail
    const detailRes = await fetch(`${ctx.baseUrl}/api/v1/imports/${stage1Json.batch.id}`, {
      headers: { Authorization: `Bearer ${dataEditorVillageAToken}` },
    });
    expect(detailRes.status).toBe(200);
    const detailJson = (await detailRes.json()) as {
      batch: { id: string };
      items: Array<{ id: string; item_kind: string }>;
      qualityReport: { duplicateRefs: unknown[] };
    };
    expect(detailJson.qualityReport.duplicateRefs).toHaveLength(1);

    // 4. PATCH item mapping
    const mediaItem = detailJson.items.find((i) => i.item_kind === 'media_ref')!;
    const patchRes = await fetch(
      `${ctx.baseUrl}/api/v1/imports/${stage1Json.batch.id}/items/${mediaItem.id}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${dataEditorVillageAToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ role: 'cover' }),
      },
    );
    expect(patchRes.status).toBe(200);
    const patchJson = (await patchRes.json()) as { item: { mapping: { role: string } } };
    expect(patchJson.item.mapping.role).toBe('cover');

    // 5. Commit
    const commit1 = await fetch(`${ctx.baseUrl}/api/v1/imports/${stage1Json.batch.id}/commit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dataEditorVillageAToken}` },
    });
    expect(commit1.status).toBe(200);
    const commit1Json = (await commit1.json()) as {
      batch: { status: string };
      work: { id: string; work_code: string };
      summary: { assetsCreated: number; assetsReused: number; links: number };
      alreadyCommitted: boolean;
    };
    expect(commit1Json.batch.status).toBe('committed');
    expect(commit1Json.alreadyCommitted).toBe(false);
    expect(commit1Json.work.work_code).toMatch(/^UL-KT-[0-9]{3}$/);
    expect(commit1Json.summary.assetsCreated).toBe(1);
    expect(commit1Json.summary.assetsReused).toBe(1);
    expect(commit1Json.summary.links).toBe(2);

    // 6. Re-commit idempotently
    const commit2 = await fetch(`${ctx.baseUrl}/api/v1/imports/${stage1Json.batch.id}/commit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dataEditorVillageAToken}` },
    });
    expect(commit2.status).toBe(200);
    const commit2Json = (await commit2.json()) as {
      work: { id: string };
      alreadyCommitted: boolean;
    };
    expect(commit2Json.alreadyCommitted).toBe(true);
    expect(commit2Json.work.id).toBe(commit1Json.work.id);

    // 7. Discard flow on another staged batch
    const discardTag = crypto.randomBytes(4).toString('hex');
    const discardBuf = await buildSyntheticXlsx(discardTag);
    const stageDiscard = await fetch(`${ctx.baseUrl}/api/v1/imports`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dataEditorVillageAToken}` },
      body: makeUploadForm({
        buffer: discardBuf,
        fileName: `discard-${discardTag}.xlsx`,
        profile: 'A',
        sheet: 'Kiến trúc công trình',
        villageId: villageAId,
      }),
    });
    expect(stageDiscard.status).toBe(201);
    const stageDiscardJson = (await stageDiscard.json()) as { batch: { id: string } };

    const discardRes = await fetch(
      `${ctx.baseUrl}/api/v1/imports/${stageDiscardJson.batch.id}/discard`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${dataEditorVillageAToken}` },
      },
    );
    expect(discardRes.status).toBe(200);
    const discardJson = (await discardRes.json()) as { batch: { status: string } };
    expect(discardJson.batch.status).toBe('discarded');

    // 8. Verify audit rows for stage, map, commit, discard
    const auditRows = await pool.query<{ action: string }>(
      `SELECT DISTINCT action
         FROM iam_audit_events
        WHERE target_id IN ($1, $2, $3)
          AND action LIKE 'heritage_import.%'`,
      [stage1Json.batch.id, mediaItem.id, stageDiscardJson.batch.id],
    );
    expect(auditRows.rows.map((r) => r.action).sort()).toEqual([
      'heritage_import.commit',
      'heritage_import.discard',
      'heritage_import.map',
      'heritage_import.stage',
    ]);
  });
});
