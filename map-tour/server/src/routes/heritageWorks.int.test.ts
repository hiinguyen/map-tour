import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { env } from '../env.js';
import { commitImport, stageImport } from '../heritageWorks/import/service.js';
import { mapPgConstraintError } from '../heritageWorks/workflow/service.js';
import {
  captureHeritageTestSnapshot,
  cleanupHeritageTestArtifacts,
  type HeritageTestCleanupSnapshot,
} from '../heritageWorks/testCleanup.js';
import { IamError } from '../iam/errors.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';

async function buildWorkflowFixtureXlsx(tag: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Kiến trúc công trình');
  ws.getCell('E1').value = `Dữ liệu tổng hợp kiểm thử quy trình (${tag})`;
  ws.getCell('A2').value = 'Hạng mục';
  ws.getCell('B2').value = 'Tiểu mục';
  ws.getCell('C2').value = 'text (kèm video thuyết minh)';
  ws.getCell('D2').value = 'Ảnh';
  ws.getCell('E2').value = 'Ảnh';
  ws.getCell('F2').value = 'text';

  ws.getCell('A3').value = 'Giới thiệu chung';
  ws.getCell('C3').value = `SECRET_SURVEY_PROMPT_${tag}: Năm xây dựng là khi nào?`;
  ws.getCell('E3').value = `https://drive.google.com/file/d/WF_SYNTH_${tag}_IMG1/view`;
  ws.getCell('F3').value = `SECRET_ORIGINAL_TEXT_${tag}: Đình làng được xây dựng năm 1890.`;

  ws.getCell('A4').value = 'Công trình';
  ws.getCell('B4').value = 'Mái';
  ws.getCell('E4').value = `missing-file-${tag}.jpg`;
  ws.getCell('F4').value = `SECRET_ORIGINAL_MAITEXT_${tag}: Mái ngói mũi hài cổ truyền.`;

  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab);
}

async function createSampleJpeg(r = 120, g = 140, b = 100): Promise<Buffer> {
  return sharp({
    create: { width: 400, height: 300, channels: 3, background: { r, g, b } },
  })
    .jpeg({ quality: 80 })
    .toBuffer();
}

function makeMediaForm(buffer: Buffer, fileName: string): FormData {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(buffer)], { type: 'image/jpeg' }), fileName);
  return form;
}

interface SectionTreeNode {
  id: string;
  section_code: string;
  section_type: string;
  children?: SectionTreeNode[];
}

function flattenSections(nodes: SectionTreeNode[]): SectionTreeNode[] {
  const out: SectionTreeNode[] = [];
  const walk = (list: SectionTreeNode[]) => {
    for (const n of list) {
      out.push(n);
      if (Array.isArray(n.children) && n.children.length > 0) {
        walk(n.children);
      }
    }
  };
  walk(nodes);
  return out;
}

describe('WP 3.4.6 — Draft editing, revisions workflow, self-review, publication checks & quality (AT-346-010)', () => {
  let ctx: IamTestContext;
  let villageAId: string;
  let villageBId: string;

  let editor1: { userId: string; token: string };
  let editor2: { userId: string; token: string };
  let modVillageA: { userId: string; token: string };
  let modVillageA2: { userId: string; token: string };
  let modVillageB: { userId: string; token: string };
  let owner: { userId: string; token: string };
  let owner2: { userId: string; token: string };
  let cleanupSnapshot: HeritageTestCleanupSnapshot;

  beforeAll(async () => {
    cleanupSnapshot = await captureHeritageTestSnapshot(pool);
    ctx = await startIamTestServer(pool);
    const vRes = await pool.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM villages WHERE slug IN ('cu-da', 'ha-thai')`,
    );
    const bySlug = new Map(vRes.rows.map((r) => [r.slug, r.id]));
    villageAId = bySlug.get('cu-da')!;
    villageBId = bySlug.get('ha-thai')!;

    editor1 = await ctx.createUserWithToken({
      prefix: 'wf.ed1',
      adminGrant: { profileCode: 'DATA_EDITOR', scopeType: 'village', villageIds: [villageAId] },
    });
    editor2 = await ctx.createUserWithToken({
      prefix: 'wf.ed2',
      adminGrant: { profileCode: 'DATA_EDITOR', scopeType: 'village', villageIds: [villageAId] },
    });
    modVillageA = await ctx.createUserWithToken({
      prefix: 'wf.mod1',
      adminGrant: {
        profileCode: 'CONTENT_MODERATOR',
        scopeType: 'village',
        villageIds: [villageAId],
      },
    });
    modVillageA2 = await ctx.createUserWithToken({
      prefix: 'wf.mod2',
      adminGrant: {
        profileCode: 'CONTENT_MODERATOR',
        scopeType: 'village',
        villageIds: [villageAId],
      },
    });
    modVillageB = await ctx.createUserWithToken({
      prefix: 'wf.modb',
      adminGrant: {
        profileCode: 'CONTENT_MODERATOR',
        scopeType: 'village',
        villageIds: [villageBId],
      },
    });
    owner = await ctx.createUserWithToken({
      prefix: 'wf.owner1',
      adminGrant: { profileCode: 'OWNER', scopeType: 'global' },
    });
    owner2 = await ctx.createUserWithToken({
      prefix: 'wf.owner2',
      adminGrant: { profileCode: 'OWNER', scopeType: 'global' },
    });
  });

  afterAll(async () => {
    await ctx.cleanup();
    const cleaned = await cleanupHeritageTestArtifacts(pool, cleanupSnapshot);
    expect(cleaned.remainingTourismResources).toBe(0);
    await pool.end();
  });

  async function importNewWork(villageId: string, tag: string) {
    const buffer = await buildWorkflowFixtureXlsx(tag);
    const staged = await stageImport(pool, {
      buffer,
      fileName: `workflow-${tag}.xlsx`,
      profile: 'A',
      sheet: 'Kiến trúc công trình',
      villageId,
      actor: { userId: editor1.userId, actorLabel: 'wf.ed1@test.local' },
    });
    const committed = await commitImport(pool, staged.batch.id, {
      userId: editor1.userId,
      actorLabel: 'wf.ed1@test.local',
    });
    return committed.work;
  }

  async function jsonReq(
    method: string,
    path: string,
    token: string,
    body?: unknown,
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const res = await fetch(`${ctx.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = (await res.json()) as Record<string, unknown>;
    return { status: res.status, data };
  }

  async function makeAssetPublishable(assetId: string): Promise<void> {
    const jpg = await createSampleJpeg();
    const upRes = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${assetId}/versions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}` },
      body: makeMediaForm(jpg, 'master.jpg'),
    });
    expect(upRes.status).toBe(201);

    const metaRes = await jsonReq('PATCH', `/api/v1/media-assets/${assetId}`, owner.token, {
      title: 'Ảnh kiến trúc đã xác minh',
      alt_text: 'Mặt đứng công trình cổ',
      creator: 'Đoàn khảo sát Di sản Hà Nội',
      rights_holder: 'Sở Văn hóa Hà Nội',
      license: 'CC-BY-4.0',
      rights_status: 'granted',
    });
    expect(metaRes.status).toBe(200);
  }

  it('full lifecycle, T10 publication checks, T11 audit, T12 self-review, snapshot redaction, MM-WORKFLOW-04, DR-01 RBAC, unpublish & quality', async () => {
    const tag = crypto.randomBytes(4).toString('hex');
    const work = await importNewWork(villageAId, tag);

    // 0. Legacy x-admin-key rejected (403 iam_session_required), unauthenticated -> 401, out-of-scope -> 404
    const unauthRes = await fetch(`${ctx.baseUrl}/api/v1/works/${work.id}/admin`);
    expect(unauthRes.status).toBe(401);

    const legacyRes = await fetch(`${ctx.baseUrl}/api/v1/works/${work.id}/admin`, {
      headers: { 'x-admin-key': env.adminImportKey! },
    });
    expect(legacyRes.status).toBe(403);
    expect(((await legacyRes.json()) as { error: { code: string } }).error.code).toBe(
      'iam_session_required',
    );

    const outScopeDetail = await jsonReq('GET', `/api/v1/works/${work.id}/admin`, modVillageB.token);
    expect(outScopeDetail.status).toBe(404);

    // 1. Import commit auto-created rev #1 in 'draft'
    const listRes = await jsonReq('GET', '/api/v1/works?village=cu-da&state=draft', editor1.token);
    expect(listRes.status).toBe(200);
    const listItems = listRes.data.items as Array<{ id: string; openRevisionState: string }>;
    expect(listItems.some((item) => item.id === work.id && item.openRevisionState === 'draft')).toBe(
      true,
    );

    const detail0 = await jsonReq('GET', `/api/v1/works/${work.id}/admin`, editor1.token);
    expect(detail0.status).toBe(200);
    const revisions0 = detail0.data.revisions as Array<{
      id: string;
      revision_no: number;
      state: string;
    }>;
    expect(revisions0).toHaveLength(1);
    expect(revisions0[0].revision_no).toBe(1);
    expect(revisions0[0].state).toBe('draft');
    const rev1Id = revisions0[0].id;

    // Cannot open another draft while one is already open
    const dupDraft = await jsonReq('POST', `/api/v1/works/${work.id}/revisions`, editor1.token);
    expect(dupDraft.status).toBe(409);

    const flatSections0 = flattenSections(detail0.data.sections as SectionTreeNode[]);
    const introSection = flatSections0.find((s) => s.section_type === 'general_intro')!;
    const roofSection = flatSections0.find((s) => s.section_type === 'roof')!;
    expect(introSection).toBeTruthy();
    expect(roofSection).toBeTruthy();

    const links0 = detail0.data.mediaLinks as Array<{
      id: string;
      section_id: string;
      asset_id: string;
    }>;
    expect(links0.length).toBe(2);

    // 2. Quality metrics BEFORE remediation on known fixture:
    // - 2 narratives (0 verified), 2 links (0 publishable), 2 assets (0 attributed), 1 missing media, 1 survey prompt
    const qualBefore = await jsonReq('GET', `/api/v1/works/${work.id}/quality`, editor1.token);
    expect(qualBefore.status).toBe(200);
    expect(qualBefore.data.narrativesVerified).toEqual({ numerator: 0, denominator: 2, ratio: 0 });
    expect(qualBefore.data.linksPublishable).toEqual({ numerator: 0, denominator: 2, ratio: 0 });
    expect(qualBefore.data.assetsAttributed).toEqual({ numerator: 0, denominator: 2, ratio: 0 });
    expect(qualBefore.data.missingMediaOpen).toBe(1);
    expect(qualBefore.data.unansweredSurveyPrompts).toBe(1);
    expect(qualBefore.data.publicationReady).toBe(false);

    // 3. Draft edit by owner2 (to verify T12 self-review for editor)
    // Add one verified+public geo feature and one unverified/hidden geo feature, plus dating claim WITHOUT citation on general_intro,
    // and replace imported link captions with clean editorial captions.
    const patch1 = await jsonReq('PATCH', `/api/v1/works/${work.id}/draft`, owner2.token, {
      narratives: [
        {
          sectionId: introSection.id,
          language: 'vi',
          verifiedText: 'Công trình đình cổ xây dựng năm 1890, di tích cấp quốc gia.',
          citation: null, // intentionally omitted to trigger T10 general_intro_missing_citation
        },
        // intentionally leave roofSection narrative unverified to trigger T10 narrative_unverified
      ],
      links: {
        update: links0.map((l, idx) => ({
          id: l.id,
          caption: `Chú thích ảnh đã biên tập #${idx + 1}`,
        })),
      },
      geoFeatures: {
        add: [
          {
            sectionId: introSection.id,
            geometry: { type: 'Point', coordinates: [105.789, 20.931] },
            source: 'GPS khảo sát 2026',
            precisionM: 2.5,
            verification: 'verified',
            displayPermission: 'public',
          },
          {
            sectionId: roofSection.id,
            geometry: { type: 'Point', coordinates: [105.79, 20.932] },
            source: 'Tọa độ nội bộ chưa kiểm chứng',
            verification: 'unverified',
            displayPermission: 'hidden',
          },
        ],
      },
    });
    expect(patch1.status).toBe(200);

    // 4. Invalid transitions while draft -> 409 invalid_transition
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev1Id}/start-review`, modVillageA.token)).status,
    ).toBe(409);
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev1Id}/approve`, modVillageA.token)).status,
    ).toBe(409);
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev1Id}/publish`, owner.token)).status,
    ).toBe(409);
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev1Id}/withdraw`, editor1.token)).status,
    ).toBe(409);

    // 5. Submit rev1 by owner (who has both resource.U and resource.A, so we can test submitter self-review);
    //    owner2 edited the draft above (and also has resource.A, so we can test editor self-review).
    const submit1 = await jsonReq('POST', `/api/v1/revisions/${rev1Id}/submit`, owner.token);
    expect(submit1.status).toBe(200);
    const submittedRev1 = submit1.data.revision as {
      id: string;
      state: string;
      content: Record<string, unknown>;
      content_sha256: string;
    };
    expect(submittedRev1.state).toBe('submitted');
    expect(submittedRev1.content_sha256).toMatch(/^[0-9a-f]{64}$/);

    // 6. Snapshot redaction assertion on serialized JSON
    const serializedSnap = JSON.stringify(submittedRev1.content);
    expect(serializedSnap).not.toContain('survey_prompt');
    expect(serializedSnap).not.toContain('original_text');
    expect(serializedSnap).not.toContain('storage_key');
    expect(serializedSnap).not.toContain('external_ref');
    expect(serializedSnap).not.toContain('source_cell');
    expect(serializedSnap).not.toContain(`SECRET_SURVEY_PROMPT_${tag}`);
    expect(serializedSnap).not.toContain(`SECRET_ORIGINAL_TEXT_${tag}`);
    expect(serializedSnap).not.toContain(`WF_SYNTH_${tag}_IMG1`);
    // Geo filtering: only verified+public feature included
    const snapGeo = submittedRev1.content.geoFeatures as Array<{ source: string }>;
    expect(snapGeo).toHaveLength(1);
    expect(snapGeo[0].source).toBe('GPS khảo sát 2026');

    // 7. revision_locked while submitted
    const lockedSub = await jsonReq('PATCH', `/api/v1/works/${work.id}/draft`, editor1.token, {
      sections: {
        add: [
          {
            sectionCode: 'EXTRA_1',
            sectionType: 'detail',
            title: 'Chi tiết thử khóa',
          },
        ],
      },
    });
    expect(lockedSub.status).toBe(409);
    expect((lockedSub.data.error as { code: string }).code).toBe('revision_locked');

    // 8. Withdraw by non-submitter -> 403; withdraw by submitter -> 200 draft; re-submit works
    const badWithdraw = await jsonReq('POST', `/api/v1/revisions/${rev1Id}/withdraw`, editor1.token);
    expect(badWithdraw.status).toBe(403);

    const okWithdraw = await jsonReq(
      'POST',
      `/api/v1/revisions/${rev1Id}/withdraw`,
      owner.token,
    );
    expect(okWithdraw.status).toBe(200);
    expect((okWithdraw.data.revision as { state: string }).state).toBe('draft');

    // Re-submit without changing content keeps same rev1Id
    const resubmit1 = await jsonReq(
      'POST',
      `/api/v1/revisions/${rev1Id}/submit`,
      owner.token,
    );
    expect(resubmit1.status).toBe(200);
    expect((resubmit1.data.revision as { id: string }).id).toBe(rev1Id);

    // 9. T12 Self-review block:
    // (a) Submitter (owner, who has resource.A) cannot start-review -> 403 self_review_forbidden
    const selfRevSubmitter = await jsonReq(
      'POST',
      `/api/v1/revisions/${rev1Id}/start-review`,
      owner.token,
    );
    expect(selfRevSubmitter.status).toBe(403);
    expect((selfRevSubmitter.data.error as { code: string }).code).toBe('self_review_forbidden');

    // (b) Editor who patched the draft (owner2, who has resource.A) cannot start-review -> 403 self_review_forbidden
    const selfRevEditor = await jsonReq(
      'POST',
      `/api/v1/revisions/${rev1Id}/start-review`,
      owner2.token,
    );
    expect(selfRevEditor.status).toBe(403);
    expect((selfRevEditor.data.error as { code: string }).code).toBe('self_review_forbidden');

    // (c) Different moderator (modVillageA2) succeeds -> 200 in_review
    const startRev = await jsonReq(
      'POST',
      `/api/v1/revisions/${rev1Id}/start-review`,
      modVillageA2.token,
    );
    expect(startRev.status).toBe(200);
    expect((startRev.data.revision as { state: string }).state).toBe('in_review');

    // revision_locked while in_review + invalid withdraw/submit/publish while in_review
    expect(
      (await jsonReq('PATCH', `/api/v1/works/${work.id}/draft`, editor1.token, {})).status,
    ).toBe(409);
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev1Id}/withdraw`, owner.token)).status,
    ).toBe(409);
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev1Id}/submit`, owner.token)).status,
    ).toBe(409);
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev1Id}/publish`, owner.token)).status,
    ).toBe(409);

    // 10. Return / reject without reason -> 422 reason_required
    const badReturnEmpty = await jsonReq(
      'POST',
      `/api/v1/revisions/${rev1Id}/return`,
      modVillageA2.token,
      {},
    );
    expect(badReturnEmpty.status).toBe(422);
    expect((badReturnEmpty.data.error as { code: string }).code).toBe('reason_required');

    const badRejectShort = await jsonReq(
      'POST',
      `/api/v1/revisions/${rev1Id}/reject`,
      modVillageA2.token,
      { reason: 'ab' },
    );
    expect(badRejectShort.status).toBe(422);
    expect((badRejectShort.data.error as { code: string }).code).toBe('reason_required');

    // 11. Approve runs publication checks in WARNING mode -> succeeds with all 5 violation codes!
    const approve1 = await jsonReq(
      'POST',
      `/api/v1/revisions/${rev1Id}/approve`,
      modVillageA2.token,
      { reason: 'Phê duyệt nội dung sơ bộ kèm cảnh báo' },
    );
    expect(approve1.status).toBe(200);
    expect((approve1.data.revision as { state: string }).state).toBe('approved');
    const approveWarnCodes = new Set(
      (approve1.data.warnings as Array<{ code: string }>).map((w) => w.code),
    );
    expect(approveWarnCodes.has('media_rights_not_granted')).toBe(true);
    expect(approveWarnCodes.has('media_not_available')).toBe(true);
    expect(approveWarnCodes.has('media_attribution_missing')).toBe(true);
    expect(approveWarnCodes.has('media_license_missing')).toBe(true);
    expect(approveWarnCodes.has('narrative_unverified')).toBe(true);
    expect(approveWarnCodes.has('general_intro_citation_missing')).toBe(true);

    // 12. DR-01 RBAC: CONTENT_MODERATOR cannot publish -> 403
    const modPublish = await jsonReq(
      'POST',
      `/api/v1/revisions/${rev1Id}/publish`,
      modVillageA2.token,
    );
    expect(modPublish.status).toBe(403);

    // 13. T10 Publish STRICT mode -> 422 publication_blocked with all 5 violation codes in details.violations
    const blockedPub = await jsonReq('POST', `/api/v1/revisions/${rev1Id}/publish`, owner.token);
    expect(blockedPub.status).toBe(422);
    const pubErr = blockedPub.data.error as {
      code: string;
      details: { violations: Array<{ code: string }> };
    };
    expect(pubErr.code).toBe('publication_blocked');
    const pubViolationCodes = new Set(pubErr.details.violations.map((v) => v.code));
    expect(pubViolationCodes.has('media_rights_not_granted')).toBe(true);
    expect(pubViolationCodes.has('media_not_available')).toBe(true);
    expect(pubViolationCodes.has('media_attribution_missing')).toBe(true);
    expect(pubViolationCodes.has('media_license_missing')).toBe(true);
    expect(pubViolationCodes.has('narrative_unverified')).toBe(true);
    expect(pubViolationCodes.has('general_intro_citation_missing')).toBe(true);

    // 14. Approved content immutability: DB trigger raises 23514 & mapPgConstraintError surfaces 409 revision_immutable
    let dbErr: unknown;
    try {
      await pool.query(`UPDATE work_revisions SET content = '{}'::jsonb WHERE id = $1`, [rev1Id]);
    } catch (err) {
      dbErr = err;
    }
    expect(dbErr).toBeDefined();
    expect(() => mapPgConstraintError(dbErr)).toThrowError(IamError);
    try {
      mapPgConstraintError(dbErr);
    } catch (mapped) {
      const iamErr = mapped as IamError;
      expect(iamErr.status).toBe(409);
      expect(iamErr.code).toBe('revision_immutable');
    }

    // 15. Now remediate ALL 5 publication check items cleanly on a new work (or un-block by updating working tables + new rev?
    // Wait: rev1 is still 'approved' so open rev exists — let's test the clean remediation + full happy path on a second imported work,
    // AND let's also test return -> open new draft -> remediate -> publish!)
    const tag2 = crypto.randomBytes(4).toString('hex');
    const work2 = await importNewWork(villageAId, tag2);
    const det2 = await jsonReq('GET', `/api/v1/works/${work2.id}/admin`, editor1.token);
    const rev2_1Id = (det2.data.revisions as Array<{ id: string }>)[0].id;
    const secs2 = flattenSections(det2.data.sections as SectionTreeNode[]);
    const intro2 = secs2.find((s) => s.section_type === 'general_intro')!;
    const roof2 = secs2.find((s) => s.section_type === 'roof')!;
    const links2 = det2.data.mediaLinks as Array<{
      id: string;
      section_id: string;
      asset_id: string;
    }>;

    // First submit & RETURN rev2_1 with valid reason, then open rev2_2 from returned state
    expect((await jsonReq('POST', `/api/v1/revisions/${rev2_1Id}/submit`, editor1.token)).status).toBe(
      200,
    );
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev2_1Id}/start-review`, modVillageA.token))
        .status,
    ).toBe(200);
    const retRes = await jsonReq(
      'POST',
      `/api/v1/revisions/${rev2_1Id}/return`,
      modVillageA.token,
      { reason: 'Cần bổ sung ảnh gốc và xác minh toàn bộ thuyết minh' },
    );
    expect(retRes.status).toBe(200);
    expect((retRes.data.revision as { state: string }).state).toBe('returned');

    // Open rev2_2 draft
    const newDraft2 = await jsonReq('POST', `/api/v1/works/${work2.id}/revisions`, editor1.token);
    expect(newDraft2.status).toBe(201);
    const rev2_2Id = (newDraft2.data.revision as { id: string; revision_no: number }).id;
    expect((newDraft2.data.revision as { revision_no: number }).revision_no).toBe(2);

    // Remediate both assets (upload JPEG + attribution + license + rights_status=granted)
    for (const lnk of links2) {
      await makeAssetPublishable(lnk.asset_id);
    }

    // Remediate both narratives (verified_text + citation for general_intro) + add section + reorder
    const patch2 = await jsonReq('PATCH', `/api/v1/works/${work2.id}/draft`, editor1.token, {
      narratives: [
        {
          sectionId: intro2.id,
          language: 'vi',
          verifiedText: 'Đình cổ làng Cự Đà được xây dựng năm 1890, lưu giữ kiến trúc gỗ truyền thống.',
          citation: 'Hồ sơ kiểm kê di tích Sở Văn hóa Hà Nội, 2024',
        },
        {
          sectionId: roof2.id,
          language: 'vi',
          verifiedText: 'Mái lợp ngói mũi hài hai tầng đao cong thanh thoát.',
        },
      ],
    });
    expect(patch2.status).toBe(200);

    // Quality metrics AFTER remediation
    const qualAfter = await jsonReq('GET', `/api/v1/works/${work2.id}/quality`, editor1.token);
    expect(qualAfter.status).toBe(200);
    expect(qualAfter.data.narrativesVerified).toEqual({ numerator: 2, denominator: 2, ratio: 1 });
    expect(qualAfter.data.linksPublishable).toEqual({ numerator: 2, denominator: 2, ratio: 1 });
    expect(qualAfter.data.assetsAttributed).toEqual({ numerator: 2, denominator: 2, ratio: 1 });
    expect(qualAfter.data.missingMediaOpen).toBe(0);
    expect(qualAfter.data.unansweredSurveyPrompts).toBe(0);
    expect(qualAfter.data.publicationReady).toBe(true);
    expect(qualAfter.data.violations).toEqual([]);

    // Full happy path: submit -> start-review -> approve -> publish
    expect((await jsonReq('POST', `/api/v1/revisions/${rev2_2Id}/submit`, editor1.token)).status).toBe(
      200,
    );
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev2_2Id}/start-review`, modVillageA.token))
        .status,
    ).toBe(200);
    const app2 = await jsonReq(
      'POST',
      `/api/v1/revisions/${rev2_2Id}/approve`,
      modVillageA.token,
    );
    expect(app2.status).toBe(200);
    expect(app2.data.warnings).toEqual([]);

    const pub2 = await jsonReq('POST', `/api/v1/revisions/${rev2_2Id}/publish`, owner.token);
    expect(pub2.status).toBe(200);
    expect((pub2.data.revision as { state: string }).state).toBe('published');
    expect((pub2.data.work as { published_revision_id: string }).published_revision_id).toBe(
      rev2_2Id,
    );

    // Verify work_search_documents populated with normalized Vietnamese text (đ -> d, diacritics stripped)
    const searchDoc = await pool.query<{ title_norm: string; body_norm: string }>(
      `SELECT title_norm, body_norm FROM work_search_documents WHERE work_id = $1`,
      [work2.id],
    );
    expect(searchDoc.rowCount).toBe(1);
    expect(searchDoc.rows[0].body_norm).toContain('dinh co lang cu da');
    expect(searchDoc.rows[0].body_norm).toContain('ngoi mui hai');
    expect(searchDoc.rows[0].body_norm).not.toContain(`secret_original_text_${tag2}`);

    // Capture published snapshot bytes before MM-WORKFLOW-04 test
    const pubSnapBefore = await pool.query<{ content: unknown; content_sha256: string }>(
      `SELECT content, content_sha256 FROM work_revisions WHERE id = $1`,
      [rev2_2Id],
    );
    const snapJsonBefore = JSON.stringify(pubSnapBefore.rows[0].content);
    const snapShaBefore = pubSnapBefore.rows[0].content_sha256;

    // 16. MM-WORKFLOW-04: Open new draft rev #3, edit working tables -> published rev #2 snapshot UNCHANGED!
    const newDraft3 = await jsonReq('POST', `/api/v1/works/${work2.id}/revisions`, editor2.token);
    expect(newDraft3.status).toBe(201);
    const rev2_3Id = (newDraft3.data.revision as { id: string; revision_no: number }).id;
    expect((newDraft3.data.revision as { revision_no: number }).revision_no).toBe(3);

    const patch3 = await jsonReq('PATCH', `/api/v1/works/${work2.id}/draft`, editor2.token, {
      narratives: [
        {
          sectionId: roof2.id,
          language: 'vi',
          verifiedText: 'Bản nháp mới cập nhật chi tiết mái gỗ lim.',
        },
      ],
    });
    expect(patch3.status).toBe(200);

    const pubSnapAfter = await pool.query<{ content: unknown; content_sha256: string }>(
      `SELECT content, content_sha256 FROM work_revisions WHERE id = $1`,
      [rev2_2Id],
    );
    expect(pubSnapAfter.rows[0].content_sha256).toBe(snapShaBefore);
    expect(JSON.stringify(pubSnapAfter.rows[0].content)).toBe(snapJsonBefore);

    // Publish rev #3 -> supersedes rev #2
    expect((await jsonReq('POST', `/api/v1/revisions/${rev2_3Id}/submit`, editor2.token)).status).toBe(
      200,
    );
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev2_3Id}/start-review`, modVillageA.token))
        .status,
    ).toBe(200);
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev2_3Id}/approve`, modVillageA.token)).status,
    ).toBe(200);
    const pub3 = await jsonReq('POST', `/api/v1/revisions/${rev2_3Id}/publish`, owner.token);
    expect(pub3.status).toBe(200);
    expect(pub3.data.supersededRevisionId).toBe(rev2_2Id);

    const rev2State = await pool.query<{ state: string }>(
      `SELECT state FROM work_revisions WHERE id = $1`,
      [rev2_2Id],
    );
    expect(rev2State.rows[0].state).toBe('superseded');

    // 17. Unpublish: CONTENT_MODERATOR -> 403, OWNER -> 200 clears pointer + removes work_search_documents
    const modUnpub = await jsonReq(
      'POST',
      `/api/v1/works/${work2.id}/unpublish`,
      modVillageA.token,
      { reason: 'Không đủ quyền' },
    );
    expect(modUnpub.status).toBe(403);

    const ownerUnpub = await jsonReq('POST', `/api/v1/works/${work2.id}/unpublish`, owner.token, {
      reason: 'Gỡ tạm thời để cập nhật ảnh mới',
    });
    expect(ownerUnpub.status).toBe(200);
    expect((ownerUnpub.data.work as { published_revision_id: string | null }).published_revision_id).toBeNull();
    expect((ownerUnpub.data.supersededRevision as { state: string }).state).toBe('superseded');

    const searchAfterUnpub = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM work_search_documents WHERE work_id = $1`,
      [work2.id],
    );
    expect(Number(searchAfterUnpub.rows[0].count)).toBe(0);

    // 18. T11 Audit rows present with actor, before, after
    const auditRes = await pool.query<{
      action: string;
      actor_user_id: string;
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
    }>(
      `SELECT action, actor_user_id, before, after
         FROM iam_audit_events
        WHERE target_id IN ($1, $2, $3, $4)
          AND action LIKE 'heritage_%'
        ORDER BY occurred_at ASC`,
      [work2.id, rev2_2Id, rev2_3Id, rev2_1Id],
    );
    const actions = new Set(auditRes.rows.map((r) => r.action));
    expect(actions.has('heritage_work.edit_draft')).toBe(true);
    expect(actions.has('heritage_revision.create')).toBe(true);
    expect(actions.has('heritage_revision.submit')).toBe(true);
    expect(actions.has('heritage_revision.start_review')).toBe(true);
    expect(actions.has('heritage_revision.approve')).toBe(true);
    expect(actions.has('heritage_revision.return')).toBe(true);
    expect(actions.has('heritage_revision.publish')).toBe(true);
    expect(actions.has('heritage_work.unpublish')).toBe(true);

    const publishAudit = auditRes.rows.find(
      (r) => r.action === 'heritage_revision.publish' && r.after?.publishedRevisionId === rev2_3Id,
    );
    expect(publishAudit).toBeDefined();
    expect(publishAudit?.actor_user_id).toBe(owner.userId);
    expect(publishAudit?.before).toEqual({
      state: 'approved',
      publishedRevisionId: rev2_2Id,
    });
    expect(publishAudit?.after?.state).toBe('published');
    expect(publishAudit?.after?.supersededRevisionId).toBe(rev2_2Id);

    const unpublishAudit = auditRes.rows.find((r) => r.action === 'heritage_work.unpublish');
    expect(unpublishAudit).toBeDefined();
    expect(unpublishAudit?.actor_user_id).toBe(owner.userId);
    expect(unpublishAudit?.before?.publishedRevisionId).toBe(rev2_3Id);
    expect(unpublishAudit?.after?.publishedRevisionId).toBeNull();
  });

  it('reject transition with valid reason + withdraw-edit-resubmit preserves prior editor self-review block', async () => {
    const tag = crypto.randomBytes(4).toString('hex');
    const work = await importNewWork(villageAId, tag);
    const det = await jsonReq('GET', `/api/v1/works/${work.id}/admin`, editor1.token);
    const rev1Id = (det.data.revisions as Array<{ id: string }>)[0].id;
    const intro = flattenSections(det.data.sections as SectionTreeNode[]).find(
      (s) => s.section_type === 'general_intro',
    )!;

    // owner2 edits draft, then editor1 submits, withdraws, edits again, and re-submits (creates rev #2 with fresh snapshot)
    expect(
      (
        await jsonReq('PATCH', `/api/v1/works/${work.id}/draft`, owner2.token, {
          narratives: [{ sectionId: intro.id, verifiedText: 'Bản nháp lần 1.' }],
        })
      ).status,
    ).toBe(200);
    expect((await jsonReq('POST', `/api/v1/revisions/${rev1Id}/submit`, editor1.token)).status).toBe(
      200,
    );
    expect((await jsonReq('POST', `/api/v1/revisions/${rev1Id}/withdraw`, editor1.token)).status).toBe(
      200,
    );

    // Edit after withdraw changes snapshot hash -> re-submit transparently advances to rev #2
    expect(
      (
        await jsonReq('PATCH', `/api/v1/works/${work.id}/draft`, editor1.token, {
          narratives: [{ sectionId: intro.id, verifiedText: 'Bản nháp sau khi rút lại và sửa.' }],
        })
      ).status,
    ).toBe(200);
    const resub = await jsonReq('POST', `/api/v1/revisions/${rev1Id}/submit`, editor1.token);
    expect(resub.status).toBe(200);
    const activeRevId = (resub.data.revision as { id: string; revision_no: number }).id;
    expect((resub.data.revision as { revision_no: number }).revision_no).toBe(2);

    // Prior editor (owner2) STILL blocked from self-reviewing the re-submitted revision!
    const blockedEditor = await jsonReq(
      'POST',
      `/api/v1/revisions/${activeRevId}/start-review`,
      owner2.token,
    );
    expect(blockedEditor.status).toBe(403);
    expect((blockedEditor.data.error as { code: string }).code).toBe('self_review_forbidden');

    // Independent moderator starts review and rejects with valid reason
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${activeRevId}/start-review`, modVillageA.token))
        .status,
    ).toBe(200);
    const rej = await jsonReq('POST', `/api/v1/revisions/${activeRevId}/reject`, modVillageA.token, {
      reason: 'Hồ sơ không thuộc phạm vi di sản kiến trúc làng nghề',
    });
    expect(rej.status).toBe(200);
    expect((rej.data.revision as { state: string; decision_reason: string }).state).toBe('rejected');
    expect((rej.data.revision as { decision_reason: string }).decision_reason).toContain(
      'không thuộc phạm vi',
    );
  });
});
