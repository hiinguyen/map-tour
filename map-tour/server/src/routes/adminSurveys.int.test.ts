import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';
import { env } from '../env.js';
import { createContribution, saveContribution, submitContribution } from '../survey/contributionService.js';
import { buildEvidenceFilePath, getIncomingUploadsDir } from '../survey/surveyStorage.js';

// Real 1x1 transparent PNG
const REAL_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

// Minimal valid PDF bytes
const REAL_PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n', 'ascii');

describe('Admin Survey Review & Edit API integration tests', () => {
  let server: http.Server;
  let baseUrl: string;
  let adminKey: string;
  let village1Id: string;
  let village2Id: string;
  let village1BuildingId: string;
  let village2BuildingId: string;
  const createdSurveyIds: string[] = [];

  beforeAll(async () => {
    const app = createApp();
    server = await new Promise<http.Server>((resolve, reject) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    adminKey = env.adminImportKey!;
    expect(adminKey).toBeTruthy();

    const villagesRes = await pool.query<{ id: string }>('SELECT id FROM villages ORDER BY created_at ASC LIMIT 1');
    village1Id = villagesRes.rows[0].id;

    const v2Res = await pool.query<{ id: string }>(
      `INSERT INTO villages (name, slug) VALUES ('Làng test 4.1', $1) RETURNING id`,
      [`lang-test-41-${crypto.randomBytes(4).toString('hex')}`],
    );
    village2Id = v2Res.rows[0].id;

    const b1Res = await pool.query<{ id: string }>(
      `INSERT INTO heritage_buildings (name, village_id) VALUES ('Công trình làng 1 (test 4.1)', $1) RETURNING id`,
      [village1Id],
    );
    village1BuildingId = b1Res.rows[0].id;

    const b2Res = await pool.query<{ id: string }>(
      `INSERT INTO heritage_buildings (name, village_id) VALUES ('Công trình làng 2 (test 4.1)', $1) RETURNING id`,
      [village2Id],
    );
    village2BuildingId = b2Res.rows[0].id;
  });

  afterAll(async () => {
    if (createdSurveyIds.length > 0) {
      await pool.query(
        `DELETE FROM media WHERE owner_entity_type = 'survey_records' AND owner_entity_id = ANY($1::uuid[])`,
        [createdSurveyIds],
      );
      await pool.query('DELETE FROM survey_records WHERE id = ANY($1::uuid[])', [createdSurveyIds]);
    }
    await pool.query('DELETE FROM heritage_buildings WHERE id = ANY($1::uuid[])', [
      [village1BuildingId, village2BuildingId],
    ]);
    await pool.query('DELETE FROM villages WHERE id = $1', [village2Id]);

    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    await pool.end();
  });

  function authHeaders(extra?: Record<string, string>): Record<string, string> {
    return { 'x-admin-key': adminKey, ...extra };
  }

  async function createDraftFixture(
    formKey: string,
    title: string,
    options?: {
      villageId?: string;
      contributorName?: string;
      contributorContact?: string;
    },
  ) {
    const created = await createContribution(pool, {
      formKey,
      villageId: options?.villageId ?? village1Id,
      title,
      contributorName: options?.contributorName ?? 'Người dân khảo sát',
      contributorContact: options?.contributorContact ?? '0909000111',
      consent: true,
    });
    createdSurveyIds.push(created.record.id);
    return created;
  }

  async function createSubmittedFixture(
    formKey: string,
    title: string,
    options?: {
      villageId?: string;
      answers?: Record<string, unknown>;
      restrictedAnswers?: Record<string, unknown>;
      contributorName?: string;
    },
  ) {
    const created = await createDraftFixture(formKey, title, {
      villageId: options?.villageId,
      contributorName: options?.contributorName,
    });
    let rev = created.record.revision;

    if (options?.answers || options?.restrictedAnswers) {
      const saved = await saveContribution(pool, created.record.id, created.token, {
        revision: rev,
        title,
        answers: options.answers ?? {},
        restrictedAnswers: options.restrictedAnswers ?? {},
      });
      rev = saved.revision;
    }

    const submitted = await submitContribution(pool, created.record.id, created.token, { revision: rev });
    return { record: submitted, token: created.token };
  }

  async function uploadAdminFile(
    recordId: string,
    fieldKey: string,
    bytes: Buffer,
    filename: string,
    mimeType: string,
  ) {
    const formData = new FormData();
    formData.append('file', new Blob([bytes], { type: mimeType }), filename);
    const res = await fetch(`${baseUrl}/api/admin/surveys/${recordId}/media?field=${encodeURIComponent(fieldKey)}`, {
      method: 'POST',
      headers: authHeaders(),
      body: formData,
    });
    const body = (await res.json()) as Record<string, unknown>;
    return { res, body };
  }

  it('rejects every admin survey endpoint with 401 without x-admin-key and removes old POST create/submit endpoints', async () => {
    const dummyId = crypto.randomUUID();
    const dummyMediaId = crypto.randomUUID();
    const endpoints: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/api/admin/resource-categories' },
      { method: 'GET', path: '/api/admin/surveys/forms' },
      { method: 'GET', path: '/api/admin/surveys' },
      { method: 'GET', path: `/api/admin/surveys/${dummyId}` },
      { method: 'PUT', path: `/api/admin/surveys/${dummyId}` },
      { method: 'PUT', path: `/api/admin/surveys/${dummyId}/categories` },
      { method: 'POST', path: `/api/admin/surveys/${dummyId}/review` },
      { method: 'GET', path: `/api/admin/surveys/${dummyId}/link-options` },
      { method: 'POST', path: `/api/admin/surveys/${dummyId}/media?field=anh_my_thuat` },
      { method: 'GET', path: `/api/admin/surveys/${dummyId}/media/${dummyMediaId}/file` },
      { method: 'DELETE', path: `/api/admin/surveys/${dummyId}/media/${dummyMediaId}` },
    ];

    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep.path}`, { method: ep.method });
      expect(res.status, `${ep.method} ${ep.path} must require admin key`).toBe(401);
    }

    // Old admin create endpoint is gone (401 without key, 404 with key)
    const oldCreateNoKey = await fetch(`${baseUrl}/api/admin/surveys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ formKey: 'san_pham', villageId: village1Id, title: 'Old create' }),
    });
    expect(oldCreateNoKey.status).toBe(401);

    const oldCreateWithKey = await fetch(`${baseUrl}/api/admin/surveys`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ formKey: 'san_pham', villageId: village1Id, title: 'Old create' }),
    });
    expect(oldCreateWithKey.status).toBe(404);

    // Old admin submit endpoint is gone (404 with key)
    const oldSubmitWithKey = await fetch(`${baseUrl}/api/admin/surveys/${dummyId}/submit`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: 1 }),
    });
    expect(oldSubmitWithKey.status).toBe(404);
  });

  it('returns all 5 registered forms without internalNote and 404s for missing/malformed IDs', async () => {
    const res = await fetch(`${baseUrl}/api/admin/surveys/forms`, { headers: authHeaders() });
    expect(res.status).toBe(200);
    const forms = (await res.json()) as Array<{ key: string; displayName: string }>;
    expect(forms.map((f) => f.key)).toEqual(['kien_truc', 'my_thuat', 'phi_vat_the', 'canh_quan', 'san_pham']);
    expect(forms.map((f) => f.displayName)).toEqual([
      'Di sản kiến trúc',
      'Mỹ thuật truyền thống',
      'Di sản phi vật thể',
      'Tổ hợp cảnh quan',
      'Sản phẩm làng nghề',
    ]);
    expect(JSON.stringify(forms)).not.toContain('internalNote');

    const notFoundUuid = await fetch(`${baseUrl}/api/admin/surveys/${crypto.randomUUID()}`, {
      headers: authHeaders(),
    });
    expect(notFoundUuid.status).toBe(404);

    const malformedId = await fetch(`${baseUrl}/api/admin/surveys/not-a-uuid`, {
      headers: authHeaders(),
    });
    expect(malformedId.status).toBe(404);
  });

  it('lists surveys with status/source/formKey/villageId filters and puts submitted records first by submitted_at desc', async () => {
    const draftRec = await createDraftFixture('canh_quan', 'Nháp cảnh quan', { villageId: village2Id });
    const subOlder = await createSubmittedFixture('san_pham', 'Sản phẩm gửi trước', { villageId: village1Id });
    await new Promise((r) => setTimeout(r, 25));
    const subNewer = await createSubmittedFixture('san_pham', 'Sản phẩm gửi sau', { villageId: village1Id });

    // Legacy source='admin' row inserted directly in DB to verify source filter
    const legacyAdminRes = await pool.query<{ id: string }>(
      `INSERT INTO survey_records (form_key, form_version, village_id, title, source)
       VALUES ('san_pham', '4.1.5-v1', $1, 'Hồ sơ nguồn admin', 'admin')
       RETURNING id`,
      [village1Id],
    );
    const legacyAdminId = legacyAdminRes.rows[0].id;
    createdSurveyIds.push(legacyAdminId);

    // Default ordering: submitted (newest first) before drafts/others
    const allRes = await fetch(`${baseUrl}/api/admin/surveys`, { headers: authHeaders() });
    expect(allRes.status).toBe(200);
    const allItems = (await allRes.json()) as Array<Record<string, unknown>>;

    const idxNewer = allItems.findIndex((i) => i.id === subNewer.record.id);
    const idxOlder = allItems.findIndex((i) => i.id === subOlder.record.id);
    const idxDraft = allItems.findIndex((i) => i.id === draftRec.record.id);
    const idxLegacy = allItems.findIndex((i) => i.id === legacyAdminId);
    expect(idxNewer).toBeGreaterThanOrEqual(0);
    expect(idxOlder).toBeGreaterThan(idxNewer);
    expect(idxDraft).toBeGreaterThan(idxOlder);
    expect(idxLegacy).toBeGreaterThan(idxOlder);

    for (const item of allItems) {
      expect(item).toHaveProperty('source');
      expect(item).toHaveProperty('contributorName');
      expect(item).toHaveProperty('reviewedAt');
      expect(item).not.toHaveProperty('answers');
      expect(item).not.toHaveProperty('restrictedAnswers');
      expect(item).not.toHaveProperty('media');
      expect(item).not.toHaveProperty('accessTokenHash');
      expect(item).not.toHaveProperty('access_token_hash');
    }

    // Filter by source=admin
    const adminSourceRes = await fetch(`${baseUrl}/api/admin/surveys?source=admin`, { headers: authHeaders() });
    expect(adminSourceRes.status).toBe(200);
    const adminSourceItems = (await adminSourceRes.json()) as Array<{ id: string; source: string }>;
    expect(adminSourceItems.some((i) => i.id === legacyAdminId)).toBe(true);
    expect(adminSourceItems.every((i) => i.source === 'admin')).toBe(true);

    // Filter by status=submitted & formKey & villageId
    const filteredRes = await fetch(
      `${baseUrl}/api/admin/surveys?formKey=san_pham&status=submitted&source=public&villageId=${village1Id}`,
      { headers: authHeaders() },
    );
    expect(filteredRes.status).toBe(200);
    const filtered = (await filteredRes.json()) as Array<{ id: string }>;
    expect(filtered.some((i) => i.id === subNewer.record.id)).toBe(true);
    expect(filtered.some((i) => i.id === draftRec.record.id)).toBe(false);

    // Invalid status / source -> 400
    const badStatus = await fetch(`${baseUrl}/api/admin/surveys?status=invalid`, { headers: authHeaders() });
    expect(badStatus.status).toBe(400);
    const badSource = await fetch(`${baseUrl}/api/admin/surveys?source=invalid`, { headers: authHeaders() });
    expect(badSource.status).toBe(400);
  });

  it('blocks admin PUT/review/media on drafts (409), allows editing submitted records while preserving submittedSnapshot, validates links & revisions', async () => {
    // 1. Draft cannot be edited, reviewed, or have media added by admin (D-4)
    const draft = await createDraftFixture('kien_truc', 'Nháp dân đang nhập');
    const draftId = draft.record.id;

    const putDraft = await fetch(`${baseUrl}/api/admin/surveys/${draftId}`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: 1, title: 'Admin cố sửa nháp' }),
    });
    expect(putDraft.status).toBe(409);

    const reviewDraft = await fetch(`${baseUrl}/api/admin/surveys/${draftId}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: 1, decision: 'approve' }),
    });
    expect(reviewDraft.status).toBe(409);

    const mediaDraft = await uploadAdminFile(
      draftId,
      'anh_tong_the_tu_cong_chinh',
      REAL_PNG_BYTES,
      'draft.png',
      'image/png',
    );
    expect(mediaDraft.res.status).toBe(409);

    // 2. Submitted record CAN be edited by admin, links verified, hidden fields stripped, snapshot preserved
    const submitted = await createSubmittedFixture('kien_truc', 'Đình cổ dân gửi', {
      villageId: village1Id,
      answers: {
        ten_cong_trinh: 'Đình gốc của người dân',
        the_loai_cong_trinh: { value: 'cong_cong' },
      },
      restrictedAnswers: {
        do_tuoi_nguoi_cap_thong_tin: 70,
      },
    });
    const id = submitted.record.id;
    let rev = submitted.record.revision;

    const putValid = await fetch(`${baseUrl}/api/admin/surveys/${id}`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        revision: rev,
        title: 'Đình cổ (quản trị biên tập)',
        villageId: village1Id,
        links: {
          heritageBuildingId: village1BuildingId,
          siteId: null,
          intangibleHeritageItemId: null,
          craftProductId: null,
        },
        answers: {
          ten_cong_trinh: '  Đình làng Ước Lễ (đã chuẩn hoá)  ',
          the_loai_cong_trinh: { value: 'cong_cong' },
          co_xep_hang_di_tich: false,
          nam_xep_hang: 1995, // hidden -> must be stripped
        },
        restrictedAnswers: {
          do_tuoi_nguoi_cap_thong_tin: 65,
        },
      }),
    });
    expect(putValid.status).toBe(200);
    const putValidBody = (await putValid.json()) as Record<string, unknown>;
    expect(putValidBody.revision).toBe(rev + 1);
    rev = putValidBody.revision as number;
    expect(putValidBody.answers).toEqual({
      ten_cong_trinh: 'Đình làng Ước Lễ (đã chuẩn hoá)',
      the_loai_cong_trinh: { value: 'cong_cong' },
      co_xep_hang_di_tich: false,
    });
    expect(putValidBody.restrictedAnswers).toEqual({ do_tuoi_nguoi_cap_thong_tin: 65 });
    expect((putValidBody.links as Record<string, unknown>).heritageBuildingId).toBe(village1BuildingId);

    // Snapshot preserves contributor's original values verbatim!
    const snapshot = putValidBody.submittedSnapshot as {
      title: string;
      answers: Record<string, unknown>;
      restrictedAnswers: Record<string, unknown>;
    };
    expect(snapshot).toMatchObject({
      title: 'Đình cổ dân gửi',
      answers: {
        ten_cong_trinh: 'Đình gốc của người dân',
        the_loai_cong_trinh: { value: 'cong_cong' },
      },
      restrictedAnswers: {
        do_tuoi_nguoi_cap_thong_tin: 70,
      },
    });

    // Events do NOT contain snapshot and record admin_edited
    const events = putValidBody.events as Array<Record<string, unknown>>;
    expect(events.map((e) => e.action)).toEqual(['created', 'saved', 'submitted', 'admin_edited']);
    for (const ev of events) {
      expect(ev).not.toHaveProperty('snapshot');
    }

    // Link options scoped to village1
    const linkOptsRes = await fetch(`${baseUrl}/api/admin/surveys/${id}/link-options`, { headers: authHeaders() });
    expect(linkOptsRes.status).toBe(200);
    const linkOpts = (await linkOptsRes.json()) as { buildings: Array<{ id: string }> };
    expect(linkOpts.buildings.some((b) => b.id === village1BuildingId)).toBe(true);
    expect(linkOpts.buildings.some((b) => b.id === village2BuildingId)).toBe(false);

    // Invalid PUTs -> 400 and DB unchanged
    const invalidCases = [
      {
        name: 'unknown field',
        payload: { revision: rev, title: 'Đình', answers: { fake_key: 'x' }, restrictedAnswers: {} },
      },
      {
        name: 'wrong bucket',
        payload: { revision: rev, title: 'Đình', answers: { do_tuoi_nguoi_cap_thong_tin: 50 }, restrictedAnswers: {} },
      },
      {
        name: 'bad option',
        payload: {
          revision: rev,
          title: 'Đình',
          answers: { the_loai_cong_trinh: { value: 'khong_hop_le' } },
          restrictedAnswers: {},
        },
      },
      {
        name: 'U+0000 string',
        payload: { revision: rev, title: 'Đình', answers: { ten_cong_trinh: 'Đình\u0000làng' }, restrictedAnswers: {} },
      },
      {
        name: 'other-village link',
        payload: {
          revision: rev,
          title: 'Đình',
          links: { heritageBuildingId: village2BuildingId },
          answers: {},
          restrictedAnswers: {},
        },
      },
    ];
    for (const c of invalidCases) {
      const badRes = await fetch(`${baseUrl}/api/admin/surveys/${id}`, {
        method: 'PUT',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify(c.payload),
      });
      expect(badRes.status, `Case "${c.name}" must return 400`).toBe(400);
    }

    // Stale revision -> 409
    const staleRes = await fetch(`${baseUrl}/api/admin/surveys/${id}`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: 1, title: 'Stale', answers: {}, restrictedAnswers: {} }),
    });
    expect(staleRes.status).toBe(409);
  });

  it('enforces review rules: note required for return/reject, submit validation on approve (422), and read-only after approve/reject', async () => {
    const submitted = await createSubmittedFixture('my_thuat', 'Tranh thờ khảo sát', {
      answers: {
        loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
        vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
        loai_hinh: { value: 'hoi_hoa' },
        loai_hinh_chi_tiet: { value: 'tranh_tho' },
      },
    });
    const id = submitted.record.id;
    let rev = submitted.record.revision;

    // return without note -> 400 note_required (stateless input validation runs before DB lock); blank note -> 400
    const returnNoNote = await fetch(`${baseUrl}/api/admin/surveys/${id}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, decision: 'return' }),
    });
    expect(returnNoNote.status).toBe(400);
    expect(((await returnNoNote.json()) as { code?: string }).code).toBe('note_required');

    const rejectBlankNote = await fetch(`${baseUrl}/api/admin/surveys/${id}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, decision: 'reject', note: '   ' }),
    });
    expect(rejectBlankNote.status).toBe(400);

    // Assign a primary category first so we verify form-required validation on approve (CR-02 primary check is tested separately)
    const setPrimary = await fetch(`${baseUrl}/api/admin/surveys/${id}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, primary: '1.1.2.1', secondary: [] }),
    });
    expect(setPrimary.status).toBe(200);
    rev = ((await setPrimary.json()) as { revision: number }).revision;

    // If admin blanks out a requiredOnSubmit field via PUT (draft mode), approve must fail with 422!
    const clearRequired = await fetch(`${baseUrl}/api/admin/surveys/${id}`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        revision: rev,
        title: 'Tranh thờ khảo sát',
        answers: {},
        restrictedAnswers: {},
      }),
    });
    expect(clearRequired.status).toBe(200);
    rev = ((await clearRequired.json()) as { revision: number }).revision;

    const approveIncomplete = await fetch(`${baseUrl}/api/admin/surveys/${id}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, decision: 'approve' }),
    });
    expect(approveIncomplete.status).toBe(422);

    // Restore required fields then approve -> 200
    const restoreRequired = await fetch(`${baseUrl}/api/admin/surveys/${id}`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        revision: rev,
        title: 'Tranh thờ khảo sát',
        answers: {
          loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
          vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
          loai_hinh: { value: 'hoi_hoa' },
          loai_hinh_chi_tiet: { value: 'tranh_tho' },
        },
        restrictedAnswers: {},
      }),
    });
    expect(restoreRequired.status).toBe(200);
    rev = ((await restoreRequired.json()) as { revision: number }).revision;

    // Stale revision on review -> 409
    const staleReview = await fetch(`${baseUrl}/api/admin/surveys/${id}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: 1, decision: 'approve' }),
    });
    expect(staleReview.status).toBe(409);

    const approveOk = await fetch(`${baseUrl}/api/admin/surveys/${id}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, decision: 'approve' }),
    });
    expect(approveOk.status).toBe(200);
    const approvedBody = (await approveOk.json()) as Record<string, unknown>;
    expect(approvedBody.status).toBe('approved');
    expect(approvedBody.reviewedAt).toBeTruthy();
    expect(approvedBody.reviewNote).toBeNull();
    rev = approvedBody.revision as number;

    // Re-reviewing an approved record -> 409
    const reReview = await fetch(`${baseUrl}/api/admin/surveys/${id}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, decision: 'reject', note: 'Đổi ý' }),
    });
    expect(reReview.status).toBe(409);
  });

  it('handles admin private evidence upload/download/delete on submitted records, magic bytes, maxItems, >20MB 413, restricted bucket & non-public path', async () => {
    const myThuat = await createSubmittedFixture('my_thuat', 'Kiểm thử ảnh mỹ thuật (chờ duyệt)', {
      answers: {
        loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
        vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
        loai_hinh: { value: 'hoi_hoa' },
        loai_hinh_chi_tiet: { value: 'tranh_tho' },
      },
    });
    const myThuatId = myThuat.record.id;

    // 1. Upload real 1x1 PNG -> 201, GET file returns identical bytes + security headers
    const up1 = await uploadAdminFile(myThuatId, 'anh_my_thuat', REAL_PNG_BYTES, 'Ảnh đình 1.png', 'image/png');
    expect(up1.res.status).toBe(201);
    const media1 = up1.body.media as { id: string; url: string; kind: string; field: string; caption: string };
    expect(media1.kind).toBe('anh');
    expect(media1.field).toBe('anh_my_thuat');
    expect(media1.caption).toBe('Ảnh đình 1.png');

    const dlRes = await fetch(`${baseUrl}${media1.url}`, { headers: authHeaders() });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-type')).toBe('image/png');
    expect(dlRes.headers.get('content-disposition')).toContain('inline;');
    expect(dlRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(dlRes.headers.get('cache-control')).toBe('private, no-store');
    expect(Buffer.from(await dlRes.arrayBuffer()).equals(REAL_PNG_BYTES)).toBe(true);

    // 2. Stored file is NOT reachable via public /api/uploads
    const publicProbe1Auth = await fetch(`${baseUrl}/api/uploads/${myThuatId}/${media1.id}`, {
      headers: authHeaders(),
    });
    expect(publicProbe1Auth.status).toBe(404);

    // 3. Spoofed bytes -> 400 and no leftover files
    const incomingDir = getIncomingUploadsDir(env.surveyUploadsDir);
    const recDir = path.dirname(buildEvidenceFilePath(env.surveyUploadsDir, myThuatId, media1.id));
    const recFilesBefore = await fs.readdir(recDir);

    const spoof = await uploadAdminFile(
      myThuatId,
      'anh_my_thuat',
      Buffer.from('not really a png', 'utf-8'),
      'spoof.png',
      'image/png',
    );
    expect(spoof.res.status).toBe(400);
    expect(await fs.readdir(incomingDir)).toEqual([]);
    expect(await fs.readdir(recDir)).toEqual(recFilesBefore);

    // 4. PDF into images field -> 400
    const pdfIntoImg = await uploadAdminFile(myThuatId, 'anh_my_thuat', REAL_PDF_BYTES, 'doc.pdf', 'application/pdf');
    expect(pdfIntoImg.res.status).toBe(400);

    // 5. 5th image into anh_my_thuat (maxItems 4) -> 422
    for (let i = 2; i <= 4; i += 1) {
      const up = await uploadAdminFile(myThuatId, 'anh_my_thuat', REAL_PNG_BYTES, `img${i}.png`, 'image/png');
      expect(up.res.status).toBe(201);
    }
    const up5 = await uploadAdminFile(myThuatId, 'anh_my_thuat', REAL_PNG_BYTES, 'img5.png', 'image/png');
    expect(up5.res.status).toBe(422);

    // 6. PDF into restricted documents field (san_pham.minh_chung_doanh_thu) -> 201 in restrictedAnswers only
    const sanPham = await createSubmittedFixture('san_pham', 'Kiểm thử minh chứng doanh thu');
    const sanPhamId = sanPham.record.id;
    const pdfUp = await uploadAdminFile(
      sanPhamId,
      'minh_chung_doanh_thu',
      REAL_PDF_BYTES,
      'bao-cao-doanh-thu.pdf',
      'application/pdf',
    );
    expect(pdfUp.res.status).toBe(201);
    const pdfMedia = pdfUp.body.media as { id: string; kind: string };
    expect(pdfMedia.kind).toBe('tai_lieu');

    const spGet = await fetch(`${baseUrl}/api/admin/surveys/${sanPhamId}`, { headers: authHeaders() });
    const spBody = (await spGet.json()) as {
      answers: Record<string, unknown>;
      restrictedAnswers: Record<string, unknown>;
    };
    expect(spBody.restrictedAnswers.minh_chung_doanh_thu).toEqual([pdfMedia.id]);
    expect(spBody.answers).not.toHaveProperty('minh_chung_doanh_thu');

    // 7. >20 MB payload -> 413
    const oversizeBuf = Buffer.alloc(20 * 1024 * 1024 + 1024, 0x20);
    oversizeBuf.write('%PDF-1.4\n', 0, 'ascii');
    const oversizeRes = await uploadAdminFile(
      sanPhamId,
      'minh_chung_doanh_thu',
      oversizeBuf,
      'huge.pdf',
      'application/pdf',
    );
    expect(oversizeRes.res.status).toBe(413);

    // 8. Delete media -> 200, file gone from disk, GET file -> 404
    const storedPdfPath = buildEvidenceFilePath(env.surveyUploadsDir, sanPhamId, pdfMedia.id);
    await expect(fs.stat(storedPdfPath)).resolves.toBeTruthy();

    const delRes = await fetch(`${baseUrl}/api/admin/surveys/${sanPhamId}/media/${pdfMedia.id}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    expect(delRes.status).toBe(200);
    await expect(fs.stat(storedPdfPath)).rejects.toThrow();

    const dlAfterDel = await fetch(`${baseUrl}/api/admin/surveys/${sanPhamId}/media/${pdfMedia.id}/file`, {
      headers: authHeaders(),
    });
    expect(dlAfterDel.status).toBe(404);
  });

  it('serves resource categories catalogue + suggestions, enforces category validation/lifecycle/approval rules, records events once per change, and filters list by leaf or branch', async () => {
    // 1. GET /api/admin/resource-categories requires admin key and returns 49 nodes / 36 leaves + suggestions
    const noKeyCatRes = await fetch(`${baseUrl}/api/admin/resource-categories`);
    expect(noKeyCatRes.status).toBe(401);

    const catListRes = await fetch(`${baseUrl}/api/admin/resource-categories`, { headers: authHeaders() });
    expect(catListRes.status).toBe(200);
    const catListBody = (await catListRes.json()) as {
      categories: Array<{
        code: string;
        parentCode: string | null;
        level: number;
        name: string;
        examples: string | null;
        sortOrder: number;
        isLeaf: boolean;
        path: string[];
      }>;
      suggestions: Record<string, string[]>;
    };
    expect(catListBody.categories).toHaveLength(49);
    expect(catListBody.categories.filter((c) => c.isLeaf)).toHaveLength(36);

    const religious = catListBody.categories.find((c) => c.code === '1.1.1.1');
    expect(religious).toEqual({
      code: '1.1.1.1',
      parentCode: '1.1.1',
      level: 4,
      name: 'Công trình tôn giáo tín ngưỡng',
      examples: 'đình, chùa, đền, miếu, văn chỉ, nhà thờ họ…',
      sortOrder: 1,
      isLeaf: true,
      isActive: true,
      isSelectable: true,
      selectable: true,
      origin: 'standard',
      usageCount: 0,
      branchUsageCount: 0,
      revision: 1,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
      path: [
        'Tài nguyên du lịch văn hóa',
        'Văn hóa vật thể',
        'Di sản kiến trúc, không gian và sản xuất',
        'Công trình tôn giáo tín ngưỡng',
      ],
    });
    expect(catListBody.suggestions.kien_truc).toEqual(['1.1.1.1', '1.1.1.2', '1.1.1.3', '1.1.1.4']);
    expect(catListBody.suggestions.my_thuat).toEqual(['1.1.2.1', '1.1.2.2', '1.1.2.3', '1.1.2.4', '1.1.2.5', '1.1.2.6']);
    expect(catListBody.suggestions.phi_vat_the).toHaveLength(20);
    expect(catListBody.suggestions.canh_quan).toEqual(['1.1.1.5', '2.1', '2.2', '2.3.1', '2.3.2', '2.3.3']);
    expect(catListBody.suggestions.san_pham).toEqual(['1.2.3.2', '1.2.4.1']);

    // 2. Draft record cannot be categorized -> 409 not_reviewable
    const draft = await createDraftFixture('kien_truc', 'Nháp không được phân loại');
    const catDraftRes = await fetch(`${baseUrl}/api/admin/surveys/${draft.record.id}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: draft.record.revision, primary: '1.1.1.1', secondary: [] }),
    });
    expect(catDraftRes.status).toBe(409);
    expect((await catDraftRes.json()).code).toBe('not_reviewable');

    // 3. Submitted record: GET includes empty categories + suggestedCategoryCodes
    const rec = await createSubmittedFixture('kien_truc', 'Đình cổ phân loại CR-02', {
      answers: {
        ten_cong_trinh: 'Đình cổ phân loại CR-02',
        the_loai_cong_trinh: { value: 'cong_cong' },
      },
    });
    const id = rec.record.id;
    let rev = rec.record.revision;

    const getInitialRes = await fetch(`${baseUrl}/api/admin/surveys/${id}`, { headers: authHeaders() });
    expect(getInitialRes.status).toBe(200);
    const getInitial = (await getInitialRes.json()) as Record<string, unknown>;
    expect(getInitial.categories).toEqual({ primary: null, secondary: [] });
    expect(getInitial.suggestedCategoryCodes).toEqual(['1.1.1.1', '1.1.1.2', '1.1.1.3', '1.1.1.4']);

    // 4. Approve WITHOUT primary -> 422 category_required, status & revision unchanged
    const approveNoCat = await fetch(`${baseUrl}/api/admin/surveys/${id}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, decision: 'approve' }),
    });
    expect(approveNoCat.status).toBe(422);
    expect(await approveNoCat.json()).toEqual({
      code: 'category_required',
      error: 'Cần chọn danh mục tài nguyên chính trước khi duyệt.',
    });

    const afterFailedApprove = (await (await fetch(`${baseUrl}/api/admin/surveys/${id}`, { headers: authHeaders() })).json()) as {
      status: string;
      revision: number;
    };
    expect(afterFailedApprove.status).toBe('submitted');
    expect(afterFailedApprove.revision).toBe(rev);

    // 5. Validation errors -> 400 with field errors, revision unchanged
    const invalidCategoryPayloads: Array<{ name: string; body: Record<string, unknown> }> = [
      { name: 'unknown primary code', body: { revision: rev, primary: '9.9.9', secondary: [] } },
      { name: 'unknown secondary code', body: { revision: rev, primary: '1.1.1.1', secondary: ['9.9.9'] } },
      { name: 'non-leaf primary code', body: { revision: rev, primary: '1.1.1', secondary: [] } },
      { name: 'non-leaf secondary code', body: { revision: rev, primary: '1.1.1.1', secondary: ['2.3'] } },
      { name: 'primary duplicated in secondary', body: { revision: rev, primary: '1.1.1.1', secondary: ['1.1.1.1'] } },
      {
        name: 'duplicate within secondary',
        body: { revision: rev, primary: '1.1.1.1', secondary: ['1.1.1.5', '1.1.1.5'] },
      },
      {
        name: 'more than 3 secondary',
        body: { revision: rev, primary: '1.1.1.1', secondary: ['1.1.1.5', '2.1', '2.2', '2.3.3'] },
      },
      { name: 'secondary without primary', body: { revision: rev, primary: null, secondary: ['2.1'] } },
      { name: 'invalid primary type', body: { revision: rev, primary: 1111, secondary: [] } },
      { name: 'invalid secondary type', body: { revision: rev, primary: '1.1.1.1', secondary: '2.1' } },
    ];

    for (const tc of invalidCategoryPayloads) {
      const badRes = await fetch(`${baseUrl}/api/admin/surveys/${id}/categories`, {
        method: 'PUT',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify(tc.body),
      });
      expect(badRes.status, `Case "${tc.name}" must return 400`).toBe(400);
      const badBody = (await badRes.json()) as { errors?: unknown[] };
      expect(Array.isArray(badBody.errors), `Case "${tc.name}" must include errors[]`).toBe(true);
      expect((badBody.errors ?? []).length).toBeGreaterThan(0);
    }

    // Stale revision -> 409
    const staleCatRes = await fetch(`${baseUrl}/api/admin/surveys/${id}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev + 99, primary: '1.1.1.1', secondary: [] }),
    });
    expect(staleCatRes.status).toBe(409);
    expect((await staleCatRes.json()).code).toBe('revision_conflict');

    // 6. Set primary + 3 secondary -> 200, revision+1, categorized event recorded once with DB snapshot
    const setRes = await fetch(`${baseUrl}/api/admin/surveys/${id}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        revision: rev,
        primary: '1.1.1.1',
        secondary: ['2.3.3', '1.1.1.5', '2.1'],
      }),
    });
    expect(setRes.status).toBe(200);
    const setBody = (await setRes.json()) as {
      revision: number;
      categories: {
        primary: { code: string; name: string; path: string[] } | null;
        secondary: Array<{ code: string; name: string; path: string[] }>;
      };
      events: Array<Record<string, unknown>>;
    };
    expect(setBody.revision).toBe(rev + 1);
    rev = setBody.revision;
    expect(setBody.categories.primary).toEqual({
      code: '1.1.1.1',
      name: 'Công trình tôn giáo tín ngưỡng',
      path: [
        'Tài nguyên du lịch văn hóa',
        'Văn hóa vật thể',
        'Di sản kiến trúc, không gian và sản xuất',
        'Công trình tôn giáo tín ngưỡng',
      ],
    });
    expect(setBody.categories.secondary.map((s) => s.code)).toEqual(['1.1.1.5', '2.1', '2.3.3']);

    const catEvents1 = setBody.events.filter((e) => e.action === 'categorized');
    expect(catEvents1).toHaveLength(1);
    expect(catEvents1[0].actor).toBe('admin');
    expect(String(catEvents1[0].note)).toContain('1.1.1.1');
    expect(catEvents1[0]).not.toHaveProperty('snapshot');

    const dbEventSnap = await pool.query<{ snapshot: Record<string, unknown> }>(
      `SELECT snapshot FROM survey_record_events WHERE record_id = $1 AND action = 'categorized'`,
      [id],
    );
    expect(dbEventSnap.rows).toHaveLength(1);
    expect(dbEventSnap.rows[0].snapshot).toEqual({
      primary: '1.1.1.1',
      secondary: ['1.1.1.5', '2.1', '2.3.3'],
    });

    // 7. No-op save (same set, different order) -> 200, revision unchanged, no new event; stale revision still -> 409
    const noopStale = await fetch(`${baseUrl}/api/admin/surveys/${id}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev - 1, primary: '1.1.1.1', secondary: ['2.1', '2.3.3', '1.1.1.5'] }),
    });
    expect(noopStale.status).toBe(409);

    const noopRes = await fetch(`${baseUrl}/api/admin/surveys/${id}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, primary: '1.1.1.1', secondary: ['2.1', '2.3.3', '1.1.1.5'] }),
    });
    expect(noopRes.status).toBe(200);
    const noopBody = (await noopRes.json()) as { revision: number; events: Array<{ action: string }> };
    expect(noopBody.revision).toBe(rev);
    expect(noopBody.events.filter((e) => e.action === 'categorized')).toHaveLength(1);

    // 8. Approve WITH primary -> 200
    const approveOk = await fetch(`${baseUrl}/api/admin/surveys/${id}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, decision: 'approve' }),
    });
    expect(approveOk.status).toBe(200);
    const approvedBody = (await approveOk.json()) as { status: string; revision: number };
    expect(approvedBody.status).toBe('approved');
    rev = approvedBody.revision;

    // 9. Clearing primary on approved -> 400 category_required; DB unchanged
    const clearApproved = await fetch(`${baseUrl}/api/admin/surveys/${id}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, primary: null, secondary: [] }),
    });
    expect(clearApproved.status).toBe(400);
    const clearApprovedBody = (await clearApproved.json()) as { code?: string; errors?: unknown[] };
    expect(clearApprovedBody.code).toBe('category_required');
    expect(Array.isArray(clearApprovedBody.errors)).toBe(true);

    // 10. Changing categories AFTER approve IS allowed (records second categorized event), while content PUT stays 409
    const changeAfterApprove = await fetch(`${baseUrl}/api/admin/surveys/${id}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, primary: '1.1.1.3', secondary: ['2.3.3'] }),
    });
    expect(changeAfterApprove.status).toBe(200);
    const changedBody = (await changeAfterApprove.json()) as {
      revision: number;
      status: string;
      categories: { primary: { code: string } | null; secondary: Array<{ code: string }> };
      events: Array<{ action: string }>;
    };
    expect(changedBody.status).toBe('approved');
    expect(changedBody.revision).toBe(rev + 1);
    expect(changedBody.categories.primary?.code).toBe('1.1.1.3');
    expect(changedBody.categories.secondary.map((s) => s.code)).toEqual(['2.3.3']);
    expect(changedBody.events.filter((e) => e.action === 'categorized')).toHaveLength(2);
    rev = changedBody.revision;

    const editContentAfterApprove = await fetch(`${baseUrl}/api/admin/surveys/${id}`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, title: 'Không được sửa nội dung sau duyệt' }),
    });
    expect(editContentAfterApprove.status).toBe(409);

    // 11. Return (for source='admin') and reject do NOT require a primary category, and categorizing is allowed in returned/rejected too
    const adminReturnRes = await pool.query<{ id: string; revision: number }>(
      `INSERT INTO survey_records (form_key, form_version, village_id, title, source, status, submitted_at, answers)
       VALUES ('phi_vat_the', '4.1.3-v1', $1, 'Lễ hội chờ trả lại (nguồn admin)', 'admin', 'submitted', now(), $2::jsonb)
       RETURNING id, revision`,
      [village1Id, JSON.stringify({ loai_hinh_di_san_cap_1: { value: 'le_hoi_truyen_thong' } })],
    );
    const recReturn = { record: adminReturnRes.rows[0] };
    createdSurveyIds.push(recReturn.record.id);
    const doReturn = await fetch(`${baseUrl}/api/admin/surveys/${recReturn.record.id}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: recReturn.record.revision, decision: 'return', note: 'Bổ sung ngày tổ chức' }),
    });
    expect(doReturn.status).toBe(200);
    const returnedRev = ((await doReturn.json()) as { revision: number }).revision;

    const catReturned = await fetch(`${baseUrl}/api/admin/surveys/${recReturn.record.id}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: returnedRev, primary: '1.2.1.1', secondary: ['1.2.2.1'] }),
    });
    expect(catReturned.status).toBe(200);

    const recReject = await createSubmittedFixture('san_pham', 'Sản phẩm chờ từ chối');
    const doReject = await fetch(`${baseUrl}/api/admin/surveys/${recReject.record.id}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: recReject.record.revision, decision: 'reject', note: 'Trùng hồ sơ' }),
    });
    expect(doReject.status).toBe(200);
    const rejectedRev = ((await doReject.json()) as { revision: number }).revision;

    const catRejected = await fetch(`${baseUrl}/api/admin/surveys/${recReject.record.id}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rejectedRev, primary: '1.2.3.2', secondary: [] }),
    });
    expect(catRejected.status).toBe(200);
    const rejectedRev2 = ((await catRejected.json()) as { revision: number }).revision;

    // Clearing primary on non-approved record IS allowed
    const clearRejected = await fetch(`${baseUrl}/api/admin/surveys/${recReject.record.id}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rejectedRev2, primary: null, secondary: [] }),
    });
    expect(clearRejected.status).toBe(200);
    expect(((await clearRejected.json()) as { categories: { primary: unknown; secondary: unknown[] } }).categories).toEqual({
      primary: null,
      secondary: [],
    });

    // 12. List DTO includes primaryCategory; filter by leaf, by branch (primary OR secondary, no duplicates), invalid -> 400
    const filterBranch12Res = await fetch(`${baseUrl}/api/admin/surveys?category=1.2`, { headers: authHeaders() });
    expect(filterBranch12Res.status).toBe(200);
    const branch12Items = (await filterBranch12Res.json()) as Array<{
      id: string;
      primaryCategory: { code: string; name: string; path: string[] } | null;
    }>;
    // recReturn has both primary 1.2.1.1 and secondary 1.2.2.1 under 1.2 -> must appear ONCE
    expect(branch12Items.filter((item) => item.id === recReturn.record.id)).toHaveLength(1);
    expect(branch12Items.some((item) => item.id === id)).toBe(false);
    expect(branch12Items.some((item) => item.id === recReject.record.id)).toBe(false);

    const recReturnSummary = branch12Items.find((item) => item.id === recReturn.record.id);
    expect(recReturnSummary?.primaryCategory).toEqual({
      code: '1.2.1.1',
      name: 'Lễ hội',
      path: [
        'Tài nguyên du lịch văn hóa',
        'Văn hóa phi vật thể',
        'Lễ hội, tín ngưỡng và tập quán xã hội',
        'Lễ hội',
      ],
    });

    // Filter by exact secondary leaf (2.3.3 on `id`) and branch `2`
    const filterLeafSecRes = await fetch(`${baseUrl}/api/admin/surveys?category=2.3.3`, { headers: authHeaders() });
    expect(filterLeafSecRes.status).toBe(200);
    const leafSecItems = (await filterLeafSecRes.json()) as Array<{
      id: string;
      primaryCategory: { code: string } | null;
    }>;
    expect(leafSecItems.some((item) => item.id === id)).toBe(true);
    expect(leafSecItems.find((item) => item.id === id)?.primaryCategory?.code).toBe('1.1.1.3');
    expect(leafSecItems.some((item) => item.id === recReturn.record.id)).toBe(false);

    const filterBranch2Res = await fetch(`${baseUrl}/api/admin/surveys?category=2`, { headers: authHeaders() });
    expect(filterBranch2Res.status).toBe(200);
    const branch2Items = (await filterBranch2Res.json()) as Array<{ id: string }>;
    expect(branch2Items.some((item) => item.id === id)).toBe(true);

    // Uncategorized records have primaryCategory: null in list
    const allRes = await fetch(`${baseUrl}/api/admin/surveys`, { headers: authHeaders() });
    const allItems = (await allRes.json()) as Array<{ id: string; primaryCategory: unknown }>;
    expect(allItems.find((item) => item.id === draft.record.id)?.primaryCategory).toBeNull();

    // Invalid category query filters -> 400
    for (const badCat of ['abc', '0.1', '1..2', '1.2.', '1.%', "' OR 1=1 --"]) {
      const res = await fetch(`${baseUrl}/api/admin/surveys?category=${encodeURIComponent(badCat)}`, {
        headers: authHeaders(),
      });
      expect(res.status, `Filter ?category=${badCat} must return 400`).toBe(400);
    }
  });

  it('CR-02 Q3-B: allows contributor submit with khong_ro, blocks admin approve with 422 required_on_approve, and approves once admin resolves real values', async () => {
    // 1. Contributor submits my_thuat with khong_ro for loai_hinh & loai_hinh_chi_tiet -> succeeds
    const mtSubmitted = await createSubmittedFixture('my_thuat', 'Tranh cổ chưa rõ phân loại (Q3-B)', {
      answers: {
        loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
        vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
        loai_hinh: { value: 'khong_ro' },
        loai_hinh_chi_tiet: { value: 'khong_ro' },
      },
    });
    const mtId = mtSubmitted.record.id;
    let mtRev = mtSubmitted.record.revision;

    // Assign primary resource category first (AT-41-17)
    const setMtCat = await fetch(`${baseUrl}/api/admin/surveys/${mtId}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: mtRev, primary: '1.1.2.1', secondary: [] }),
    });
    expect(setMtCat.status).toBe(200);
    mtRev = ((await setMtCat.json()) as { revision: number }).revision;

    // Admin approve with khong_ro -> 422 listing both fields, status unchanged
    const approveUnknownMt = await fetch(`${baseUrl}/api/admin/surveys/${mtId}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: mtRev, decision: 'approve' }),
    });
    expect(approveUnknownMt.status).toBe(422);
    const approveUnknownBody = (await approveUnknownMt.json()) as {
      errors: Array<{ field: string; code: string; message: string }>;
    };
    expect(approveUnknownBody.errors.map((e) => [e.field, e.code])).toEqual([
      ['loai_hinh', 'required_on_approve'],
      ['loai_hinh_chi_tiet', 'required_on_approve'],
    ]);

    const mtStillSubmitted = (await (
      await fetch(`${baseUrl}/api/admin/surveys/${mtId}`, { headers: authHeaders() })
    ).json()) as { status: string; revision: number };
    expect(mtStillSubmitted.status).toBe('submitted');
    expect(mtStillSubmitted.revision).toBe(mtRev);

    // Admin edits real values -> approve succeeds 200
    const adminFixMt = await fetch(`${baseUrl}/api/admin/surveys/${mtId}`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        revision: mtRev,
        title: 'Tranh cổ đã xác định phân loại (Q3-B)',
        answers: {
          loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
          vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
          loai_hinh: { value: 'hoi_hoa' },
          loai_hinh_chi_tiet: { value: 'tranh_tho' },
        },
        restrictedAnswers: {},
      }),
    });
    expect(adminFixMt.status).toBe(200);
    mtRev = ((await adminFixMt.json()) as { revision: number }).revision;

    const approveFixedMt = await fetch(`${baseUrl}/api/admin/surveys/${mtId}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: mtRev, decision: 'approve' }),
    });
    expect(approveFixedMt.status).toBe(200);
    expect(((await approveFixedMt.json()) as { status: string }).status).toBe('approved');

    // 2. Contributor submits kien_truc & phi_vat_the with khong_ro -> both submit 200; phi_vat_the cap_2 stays optional on approve
    const ktSubmitted = await createSubmittedFixture('kien_truc', 'Công trình chưa rõ thể loại', {
      answers: {
        ten_cong_trinh: 'Công trình chưa rõ thể loại',
        the_loai_cong_trinh: { value: 'khong_ro' },
      },
    });
    expect(ktSubmitted.record.status).toBe('submitted');

    const pvtSubmitted = await createSubmittedFixture('phi_vat_the', 'Di sản chưa rõ cấp 1', {
      answers: {
        loai_hinh_di_san_cap_1: { value: 'khong_ro' },
      },
    });
    const pvtId = pvtSubmitted.record.id;
    let pvtRev = pvtSubmitted.record.revision;

    const setPvtCat = await fetch(`${baseUrl}/api/admin/surveys/${pvtId}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: pvtRev, primary: '1.2.2.1', secondary: [] }),
    });
    expect(setPvtCat.status).toBe(200);
    pvtRev = ((await setPvtCat.json()) as { revision: number }).revision;

    // Approve with cap_1 = khong_ro -> 422 on cap_1 only
    const approvePvt1 = await fetch(`${baseUrl}/api/admin/surveys/${pvtId}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: pvtRev, decision: 'approve' }),
    });
    expect(approvePvt1.status).toBe(422);
    expect(
      ((await approvePvt1.json()) as { errors: Array<{ field: string; code: string }> }).errors.map((e) => [
        e.field,
        e.code,
      ]),
    ).toEqual([['loai_hinh_di_san_cap_1', 'required_on_approve']]);

    // Admin sets real cap_1 (leaving optional cap_2 empty) -> approve succeeds 200
    const fixPvtCap1 = await fetch(`${baseUrl}/api/admin/surveys/${pvtId}`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        revision: pvtRev,
        title: 'Di sản trình diễn dân gian',
        answers: {
          loai_hinh_di_san_cap_1: { value: 'nghe_thuat_trinh_dien_dan_gian' },
        },
        restrictedAnswers: {},
      }),
    });
    expect(fixPvtCap1.status).toBe(200);
    pvtRev = ((await fixPvtCap1.json()) as { revision: number }).revision;

    const approvePvtOk = await fetch(`${baseUrl}/api/admin/surveys/${pvtId}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: pvtRev, decision: 'approve' }),
    });
    expect(approvePvtOk.status).toBe(200);
    expect(((await approvePvtOk.json()) as { status: string }).status).toBe('approved');
  });

  it('AT-41-22: disables return for source=public (409 return_disabled_public), preserves source=admin return, approve/reject, check order, and legacy returned public records', async () => {
    // 1. Public submitted record: GET exposes returnAllowed=false
    const pubSub = await createSubmittedFixture('san_pham', 'Hồ sơ công khai chặn trả lại');
    const pubId = pubSub.record.id;
    const pubRev = pubSub.record.revision;

    const getPubBefore = (await (
      await fetch(`${baseUrl}/api/admin/surveys/${pubId}`, { headers: authHeaders() })
    ).json()) as {
      source: string;
      returnAllowed: boolean;
      status: string;
      revision: number;
      events: Array<{ action: string }>;
    };
    expect(getPubBefore.source).toBe('public');
    expect(getPubBefore.returnAllowed).toBe(false);
    expect(getPubBefore.status).toBe('submitted');
    const eventCountBefore = getPubBefore.events.length;

    // 2. Note-less return on public record -> 400 note_required (input validation runs before DB lock)
    const pubReturnNoNote = await fetch(`${baseUrl}/api/admin/surveys/${pubId}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: pubRev, decision: 'return' }),
    });
    expect(pubReturnNoNote.status).toBe(400);
    expect(((await pubReturnNoNote.json()) as { code?: string }).code).toBe('note_required');

    // 3. Stale revision on public submitted record -> 409 revision_conflict (precedes return_disabled_public)
    const pubReturnStale = await fetch(`${baseUrl}/api/admin/surveys/${pubId}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: pubRev + 99, decision: 'return', note: 'Thử với phiên bản cũ' }),
    });
    expect(pubReturnStale.status).toBe(409);
    expect(((await pubReturnStale.json()) as { code?: string }).code).toBe('revision_conflict');

    // 4. Draft public record -> 409 not_submitted (precedes return_disabled_public)
    const pubDraft = await createDraftFixture('san_pham', 'Nháp công khai thử trả lại');
    const pubDraftReturn = await fetch(`${baseUrl}/api/admin/surveys/${pubDraft.record.id}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: pubDraft.record.revision, decision: 'return', note: 'Thử trả lại nháp' }),
    });
    expect(pubDraftReturn.status).toBe(409);
    expect(((await pubDraftReturn.json()) as { code?: string }).code).toBe('not_submitted');

    // 5. Return with note on public submitted record -> 409 return_disabled_public; status, revision, events unchanged
    const pubReturnBlocked = await fetch(`${baseUrl}/api/admin/surveys/${pubId}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: pubRev, decision: 'return', note: 'Vui lòng bổ sung thêm ảnh.' }),
    });
    expect(pubReturnBlocked.status).toBe(409);
    expect(await pubReturnBlocked.json()).toEqual({
      code: 'return_disabled_public',
      error:
        'Hồ sơ do người dân gửi không thể trả lại để sửa vì người gửi không còn truy cập được hồ sơ. Ban quản lý có thể tự chỉnh sửa, duyệt hoặc từ chối.',
    });

    const getPubAfter = (await (
      await fetch(`${baseUrl}/api/admin/surveys/${pubId}`, { headers: authHeaders() })
    ).json()) as {
      status: string;
      revision: number;
      reviewedAt: string | null;
      reviewNote: string | null;
      events: Array<{ action: string }>;
    };
    expect(getPubAfter.status).toBe('submitted');
    expect(getPubAfter.revision).toBe(pubRev);
    expect(getPubAfter.reviewedAt).toBeNull();
    expect(getPubAfter.reviewNote).toBeNull();
    expect(getPubAfter.events).toHaveLength(eventCountBefore);

    // 6. Public approve (with category) and public reject still work
    const setPubCat = await fetch(`${baseUrl}/api/admin/surveys/${pubId}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: pubRev, primary: '1.2.3.2', secondary: [] }),
    });
    expect(setPubCat.status).toBe(200);
    const pubRevCat = ((await setPubCat.json()) as { revision: number }).revision;

    const approvePub = await fetch(`${baseUrl}/api/admin/surveys/${pubId}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: pubRevCat, decision: 'approve' }),
    });
    expect(approvePub.status).toBe(200);
    expect(((await approvePub.json()) as { status: string }).status).toBe('approved');

    const pubForReject = await createSubmittedFixture('san_pham', 'Hồ sơ công khai vẫn từ chối được');
    const rejectPub = await fetch(`${baseUrl}/api/admin/surveys/${pubForReject.record.id}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        revision: pubForReject.record.revision,
        decision: 'reject',
        note: 'Thông tin trùng lặp.',
      }),
    });
    expect(rejectPub.status).toBe(200);
    expect(((await rejectPub.json()) as { status: string }).status).toBe('rejected');

    // 7. Admin-source submitted record: returnAllowed=true, return still returns 200 -> returned
    const adminRecRes = await pool.query<{ id: string; revision: number }>(
      `INSERT INTO survey_records (form_key, form_version, village_id, title, source, status, submitted_at)
       VALUES ('san_pham', '4.1.5-v1', $1, 'Hồ sơ nguồn quản trị được trả lại', 'admin', 'submitted', now())
       RETURNING id, revision`,
      [village1Id],
    );
    const adminRecId = adminRecRes.rows[0].id;
    const adminRecRev = adminRecRes.rows[0].revision;
    createdSurveyIds.push(adminRecId);

    const getAdminBefore = (await (
      await fetch(`${baseUrl}/api/admin/surveys/${adminRecId}`, { headers: authHeaders() })
    ).json()) as { source: string; returnAllowed: boolean };
    expect(getAdminBefore.source).toBe('admin');
    expect(getAdminBefore.returnAllowed).toBe(true);

    const adminReturnOk = await fetch(`${baseUrl}/api/admin/surveys/${adminRecId}/review`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        revision: adminRecRev,
        decision: 'return',
        note: 'Cần kiểm tra lại số liệu nội bộ.',
      }),
    });
    expect(adminReturnOk.status).toBe(200);
    const adminReturnedBody = (await adminReturnOk.json()) as {
      status: string;
      revision: number;
      reviewNote: string;
      returnAllowed: boolean;
      events: Array<{ action: string }>;
    };
    expect(adminReturnedBody.status).toBe('returned');
    expect(adminReturnedBody.revision).toBe(adminRecRev + 1);
    expect(adminReturnedBody.reviewNote).toBe('Cần kiểm tra lại số liệu nội bộ.');
    expect(adminReturnedBody.returnAllowed).toBe(true);
    expect(adminReturnedBody.events.some((e) => e.action === 'returned')).toBe(true);

    // 8. Legacy public record already in status='returned' (SQL fixture) is untouched and GET still works
    const legacyTokenHash = crypto.createHash('sha256').update(crypto.randomBytes(32)).digest('hex');
    const legacyReturnedRes = await pool.query<{ id: string }>(
      `INSERT INTO survey_records (
         form_key, form_version, village_id, title, source, status,
         contributor_name, contributor_contact, consent_at, access_token_hash,
         submitted_at, reviewed_at, review_note
       )
       VALUES (
         'san_pham', '4.1.5-v1', $1, 'Hồ sơ công khai đã trả lại trước AT-41-22', 'public', 'returned',
         'Nguyễn Văn Cũ', '0900111222', now() - interval '2 days', $2,
         now() - interval '2 days', now() - interval '1 day', 'Yêu cầu bổ sung cũ trước quyết định 2026-11-23'
       )
       RETURNING id`,
      [village1Id, legacyTokenHash],
    );
    const legacyReturnedId = legacyReturnedRes.rows[0].id;
    createdSurveyIds.push(legacyReturnedId);

    await pool.query(
      `INSERT INTO survey_record_events (record_id, action, actor, note)
       VALUES ($1, 'returned', 'admin', 'Yêu cầu bổ sung cũ trước quyết định 2026-11-23')`,
      [legacyReturnedId],
    );

    const getLegacyRes = await fetch(`${baseUrl}/api/admin/surveys/${legacyReturnedId}`, { headers: authHeaders() });
    expect(getLegacyRes.status).toBe(200);
    const getLegacyBody = (await getLegacyRes.json()) as {
      id: string;
      source: string;
      status: string;
      returnAllowed: boolean;
      reviewNote: string;
      events: Array<{ action: string; note: string | null }>;
    };
    expect(getLegacyBody.id).toBe(legacyReturnedId);
    expect(getLegacyBody.source).toBe('public');
    expect(getLegacyBody.status).toBe('returned');
    expect(getLegacyBody.returnAllowed).toBe(false);
    expect(getLegacyBody.reviewNote).toBe('Yêu cầu bổ sung cũ trước quyết định 2026-11-23');
    expect(getLegacyBody.events.some((e) => e.action === 'returned')).toBe(true);
  });
});
