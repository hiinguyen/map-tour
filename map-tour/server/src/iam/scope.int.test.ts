import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';

async function waitForAuditEvent(correlationId: string) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const res = await pool.query<{
      actor_user_id: string | null;
      actor_kind: string;
      action: string;
      target_id: string | null;
      outcome: string;
      status_code: number | null;
    }>(
      `SELECT actor_user_id, actor_kind, action, target_id, outcome, status_code
         FROM iam_audit_events
        WHERE correlation_id = $1
        ORDER BY id DESC
        LIMIT 1`,
      [correlationId],
    );
    if (res.rows[0]) return res.rows[0];
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for audit event correlation_id=${correlationId}`);
}

function collectAllWorkbookCellText(wb: ExcelJS.Workbook): string {
  const parts: string[] = [];
  for (const ws of wb.worksheets) {
    ws.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        const val = cell.value;
        if (val === null || val === undefined) return;
        if (typeof val === 'object') {
          parts.push(JSON.stringify(val));
        } else {
          parts.push(String(val));
        }
      });
    });
  }
  return parts.join('\n');
}

describe('AT-IAM-02: Village scope enforcement & editor/moderator separation of duties', () => {
  let ctx: IamTestContext;
  let villageA: { id: string; slug: string; name: string };
  let villageB: { id: string; slug: string; name: string };
  let siteInB: string;
  let editorTokenA: string;
  let editorGlobalToken: string;
  let moderatorA: { userId: string; token: string };
  let moderatorGlobal: { userId: string; token: string };
  let ownerUser: { userId: string; token: string };
  let sysAdminToken: string;
  let govWithJurToken: string;
  let leafCategoryCode: string;
  let resourceAId: string;
  let resourceBId: string;
  let surveyAId: string;
  let surveyBId: string;
  const createdResourceIds: string[] = [];
  const createdSurveyIds: string[] = [];
  const createdCraftProductIds: string[] = [];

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

    editorGlobalToken = (
      await ctx.createUserWithToken({
        prefix: 'scope-editor-glob',
        adminGrant: {
          profileCode: 'DATA_EDITOR',
          scopeType: 'global',
        },
      })
    ).token;

    moderatorA = await ctx.createUserWithToken({
      prefix: 'scope-mod-a',
      adminGrant: {
        profileCode: 'CONTENT_MODERATOR',
        scopeType: 'village',
        villageIds: [villageA.id],
      },
    });

    moderatorGlobal = await ctx.createUserWithToken({
      prefix: 'scope-mod-glob',
      adminGrant: {
        profileCode: 'CONTENT_MODERATOR',
        scopeType: 'global',
      },
    });

    ownerUser = await ctx.createUserWithToken({
      prefix: 'scope-owner',
      adminGrant: {
        profileCode: 'OWNER',
        scopeType: 'global',
      },
    });

    sysAdminToken = (
      await ctx.createUserWithToken({
        prefix: 'scope-sysadmin',
        adminGrant: {
          profileCode: 'SYSTEM_ADMIN',
          scopeType: 'global',
        },
      })
    ).token;

    govWithJurToken = (
      await ctx.createUserWithToken({
        prefix: 'scope-gov-jur',
        businessRole: 'ROLE_GOV_OFFICER',
        govVillageIds: [villageA.id],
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
    leafCategoryCode = leafCat.rows[0].code;
    await pool.query(
      `INSERT INTO tourism_resource_category_assignments (resource_id, category_code, is_primary)
       VALUES ($1, $2, true)`,
      [resourceAId, leafCategoryCode],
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
    if (createdCraftProductIds.length > 0) {
      await pool.query(`DELETE FROM craft_products WHERE id = ANY($1::uuid[])`, [
        createdCraftProductIds,
      ]);
    }
    if (createdSurveyIds.length > 0) {
      await pool.query(
        `DELETE FROM media WHERE owner_entity_type = 'survey_records' AND owner_entity_id = ANY($1::uuid[])`,
        [createdSurveyIds],
      );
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

  it('enforces separation of duties: DATA_EDITOR cannot verify/approve or edit contributions; CONTENT_MODERATOR cannot edit resources and gets 404 on foreign review', async () => {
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

    // 3. CONTENT_MODERATOR CANNOT edit resource (403) or submit resource (403)
    const modPatch = await fetch(`${ctx.baseUrl}/api/admin/resources/${resourceAId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${moderatorA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: submittedRes.revision, name: 'Mod Edit' }),
    });
    expect(modPatch.status).toBe(403);

    const modSubmit = await fetch(`${ctx.baseUrl}/api/admin/resources/${resourceAId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${moderatorA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'submit', revision: submittedRes.revision }),
    });
    expect(modSubmit.status).toBe(403);

    // 4. CONTENT_MODERATOR (villageA) gets 404 on foreign surveyB review & foreign resourceB verify
    const modForeignReview = await fetch(`${ctx.baseUrl}/api/admin/surveys/${surveyBId}/review`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${moderatorA.token}`,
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
          Authorization: `Bearer ${moderatorA.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'verify', revision: 1 }),
      },
    );
    expect(modForeignVerify.status).toBe(404);

    // 5. CONTENT_MODERATOR (villageA) CAN verify own resourceA and approve/reject own surveyA
    const modVerifyOwn = await fetch(`${ctx.baseUrl}/api/admin/resources/${resourceAId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${moderatorA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'verify', revision: submittedRes.revision }),
    });
    expect(modVerifyOwn.status).toBe(200);
    expect(((await modVerifyOwn.json()) as { status: string }).status).toBe('verified');

    const modReviewOwn = await fetch(`${ctx.baseUrl}/api/admin/surveys/${surveyAId}/review`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${moderatorA.token}`,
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

  it('AD-02: DATA_EDITOR gets 403 on contribution edits; CONTENT_MODERATOR (global/village) & OWNER allowed; proves 4.1 editable statuses & audit row', async () => {
    // Seed a submitted survey in villageA with a media row, and one in villageB
    const survEditA = (
      await pool.query<{ id: string }>(
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, source, submitted_at)
         VALUES ('kien_truc', '1.0', $1, 'AD02 Submitted A', 'submitted', 'admin', now())
         RETURNING id`,
        [villageA.id],
      )
    ).rows[0].id;
    createdSurveyIds.push(survEditA);

    const mediaRowId = (
      await pool.query<{ id: string }>(
        `INSERT INTO media (owner_entity_type, owner_entity_id, kind, url, caption)
         VALUES ('survey_records', $1, 'anh', '/private/fake-ad02.png', 'AD02 Media')
         RETURNING id`,
        [survEditA],
      )
    ).rows[0].id;

    // 1. DATA_EDITOR (both global and village-scoped) => 403 on PUT /surveys/:id, PUT .../categories, DELETE .../media/:mediaId
    for (const editorTok of [editorTokenA, editorGlobalToken]) {
      const putSurv = await fetch(`${ctx.baseUrl}/api/admin/surveys/${survEditA}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${editorTok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ revision: 1, title: 'Editor Forbidden Edit' }),
      });
      expect(putSurv.status).toBe(403);

      const putCat = await fetch(`${ctx.baseUrl}/api/admin/surveys/${survEditA}/categories`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${editorTok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ revision: 1, primary: leafCategoryCode, secondary: [] }),
      });
      expect(putCat.status).toBe(403);

      const delMedia = await fetch(
        `${ctx.baseUrl}/api/admin/surveys/${survEditA}/media/${mediaRowId}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${editorTok}` },
        },
      );
      expect(delMedia.status).toBe(403);
    }

    // 2. CONTENT_MODERATOR (villageA): own village => 200 (+ verified audit row); foreign villageB => 404
    const corrModEdit = crypto.randomUUID();
    const modEditOwn = await fetch(`${ctx.baseUrl}/api/admin/surveys/${survEditA}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${moderatorA.token}`,
        'Content-Type': 'application/json',
        'X-Correlation-Id': corrModEdit,
      },
      body: JSON.stringify({ revision: 1, title: 'AD02 Moderated Title' }),
    });
    expect(modEditOwn.status).toBe(200);
    const editedBody = (await modEditOwn.json()) as { title: string; revision: number };
    expect(editedBody.title).toBe('AD02 Moderated Title');

    const auditRow = await waitForAuditEvent(corrModEdit);
    expect(auditRow.actor_kind).toBe('user');
    expect(auditRow.actor_user_id).toBe(moderatorA.userId);
    expect(auditRow.target_id).toBe(survEditA);
    expect(auditRow.outcome).toBe('success');
    expect(auditRow.status_code).toBe(200);

    // Village-scoped moderator on own village categories => 200
    const modCatOwn = await fetch(`${ctx.baseUrl}/api/admin/surveys/${survEditA}/categories`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${moderatorA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: editedBody.revision, primary: leafCategoryCode, secondary: [] }),
    });
    expect(modCatOwn.status).toBe(200);
    const catBody = (await modCatOwn.json()) as { revision: number };

    // Village-scoped moderator on foreign villageB => 404
    const modEditForeign = await fetch(`${ctx.baseUrl}/api/admin/surveys/${surveyBId}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${moderatorA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: 1, title: 'Foreign Forbidden' }),
    });
    expect(modEditForeign.status).toBe(404);

    // 3. CONTENT_MODERATOR (global) can edit surveyB (200) and delete media on survEditA (200)
    const globModEditB = await fetch(`${ctx.baseUrl}/api/admin/surveys/${surveyBId}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${moderatorGlobal.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: 1, title: 'AD02 Global Mod Edited B' }),
    });
    expect(globModEditB.status).toBe(200);

    const globModDelMedia = await fetch(
      `${ctx.baseUrl}/api/admin/surveys/${survEditA}/media/${mediaRowId}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${moderatorGlobal.token}` },
      },
    );
    expect(globModDelMedia.status).toBe(200);
    const delMediaBody = (await globModDelMedia.json()) as { ok: boolean; revision: number };

    // 4. OWNER is also allowed to edit submitted surveys (200)
    const ownerEdit = await fetch(`${ctx.baseUrl}/api/admin/surveys/${survEditA}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${ownerUser.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: delMediaBody.revision, title: 'AD02 Owner Edited A' }),
    });
    expect(ownerEdit.status).toBe(200);

    // 5. Prove 4.1 editable status rules (no behaviour change):
    // PUT /admin/surveys/:id is editable ONLY in status 'submitted'; draft/returned/approved/rejected => 409 not_submitted
    for (const nonEditableStatus of ['draft', 'returned', 'approved', 'rejected'] as const) {
      const isReviewed = nonEditableStatus !== 'draft';
      const reviewNote =
        nonEditableStatus === 'returned' || nonEditableStatus === 'rejected'
          ? 'Ghi chú kiểm thử trạng thái'
          : null;
      const sId = (
        await pool.query<{ id: string }>(
          `INSERT INTO survey_records (
             form_key, form_version, village_id, title, status, source,
             submitted_at, reviewed_at, review_note
           )
           VALUES ('kien_truc', '1.0', $1, $2, $3, 'admin', $4, $5, $6)
           RETURNING id`,
          [
            villageA.id,
            `Status Rule ${nonEditableStatus}`,
            nonEditableStatus,
            isReviewed ? new Date() : null,
            isReviewed ? new Date() : null,
            reviewNote,
          ],
        )
      ).rows[0].id;
      createdSurveyIds.push(sId);

      const res = await fetch(`${ctx.baseUrl}/api/admin/surveys/${sId}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${moderatorGlobal.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ revision: 1, title: 'Should Fail' }),
      });
      expect(res.status, `Status ${nonEditableStatus} must not be editable via PUT`).toBe(409);
      expect((await res.json()) as { code?: string }).toMatchObject({ code: 'not_submitted' });
    }
  });

  it('AD-03: blocks SYSTEM_ADMIN, CONTENT_MODERATOR, ROLE_GOV_OFFICER (with jurisdiction) from Excel export; enforces village scope; leaks ZERO restricted/contact/user data', async () => {
    // 1. SYSTEM_ADMIN, CONTENT_MODERATOR, ROLE_GOV_OFFICER (with jurisdiction) => 403
    for (const [label, tok] of [
      ['SYSTEM_ADMIN', sysAdminToken],
      ['CONTENT_MODERATOR', moderatorGlobal.token],
      ['ROLE_GOV_OFFICER_with_jurisdiction', govWithJurToken],
    ] as const) {
      const res = await fetch(`${ctx.baseUrl}/api/admin/resource-exports.xlsx`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      expect(res.status, `${label} must get 403 on resource export`).toBe(403);
    }

    // 2. Village-scoped DATA_EDITOR requesting foreign villageB => 200 with 0 data rows
    const foreignExpRes = await fetch(
      `${ctx.baseUrl}/api/admin/resource-exports.xlsx?village=${villageB.id}`,
      { headers: { Authorization: `Bearer ${editorTokenA}` } },
    );
    expect(foreignExpRes.status).toBe(200);
    const foreignWb = new ExcelJS.Workbook();
    await foreignWb.xlsx.load(
      Buffer.from(await foreignExpRes.arrayBuffer()) as unknown as Parameters<
        typeof foreignWb.xlsx.load
      >[0],
    );
    const foreignText = collectAllWorkbookCellText(foreignWb);
    expect(foreignText).not.toContain('SCOPE_RES_B_FOREIGN');
    expect(foreignText).not.toContain('SCOPE_RES_A_ONLY');
    // Sheet 1 has only rows 1..3 (title, subtitle, header) when 0 resources exported
    expect(foreignWb.getWorksheet('Tài nguyên')!.rowCount).toBeLessThanOrEqual(3);

    // 3. Seed sensitive/restricted data + contributor contact + user PII and scan EVERY workbook cell
    const craftId = (
      await pool.query<{ id: string }>(
        `INSERT INTO craft_products (village_id, name, product_group)
         VALUES ($1, 'AD03 Craft Export Item', 'gốm')
         RETURNING id`,
        [villageA.id],
      )
    ).rows[0].id;
    createdCraftProductIds.push(craftId);

    await pool.query(
      `INSERT INTO craft_products_internal (product_id, average_revenue_per_year)
       VALUES ($1, 'SECRET_REVENUE_99887766')`,
      [craftId],
    );

    const craftResId = (
      await pool.query<{ id: string }>(
        `INSERT INTO tourism_resources (
           village_id, resource_group, name, name_key, status, source_type,
           linked_craft_product_id, attributes
         )
         VALUES (
           $1, 'san_pham', 'AD03_EXPORTED_CRAFT_RESOURCE', 'ad03 exported craft resource',
           'verified', 'linked_entity', $2,
           '{"restricted_secret":"RESTRICTED_ATTR_SENTINEL_AD03"}'::jsonb
         )
         RETURNING id`,
        [villageA.id, craftId],
      )
    ).rows[0].id;
    createdResourceIds.push(craftResId);

    const linkedSurveyId = (
      await pool.query<{ id: string }>(
        `INSERT INTO survey_records (
           form_key, form_version, village_id, title, status, source,
           contributor_name, contributor_contact, consent_at, access_token_hash,
           submitted_at, reviewed_at, restricted_answers
         )
         VALUES (
           'san_pham', '1.0', $1, 'AD03 Linked Survey', 'approved', 'public',
           'Nguyen Van Bi Mat', '0911999888 / contrib-secret-ad03@test.local', now(), $2,
           now(), now(),
           '{"owner_phone":"0977666555","internal_note":"SURVEY_RESTRICTED_SENTINEL_AD03"}'::jsonb
         )
         RETURNING id`,
        [
          villageA.id,
          crypto.createHash('sha256').update(crypto.randomBytes(16)).digest('hex'),
        ],
      )
    ).rows[0].id;
    createdSurveyIds.push(linkedSurveyId);

    await pool.query(
      `INSERT INTO tourism_resource_survey_links (resource_id, survey_record_id) VALUES ($1, $2)`,
      [craftResId, linkedSurveyId],
    );

    const piiUser = await ctx.createUserWithToken({
      prefix: 'ad03-user-pii',
      businessRole: 'ROLE_TOURIST',
    });
    await pool.query(
      `UPDATE users SET email = 'secret-user-ad03@test.local', email_normalized = 'secret-user-ad03@test.local', phone = '0966555444' WHERE id = $1`,
      [piiUser.userId],
    );

    // Export both unfiltered and group-filtered workbooks and scan EVERY cell
    for (const exportPath of [
      '/api/admin/resource-exports.xlsx',
      '/api/admin/resource-exports.xlsx?group=san_pham',
    ]) {
      const expRes = await fetch(`${ctx.baseUrl}${exportPath}`, {
        headers: { Authorization: `Bearer ${editorTokenA}` },
      });
      expect(expRes.status).toBe(200);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(
        Buffer.from(await expRes.arrayBuffer()) as unknown as Parameters<typeof wb.xlsx.load>[0],
      );
      const allCells = collectAllWorkbookCellText(wb);
      expect(allCells).toContain('AD03_EXPORTED_CRAFT_RESOURCE');

      for (const forbidden of [
        'SECRET_REVENUE_99887766',
        'RESTRICTED_ATTR_SENTINEL_AD03',
        '0911999888',
        'contrib-secret-ad03@test.local',
        '0977666555',
        'SURVEY_RESTRICTED_SENTINEL_AD03',
        'secret-user-ad03@test.local',
        '0966555444',
      ]) {
        expect(allCells, `Workbook (${exportPath}) leaked forbidden value: ${forbidden}`).not.toContain(
          forbidden,
        );
      }
    }
  });
});
