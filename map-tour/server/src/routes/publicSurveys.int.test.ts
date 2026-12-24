import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';
import { env } from '../env.js';
import { signAccessToken } from '../iam/tokens.js';
import { startIamTestServer } from '../test/iamTestHelper.js';
import {
  FORBIDDEN_DISPLAY_NAME_CODE_REGEX,
  FORBIDDEN_DISPLAY_TEXT_REGEX,
} from '../survey/checkFormDefinition.js';
import { PUBLIC_NOT_FOUND_MESSAGE } from '../survey/contributionService.js';
import { buildEvidenceFilePath, getIncomingUploadsDir } from '../survey/surveyStorage.js';

// Real 1x1 transparent PNG
const REAL_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

// Minimal valid PDF bytes
const REAL_PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n', 'ascii');

async function startServer(): Promise<{ server: http.Server; baseUrl: string }> {
  const app = createApp();
  const server = await new Promise<http.Server>((resolve, reject) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.on('error', reject);
  });
  const address = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function stopServer(server: http.Server | undefined): Promise<void> {
  if (!server) return;
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

describe('Public Survey Contribution API integration tests', () => {
  let server: http.Server;
  let baseUrl: string;
  let adminKey: string;
  let villageId: string;
  const createdSurveyIds: string[] = [];

  beforeAll(async () => {
    // Allow this main suite enough create quota for all test cases; rate limiting is tested on an isolated server.
    process.env.SURVEY_RATE_LIMIT_CREATE = '100';
    process.env.SURVEY_RATE_LIMIT_WRITE = '1000';
    const started = await startServer();
    server = started.server;
    baseUrl = started.baseUrl;
    adminKey = env.adminImportKey!;
    expect(adminKey).toBeTruthy();

    const villagesRes = await pool.query<{ id: string }>('SELECT id FROM villages ORDER BY created_at ASC LIMIT 1');
    villageId = villagesRes.rows[0].id;
  });

  afterAll(async () => {
    delete process.env.SURVEY_RATE_LIMIT_CREATE;
    delete process.env.SURVEY_RATE_LIMIT_WRITE;

    if (createdSurveyIds.length > 0) {
      await pool.query(
        `DELETE FROM media WHERE owner_entity_type = 'survey_records' AND owner_entity_id = ANY($1::uuid[])`,
        [createdSurveyIds],
      );
      await pool.query('DELETE FROM survey_records WHERE id = ANY($1::uuid[])', [createdSurveyIds]);
    }
    await stopServer(server);
    await pool.end();
  });

  function adminHeaders(extra?: Record<string, string>): Record<string, string> {
    return { 'x-admin-key': adminKey, ...extra };
  }

  function tokenHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
    return { 'x-survey-token': token, ...extra };
  }

  async function createPublicRecord(overrides: Record<string, unknown> = {}) {
    const res = await fetch(`${baseUrl}/api/public/surveys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        formKey: 'my_thuat',
        villageId,
        title: 'Bức tranh thờ đình làng',
        contributorName: 'Nguyễn Văn An',
        contributorContact: '0912345678',
        consent: true,
        ...overrides,
      }),
    });
    const body = (await res.json()) as Record<string, unknown>;
    if (res.status === 201 && body.record && typeof (body.record as { id?: unknown }).id === 'string') {
      createdSurveyIds.push((body.record as { id: string }).id);
    }
    return { res, body };
  }

  async function uploadPublicFile(
    recordId: string,
    token: string | null,
    fieldKey: string,
    bytes: Buffer,
    filename: string,
    mimeType: string,
  ) {
    const formData = new FormData();
    formData.append('file', new Blob([bytes], { type: mimeType }), filename);
    const headers: Record<string, string> = {};
    if (token !== null) headers['x-survey-token'] = token;
    const res = await fetch(`${baseUrl}/api/public/surveys/${recordId}/media?field=${encodeURIComponent(fieldKey)}`, {
      method: 'POST',
      headers,
      body: formData,
    });
    const body = (await res.json()) as Record<string, unknown>;
    return { res, body };
  }

  it('serves forms without admin key, strips internal/source metadata, contains no forbidden technical patterns, sets Cache-Control: no-store, and still protects admin routes with 401', async () => {
    const formsRes = await fetch(`${baseUrl}/api/public/surveys/forms`);
    expect(formsRes.status).toBe(200);
    expect(formsRes.headers.get('cache-control')).toBe('no-store');
    const forms = (await formsRes.json()) as Array<{
      key: string;
      displayName: string;
      sections: Array<{
        key: string;
        title: string;
        fields: Array<{
          key: string;
          label: string;
          help?: string;
          aspect?: string;
          unit?: string;
          options?: Array<{ value: string; label: string; help?: string }>;
        }>;
      }>;
    }>;
    expect(forms.map((f) => f.key)).toEqual(['kien_truc', 'my_thuat', 'phi_vat_the', 'canh_quan', 'san_pham']);
    expect(forms.map((f) => f.displayName)).toEqual([
      'Di sản kiến trúc',
      'Mỹ thuật truyền thống',
      'Di sản phi vật thể',
      'Tổ hợp cảnh quan',
      'Sản phẩm làng nghề',
    ]);

    // Verify displayLabel overrides are emitted in `label` without leaking source jargon
    const kienTrucContributor = forms[0].sections[0].fields.map((f) => f.label);
    expect(kienTrucContributor).toEqual(['Độ tuổi', 'Giới tính', 'Đối tượng']);
    const phiVatTheFields = forms[2].sections.flatMap((s) => s.fields);
    expect(phiVatTheFields.find((f) => f.key === 'cap_ghi_nhan_danh_muc')?.label).toBe(
      'Được ghi nhận vào danh mục di sản văn hóa phi vật thể cấp nào?',
    );
    expect(phiVatTheFields.find((f) => f.key === 'ghi_chu_cap_ghi_nhan')?.label).toBe(
      'Ghi chép, mô tả — Được ghi nhận vào danh mục di sản văn hóa phi vật thể cấp nào?',
    );
    const sanPhamFields = forms[4].sections.flatMap((s) => s.fields);
    expect(sanPhamFields.find((f) => f.key === 'truy_xuat_nguon_goc_qr')?.label).toBe(
      'Truy xuất nguồn gốc bằng mã QR',
    );

    // AT-41-25: all 20 lower-case source option labels are capitalised in API payload,
    // and no displayed option label across any form starts with a lower-case letter.
    const findOptionLabel = (formIndex: number, fieldKey: string, optValue: string): string | undefined =>
      forms[formIndex].sections
        .flatMap((s) => s.fields)
        .find((f) => f.key === fieldKey)
        ?.options?.find((o) => o.value === optValue)?.label;

    expect(findOptionLabel(2, 'muc_do_duoc_biet_den', 'noi_vung')).toBe('Nội vùng');
    expect(findOptionLabel(2, 'so_luong_nguoi_dan_tham_gia', 'toan_the_cong_dong')).toBe(
      'Toàn thể cộng đồng tham gia',
    );
    expect(findOptionLabel(2, 'so_the_he_truyen_doi', 'hon_ba_the_he')).toBe(
      'Hơn 3 thế hệ (cụ kị/ tổ tiên - ông bà - bố mẹ -con cháu)',
    );
    expect(findOptionLabel(2, 'so_nghe_nhan_tham_gia', 'khong_co')).toBe('Không có');
    expect(findOptionLabel(2, 'so_nghe_nhan_tham_gia', 'nhieu_hon_ba')).toBe('Nhiều (hơn 3)');
    expect(findOptionLabel(2, 'suc_chua_khong_gian', 'duoi_500_nguoi')).toBe('Dưới 500 người');
    expect(findOptionLabel(2, 'suc_chua_khong_gian', 'hon_1000_nguoi')).toBe('Hơn 1000 người');
    expect(findOptionLabel(2, 'muc_do_ket_noi_di_bo', 'lien_ket_1_3_diem')).toBe(
      'Có thể liên kết với 1-3 điểm tham quan khác trong khu vực làng hoặc vùng lân cận',
    );
    for (const slug of ['dinh', 'chua', 'den', 'mieu']) {
      expect(findOptionLabel(3, `xep_hang_${slug}`, 'quoc_gia_dac_biet')).toBe('Cấp Quốc gia đặc biệt');
      expect(findOptionLabel(3, `xep_hang_${slug}`, 'quoc_gia')).toBe('Cấp quốc gia');
      expect(findOptionLabel(3, `xep_hang_${slug}`, 'cap_tinh')).toBe('Cấp tỉnh');
    }
    for (const form of forms) {
      for (const section of form.sections) {
        for (const field of section.fields) {
          for (const opt of field.options ?? []) {
            expect(
              /^\p{Ll}/u.test(opt.label.trim()),
              `${form.key}.${field.key}.${opt.value}: option label "${opt.label}" starts with lower-case`,
            ).toBe(false);
          }
        }
      }
    }

    const forbiddenKeys = new Set([
      'internalNote',
      'displayLabel',
      'source',
      'helpSource',
      'derivation',
      'sourceFile',
      'sourceSheet',
      'sourceSha256',
      'nonFieldCells',
      'title',
    ]);
    const nonIdentifierTechnicalRegex =
      /OPEN-\d|\bCR-\d|\bAT-\d|\bGate\b|(?<![\p{L}\p{N}])ô [A-Z]{1,2}\d|\bcột [A-Z]{1,2}(?![\p{L}\p{N}])|\bhàng \d|[Ee]xcel|[Gg]iả định|[Mm]ặc định an toàn|[Mm]igration|[Ss]chema|[Rr]estricted/u;

    const inspectTree = (node: unknown, pathLabel: string): void => {
      if (typeof node === 'string') {
        expect(node, `Non-identifier technical pattern in ${pathLabel}: "${node}"`).not.toMatch(
          nonIdentifierTechnicalRegex,
        );
        return;
      }
      if (Array.isArray(node)) {
        node.forEach((item, idx) => inspectTree(item, `${pathLabel}[${idx}]`));
        return;
      }
      if (node && typeof node === 'object') {
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          // Top-level section.title is allowed, form-level title is stripped
          if (k === 'title' && pathLabel.includes('.sections[')) {
            inspectTree(v, `${pathLabel}.${k}`);
            continue;
          }
          expect(forbiddenKeys.has(k), `Forbidden metadata key "${k}" at ${pathLabel}`).toBe(false);
          inspectTree(v, `${pathLabel}.${k}`);
        }
      }
    };
    inspectTree(forms, 'forms');

    for (const form of forms) {
      expect(form.displayName).not.toMatch(FORBIDDEN_DISPLAY_TEXT_REGEX);
      expect(form.displayName).not.toMatch(FORBIDDEN_DISPLAY_NAME_CODE_REGEX);
      for (const section of form.sections) {
        expect(section.title).not.toMatch(FORBIDDEN_DISPLAY_TEXT_REGEX);
        for (const field of section.fields) {
          expect(field.label).not.toMatch(FORBIDDEN_DISPLAY_TEXT_REGEX);
          if (field.help) expect(field.help).not.toMatch(FORBIDDEN_DISPLAY_TEXT_REGEX);
          if (field.aspect) expect(field.aspect).not.toMatch(FORBIDDEN_DISPLAY_TEXT_REGEX);
          if (field.unit) expect(field.unit).not.toMatch(FORBIDDEN_DISPLAY_TEXT_REGEX);
          for (const opt of field.options ?? []) {
            expect(opt.label).not.toMatch(FORBIDDEN_DISPLAY_TEXT_REGEX);
            if (opt.help) expect(opt.help).not.toMatch(FORBIDDEN_DISPLAY_TEXT_REGEX);
          }
        }
      }
    }

    const adminRes = await fetch(`${baseUrl}/api/admin/surveys`);
    expect(adminRes.status).toBe(401);
  });

  it('returns 404 JSON (not 401) with Cache-Control: no-store for unmatched paths under /api/public/surveys', async () => {
    const dummyId = crypto.randomUUID();
    const unknownPaths: Array<{ method: string; path: string }> = [
      { method: 'POST', path: `/api/public/surveys/${dummyId}/review` },
      { method: 'GET', path: `/api/public/surveys/${dummyId}/link-options` },
      { method: 'GET', path: '/api/public/surveys/does/not/exist' },
      { method: 'DELETE', path: '/api/public/surveys' },
    ];

    for (const ep of unknownPaths) {
      const res = await fetch(`${baseUrl}${ep.path}`, { method: ep.method });
      expect(res.status, `${ep.method} ${ep.path} must return 404 (never fall through to admin 401)`).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual({ error: 'Không tìm thấy.' });
    }
  });

  it('validates create inputs (consent, honeypot, bad village, name), returns token once, and never exposes token hash', async () => {
    // consent = false -> 400
    const noConsent = await createPublicRecord({ consent: false });
    expect(noConsent.res.status).toBe(400);
    expect(noConsent.res.headers.get('cache-control')).toBe('no-store');

    // honeypot `website` filled -> generic 400
    const bot = await createPublicRecord({ website: 'https://spam.example.com' });
    expect(bot.res.status).toBe(400);
    expect(String(bot.body.error).toLowerCase()).not.toContain('honeypot');
    expect(String(bot.body.error).toLowerCase()).not.toContain('website');

    // bad village UUID format -> 400; unknown village UUID -> 404
    const badVillageFmt = await createPublicRecord({ villageId: 'not-a-uuid' });
    expect(badVillageFmt.res.status).toBe(400);

    const unknownVillage = await createPublicRecord({ villageId: crypto.randomUUID() });
    expect(unknownVillage.res.status).toBe(404);

    // blank contributorName -> 400
    const blankName = await createPublicRecord({ contributorName: '   ' });
    expect(blankName.res.status).toBe(400);

    // valid create -> 201 { record, token }
    const created = await createPublicRecord();
    expect(created.res.status).toBe(201);
    expect(created.res.headers.get('cache-control')).toBe('no-store');

    const token = created.body.token as string;
    const record = created.body.record as Record<string, unknown>;
    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(record).toMatchObject({
      formKey: 'my_thuat',
      formCode: '4.1.2',
      title: 'Bức tranh thờ đình làng',
      villageId,
      status: 'draft',
      revision: 1,
      contributorName: 'Nguyễn Văn An',
      contributorContact: '0912345678',
      reviewNote: null,
      answers: {},
      restrictedAnswers: {},
      media: [],
      submittedAt: null,
    });
    expect(record.consentAt).toBeTruthy();
    expect(record).not.toHaveProperty('links');
    expect(record).not.toHaveProperty('accessTokenHash');
    expect(record).not.toHaveProperty('access_token_hash');

    // DB stores only SHA-256 hash of token, never raw token
    const dbRow = await pool.query<{ access_token_hash: string; source: string }>(
      'SELECT access_token_hash, source FROM survey_records WHERE id = $1',
      [record.id],
    );
    expect(dbRow.rows[0].source).toBe('public');
    expect(dbRow.rows[0].access_token_hash).toBe(crypto.createHash('sha256').update(token, 'utf8').digest('hex'));
    expect(dbRow.rows[0].access_token_hash).not.toBe(token);

    // Subsequent GET never returns token or hash
    const getRes = await fetch(`${baseUrl}/api/public/surveys/${record.id}`, {
      headers: tokenHeaders(token),
    });
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as Record<string, unknown>;
    expect(JSON.stringify(getBody)).not.toContain(token);
    expect(JSON.stringify(getBody)).not.toContain(dbRow.rows[0].access_token_hash);
    expect(getBody).not.toHaveProperty('token');
    expect(getBody).not.toHaveProperty('links');
  });

  it('returns 404 for missing, wrong, or other-record token on every public endpoint and never accepts token via query string', async () => {
    const recA = await createPublicRecord({ title: 'Hồ sơ A' });
    const recB = await createPublicRecord({ title: 'Hồ sơ B' });
    const idA = (recA.body.record as { id: string }).id;
    const tokenA = recA.body.token as string;
    const tokenB = recB.body.token as string;

    // Upload a media item on A so we can test cross-record media access
    const upA = await uploadPublicFile(idA, tokenA, 'anh_my_thuat', REAL_PNG_BYTES, 'a.png', 'image/png');
    expect(upA.res.status).toBe(201);
    const mediaIdA = (upA.body.media as { id: string }).id;

    // POST /resume has been removed (AT-41-20) -> 404 like any unknown path (even with a valid token)
    for (const payload of [{ token: tokenA }, { token: 'completely-wrong-token' }, {}]) {
      const resumeRes = await fetch(`${baseUrl}/api/public/surveys/resume`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      expect(resumeRes.status).toBe(404);
      expect(resumeRes.headers.get('cache-control')).toBe('no-store');
      expect(await resumeRes.json()).toEqual({ error: 'Không tìm thấy.' });
    }

    // Every record-scoped endpoint with missing / wrong / other record's token -> 404 generic
    const tokenVariants: Array<{ label: string; headers: Record<string, string> }> = [
      { label: 'missing', headers: {} },
      { label: 'wrong', headers: { 'x-survey-token': 'wrong-token-value' } },
      { label: 'other-record', headers: { 'x-survey-token': tokenB } },
    ];

    const recordEndpoints: Array<{ method: string; path: string; body?: string; contentType?: string }> = [
      { method: 'GET', path: `/api/public/surveys/${idA}` },
      {
        method: 'PUT',
        path: `/api/public/surveys/${idA}`,
        body: JSON.stringify({ revision: 2, title: 'Hack' }),
        contentType: 'application/json',
      },
      {
        method: 'POST',
        path: `/api/public/surveys/${idA}/submit`,
        body: JSON.stringify({ revision: 2 }),
        contentType: 'application/json',
      },
      { method: 'POST', path: `/api/public/surveys/${idA}/media?field=anh_my_thuat` },
      { method: 'GET', path: `/api/public/surveys/${idA}/media/${mediaIdA}/file` },
      { method: 'DELETE', path: `/api/public/surveys/${idA}/media/${mediaIdA}` },
    ];

    for (const ep of recordEndpoints) {
      for (const tv of tokenVariants) {
        const headers: Record<string, string> = { ...tv.headers };
        if (ep.contentType) headers['content-type'] = ep.contentType;
        const res = await fetch(`${baseUrl}${ep.path}`, {
          method: ep.method,
          headers,
          body: ep.body,
        });
        expect(res.status, `${ep.method} ${ep.path} (${tv.label}) must return 404`).toBe(404);
        const body = (await res.json()) as { error?: string };
        expect(body.error).toBe(PUBLIC_NOT_FOUND_MESSAGE);
      }
    }

    // Token passed ONLY in query string must NEVER be accepted
    const queryChecks = [
      { method: 'GET', path: `/api/public/surveys/${idA}?token=${encodeURIComponent(tokenA)}` },
      {
        method: 'PUT',
        path: `/api/public/surveys/${idA}?token=${encodeURIComponent(tokenA)}`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ revision: 2, title: 'Via query' }),
      },
      {
        method: 'POST',
        path: `/api/public/surveys/${idA}/submit?token=${encodeURIComponent(tokenA)}`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ revision: 2 }),
      },
      {
        method: 'GET',
        path: `/api/public/surveys/${idA}/media/${mediaIdA}/file?token=${encodeURIComponent(tokenA)}`,
      },
    ];
    for (const q of queryChecks) {
      const res = await fetch(`${baseUrl}${q.path}`, {
        method: q.method,
        headers: q.headers,
        body: q.body,
      });
      expect(res.status, `Query token must be rejected with 404 on ${q.method} ${q.path}`).toBe(404);
    }

    // Legitimate owner CAN read own media file
    const mediaOk = await fetch(`${baseUrl}/api/public/surveys/${idA}/media/${mediaIdA}/file`, {
      headers: tokenHeaders(tokenA),
    });
    expect(mediaOk.status).toBe(200);
    expect(mediaOk.headers.get('content-type')).toBe('image/png');
    expect(mediaOk.headers.get('x-content-type-options')).toBe('nosniff');
    expect(mediaOk.headers.get('cache-control')).toContain('no-store');
    expect(Buffer.from(await mediaOk.arrayBuffer()).equals(REAL_PNG_BYTES)).toBe(true);
  });

  it('supports full lifecycle: save -> submit -> returned -> edit & resubmit -> approved (and rejected read-only)', async () => {
    const created = await createPublicRecord({ formKey: 'my_thuat', title: 'Tượng cổ đình làng' });
    const id = (created.body.record as { id: string }).id;
    const token = created.body.token as string;
    let rev = (created.body.record as { revision: number }).revision;

    // 1. Submit before required fields filled -> 422
    const subIncomplete = await fetch(`${baseUrl}/api/public/surveys/${id}/submit`, {
      method: 'POST',
      headers: tokenHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev }),
    });
    expect(subIncomplete.status).toBe(422);

    // 2. Save required answers (and verify `links` sent by contributor is ignored)
    const save1 = await fetch(`${baseUrl}/api/public/surveys/${id}`, {
      method: 'PUT',
      headers: tokenHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({
        revision: rev,
        title: 'Tượng cổ đình làng (bản dân gửi)',
        links: { heritageBuildingId: crypto.randomUUID() },
        answers: {
          loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
          vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
          loai_hinh: { value: 'hoi_hoa' },
          loai_hinh_chi_tiet: { value: 'tranh_tho' },
        },
        restrictedAnswers: {},
      }),
    });
    expect(save1.status).toBe(200);
    const save1Body = (await save1.json()) as Record<string, unknown>;
    expect(save1Body).not.toHaveProperty('links');
    rev = save1Body.revision as number;

    // Upload media while draft
    const up1 = await uploadPublicFile(id, token, 'anh_my_thuat', REAL_PNG_BYTES, 'anh1.png', 'image/png');
    expect(up1.res.status).toBe(201);
    const media1Id = (up1.body.media as { id: string; url: string }).id;
    expect((up1.body.media as { url: string }).url).toBe(`/api/public/surveys/${id}/media/${media1Id}/file`);
    rev = up1.body.revision as number;

    // 3. Submit -> 200
    const sub1 = await fetch(`${baseUrl}/api/public/surveys/${id}/submit`, {
      method: 'POST',
      headers: tokenHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev }),
    });
    expect(sub1.status).toBe(200);
    const sub1Body = (await sub1.json()) as Record<string, unknown>;
    expect(sub1Body.status).toBe('submitted');
    expect(sub1Body.submittedAt).toBeTruthy();
    rev = sub1Body.revision as number;

    // 4. Cannot save, submit, upload or delete media after submit -> 409
    const putAfterSub = await fetch(`${baseUrl}/api/public/surveys/${id}`, {
      method: 'PUT',
      headers: tokenHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, title: 'Cố sửa sau khi gửi' }),
    });
    expect(putAfterSub.status).toBe(409);

    const upAfterSub = await uploadPublicFile(id, token, 'anh_my_thuat', REAL_PNG_BYTES, 'anh2.png', 'image/png');
    expect(upAfterSub.res.status).toBe(409);

    const delAfterSub = await fetch(`${baseUrl}/api/public/surveys/${id}/media/${media1Id}`, {
      method: 'DELETE',
      headers: tokenHeaders(token),
    });
    expect(delAfterSub.status).toBe(409);

    // 5. Admin edits submitted record; attempting return on a public record is blocked (409 return_disabled_public, AT-41-22)
    const adminEdit = await fetch(`${baseUrl}/api/admin/surveys/${id}`, {
      method: 'PUT',
      headers: adminHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        revision: rev,
        title: 'Tượng cổ đình làng (quản trị biên tập)',
        answers: {
          loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
          vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
          loai_hinh: { value: 'hoi_hoa' },
          loai_hinh_chi_tiet: { value: 'tranh_tho' },
          nien_dai_the_ky: 19,
        },
        restrictedAnswers: {},
      }),
    });
    expect(adminEdit.status).toBe(200);
    rev = ((await adminEdit.json()) as { revision: number }).revision;

    const adminReturn = await fetch(`${baseUrl}/api/admin/surveys/${id}/review`, {
      method: 'POST',
      headers: adminHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, decision: 'return', note: 'Vui lòng bổ sung thêm ảnh chụp rõ nét.' }),
    });
    expect(adminReturn.status).toBe(409);
    expect(((await adminReturn.json()) as { code?: string }).code).toBe('return_disabled_public');

    // 6. Legacy returned public record (simulated via SQL fixture) remains readable/editable/resubmittable via token API
    const legacyReturnedCreated = await createPublicRecord({ formKey: 'my_thuat', title: 'Tượng cổ (bản trả lại cũ)' });
    const legacyId = (legacyReturnedCreated.body.record as { id: string }).id;
    const legacyToken = legacyReturnedCreated.body.token as string;
    let legacyRev = (legacyReturnedCreated.body.record as { revision: number }).revision;

    const legacyUp = await uploadPublicFile(legacyId, legacyToken, 'anh_my_thuat', REAL_PNG_BYTES, 'anh-cu.png', 'image/png');
    expect(legacyUp.res.status).toBe(201);
    const legacyMediaId = (legacyUp.body.media as { id: string }).id;
    legacyRev = legacyUp.body.revision as number;

    await pool.query(
      `UPDATE survey_records
          SET status = 'returned',
              submitted_at = now() - interval '1 hour',
              reviewed_at = now(),
              review_note = 'Vui lòng bổ sung thêm ảnh chụp rõ nét.'
        WHERE id = $1`,
      [legacyId],
    );

    const getReturned = await fetch(`${baseUrl}/api/public/surveys/${legacyId}`, { headers: tokenHeaders(legacyToken) });
    expect(getReturned.status).toBe(200);
    const retBody = (await getReturned.json()) as Record<string, unknown>;
    expect(retBody.status).toBe('returned');
    expect(retBody.reviewNote).toBe('Vui lòng bổ sung thêm ảnh chụp rõ nét.');

    const editReturned = await fetch(`${baseUrl}/api/public/surveys/${legacyId}`, {
      method: 'PUT',
      headers: tokenHeaders(legacyToken, { 'content-type': 'application/json' }),
      body: JSON.stringify({
        revision: legacyRev,
        title: 'Tượng cổ đình làng (bổ sung lần 2)',
        answers: {
          loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
          vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
          loai_hinh: { value: 'hoi_hoa' },
          loai_hinh_chi_tiet: { value: 'tranh_tho' },
          nien_dai_the_ky: 18,
        },
        restrictedAnswers: {},
      }),
    });
    expect(editReturned.status).toBe(200);
    legacyRev = ((await editReturned.json()) as { revision: number }).revision;

    const delMediaInReturned = await fetch(`${baseUrl}/api/public/surveys/${legacyId}/media/${legacyMediaId}`, {
      method: 'DELETE',
      headers: tokenHeaders(legacyToken),
    });
    expect(delMediaInReturned.status).toBe(200);
    legacyRev = ((await delMediaInReturned.json()) as { revision: number }).revision;
    await expect(fs.stat(buildEvidenceFilePath(env.surveyUploadsDir, legacyId, legacyMediaId))).rejects.toThrow();

    const resub = await fetch(`${baseUrl}/api/public/surveys/${legacyId}/submit`, {
      method: 'POST',
      headers: tokenHeaders(legacyToken, { 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: legacyRev }),
    });
    expect(resub.status).toBe(200);
    const resubBody = (await resub.json()) as Record<string, unknown>;
    expect(resubBody.status).toBe('submitted');
    expect(resubBody.reviewNote).toBeNull();

    // 7. Admin assigns a primary category (CR-02) then approves -> approved is read-only for both contributor & admin; approval note hidden from contributor
    const setCategoryRes = await fetch(`${baseUrl}/api/admin/surveys/${id}/categories`, {
      method: 'PUT',
      headers: adminHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, primary: '1.1.2.1', secondary: [] }),
    });
    expect(setCategoryRes.status).toBe(200);
    rev = ((await setCategoryRes.json()) as { revision: number }).revision;

    const approveRes = await fetch(`${baseUrl}/api/admin/surveys/${id}/review`, {
      method: 'POST',
      headers: adminHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, decision: 'approve', note: 'Ghi chú nội bộ khi duyệt' }),
    });
    expect(approveRes.status).toBe(200);
    const approvedAdminBody = (await approveRes.json()) as Record<string, unknown>;
    rev = approvedAdminBody.revision as number;

    const getApprovedPublic = await fetch(`${baseUrl}/api/public/surveys/${id}`, { headers: tokenHeaders(token) });
    expect(getApprovedPublic.status).toBe(200);
    const approvedPublicBody = (await getApprovedPublic.json()) as Record<string, unknown>;
    expect(approvedPublicBody.status).toBe('approved');
    expect(approvedPublicBody.reviewNote).toBeNull();
    expect(approvedPublicBody).not.toHaveProperty('categories');
    expect(approvedPublicBody).not.toHaveProperty('primaryCategory');
    expect(approvedPublicBody).not.toHaveProperty('suggestedCategoryCodes');
    expect(approvedPublicBody).not.toHaveProperty('events');

    const putApprovedPublic = await fetch(`${baseUrl}/api/public/surveys/${id}`, {
      method: 'PUT',
      headers: tokenHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, title: 'Cố sửa sau duyệt' }),
    });
    expect(putApprovedPublic.status).toBe(409);

    const putApprovedAdmin = await fetch(`${baseUrl}/api/admin/surveys/${id}`, {
      method: 'PUT',
      headers: adminHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, title: 'Admin cố sửa sau duyệt' }),
    });
    expect(putApprovedAdmin.status).toBe(409);

    // 8. Verify complete chronological events order on admin GET (without snapshots in events[])
    const events = approvedAdminBody.events as Array<Record<string, unknown>>;
    expect(events.map((e) => `${e.actor}:${e.action}`)).toEqual([
      'contributor:created',
      'contributor:saved',
      'contributor:media_added',
      'contributor:submitted',
      'admin:admin_edited',
      'admin:categorized',
      'admin:approved',
    ]);
    for (const ev of events) {
      expect(ev).not.toHaveProperty('snapshot');
    }

    // 9. Reject path: contributor sees reviewNote on rejected record; both sides get 409 on edits
    const recRej = await createPublicRecord({ formKey: 'san_pham', title: 'Hồ sơ sẽ bị từ chối' });
    const rejId = (recRej.body.record as { id: string }).id;
    const rejToken = recRej.body.token as string;
    const subRej = await fetch(`${baseUrl}/api/public/surveys/${rejId}/submit`, {
      method: 'POST',
      headers: tokenHeaders(rejToken, { 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: 1 }),
    });
    expect(subRej.status).toBe(200);
    let rejRev = ((await subRej.json()) as { revision: number }).revision;

    const doReject = await fetch(`${baseUrl}/api/admin/surveys/${rejId}/review`, {
      method: 'POST',
      headers: adminHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rejRev, decision: 'reject', note: 'Thông tin trùng lặp với hồ sơ khác.' }),
    });
    expect(doReject.status).toBe(200);
    rejRev = ((await doReject.json()) as { revision: number }).revision;

    const getRejectedPublic = await fetch(`${baseUrl}/api/public/surveys/${rejId}`, {
      headers: tokenHeaders(rejToken),
    });
    expect(getRejectedPublic.status).toBe(200);
    const rejPublicBody = (await getRejectedPublic.json()) as Record<string, unknown>;
    expect(rejPublicBody.status).toBe('rejected');
    expect(rejPublicBody.reviewNote).toBe('Thông tin trùng lặp với hồ sơ khác.');

    const editRejectedPublic = await fetch(`${baseUrl}/api/public/surveys/${rejId}`, {
      method: 'PUT',
      headers: tokenHeaders(rejToken, { 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rejRev, title: 'Sửa sau từ chối' }),
    });
    expect(editRejectedPublic.status).toBe(409);

    const editRejectedAdmin = await fetch(`${baseUrl}/api/admin/surveys/${rejId}`, {
      method: 'PUT',
      headers: adminHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rejRev, title: 'Admin sửa sau từ chối' }),
    });
    expect(editRejectedAdmin.status).toBe(409);
  });

  it('never exposes admin-assigned resource categories or categorized events on public API and ignores category fields on public PUT', async () => {
    const created = await createPublicRecord({
      formKey: 'san_pham',
      title: 'Gốm truyền thống thử cách ly danh mục',
      categories: { primary: '1.2.3.2', secondary: ['1.2.4.1'] },
      primary: '1.2.3.2',
      secondary: ['1.2.4.1'],
    });
    expect(created.res.status).toBe(201);
    const id = (created.body.record as { id: string }).id;
    const token = created.body.token as string;
    let rev = (created.body.record as { revision: number }).revision;

    // Public PUT trying to inject categories while draft must NOT write to survey_record_categories
    const putDraftWithCats = await fetch(`${baseUrl}/api/public/surveys/${id}`, {
      method: 'PUT',
      headers: tokenHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({
        revision: rev,
        title: 'Gốm truyền thống thử cách ly danh mục',
        categories: { primary: '1.2.3.2', secondary: ['1.2.4.1'] },
        primary: '1.2.3.2',
        secondary: ['1.2.4.1'],
        answers: {},
        restrictedAnswers: {},
      }),
    });
    expect(putDraftWithCats.status).toBe(200);
    const putDraftBody = (await putDraftWithCats.json()) as Record<string, unknown>;
    expect(putDraftBody).not.toHaveProperty('categories');
    expect(putDraftBody).not.toHaveProperty('primaryCategory');
    expect(putDraftBody).not.toHaveProperty('suggestedCategoryCodes');
    expect(putDraftBody).not.toHaveProperty('events');
    rev = putDraftBody.revision as number;

    const dbCatsAfterDraft = await pool.query<{ category_code: string }>(
      'SELECT category_code FROM survey_record_categories WHERE record_id = $1',
      [id],
    );
    expect(dbCatsAfterDraft.rows).toEqual([]);

    // Submit, then admin assigns categories and returns record so contributor can PUT again
    const sub = await fetch(`${baseUrl}/api/public/surveys/${id}/submit`, {
      method: 'POST',
      headers: tokenHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev }),
    });
    expect(sub.status).toBe(200);
    rev = ((await sub.json()) as { revision: number }).revision;

    const adminCat = await fetch(`${baseUrl}/api/admin/surveys/${id}/categories`, {
      method: 'PUT',
      headers: adminHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, primary: '1.2.3.2', secondary: ['1.2.4.1'] }),
    });
    expect(adminCat.status).toBe(200);
    rev = ((await adminCat.json()) as { revision: number }).revision;

    // Public GET of categorized record exposes NO category data, suggestions, or categorized events
    const pubGet = await fetch(`${baseUrl}/api/public/surveys/${id}`, { headers: tokenHeaders(token) });
    expect(pubGet.status).toBe(200);
    const pubGetBody = (await pubGet.json()) as Record<string, unknown>;
    expect(pubGetBody).not.toHaveProperty('categories');
    expect(pubGetBody).not.toHaveProperty('primaryCategory');
    expect(pubGetBody).not.toHaveProperty('suggestedCategoryCodes');
    expect(pubGetBody).not.toHaveProperty('events');
    const serialized = JSON.stringify(pubGetBody);
    expect(serialized).not.toContain('1.2.3.2');
    expect(serialized).not.toContain('1.2.4.1');
    expect(serialized).not.toContain('categorized');

    // Admin return on public record is disabled (409); simulate legacy returned state via SQL so we still verify public PUT cannot overwrite admin's categories
    const ret = await fetch(`${baseUrl}/api/admin/surveys/${id}/review`, {
      method: 'POST',
      headers: adminHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ revision: rev, decision: 'return', note: 'Bổ sung mô tả' }),
    });
    expect(ret.status).toBe(409);
    expect(((await ret.json()) as { code?: string }).code).toBe('return_disabled_public');

    await pool.query(
      `UPDATE survey_records
          SET status = 'returned',
              reviewed_at = now(),
              review_note = 'Bổ sung mô tả'
        WHERE id = $1`,
      [id],
    );

    const putReturnedWithCats = await fetch(`${baseUrl}/api/public/surveys/${id}`, {
      method: 'PUT',
      headers: tokenHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({
        revision: rev,
        title: 'Gốm truyền thống (cập nhật)',
        categories: { primary: null, secondary: [] },
        primary: '2.1',
        secondary: [],
        answers: {},
        restrictedAnswers: {},
      }),
    });
    expect(putReturnedWithCats.status).toBe(200);

    // Admin categories remain untouched
    const adminAfter = (await (await fetch(`${baseUrl}/api/admin/surveys/${id}`, { headers: adminHeaders() })).json()) as {
      categories: { primary: { code: string } | null; secondary: Array<{ code: string }> };
    };
    expect(adminAfter.categories.primary?.code).toBe('1.2.3.2');
    expect(adminAfter.categories.secondary.map((s) => s.code)).toEqual(['1.2.4.1']);
  });

  it('enforces max 40 media per record across fields and rejects > 1 MB JSON bodies with 413', async () => {
    const created = await createPublicRecord({ formKey: 'kien_truc', title: 'Kiểm thử giới hạn 40 tệp' });
    const id = (created.body.record as { id: string }).id;
    const token = created.body.token as string;

    // > 1 MB JSON body on public route -> 413
    const hugeJson = JSON.stringify({
      revision: 1,
      title: 'Oversized payload',
      answers: { cam_nhan_khong_gian_khuon_vien: 'x'.repeat(1_100_000) },
      restrictedAnswers: {},
    });
    const oversizeRes = await fetch(`${baseUrl}/api/public/surveys/${id}`, {
      method: 'PUT',
      headers: tokenHeaders(token, { 'content-type': 'application/json' }),
      body: hugeJson,
    });
    expect(oversizeRes.status).toBe(413);

    // Upload 40 images across 4 kien_truc fields (10 each = 40 total)
    const imageFields = [
      'anh_tong_the_tu_cong_chinh',
      'anh_ban_ve_tong_mat_bang',
      'anh_mat_dung_chinh',
      'anh_mat_ben',
    ];
    for (const field of imageFields) {
      for (let i = 0; i < 10; i += 1) {
        const up = await uploadPublicFile(id, token, field, REAL_PNG_BYTES, `${field}-${i}.png`, 'image/png');
        expect(up.res.status, `Upload ${field} #${i} should succeed`).toBe(201);
      }
    }

    // 41st image into a 5th field (which itself has 0 items) must fail with 409
    const up41 = await uploadPublicFile(
      id,
      token,
      'anh_cac_goc_chinh',
      REAL_PNG_BYTES,
      'over-cap-41.png',
      'image/png',
    );
    expect(up41.res.status).toBe(409);
    expect(String(up41.body.error)).toContain('40');

    // No leftover temp files in .incoming
    const incomingDir = getIncomingUploadsDir(env.surveyUploadsDir);
    expect(await fs.readdir(incomingDir)).toEqual([]);

    // Also verify PDF into images field rejected with 400 cleanly on a fresh record
    const pdfRec = await createPublicRecord({ formKey: 'san_pham', title: 'PDF test' });
    const pdfRecId = (pdfRec.body.record as { id: string }).id;
    const pdfToken = pdfRec.body.token as string;
    const upDoc = await uploadPublicFile(
      pdfRecId,
      pdfToken,
      'minh_chung_doanh_thu',
      REAL_PDF_BYTES,
      'doanh-thu.pdf',
      'application/pdf',
    );
    expect(upDoc.res.status).toBe(201);
  });

  it('handles multer 2.5 limits & cleanup: >20 MB returns 413 Vietnamese message, wrong field name returns 400, aborted upload leaves .incoming empty', async () => {
    const created = await createPublicRecord({ formKey: 'san_pham', title: 'Kiểm thử multer 2.5' });
    expect(created.res.status).toBe(201);
    const id = (created.body.record as { id: string }).id;
    const token = created.body.token as string;
    const incomingDir = getIncomingUploadsDir(env.surveyUploadsDir);

    // 1. Oversize upload (>20 MB) -> 413 with existing Vietnamese message and no leftover temp file
    const oversizeBuf = Buffer.alloc(20 * 1024 * 1024 + 1024, 0x20);
    oversizeBuf.write('%PDF-1.4\n', 0, 'ascii');
    const oversize = await uploadPublicFile(
      id,
      token,
      'minh_chung_doanh_thu',
      oversizeBuf,
      'too-large.pdf',
      'application/pdf',
    );
    expect(oversize.res.status).toBe(413);
    expect(oversize.body).toEqual({ error: 'Dung lượng tệp vượt quá giới hạn tối đa 20 MB.' });
    expect(await fs.readdir(incomingDir)).toEqual([]);

    // 2. Wrong multipart field name (expected "file") -> 400 (LIMIT_UNEXPECTED_FILE) and no leftover temp file
    const wrongFieldForm = new FormData();
    wrongFieldForm.append('wrong_field', new Blob([REAL_PDF_BYTES], { type: 'application/pdf' }), 'doc.pdf');
    const wrongFieldRes = await fetch(
      `${baseUrl}/api/public/surveys/${id}/media?field=minh_chung_doanh_thu`,
      {
        method: 'POST',
        headers: tokenHeaders(token),
        body: wrongFieldForm,
      },
    );
    expect(wrongFieldRes.status).toBe(400);
    const wrongFieldBody = (await wrongFieldRes.json()) as { error?: string };
    expect(String(wrongFieldBody.error)).toContain('Lỗi tải tệp lên:');
    expect(await fs.readdir(incomingDir)).toEqual([]);

    // 3. Aborted mid-stream upload -> DiskStorage creates temp file, client drops socket, multer cleans up .incoming
    const boundary = '----mtAbortBoundary7MA4YWxkTrZu0gW';
    const partHeader = Buffer.from(
      `--${boundary}\r\n` +
        'Content-Disposition: form-data; name="file"; filename="aborted.pdf"\r\n' +
        'Content-Type: application/pdf\r\n\r\n',
      'utf-8',
    );
    const partialChunk = Buffer.alloc(256 * 1024, 0x41);
    partialChunk.write('%PDF-1.4\n', 0, 'ascii');
    const declaredTotalLength = partHeader.length + 2 * 1024 * 1024;

    const targetUrl = new URL(`${baseUrl}/api/public/surveys/${id}/media?field=minh_chung_doanh_thu`);
    await new Promise<void>((resolve, reject) => {
      const req = http.request(
        {
          hostname: targetUrl.hostname,
          port: targetUrl.port,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          method: 'POST',
          headers: {
            'x-survey-token': token,
            'content-type': `multipart/form-data; boundary=${boundary}`,
            'content-length': String(declaredTotalLength),
          },
        },
        () => {
          // Response not expected when client aborts before body finishes.
        },
      );

      let aborted = false;
      req.on('error', (err) => {
        if (aborted) {
          resolve();
        } else {
          reject(err);
        }
      });

      req.write(partHeader);
      req.write(partialChunk, () => {
        // Wait briefly until multer's DiskStorage has created the .upload temp file, then abort the socket.
        const deadline = Date.now() + 2000;
        const waitForDiskFile = async () => {
          while (Date.now() < deadline) {
            const entries = await fs.readdir(incomingDir);
            if (entries.length > 0) break;
            await new Promise((r) => setTimeout(r, 20));
          }
          aborted = true;
          req.destroy();
          resolve();
        };
        void waitForDiskFile().catch(reject);
      });
    });

    // Wait for multer's abort cleanup to unlink the temp file from .incoming
    const cleanupDeadline = Date.now() + 3000;
    let remaining: string[] = [];
    while (Date.now() < cleanupDeadline) {
      remaining = await fs.readdir(incomingDir);
      if (remaining.length === 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(remaining).toEqual([]);

    // Server remains healthy after aborted upload
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
  });

  it('enforces in-memory rate limits with 429 and Retry-After header when env limits are low', async () => {
    const prevCreate = process.env.SURVEY_RATE_LIMIT_CREATE;
    const prevWrite = process.env.SURVEY_RATE_LIMIT_WRITE;

    process.env.SURVEY_RATE_LIMIT_CREATE = '2';
    process.env.SURVEY_RATE_LIMIT_WRITE = '2';

    const isolated = await startServer();
    try {
      let lastId = '';
      let lastToken = '';
      // Create bucket limit = 2 -> 3rd request returns 429
      for (let i = 0; i < 2; i += 1) {
        const res = await fetch(`${isolated.baseUrl}/api/public/surveys`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            formKey: 'san_pham',
            villageId,
            title: `Rate limit test ${i}`,
            contributorName: 'Người gửi',
            consent: true,
          }),
        });
        expect(res.status).toBe(201);
        const body = (await res.json()) as { record?: { id?: string }; token?: string };
        if (body.record?.id) {
          createdSurveyIds.push(body.record.id);
          lastId = body.record.id;
          lastToken = body.token ?? '';
        }
      }

      const limitedCreate = await fetch(`${isolated.baseUrl}/api/public/surveys`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          formKey: 'san_pham',
          villageId,
          title: 'Rate limit test 3',
          contributorName: 'Người gửi',
          consent: true,
        }),
      });
      expect(limitedCreate.status).toBe(429);
      expect(Number(limitedCreate.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
      expect(await limitedCreate.json()).toEqual({ error: 'Bạn thao tác quá nhanh, vui lòng thử lại sau.' });

      // Write bucket limit = 2 -> 3rd PUT returns 429
      for (let rev = 1; rev <= 2; rev += 1) {
        const res = await fetch(`${isolated.baseUrl}/api/public/surveys/${lastId}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', 'x-survey-token': lastToken },
          body: JSON.stringify({ revision: rev, title: `Rate limit save ${rev}`, answers: {}, restrictedAnswers: {} }),
        });
        expect(res.status).toBe(200);
      }

      const limitedWrite = await fetch(`${isolated.baseUrl}/api/public/surveys/${lastId}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-survey-token': lastToken },
        body: JSON.stringify({ revision: 3, title: 'Rate limit save 3', answers: {}, restrictedAnswers: {} }),
      });
      expect(limitedWrite.status).toBe(429);
      expect(Number(limitedWrite.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
      expect(await limitedWrite.json()).toEqual({ error: 'Bạn thao tác quá nhanh, vui lòng thử lại sau.' });
    } finally {
      await stopServer(isolated.server);
      if (prevCreate === undefined) delete process.env.SURVEY_RATE_LIMIT_CREATE;
      else process.env.SURVEY_RATE_LIMIT_CREATE = prevCreate;
      if (prevWrite === undefined) delete process.env.SURVEY_RATE_LIMIT_WRITE;
      else process.env.SURVEY_RATE_LIMIT_WRITE = prevWrite;
    }
  });

  it('AT-IAM-05: links optional Bearer owner for ROLE_TOURIST/ROLE_RESIDENT/ROLE_MERCHANT only, preserves anonymous 201 on invalid/expired Bearer, ignores spoofed ids, and isolates /users/me/contributions', async () => {
    const iamCtx = await startIamTestServer(pool);
    const createdTenantIds: string[] = [];
    const localSurveyIds: string[] = [];

    try {
      const tourist1 = await iamCtx.createUserWithToken({
        prefix: 'contrib-t1',
        businessRole: 'ROLE_TOURIST',
      });
      const tourist2 = await iamCtx.createUserWithToken({
        prefix: 'contrib-t2',
        businessRole: 'ROLE_TOURIST',
      });
      const resident = await iamCtx.createUserWithToken({
        prefix: 'contrib-res',
        businessRole: 'ROLE_RESIDENT',
        residentVillageId: villageId,
      });
      // Merchant-only user (no tourist/resident role; ROLE_MERCHANT derived from active merchant tenant)
      const merchantOnly = await iamCtx.createUserWithToken({
        prefix: 'contrib-merch',
      });
      const merchantTenantRes = await pool.query<{ id: string }>(
        `INSERT INTO tenants (kind, name, village_id, status, created_by)
         VALUES ('merchant', 'Hộ KD Kiểm Thử Đóng Góp', $1, 'active', $2)
         RETURNING id`,
        [villageId, merchantOnly.userId],
      );
      createdTenantIds.push(merchantTenantRes.rows[0].id);
      await pool.query(
        `INSERT INTO tenant_memberships (tenant_id, user_id, member_role, status)
         VALUES ($1, $2, 'owner', 'active')`,
        [merchantTenantRes.rows[0].id, merchantOnly.userId],
      );

      // Tour-operator-only user (no tourist/resident/merchant role -> SRS Ch.8 empty cell -> must NOT link)
      const tourOpOnly = await iamCtx.createUserWithToken({
        prefix: 'contrib-tourop',
      });
      const tourOpTenantRes = await pool.query<{ id: string }>(
        `INSERT INTO tenants (kind, name, village_id, status, created_by)
         VALUES ('tour_operator', 'Lữ Hành Kiểm Thử', $1, 'active', $2)
         RETURNING id`,
        [villageId, tourOpOnly.userId],
      );
      createdTenantIds.push(tourOpTenantRes.rows[0].id);
      await pool.query(
        `INSERT INTO tenant_memberships (tenant_id, user_id, member_role, status)
         VALUES ($1, $2, 'owner', 'active')`,
        [tourOpTenantRes.rows[0].id, tourOpOnly.userId],
      );

      // Admin-only user (SYSTEM_ADMIN grant, no business roles -> must NOT link)
      const adminOnly = await iamCtx.createUserWithToken({
        prefix: 'contrib-adminonly',
        adminGrant: { profileCode: 'SYSTEM_ADMIN', scopeType: 'global' },
      });

      // Expired access token (issued 5 min ago with 60s ttl -> expired beyond clockTolerance)
      const keyMaterial = await iamCtx.keyProvider.getKeyMaterial();
      const expiredToken = (
        await signAccessToken({
          userId: tourist1.userId,
          sessionId: tourist1.sessionId,
          roles: ['ROLE_TOURIST'],
          keyMaterial,
          nowSeconds: Math.floor(Date.now() / 1000) - 300,
          ttlSeconds: 60,
        })
      ).token;

      const postSurvey = async (
        title: string,
        headers: Record<string, string> = {},
        extraBody: Record<string, unknown> = {},
      ) => {
        const res = await fetch(`${iamCtx.baseUrl}/api/public/surveys`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify({
            formKey: 'san_pham',
            villageId,
            title,
            contributorName: 'Người đóng góp kiểm thử',
            consent: true,
            ...extraBody,
          }),
        });
        expect(res.status).toBe(201);
        const body = (await res.json()) as {
          record: { id: string; revision: number };
          token: string;
        };
        localSurveyIds.push(body.record.id);
        return body;
      };

      const readContributorUserId = async (recordId: string): Promise<string | null> => {
        const res = await pool.query<{ contributor_user_id: string | null }>(
          'SELECT contributor_user_id FROM survey_records WHERE id = $1',
          [recordId],
        );
        return res.rows[0]?.contributor_user_id ?? null;
      };

      // 1. Anonymous create (plus spoofed body & header ids) -> contributor_user_id IS NULL
      const anonCreated = await postSurvey(
        'Đóng góp ẩn danh AT-IAM-05',
        { 'x-user-id': tourist1.userId, 'x-user-roles': 'ROLE_TOURIST' },
        { contributorUserId: tourist1.userId, contributor_user_id: tourist1.userId, userId: tourist1.userId },
      );
      expect(await readContributorUserId(anonCreated.record.id)).toBeNull();

      // 2. Valid ROLE_TOURIST Bearer -> linked + preserved across PUT save and POST submit
      const touristCreated = await postSurvey(
        'Đóng góp của du khách 1',
        { Authorization: `Bearer ${tourist1.token}` },
        { contributorUserId: tourist2.userId }, // body spoof ignored
      );
      expect(await readContributorUserId(touristCreated.record.id)).toBe(tourist1.userId);

      const saveRes = await fetch(`${iamCtx.baseUrl}/api/public/surveys/${touristCreated.record.id}`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'x-survey-token': touristCreated.token,
          Authorization: `Bearer ${tourist2.token}`, // cannot hijack owner on update
        },
        body: JSON.stringify({
          revision: touristCreated.record.revision,
          title: 'Đóng góp của du khách 1 (đã lưu)',
          answers: {},
          restrictedAnswers: {},
        }),
      });
      expect(saveRes.status).toBe(200);
      const savedBody = (await saveRes.json()) as { revision: number };
      expect(await readContributorUserId(touristCreated.record.id)).toBe(tourist1.userId);

      const submitRes = await fetch(
        `${iamCtx.baseUrl}/api/public/surveys/${touristCreated.record.id}/submit`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-survey-token': touristCreated.token,
            Authorization: `Bearer ${tourist2.token}`,
          },
          body: JSON.stringify({ revision: savedBody.revision }),
        },
      );
      expect(submitRes.status).toBe(200);
      expect(await readContributorUserId(touristCreated.record.id)).toBe(tourist1.userId);

      // 3. Valid ROLE_RESIDENT & ROLE_MERCHANT Bearer -> linked
      const residentCreated = await postSurvey('Đóng góp của người dân', {
        Authorization: `Bearer ${resident.token}`,
      });
      expect(await readContributorUserId(residentCreated.record.id)).toBe(resident.userId);

      const merchantCreated = await postSurvey('Đóng góp của hộ kinh doanh', {
        Authorization: `Bearer ${merchantOnly.token}`,
      });
      expect(await readContributorUserId(merchantCreated.record.id)).toBe(merchantOnly.userId);

      // 4. Forged & expired Bearer -> still 201 anonymous (NOT 401, NOT linked)
      const forgedCreated = await postSurvey('Đóng góp Bearer giả', {
        Authorization: 'Bearer not-a-real-jwt-token',
      });
      expect(await readContributorUserId(forgedCreated.record.id)).toBeNull();

      const expiredCreated = await postSurvey('Đóng góp Bearer hết hạn', {
        Authorization: `Bearer ${expiredToken}`,
      });
      expect(await readContributorUserId(expiredCreated.record.id)).toBeNull();

      // 5. ROLE_TOUR_OPERATOR-only & admin-only -> 201, NOT linked
      const tourOpCreated = await postSurvey('Đóng góp từ lữ hành', {
        Authorization: `Bearer ${tourOpOnly.token}`,
      });
      expect(await readContributorUserId(tourOpCreated.record.id)).toBeNull();

      const adminCreated = await postSurvey('Đóng góp từ admin-only', {
        Authorization: `Bearer ${adminOnly.token}`,
      });
      expect(await readContributorUserId(adminCreated.record.id)).toBeNull();

      // 6. GET /api/v1/users/me/contributions returns ONLY caller's own records
      const t1ListRes = await fetch(`${iamCtx.baseUrl}/api/v1/users/me/contributions`, {
        headers: { Authorization: `Bearer ${tourist1.token}` },
      });
      expect(t1ListRes.status).toBe(200);
      const t1Body = (await t1ListRes.json()) as {
        items: Array<{ id: string; title: string; status: string }>;
      };
      expect(t1Body.items.map((i) => i.id)).toEqual([touristCreated.record.id]);
      expect(t1Body.items[0].status).toBe('submitted');

      const t2ListRes = await fetch(`${iamCtx.baseUrl}/api/v1/users/me/contributions`, {
        headers: { Authorization: `Bearer ${tourist2.token}` },
      });
      expect(t2ListRes.status).toBe(200);
      const t2Body = (await t2ListRes.json()) as { items: Array<{ id: string }> };
      expect(t2Body.items).toEqual([]);
    } finally {
      if (localSurveyIds.length > 0) {
        await pool.query('DELETE FROM survey_records WHERE id = ANY($1::uuid[])', [localSurveyIds]);
      }
      if (createdTenantIds.length > 0) {
        await pool.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [createdTenantIds]);
      }
      await iamCtx.cleanup();
    }
  });
});
