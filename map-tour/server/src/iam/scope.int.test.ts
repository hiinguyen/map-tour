import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';

describe('AT-IAM-02: Village scope enforcement & editor/moderator separation of duties', () => {
  let ctx: IamTestContext;
  let villageA: { id: string; slug: string; name: string };
  let villageB: { id: string; slug: string; name: string };
  let siteInB: string;
  let editorTokenA: string;
  let moderatorTokenA: string;
  let resourceAId: string;
  let resourceBId: string;
  let surveyAId: string;
  let surveyBId: string;
  const createdResourceIds: string[] = [];
  const createdSurveyIds: string[] = [];

  beforeAll(async () => {
    ctx = await startIamTestServer(pool);

    const vRes = await pool.query<{ id: string; slug: string; name: string }>(
      `SELECT v.id, v.slug, v.name
         FROM villages v
        WHERE v.slug IS NOT NULL
          AND EXISTS (SELECT 1 FROM sites s WHERE s.village_id = v.id)
        ORDER BY v.name ASC
        LIMIT 2`,
    );
    expect(vRes.rows.length).toBe(2);
    villageA = vRes.rows[0];
    villageB = vRes.rows[1];

    siteInB = (
      await pool.query<{ id: string }>(`SELECT id FROM sites WHERE village_id = $1 LIMIT 1`, [
        villageB.id,
      ])
    ).rows[0].id;

    editorTokenA = (
      await ctx.createUserWithToken({
        prefix: 'scope-editor-a',
        adminGrant: {
          profileCode: 'DATA_EDITOR',
          scopeType: 'village',
          villageIds: [villageA.id],
        },
      })
    ).token;

    moderatorTokenA = (
      await ctx.createUserWithToken({
        prefix: 'scope-mod-a',
        adminGrant: {
          profileCode: 'CONTENT_MODERATOR',
          scopeType: 'village',
          villageIds: [villageA.id],
        },
      })
    ).token;

    // Seed one resource & one submitted survey in villageA and one of each in villageB
    const resA = await pool.query<{ id: string }>(
      `INSERT INTO tourism_resources (village_id, resource_group, name, name_key, status, source_type, source_name)
       VALUES ($1, 'kien_truc', 'SCOPE_RES_A_ONLY', 'scope res a only', 'draft', 'manual', 'Scope Test Source')
       RETURNING id`,
      [villageA.id],
    );
    resourceAId = resA.rows[0].id;
    createdResourceIds.push(resourceAId);
    const leafCat = await pool.query<{ code: string }>(
      `SELECT code FROM tourism_resource_categories WHERE is_active = true AND is_leaf = true ORDER BY code ASC LIMIT 1`,
    );
    await pool.query(
      `INSERT INTO tourism_resource_category_assignments (resource_id, category_code, is_primary)
       VALUES ($1, $2, true)`,
      [resourceAId, leafCat.rows[0].code],
    );

    const resB = await pool.query<{ id: string }>(
      `INSERT INTO tourism_resources (village_id, resource_group, name, name_key, status, source_type)
       VALUES ($1, 'kien_truc', 'SCOPE_RES_B_FOREIGN', 'scope res b foreign', 'pending_review', 'manual')
       RETURNING id`,
      [villageB.id],
    );
    resourceBId = resB.rows[0].id;
    createdResourceIds.push(resourceBId);

    const survA = await pool.query<{ id: string }>(
      `INSERT INTO survey_records (form_key, form_version, village_id, title, status, source, submitted_at)
       VALUES ('kien_truc', '1.0', $1, 'SCOPE_SURVEY_A', 'submitted', 'admin', now())
       RETURNING id`,
      [villageA.id],
    );
    surveyAId = survA.rows[0].id;
    createdSurveyIds.push(surveyAId);

    const survB = await pool.query<{ id: string }>(
      `INSERT INTO survey_records (form_key, form_version, village_id, title, status, source, submitted_at)
       VALUES ('kien_truc', '1.0', $1, 'SCOPE_SURVEY_B_FOREIGN', 'submitted', 'admin', now())
       RETURNING id`,
      [villageB.id],
    );
    surveyBId = survB.rows[0].id;
    createdSurveyIds.push(surveyBId);
  });

  afterAll(async () => {
    if (createdResourceIds.length > 0) {
      await pool.query(`DELETE FROM tourism_resources WHERE id = ANY($1::uuid[])`, [
        createdResourceIds,
      ]);
    }
    if (createdSurveyIds.length > 0) {
      await pool.query(`DELETE FROM survey_records WHERE id = ANY($1::uuid[])`, [createdSurveyIds]);
    }
    await ctx.cleanup();
    await pool.end();
  });

  it('restricts village-scoped DATA_EDITOR to own village on lists, details (404), updates (404), creates (403), and Excel export', async () => {
    // 1. List resources: sees ONLY villageA; never sees villageB
    const listAllRes = await fetch(`${ctx.baseUrl}/api/admin/resources?pageSize=100`, {
      headers: { Authorization: `Bearer ${editorTokenA}` },
    });
    expect(listAllRes.status).toBe(200);
    const listAll = (await listAllRes.json()) as {
      items: Array<{ id: string; villageId: string; name: string }>;
    };
    expect(listAll.items.some((r) => r.id === resourceAId)).toBe(true);
    expect(listAll.items.every((r) => r.villageId === villageA.id)).toBe(true);
    expect(listAll.items.some((r) => r.id === resourceBId)).toBe(false);

    // Filtering explicitly by foreign villageB returns empty result (not an error — avoids probing)
    const listForeignRes = await fetch(
      `${ctx.baseUrl}/api/admin/resources?village=${villageB.id}`,
      { headers: { Authorization: `Bearer ${editorTokenA}` } },
    );
    expect(listForeignRes.status).toBe(200);
    const listForeign = (await listForeignRes.json()) as { items: unknown[]; total: number };
    expect(listForeign.total).toBe(0);
    expect(listForeign.items).toEqual([]);

    // 2. Foreign detail -> 404; foreign update -> 404
    const foreignDetail = await fetch(`${ctx.baseUrl}/api/admin/resources/${resourceBId}`, {
      headers: { Authorization: `Bearer ${editorTokenA}` },
    });
    expect(foreignDetail.status).toBe(404);

    const foreignPatch = await fetch(`${ctx.baseUrl}/api/admin/resources/${resourceBId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${editorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: 1, name: 'Hijacked' }),
    });
    expect(foreignPatch.status).toBe(404);

    // Foreign village sites / site update -> 404
    const foreignSites = await fetch(
      `${ctx.baseUrl}/api/admin/villages/${villageB.id}/sites`,
      { headers: { Authorization: `Bearer ${editorTokenA}` } },
    );
    expect(foreignSites.status).toBe(404);

    const foreignSitePatch = await fetch(`${ctx.baseUrl}/api/admin/sites/${siteInB}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${editorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Hijacked Site' }),
    });
    expect(foreignSitePatch.status).toBe(404);

    // 3. Create resource in foreign villageB -> 403 out_of_scope
    const createForeign = await fetch(`${ctx.baseUrl}/api/admin/resources`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${editorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        villageId: villageB.id,
        resourceGroup: 'kien_truc',
        name: 'Forbidden Foreign Resource',
      }),
    });
    expect(createForeign.status).toBe(403);
    expect((await createForeign.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'out_of_scope' },
    });

    // Create resource in own villageA -> 201
    const createOwn = await fetch(`${ctx.baseUrl}/api/admin/resources`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${editorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        villageId: villageA.id,
        resourceGroup: 'kien_truc',
        name: 'Allowed Own Village Resource',
      }),
    });
    expect(createOwn.status).toBe(201);
    const createdBody = (await createOwn.json()) as { id: string; revision: number };
    createdResourceIds.push(createdBody.id);

    // Attempt to move own resource to foreign villageB via PATCH -> 403 out_of_scope
    const moveOut = await fetch(`${ctx.baseUrl}/api/admin/resources/${createdBody.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${editorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: createdBody.revision, villageId: villageB.id }),
    });
    expect(moveOut.status).toBe(403);
    expect((await moveOut.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'out_of_scope' },
    });

    // 4. Export Excel is forced-filtered to villageA (zero villageB rows in workbook!)
    const exportRes = await fetch(`${ctx.baseUrl}/api/admin/resource-exports.xlsx`, {
      headers: { Authorization: `Bearer ${editorTokenA}` },
    });
    expect(exportRes.status).toBe(200);
    const buf = Buffer.from(await exportRes.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const sheet = wb.getWorksheet('Tài nguyên')!;
    const exportedText: string[] = [];
    sheet.eachRow((row) => {
      exportedText.push(String(row.values));
    });
    const joined = exportedText.join('\n');
    expect(joined).toContain('SCOPE_RES_A_ONLY');
    expect(joined).not.toContain('SCOPE_RES_B_FOREIGN');

    // 5. Survey list filtered to villageA; foreign survey detail -> 404
    const survListRes = await fetch(`${ctx.baseUrl}/api/admin/surveys`, {
      headers: { Authorization: `Bearer ${editorTokenA}` },
    });
    expect(survListRes.status).toBe(200);
    const survList = (await survListRes.json()) as Array<{ id: string; villageId: string }>;
    expect(survList.some((s) => s.id === surveyAId)).toBe(true);
    expect(survList.every((s) => s.villageId === villageA.id)).toBe(true);
    expect(survList.some((s) => s.id === surveyBId)).toBe(false);

    const foreignSurvDetail = await fetch(`${ctx.baseUrl}/api/admin/surveys/${surveyBId}`, {
      headers: { Authorization: `Bearer ${editorTokenA}` },
    });
    expect(foreignSurvDetail.status).toBe(404);
  });

  it('enforces separation of duties: DATA_EDITOR cannot verify/approve; CONTENT_MODERATOR cannot edit and gets 404 on foreign review', async () => {
    // 1. DATA_EDITOR CAN submit own resource (draft -> pending_review)
    const editorSubmit = await fetch(`${ctx.baseUrl}/api/admin/resources/${resourceAId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${editorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'submit', revision: 1 }),
    });
    expect(editorSubmit.status).toBe(200);
    const submittedRes = (await editorSubmit.json()) as { status: string; revision: number };
    expect(submittedRes.status).toBe('pending_review');

    // 2. DATA_EDITOR CANNOT verify resource (403) or review survey (403)
    const editorVerify = await fetch(`${ctx.baseUrl}/api/admin/resources/${resourceAId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${editorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'verify', revision: submittedRes.revision }),
    });
    expect(editorVerify.status).toBe(403);

    const editorReview = await fetch(`${ctx.baseUrl}/api/admin/surveys/${surveyAId}/review`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${editorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: 1, decision: 'approve' }),
    });
    expect(editorReview.status).toBe(403);

    // 3. CONTENT_MODERATOR CANNOT edit resource (403), CANNOT submit resource (403), CANNOT edit survey (403)
    const modPatch = await fetch(`${ctx.baseUrl}/api/admin/resources/${resourceAId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${moderatorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: submittedRes.revision, name: 'Mod Edit' }),
    });
    expect(modPatch.status).toBe(403);

    const modSubmit = await fetch(`${ctx.baseUrl}/api/admin/resources/${resourceAId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${moderatorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'submit', revision: submittedRes.revision }),
    });
    expect(modSubmit.status).toBe(403);

    const modEditSurvey = await fetch(`${ctx.baseUrl}/api/admin/surveys/${surveyAId}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${moderatorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: 1, title: 'Mod Edit Survey' }),
    });
    expect(modEditSurvey.status).toBe(403);

    // 4. CONTENT_MODERATOR (villageA) gets 404 on foreign surveyB review & foreign resourceB verify
    const modForeignReview = await fetch(`${ctx.baseUrl}/api/admin/surveys/${surveyBId}/review`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${moderatorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: 1, decision: 'approve' }),
    });
    expect(modForeignReview.status).toBe(404);

    const modForeignVerify = await fetch(
      `${ctx.baseUrl}/api/admin/resources/${resourceBId}/status`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${moderatorTokenA}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'verify', revision: 1 }),
      },
    );
    expect(modForeignVerify.status).toBe(404);

    // 5. CONTENT_MODERATOR (villageA) CAN verify own resourceA and approve own surveyA
    const modVerifyOwn = await fetch(`${ctx.baseUrl}/api/admin/resources/${resourceAId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${moderatorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'verify', revision: submittedRes.revision }),
    });
    expect(modVerifyOwn.status).toBe(200);
    expect(((await modVerifyOwn.json()) as { status: string }).status).toBe('verified');

    const modReviewOwn = await fetch(`${ctx.baseUrl}/api/admin/surveys/${surveyAId}/review`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${moderatorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        revision: 1,
        decision: 'reject',
        note: 'Kiểm thử phạm vi duyệt của kiểm duyệt viên.',
      }),
    });
    expect(modReviewOwn.status).toBe(200);
    expect(((await modReviewOwn.json()) as { status: string }).status).toBe('rejected');
  });
});
