import crypto from 'node:crypto';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';
import { env } from '../env.js';
import { createContribution, saveContribution, submitContribution } from '../survey/contributionService.js';
import { escapeLikePrefix } from '../survey/resourceCategories.js';

interface CategoryNode {
  code: string;
  parentCode: string | null;
  level: number;
  name: string;
  examples: string | null;
  sortOrder: number;
  isLeaf: boolean;
  isActive: boolean;
  isSelectable: boolean;
  selectable: boolean;
  origin: 'standard' | 'admin';
  usageCount: number;
  branchUsageCount: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
  path: string[];
}

interface CategoryEvent {
  id: string;
  categoryCode: string;
  action: 'created' | 'updated' | 'moved' | 'deactivated' | 'reactivated';
  actor: 'admin';
  actorLabel: string;
  requestId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  note: string | null;
  createdAt: string;
}

describe('Module 4.3 — Admin Resource Category Management API integration tests', () => {
  let server: http.Server;
  let baseUrl: string;
  let adminKey: string;
  let villageId: string;
  const createdSurveyIds: string[] = [];
  const createdCategoryCodes: string[] = [];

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
    villageId = villagesRes.rows[0].id;
  });

  afterAll(async () => {
    // Clean up survey records first (cascades survey_record_categories)
    if (createdSurveyIds.length > 0) {
      await pool.query('DELETE FROM survey_records WHERE id = ANY($1::uuid[])', [createdSurveyIds]);
    }
    // Clean up all category events and any admin categories (deepest level first for parent_code FK)
    await pool.query('DELETE FROM tourism_resource_category_events');
    for (let lv = 6; lv >= 1; lv -= 1) {
      await pool.query(`DELETE FROM tourism_resource_categories WHERE origin = 'admin' AND level = $1`, [lv]);
    }
    // Restore standard nodes touched by tests so subsequent migration tests see pristine seed data
    await pool.query(
      `UPDATE tourism_resource_categories
          SET examples = NULL
        WHERE code = '1.1.1.2'`,
    );
    await pool.query(
      `UPDATE tourism_resource_categories
          SET is_active = true,
              is_selectable = true,
              revision = 1
        WHERE origin = 'standard'`,
    );
    await pool.query(
      `UPDATE tourism_resource_categories c
          SET is_leaf = NOT EXISTS (
            SELECT 1 FROM tourism_resource_categories ch WHERE ch.parent_code = c.code
          )
        WHERE origin = 'standard'`,
    );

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

  async function apiJson<T = Record<string, unknown>>(
    method: string,
    urlPath: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<{ status: number; data: T }> {
    const headers: Record<string, string> = authHeaders(extraHeaders);
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, data: data as T };
  }

  async function createSubmittedSurvey(formKey: string, title: string): Promise<{ id: string; revision: number }> {
    const created = await createContribution(pool, {
      formKey,
      villageId,
      title,
      contributorName: 'Người dân test 4.3',
      contributorContact: '0900123456',
      consent: true,
    });
    createdSurveyIds.push(created.record.id);
    let rev = created.record.revision;

    let answers: Record<string, unknown> | null = null;
    if (formKey === 'kien_truc') {
      answers = { ten_cong_trinh: title };
    } else if (formKey === 'my_thuat') {
      answers = {
        loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
        vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
      };
    }

    if (answers) {
      const saved = await saveContribution(pool, created.record.id, created.token, {
        revision: rev,
        title,
        answers,
        restrictedAnswers: {},
      });
      rev = saved.revision;
    }

    const submitted = await submitContribution(pool, created.record.id, created.token, {
      revision: rev,
    });
    return { id: submitted.id, revision: submitted.revision };
  }

  async function getCatalogue(): Promise<{
    categories: CategoryNode[];
    suggestions: Record<string, string[]>;
  }> {
    const res = await apiJson<{ categories: CategoryNode[]; suggestions: Record<string, string[]> }>(
      'GET',
      '/api/admin/resource-categories',
    );
    expect(res.status).toBe(200);
    return res.data;
  }

  it('requires x-admin-key (401) on every category management route and exposes no DELETE route (404)', async () => {
    const endpoints: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/api/admin/resource-categories' },
      { method: 'POST', path: '/api/admin/resource-categories' },
      { method: 'PATCH', path: '/api/admin/resource-categories/1.1.1.1' },
      { method: 'POST', path: '/api/admin/resource-categories/1.1.1.1/deactivate' },
      { method: 'POST', path: '/api/admin/resource-categories/1.1.1.1/reactivate' },
      { method: 'GET', path: '/api/admin/resource-categories/1.1.1.1/impact' },
      { method: 'GET', path: '/api/admin/resource-categories/1.1.1.1/events' },
      { method: 'DELETE', path: '/api/admin/resource-categories/1.1.1.1' },
    ];

    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: ep.method === 'POST' || ep.method === 'PATCH' ? { 'content-type': 'application/json' } : undefined,
        body: ep.method === 'POST' || ep.method === 'PATCH' ? JSON.stringify({}) : undefined,
      });
      expect(res.status, `${ep.method} ${ep.path} without key must return 401`).toBe(401);
    }

    // With admin key, DELETE must not exist (404 or 405)
    const delRes = await fetch(`${baseUrl}/api/admin/resource-categories/1.1.1.1`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    expect([404, 405]).toContain(delRes.status);
  });

  it('proves recursive branch filter produces identical results to legacy prefix logic across all 49 standard nodes', async () => {
    // Seed records across multiple branches (primary + secondary, including shared ancestors)
    const r1 = await createSubmittedSurvey('kien_truc', 'Đình làng đồng bằng');
    const r2 = await createSubmittedSurvey('phi_vat_the', 'Hội làng và chèo');
    const r3 = await createSubmittedSurvey('canh_quan', 'Đầm sen và cây đa');

    const assign1 = await apiJson('PUT', `/api/admin/surveys/${r1.id}/categories`, {
      revision: r1.revision,
      primary: '1.1.1.1',
      secondary: ['1.1.2.1'],
    });
    expect(assign1.status).toBe(200);

    const assign2 = await apiJson('PUT', `/api/admin/surveys/${r2.id}/categories`, {
      revision: r2.revision,
      primary: '1.2.1.1',
      secondary: ['1.2.2.1', '1.2.3.2'],
    });
    expect(assign2.status).toBe(200);

    const assign3 = await apiJson('PUT', `/api/admin/surveys/${r3.id}/categories`, {
      revision: r3.revision,
      primary: '2.1',
      secondary: ['1.1.1.5', '2.3.3'],
    });
    expect(assign3.status).toBe(200);

    const catalogue = await getCatalogue();
    const standardCodes = catalogue.categories.filter((c) => c.origin === 'standard').map((c) => c.code);
    expect(standardCodes).toHaveLength(49);

    for (const code of standardCodes) {
      const apiRes = await apiJson<Array<{ id: string }>>(
        'GET',
        `/api/admin/surveys?category=${encodeURIComponent(code)}`,
      );
      expect(apiRes.status).toBe(200);
      const apiIds = apiRes.data.map((r) => r.id).sort();

      const legacyRes = await pool.query<{ id: string }>(
        `SELECT sr.id
           FROM survey_records sr
          WHERE EXISTS (
            SELECT 1
              FROM survey_record_categories src
             WHERE src.record_id = sr.id
               AND (src.category_code = $1 OR src.category_code LIKE $2 ESCAPE '\\')
          )`,
        [code, `${escapeLikePrefix(code)}.%`],
      );
      const legacyIds = legacyRes.rows.map((r) => r.id).sort();

      expect(apiIds, `Branch filter mismatch on standard node ${code}`).toEqual(legacyIds);
    }

    // Verify usageCount and branchUsageCount (distinct records in subtree!)
    const byCode = new Map(catalogue.categories.map((c) => [c.code, c]));
    expect(byCode.get('1.2.1.1')?.usageCount).toBe(1);
    expect(byCode.get('1.2.1.1')?.branchUsageCount).toBe(1);
    // r2 has 3 categories under 1.2 (1.2.1.1, 1.2.2.1, 1.2.3.2) -> distinct branchUsageCount on 1.2 must be 1!
    expect(byCode.get('1.2')?.usageCount).toBe(0);
    expect(byCode.get('1.2')?.branchUsageCount).toBe(1);
    // Under root 1: r1 (1.1.1.1, 1.1.2.1), r2 (1.2.*), r3 (1.1.1.5) -> 3 distinct records
    expect(byCode.get('1')?.branchUsageCount).toBe(3);
    // Under root 2: r3 (2.1, 2.3.3) -> 1 distinct record
    expect(byCode.get('2')?.branchUsageCount).toBe(1);
  });

  it('validates create rules: trim/length/control-chars, examples <= 1000, code regex & uniqueness, auto-suggest next free n, parent_in_use 409, leaf->group flip, depth <= 6, and event logging', async () => {
    // 1. Validation failures -> 400
    const badCreates: Array<{ label: string; body: Record<string, unknown> }> = [
      { label: 'blank name', body: { parentCode: '1.2.3', name: '   ' } },
      { label: 'name > 200', body: { parentCode: '1.2.3', name: 'a'.repeat(201) } },
      { label: 'name with newline', body: { parentCode: '1.2.3', name: 'Nghề\ndệt' } },
      { label: 'name with NUL', body: { parentCode: '1.2.3', name: 'Nghề\u0000dệt' } },
      { label: 'name with BELL', body: { parentCode: '1.2.3', name: 'Nghề\u0007dệt' } },
      { label: 'examples > 1000', body: { parentCode: '1.2.3', name: 'Hợp lệ', examples: 'x'.repeat(1001) } },
      { label: 'bad code regex 0.1', body: { parentCode: '1.2.3', code: '0.1', name: 'Hợp lệ' } },
      { label: 'bad code regex abc', body: { parentCode: '1.2.3', code: 'abc', name: 'Hợp lệ' } },
      { label: 'bad code regex trailing dot', body: { parentCode: '1.2.3', code: '1.2.', name: 'Hợp lệ' } },
      { label: 'missing parent', body: { parentCode: '9.9.9', name: 'Hợp lệ' } },
      { label: 'sortOrder 0', body: { parentCode: '1.2.3', name: 'Hợp lệ', sortOrder: 0 } },
    ];
    for (const tc of badCreates) {
      const res = await apiJson('POST', '/api/admin/resource-categories', tc.body);
      expect(res.status, `POST (${tc.label}) must return 400`).toBe(400);
    }

    // 2. Duplicate code -> 409 code_already_exists
    const dupRes = await apiJson<{ code?: string }>('POST', '/api/admin/resource-categories', {
      parentCode: '1.2.3',
      code: '1.2.3.1',
      name: 'Trùng mã chuẩn',
    });
    expect(dupRes.status).toBe(409);
    expect(dupRes.data.code).toBe('code_already_exists');

    // 3. D-5: Child under a STANDARD leaf (without records AND with records) -> 409 standard_leaf_locked
    // Takes precedence over parent_in_use; nothing written (no event, parent is_leaf still true, revision unchanged)
    const expectedStdLeafMsg =
      'Không thể thêm danh mục con vào mục chuẩn có thể chọn. Hãy chọn một nhóm danh mục làm danh mục cha.';

    const stdLeafUnusedBefore = (await getCatalogue()).categories.find((c) => c.code === '1.1.1.2')!;
    expect(stdLeafUnusedBefore.origin).toBe('standard');
    expect(stdLeafUnusedBefore.isLeaf).toBe(true);
    expect(stdLeafUnusedBefore.usageCount).toBe(0);

    const stdLeafUnusedRes = await apiJson<{ code?: string; error?: string }>(
      'POST',
      '/api/admin/resource-categories',
      {
        parentCode: '1.1.1.2',
        name: 'Con dưới mục lá chuẩn chưa có hồ sơ',
      },
    );
    expect(stdLeafUnusedRes.status).toBe(409);
    expect(stdLeafUnusedRes.data.code).toBe('standard_leaf_locked');
    expect(stdLeafUnusedRes.data.error).toBe(expectedStdLeafMsg);

    const stdLeafUnusedAfter = (await getCatalogue()).categories.find((c) => c.code === '1.1.1.2')!;
    expect(stdLeafUnusedAfter.isLeaf).toBe(true);
    expect(stdLeafUnusedAfter.revision).toBe(stdLeafUnusedBefore.revision);
    const stdLeafUnusedEvents = await apiJson<{ events: CategoryEvent[] }>(
      'GET',
      '/api/admin/resource-categories/1.1.1.2/events',
    );
    expect(stdLeafUnusedEvents.data.events).toHaveLength(0);

    // Precedence over parent_in_use: 1.1.1.1 is a standard leaf WITH 1 assigned record -> still standard_leaf_locked
    const stdLeafUsedRes = await apiJson<{ code?: string; error?: string }>(
      'POST',
      '/api/admin/resource-categories',
      {
        parentCode: '1.1.1.1',
        name: 'Con dưới mục lá chuẩn đã có hồ sơ',
      },
    );
    expect(stdLeafUsedRes.status).toBe(409);
    expect(stdLeafUsedRes.data.code).toBe('standard_leaf_locked');
    expect(stdLeafUsedRes.data.error).toBe(expectedStdLeafMsg);

    // 4. Create with omitted code under standard group 1.2.3 -> 201, auto-suggests 1.2.3.3, logs created event with x-request-id
    const reqId = 'req-create-uc2-001';
    const created1 = await apiJson<CategoryNode>(
      'POST',
      '/api/admin/resource-categories',
      {
        parentCode: '1.2.3',
        name: '  Nghề dệt chiếu  ',
        examples: '  chiếu cói, chiếu hoa  ',
      },
      { 'x-request-id': reqId },
    );
    expect(created1.status).toBe(201);
    expect(created1.data.code).toBe('1.2.3.3');
    expect(created1.data.name).toBe('Nghề dệt chiếu');
    expect(created1.data.examples).toBe('chiếu cói, chiếu hoa');
    expect(created1.data.level).toBe(4);
    expect(created1.data.isLeaf).toBe(true);
    expect(created1.data.isActive).toBe(true);
    expect(created1.data.isSelectable).toBe(true);
    expect(created1.data.selectable).toBe(true);
    expect(created1.data.origin).toBe('admin');
    expect(created1.data.revision).toBe(1);
    createdCategoryCodes.push(created1.data.code);

    const ev1 = await apiJson<{ events: CategoryEvent[] }>('GET', '/api/admin/resource-categories/1.2.3.3/events');
    expect(ev1.status).toBe(200);
    expect(ev1.data.events).toHaveLength(1);
    expect(ev1.data.events[0].action).toBe('created');
    expect(ev1.data.events[0].actor).toBe('admin');
    expect(ev1.data.events[0].actorLabel).toBe('Quản trị (khoá chung)');
    expect(ev1.data.events[0].requestId).toBe(reqId);
    expect(ev1.data.events[0].before).toBeNull();
    expect(ev1.data.events[0].after).toMatchObject({
      code: '1.2.3.3',
      parentCode: '1.2.3',
      name: 'Nghề dệt chiếu',
      origin: 'admin',
    });

    // 5. Create child under an unused ADMIN leaf (1.2.3.3 -> level 5) -> 201, flips parent is_leaf=false;
    //    Create another child under that ADMIN group (1.2.3.3 -> 1.2.3.3.2) -> 201;
    //    Assign a record to admin leaf 1.2.3.3.2 -> creating child under it returns 409 parent_in_use (with count)!
    //    Also test level 6 & depth 7 rejected!
    // Omit x-request-id to verify UUID auto-generation
    const lv5 = await apiJson<CategoryNode>('POST', '/api/admin/resource-categories', {
      parentCode: '1.2.3.3',
      name: 'Dệt chiếu cói trắng',
    });
    expect(lv5.status).toBe(201);
    expect(lv5.data.code).toBe('1.2.3.3.1');
    expect(lv5.data.level).toBe(5);
    createdCategoryCodes.push(lv5.data.code);

    const evLv5 = await apiJson<{ events: CategoryEvent[] }>('GET', '/api/admin/resource-categories/1.2.3.3.1/events');
    expect(evLv5.data.events[0].requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    const catAfterLv5 = await getCatalogue();
    const parent1233 = catAfterLv5.categories.find((c) => c.code === '1.2.3.3')!;
    expect(parent1233.isLeaf).toBe(false);
    expect(parent1233.selectable).toBe(false);

    // Child under ADMIN group (1.2.3.3) -> 201
    const adminGroupChild = await apiJson<CategoryNode>('POST', '/api/admin/resource-categories', {
      parentCode: '1.2.3.3',
      name: 'Dệt chiếu hoa',
    });
    expect(adminGroupChild.status).toBe(201);
    expect(adminGroupChild.data.code).toBe('1.2.3.3.2');
    expect(adminGroupChild.data.level).toBe(5);
    createdCategoryCodes.push(adminGroupChild.data.code);

    // Assign a survey to admin leaf 1.2.3.3.2, then try adding a child -> 409 parent_in_use (with count)
    const recAdminLeaf = await createSubmittedSurvey('san_pham', 'Chiếu hoa kiểm thử parent_in_use');
    const assignAdminLeaf = await apiJson('PUT', `/api/admin/surveys/${recAdminLeaf.id}/categories`, {
      revision: recAdminLeaf.revision,
      primary: '1.2.3.3.2',
      secondary: [],
    });
    expect(assignAdminLeaf.status).toBe(200);

    const adminLeafInUseRes = await apiJson<{ code?: string; usageCount?: number; count?: number }>(
      'POST',
      '/api/admin/resource-categories',
      {
        parentCode: '1.2.3.3.2',
        name: 'Con dưới mục lá quản trị đang gán',
      },
    );
    expect(adminLeafInUseRes.status).toBe(409);
    expect(adminLeafInUseRes.data.code).toBe('parent_in_use');
    expect(adminLeafInUseRes.data.usageCount).toBe(1);
    expect(adminLeafInUseRes.data.count).toBe(1);

    // Clear recAdminLeaf category so 1.2.3.3.2 does not affect later counts unexpectedly, or keep a clean sibling for PATCH
    const clearAdminLeaf = await apiJson('PUT', `/api/admin/surveys/${recAdminLeaf.id}/categories`, {
      revision: (assignAdminLeaf.data as { revision: number }).revision,
      primary: null,
      secondary: [],
    });
    expect(clearAdminLeaf.status).toBe(200);

    const lv6 = await apiJson<CategoryNode>('POST', '/api/admin/resource-categories', {
      parentCode: '1.2.3.3.1',
      name: 'Chiếu cói dệt tay',
    });
    expect(lv6.status).toBe(201);
    expect(lv6.data.code).toBe('1.2.3.3.1.1');
    expect(lv6.data.level).toBe(6);
    createdCategoryCodes.push(lv6.data.code);

    // Depth 7 rejected with 400 max_depth_exceeded
    const lv7 = await apiJson<{ code?: string }>('POST', '/api/admin/resource-categories', {
      parentCode: '1.2.3.3.1.1',
      name: 'Quá sâu cấp 7',
    });
    expect(lv7.status).toBe(400);
    expect(lv7.data.code).toBe('max_depth_exceeded');
  });

  it('enforces PATCH rules: revision conflict, locked fields (standard name/parent, code always, non-leaf isSelectable), cycle detection, depth recompute on move, parent leaf flips, impact preview, and branch filter after move', async () => {
    const catalogue = await getCatalogue();
    const stdLeaf = catalogue.categories.find((c) => c.code === '1.1.1.2')!;
    const stdGroup = catalogue.categories.find((c) => c.code === '1.1.1')!;

    // 1. Stale revision -> 409 revision_conflict
    const staleRes = await apiJson<{ code?: string }>('PATCH', '/api/admin/resource-categories/1.1.1.2', {
      revision: stdLeaf.revision + 5,
      examples: 'cập nhật cũ',
    });
    expect(staleRes.status).toBe(409);
    expect(staleRes.data.code).toBe('revision_conflict');

    // 2. Locked fields on standard node: name, parentCode, code -> 409 field_locked
    const lockName = await apiJson<{ code?: string; fields?: string[] }>(
      'PATCH',
      '/api/admin/resource-categories/1.1.1.2',
      { revision: stdLeaf.revision, name: 'Đổi tên chuẩn' },
    );
    expect(lockName.status).toBe(409);
    expect(lockName.data.code).toBe('field_locked');
    expect(lockName.data.fields).toContain('name');

    const lockParent = await apiJson<{ code?: string; fields?: string[] }>(
      'PATCH',
      '/api/admin/resource-categories/1.1.1.2',
      { revision: stdLeaf.revision, parentCode: '2.3' },
    );
    expect(lockParent.status).toBe(409);
    expect(lockParent.data.code).toBe('field_locked');
    expect(lockParent.data.fields).toContain('parentCode');

    const lockCodeStd = await apiJson<{ code?: string }>('PATCH', '/api/admin/resource-categories/1.1.1.2', {
      revision: stdLeaf.revision,
      code: '9.9.9',
    });
    expect(lockCodeStd.status).toBe(409);
    expect(lockCodeStd.data.code).toBe('field_locked');

    // Non-leaf isSelectable locked -> 409 field_locked
    const lockGroupSelectable = await apiJson<{ code?: string }>(
      'PATCH',
      '/api/admin/resource-categories/1.1.1',
      { revision: stdGroup.revision, isSelectable: false },
    );
    expect(lockGroupSelectable.status).toBe(409);
    expect(lockGroupSelectable.data.code).toBe('field_locked');

    // Standard node editable fields: examples & sortOrder succeed, bump revision, record before/after
    const editStd = await apiJson<CategoryNode>(
      'PATCH',
      '/api/admin/resource-categories/1.1.1.2',
      { revision: stdLeaf.revision, examples: 'nhà gỗ kẻ truyền, nhà ba gian', sortOrder: 2 },
      { 'x-request-id': 'req-std-edit-1' },
    );
    expect(editStd.status).toBe(200);
    expect(editStd.data.examples).toBe('nhà gỗ kẻ truyền, nhà ba gian');
    expect(editStd.data.revision).toBe(stdLeaf.revision + 1);

    const stdEvents = await apiJson<{ events: CategoryEvent[] }>(
      'GET',
      '/api/admin/resource-categories/1.1.1.2/events',
    );
    expect(stdEvents.data.events[0]).toMatchObject({
      action: 'updated',
      requestId: 'req-std-edit-1',
      before: { examples: null },
      after: { examples: 'nhà gỗ kẻ truyền, nhà ba gian' },
    });

    // 3. Admin node: code still locked, name editable
    const node1233 = catalogue.categories.find((c) => c.code === '1.2.3.3')!;
    const lockCodeAdmin = await apiJson<{ code?: string }>('PATCH', '/api/admin/resource-categories/1.2.3.3', {
      revision: node1233.revision,
      code: '2.3.9',
    });
    expect(lockCodeAdmin.status).toBe(409);
    expect(lockCodeAdmin.data.code).toBe('field_locked');

    const renameAdmin = await apiJson<CategoryNode>('PATCH', '/api/admin/resource-categories/1.2.3.3', {
      revision: node1233.revision,
      name: 'Nghề dệt chiếu truyền thống',
    });
    expect(renameAdmin.status).toBe(200);
    expect(renameAdmin.data.name).toBe('Nghề dệt chiếu truyền thống');
    let rev1233 = renameAdmin.data.revision;

    // 4. Cycle detection: move onto self or descendant -> 409 cycle
    const selfCycle = await apiJson<{ code?: string }>('PATCH', '/api/admin/resource-categories/1.2.3.3', {
      revision: rev1233,
      parentCode: '1.2.3.3',
    });
    expect(selfCycle.status).toBe(409);
    expect(selfCycle.data.code).toBe('cycle');

    const descCycle = await apiJson<{ code?: string }>('PATCH', '/api/admin/resource-categories/1.2.3.3', {
      revision: rev1233,
      parentCode: '1.2.3.3.1.1',
    });
    expect(descCycle.status).toBe(409);
    expect(descCycle.data.code).toBe('cycle');

    // 5. D-5: Move admin node under a standard leaf (unused OR used) -> 409 standard_leaf_locked + impact preview blocks it
    const impactStdLeaf = await apiJson<{
      moveAllowed: boolean | null;
      moveBlockCode: string | null;
      moveBlockReason: string | null;
    }>('GET', '/api/admin/resource-categories/1.2.3.3.1.1/impact?parentCode=1.1.1.2');
    expect(impactStdLeaf.status).toBe(200);
    expect(impactStdLeaf.data.moveAllowed).toBe(false);
    expect(impactStdLeaf.data.moveBlockCode).toBe('standard_leaf_locked');
    expect(impactStdLeaf.data.moveBlockReason).toContain('mục chuẩn có thể chọn');

    const moveUnderStdLeafUnused = await apiJson<{ code?: string }>(
      'PATCH',
      '/api/admin/resource-categories/1.2.3.3.1.1',
      { revision: 1, parentCode: '1.1.1.2' },
    );
    expect(moveUnderStdLeafUnused.status).toBe(409);
    expect(moveUnderStdLeafUnused.data.code).toBe('standard_leaf_locked');

    const moveUnderStdLeafUsed = await apiJson<{ code?: string }>(
      'PATCH',
      '/api/admin/resource-categories/1.2.3.3.1.1',
      { revision: 1, parentCode: '1.1.1.1' },
    );
    expect(moveUnderStdLeafUsed.status).toBe(409);
    expect(moveUnderStdLeafUsed.data.code).toBe('standard_leaf_locked');

    // 5b. Subtree depth limit on move: create an admin level-4 node (1.2.3.4) under standard group 1.2.3.
    // Moving 1.2.3.3 (subtree height 2: 1.2.3.3 -> 1.2.3.3.1 -> 1.2.3.3.1.1) under 1.2.3.4 (level 4)
    // would put leaf at level 5 + 2 = 7 -> 400 max_depth_exceeded!
    const adminLv4 = await apiJson<CategoryNode>('POST', '/api/admin/resource-categories', {
      parentCode: '1.2.3',
      name: 'Mục quản trị cấp 4 kiểm thử độ sâu',
    });
    expect(adminLv4.status).toBe(201);
    expect(adminLv4.data.code).toBe('1.2.3.4');
    createdCategoryCodes.push(adminLv4.data.code);

    const depthMove = await apiJson<{ code?: string }>('PATCH', '/api/admin/resource-categories/1.2.3.3', {
      revision: rev1233,
      parentCode: '1.2.3.4',
    });
    expect(depthMove.status).toBe(400);
    expect(depthMove.data.code).toBe('max_depth_exceeded');

    // 6. Move onto an in-use ADMIN leaf (1.2.3.4 after assigning a record) -> 409 parent_in_use
    const recInUseAdmin = await createSubmittedSurvey('san_pham', 'Hồ sơ gắn mục quản trị 1.2.3.4');
    const setInUseAdmin = await apiJson('PUT', `/api/admin/surveys/${recInUseAdmin.id}/categories`, {
      revision: recInUseAdmin.revision,
      primary: '1.2.3.4',
      secondary: [],
    });
    expect(setInUseAdmin.status).toBe(200);

    const inUseMove = await apiJson<{ code?: string; usageCount?: number }>(
      'PATCH',
      '/api/admin/resource-categories/1.2.3.3.1.1',
      { revision: 1, parentCode: '1.2.3.4' },
    );
    expect(inUseMove.status).toBe(409);
    expect(inUseMove.data.code).toBe('parent_in_use');
    expect(inUseMove.data.usageCount).toBe(1);

    // Clear 1.2.3.4 assignment so branch count assertions on 1.2.3 below remain exact
    await apiJson('PUT', `/api/admin/surveys/${recInUseAdmin.id}/categories`, {
      revision: (setInUseAdmin.data as { revision: number }).revision,
      primary: null,
      secondary: [],
    });

    // 7. Assign a survey to leaf 1.2.3.3.1.1, then preview impact and MOVE subtree 1.2.3.3 under 2.3 (level 2)!
    const recMat = await createSubmittedSurvey('san_pham', 'Chiếu cói dệt tay thử chuyển nhánh');
    const setMat = await apiJson('PUT', `/api/admin/surveys/${recMat.id}/categories`, {
      revision: recMat.revision,
      primary: '1.2.3.3.1.1',
      secondary: [],
    });
    expect(setMat.status).toBe(200);

    // Impact preview before moving 1.2.3.3 -> 2.3
    const impactMove = await apiJson<{
      code: string;
      usageCount: number;
      branchUsageCount: number;
      descendantCount: number;
      currentParentCode: string | null;
      currentPath: string[];
      targetParentCode: string | null;
      targetPath: string[] | null;
      moveAllowed: boolean | null;
      moveBlockCode: string | null;
    }>('GET', '/api/admin/resource-categories/1.2.3.3/impact?parentCode=2.3');
    expect(impactMove.status).toBe(200);
    expect(impactMove.data.branchUsageCount).toBe(1);
    expect(impactMove.data.descendantCount).toBe(3); // 1.2.3.3.1, 1.2.3.3.1.1, 1.2.3.3.2
    expect(impactMove.data.currentParentCode).toBe('1.2.3');
    expect(impactMove.data.targetParentCode).toBe('2.3');
    expect(impactMove.data.moveAllowed).toBe(true);
    expect(impactMove.data.moveBlockCode).toBeNull();
    expect(impactMove.data.targetPath).toEqual([
      'Tài nguyên du lịch tự nhiên',
      'Khí hậu, thủy văn, hệ sinh thái',
      'Nghề dệt chiếu truyền thống',
    ]);

    // Execute MOVE 1.2.3.3 -> 2.3 (level changes 4 -> 3; descendants 5->4 and 6->5)
    const moved = await apiJson<CategoryNode>(
      'PATCH',
      '/api/admin/resource-categories/1.2.3.3',
      { revision: rev1233, parentCode: '2.3' },
      { 'x-request-id': 'req-move-1233' },
    );
    expect(moved.status).toBe(200);
    expect(moved.data.code).toBe('1.2.3.3'); // code unchanged!
    expect(moved.data.parentCode).toBe('2.3');
    expect(moved.data.level).toBe(3);
    expect(moved.data.revision).toBe(rev1233 + 1);

    // Verify descendant levels recomputed!
    const catAfterMove = await getCatalogue();
    const byCodeAfterMove = new Map(catAfterMove.categories.map((c) => [c.code, c]));
    expect(byCodeAfterMove.get('1.2.3.3.1')?.level).toBe(4);
    expect(byCodeAfterMove.get('1.2.3.3.1.1')?.level).toBe(5);

    // Verify move event before/after
    const moveEvents = await apiJson<{ events: CategoryEvent[] }>(
      'GET',
      '/api/admin/resource-categories/1.2.3.3/events',
    );
    expect(moveEvents.data.events[0]).toMatchObject({
      action: 'moved',
      requestId: 'req-move-1233',
      before: { parentCode: '1.2.3', level: 4 },
      after: { parentCode: '2.3', level: 3 },
    });

    // Branch filter after move: ?category=2.3 and ?category=2 now include recMat; ?category=1.2.3 and ?category=1.2 do NOT!
    const filter23 = await apiJson<Array<{ id: string }>>('GET', '/api/admin/surveys?category=2.3');
    expect(filter23.data.some((r) => r.id === recMat.id)).toBe(true);
    const filter2 = await apiJson<Array<{ id: string }>>('GET', '/api/admin/surveys?category=2');
    expect(filter2.data.some((r) => r.id === recMat.id)).toBe(true);

    const filter123 = await apiJson<Array<{ id: string }>>('GET', '/api/admin/surveys?category=1.2.3');
    expect(filter123.data.some((r) => r.id === recMat.id)).toBe(false);
    const filter12 = await apiJson<Array<{ id: string }>>('GET', '/api/admin/surveys?category=1.2');
    expect(filter12.data.some((r) => r.id === recMat.id)).toBe(false);

    // Branch usage counts updated via parent_code recursion!
    expect(byCodeAfterMove.get('2.3')?.branchUsageCount).toBe(2); // r3 (2.3.3) + recMat (1.2.3.3.1.1)
    expect(byCodeAfterMove.get('1.2.3')?.branchUsageCount).toBe(1); // only r2 (1.2.3.2), NOT recMat

    // Moving the ONLY child (1.2.3.3.1.1) out of 1.2.3.3.1 turns 1.2.3.3.1 back into a leaf!
    const moveLastChild = await apiJson<CategoryNode>('PATCH', '/api/admin/resource-categories/1.2.3.3.1.1', {
      revision: 1,
      parentCode: '2.3',
    });
    expect(moveLastChild.status).toBe(200);
    expect(moveLastChild.data.level).toBe(3);

    const catAfterLastMove = await getCatalogue();
    const oldParent = catAfterLastMove.categories.find((c) => c.code === '1.2.3.3.1')!;
    expect(oldParent.isLeaf).toBe(true);
    expect(oldParent.selectable).toBe(true);
  });

  it('handles leaf deactivation/isSelectable=false, keeps already-assigned codes, filters suggestions, and satisfies Human addendum parent-deactivation rules', async () => {
    // 1. Setup: record A already holds 1.1.2.2 (under parent 1.1.2); record B has no categories yet.
    const recA = await createSubmittedSurvey('my_thuat', 'Chạm khắc đã gán trước khi ngừng dùng');
    const recB = await createSubmittedSurvey('my_thuat', 'Hồ sơ mới kiểm tra chặn gán');

    const assignA = await apiJson<{ revision: number }>('PUT', `/api/admin/surveys/${recA.id}/categories`, {
      revision: recA.revision,
      primary: '1.1.2.2',
      secondary: [],
    });
    expect(assignA.status).toBe(200);
    let recARev = assignA.data.revision;

    // 2. Impact preview for deactivating group 1.1.2 (has 6 leaf descendants, 2 records in branch: r1 on 1.1.2.1 + recA on 1.1.2.2)
    const impact112 = await apiJson<{
      usageCount: number;
      branchUsageCount: number;
      descendantCount: number;
      targetParentCode: string | null;
      moveAllowed: boolean | null;
    }>('GET', '/api/admin/resource-categories/1.1.2/impact');
    expect(impact112.status).toBe(200);
    expect(impact112.data.usageCount).toBe(0);
    expect(impact112.data.branchUsageCount).toBe(2);
    expect(impact112.data.descendantCount).toBe(6);
    expect(impact112.data.targetParentCode).toBeNull();
    expect(impact112.data.moveAllowed).toBeNull();

    // 3. HUMAN ADDENDUM MANDATORY TEST: Deactivate parent group 1.1.2
    const catBeforeDeact = await getCatalogue();
    const group112 = catBeforeDeact.categories.find((c) => c.code === '1.1.2')!;

    // Stale revision on deactivate -> 409 revision_conflict
    const staleDeact = await apiJson<{ code?: string }>(
      'POST',
      '/api/admin/resource-categories/1.1.2/deactivate',
      { revision: group112.revision + 10 },
    );
    expect(staleDeact.status).toBe(409);
    expect(staleDeact.data.code).toBe('revision_conflict');

    const deactGroup = await apiJson<{
      category: CategoryNode;
      affectedRecordCount: number;
      affectedBranchRecordCount: number;
      descendantCount: number;
    }>(
      'POST',
      '/api/admin/resource-categories/1.1.2/deactivate',
      { revision: group112.revision, note: 'Tạm ẩn nhóm mỹ thuật để rà soát' },
      { 'x-request-id': 'req-deact-112' },
    );
    expect(deactGroup.status).toBe(200);
    expect(deactGroup.data.category.isActive).toBe(false);
    expect(deactGroup.data.category.selectable).toBe(false);
    expect(deactGroup.data.category.revision).toBe(group112.revision + 1);
    expect(deactGroup.data.affectedRecordCount).toBe(0);
    expect(deactGroup.data.affectedBranchRecordCount).toBe(2);
    expect(deactGroup.data.descendantCount).toBe(6);

    // Every descendant of 1.1.2 must have selectable=false in list, while their OWN isActive remains TRUE!
    const catWhileGroupInactive = await getCatalogue();
    const descendants112 = catWhileGroupInactive.categories.filter((c) => c.parentCode === '1.1.2');
    expect(descendants112).toHaveLength(6);
    for (const desc of descendants112) {
      expect(desc.isActive, `Descendant ${desc.code} own isActive must NOT be modified`).toBe(true);
      expect(desc.isSelectable).toBe(true);
      expect(desc.selectable, `Descendant ${desc.code} effective selectable must be false`).toBe(false);
    }

    // Suggestions for my_thuat (which are 1.1.2.1..1.1.2.6) are now empty because none are effective-selectable!
    expect(catWhileGroupInactive.suggestions.my_thuat).toEqual([]);

    // PUT /surveys/:id/categories -> 400 category_not_selectable for a NEW assignment to a descendant leaf (primary or secondary)
    const assignNewPrimary = await apiJson<{ code?: string }>('PUT', `/api/admin/surveys/${recB.id}/categories`, {
      revision: recB.revision,
      primary: '1.1.2.2',
      secondary: [],
    });
    expect(assignNewPrimary.status).toBe(400);
    expect(assignNewPrimary.data.code).toBe('category_not_selectable');

    const assignNewSecondary = await apiJson<{ code?: string }>('PUT', `/api/admin/surveys/${recB.id}/categories`, {
      revision: recB.revision,
      primary: '1.1.1.1',
      secondary: ['1.1.2.3'],
    });
    expect(assignNewSecondary.status).toBe(400);
    expect(assignNewSecondary.data.code).toBe('category_not_selectable');

    // Record A (already holding 1.1.2.2) STILL displays 1.1.2.2 and can KEEP it while adding an active secondary!
    const getA = await apiJson<{
      categories: { primary: { code: string; name: string } | null; secondary: Array<{ code: string }> };
      suggestedCategoryCodes: string[];
    }>('GET', `/api/admin/surveys/${recA.id}`);
    expect(getA.status).toBe(200);
    expect(getA.data.categories.primary?.code).toBe('1.1.2.2');
    expect(getA.data.suggestedCategoryCodes).toEqual([]);

    const keepOldAddActive = await apiJson<{
      revision: number;
      categories: { primary: { code: string } | null; secondary: Array<{ code: string }> };
    }>('PUT', `/api/admin/surveys/${recA.id}/categories`, {
      revision: recARev,
      primary: '1.1.2.2', // already assigned -> allowed to stay!
      secondary: ['2.1'], // active -> allowed!
    });
    expect(keepOldAddActive.status).toBe(200);
    expect(keepOldAddActive.data.categories.primary?.code).toBe('1.1.2.2');
    expect(keepOldAddActive.data.categories.secondary.map((s) => s.code)).toEqual(['2.1']);
    recARev = keepOldAddActive.data.revision;

    // Record A still CANNOT add a different inactive descendant (1.1.2.3) that wasn't already on it
    const addSiblingInactive = await apiJson<{ code?: string }>('PUT', `/api/admin/surveys/${recA.id}/categories`, {
      revision: recARev,
      primary: '1.1.2.2',
      secondary: ['1.1.2.3'],
    });
    expect(addSiblingInactive.status).toBe(400);
    expect(addSiblingInactive.data.code).toBe('category_not_selectable');

    // Reactivate parent group 1.1.2 -> restores selectability of all descendants & suggestions!
    const reactGroup = await apiJson<{ category: CategoryNode }>(
      'POST',
      '/api/admin/resource-categories/1.1.2/reactivate',
      { revision: deactGroup.data.category.revision },
      { 'x-request-id': 'req-react-112' },
    );
    expect(reactGroup.status).toBe(200);
    expect(reactGroup.data.category.isActive).toBe(true);
    expect(reactGroup.data.category.revision).toBe(deactGroup.data.category.revision + 1);

    const catAfterReact = await getCatalogue();
    for (const desc of catAfterReact.categories.filter((c) => c.parentCode === '1.1.2')) {
      expect(desc.isActive).toBe(true);
      expect(desc.selectable).toBe(true);
    }
    expect(catAfterReact.suggestions.my_thuat).toEqual([
      '1.1.2.1',
      '1.1.2.2',
      '1.1.2.3',
      '1.1.2.4',
      '1.1.2.5',
      '1.1.2.6',
    ]);

    // Now record B CAN assign 1.1.2.2!
    const assignNowOk = await apiJson('PUT', `/api/admin/surveys/${recB.id}/categories`, {
      revision: recB.revision,
      primary: '1.1.2.2',
      secondary: [],
    });
    expect(assignNowOk.status).toBe(200);

    // Verify events on 1.1.2 recorded deactivated + reactivated with before/after
    const groupEvents = await apiJson<{ events: CategoryEvent[] }>(
      'GET',
      '/api/admin/resource-categories/1.1.2/events',
    );
    expect(groupEvents.data.events).toHaveLength(2);
    expect(groupEvents.data.events[0]).toMatchObject({
      action: 'reactivated',
      requestId: 'req-react-112',
      before: { isActive: false },
      after: { isActive: true },
    });
    expect(groupEvents.data.events[1]).toMatchObject({
      action: 'deactivated',
      requestId: 'req-deact-112',
      before: { isActive: true },
      after: { isActive: false },
    });

    // 4. Leaf with isSelectable=false also blocks new assignment (400 category_not_selectable) & omits from suggestions
    const leaf22 = catAfterReact.categories.find((c) => c.code === '2.2')!;
    const setUnselectable = await apiJson<CategoryNode>('PATCH', '/api/admin/resource-categories/2.2', {
      revision: leaf22.revision,
      isSelectable: false,
    });
    expect(setUnselectable.status).toBe(200);
    expect(setUnselectable.data.isActive).toBe(true);
    expect(setUnselectable.data.isSelectable).toBe(false);
    expect(setUnselectable.data.selectable).toBe(false);

    const catAfterUnselect = await getCatalogue();
    expect(catAfterUnselect.suggestions.canh_quan).not.toContain('2.2');

    const assignUnselectable = await apiJson<{ code?: string }>(
      'PUT',
      `/api/admin/surveys/${recA.id}/categories`,
      {
        revision: recARev,
        primary: '1.1.2.2',
        secondary: ['2.2'],
      },
    );
    expect(assignUnselectable.status).toBe(400);
    expect(assignUnselectable.data.code).toBe('category_not_selectable');

    // Restore 2.2 isSelectable=true
    const restore22 = await apiJson<CategoryNode>('PATCH', '/api/admin/resource-categories/2.2', {
      revision: setUnselectable.data.revision,
      isSelectable: true,
    });
    expect(restore22.status).toBe(200);
    expect(restore22.data.selectable).toBe(true);
  });
});
