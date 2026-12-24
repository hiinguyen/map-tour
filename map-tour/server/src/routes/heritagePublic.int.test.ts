import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { env } from '../env.js';
import { commitImport, stageImport } from '../heritageWorks/import/service.js';
import { guardCsvFormulaCell } from '../heritageWorks/publicApi/provenanceExport.js';
import {
  captureHeritageTestSnapshot,
  cleanupHeritageTestArtifacts,
  type HeritageTestCleanupSnapshot,
} from '../heritageWorks/testCleanup.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';

const FORBIDDEN_PUBLIC_KEYS = new Set([
  'storage_key',
  'storageKey',
  'sha256',
  'masterSha256',
  'external_ref',
  'externalRef',
  'source_cell',
  'sourceCell',
  'survey_prompt',
  'surveyPrompt',
  'original_text',
  'originalText',
  'userId',
  'user_id',
  'actor_user_id',
  'email',
  'created_by',
  'published_by',
]);

function assertNoForbiddenPublicLeak(
  payload: unknown,
  forbiddenSubstrings: readonly string[],
  contextLabel: string,
): void {
  const walk = (node: unknown, pathSoFar: string): void => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      for (const bad of forbiddenSubstrings) {
        if (bad && node.includes(bad)) {
          throw new Error(
            `Forbidden value "${bad}" leaked in ${contextLabel} at ${pathSoFar}: ${node}`,
          );
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, `${pathSoFar}[${idx}]`));
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (FORBIDDEN_PUBLIC_KEYS.has(k)) {
          throw new Error(`Forbidden key "${k}" leaked in ${contextLabel} at ${pathSoFar}`);
        }
        walk(v, `${pathSoFar}.${k}`);
      }
    }
  };
  walk(payload, '$');
}

interface SectionTreeNode {
  id: string;
  section_code: string;
  section_type: string;
  title: string;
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

async function buildPublicTestFixtureXlsx(tag: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Kiến trúc công trình');
  ws.getCell('E1').value = `Dữ liệu tổng hợp công khai (${tag})`;
  ws.getCell('A2').value = 'Hạng mục';
  ws.getCell('B2').value = 'Tiểu mục';
  ws.getCell('C2').value = 'text (kèm video thuyết minh)';
  ws.getCell('D2').value = 'Ảnh';
  ws.getCell('E2').value = 'Ảnh';
  ws.getCell('F2').value = 'text';

  // Row 3: general_intro with Drive URL #1 (shared with row 4 -> T25)
  ws.getCell('A3').value = 'Giới thiệu chung';
  ws.getCell('C3').value = `SECRET_SURVEY_PROMPT_${tag}: Năm khởi dựng là năm nào?`;
  ws.getCell('E3').value = `https://drive.google.com/file/d/PUB_SHARED_${tag}_1/view`;
  ws.getCell('F3').value = `SECRET_ORIGINAL_INTRO_${tag}: Đình cổ dựng từ thế kỷ XVIII.`;

  // Row 4: section "Vì nách" reusing SAME Drive URL #1 (T25)
  ws.getCell('A4').value = 'Chi tiết kiến trúc';
  ws.getCell('B4').value = 'Vì nách';
  ws.getCell('E4').value = `https://drive.google.com/file/d/PUB_SHARED_${tag}_1/view`;
  ws.getCell('F4').value = `SECRET_ORIGINAL_VINACH_${tag}: Hệ thống vì nách chạm rồng tinh xảo.`;

  // Row 19: multi-URL cell E19 (2 URLs -> E19#1 and E19#2 for T27!) + formula-like section title test
  ws.getCell('A19').value = 'Công trình';
  ws.getCell('B19').value = 'Mái hiên';
  ws.getCell('E19').value = [
    `https://drive.google.com/file/d/PUB_MULTI_${tag}_A/view`,
    `https://drive.google.com/file/d/PUB_MULTI_${tag}_B/view`,
  ].join('\n');
  ws.getCell('F19').value = `SECRET_ORIGINAL_MAI_${tag}: Mái hiên hai tầng ngói ta.`;

  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab);
}

async function createSampleJpeg(r: number, g: number, b: number): Promise<Buffer> {
  return sharp({
    create: { width: 640, height: 480, channels: 3, background: { r, g, b } },
  })
    .jpeg({ quality: 85 })
    .toBuffer();
}

function makeMediaForm(buffer: Buffer, fileName: string): FormData {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(buffer)], { type: 'image/jpeg' }), fileName);
  return form;
}

describe('WP 3.4.6 — Public read APIs, search, media delivery & provenance export (AT-346-012)', () => {
  let ctx: IamTestContext;
  let villageAId: string;
  let villageBId: string;
  let editor: { userId: string; token: string; email: string };
  let moderator: { userId: string; token: string; email: string };
  let modVillageB: { userId: string; token: string; email: string };
  let owner: { userId: string; token: string; email: string };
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

    editor = await ctx.createUserWithToken({
      prefix: 'pub.ed',
      adminGrant: { profileCode: 'DATA_EDITOR', scopeType: 'village', villageIds: [villageAId] },
    });
    moderator = await ctx.createUserWithToken({
      prefix: 'pub.mod',
      adminGrant: {
        profileCode: 'CONTENT_MODERATOR',
        scopeType: 'village',
        villageIds: [villageAId],
      },
    });
    modVillageB = await ctx.createUserWithToken({
      prefix: 'pub.modb',
      adminGrant: {
        profileCode: 'CONTENT_MODERATOR',
        scopeType: 'village',
        villageIds: [villageBId],
      },
    });
    owner = await ctx.createUserWithToken({
      prefix: 'pub.owner',
      adminGrant: { profileCode: 'OWNER', scopeType: 'global' },
    });
  });

  afterAll(async () => {
    await ctx.cleanup();
    const cleaned = await cleanupHeritageTestArtifacts(pool, cleanupSnapshot);
    expect(cleaned.remainingTourismResources).toBe(0);
    await pool.end();
  });

  async function jsonReq(
    method: string,
    path: string,
    token?: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<{ status: number; headers: Headers; text: string; data: Record<string, unknown> | null }> {
    const res = await fetch(`${ctx.baseUrl}${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(extraHeaders ?? {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let data: Record<string, unknown> | null = null;
    if (text.length > 0) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        data = null;
      }
    }
    return { status: res.status, headers: res.headers, text, data };
  }

  async function importWorkFromFixture(villageId: string, tag: string) {
    const buffer = await buildPublicTestFixtureXlsx(tag);
    const staged = await stageImport(pool, {
      buffer,
      fileName: `public-fixture-${tag}.xlsx`,
      profile: 'A',
      sheet: 'Kiến trúc công trình',
      villageId,
      actor: { userId: editor.userId, actorLabel: editor.email },
    });
    const committed = await commitImport(pool, staged.batch.id, {
      userId: editor.userId,
      actorLabel: editor.email,
    });
    return { work: committed.work, batchId: staged.batch.id };
  }

  async function uploadAndGrantAsset(
    assetId: string,
    color: [number, number, number],
    title: string,
  ): Promise<{ masterSha256: string }> {
    const jpg = await createSampleJpeg(color[0], color[1], color[2]);
    const masterSha256 = crypto.createHash('sha256').update(jpg).digest('hex');

    const upRes = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${assetId}/versions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}` },
      body: makeMediaForm(jpg, 'master.jpg'),
    });
    expect(upRes.status).toBe(201);

    const patchRes = await jsonReq('PATCH', `/api/v1/media-assets/${assetId}`, owner.token, {
      title,
      alt_text: `Ảnh ${title}`,
      creator: 'Nhóm khảo sát Kiến trúc Hà Nội',
      rights_holder: 'Sở Văn hóa Hà Nội',
      license: 'CC-BY-4.0',
      rights_status: 'granted',
    });
    expect(patchRes.status).toBe(200);
    return { masterSha256 };
  }

  it('T08/T13/T14/T20/T24/T25/T27 + MM-SECURITY-03 contract + ETag/304 + CORS parity + vi nach search', async () => {
    const tagPub = crypto.randomBytes(4).toString('hex');
    const tagDraft = crypto.randomBytes(4).toString('hex');

    // 1. Create a DRAFT-ONLY work (never published) + a work that we will publish through the real workflow
    const { work: draftWork } = await importWorkFromFixture(villageAId, tagDraft);
    const { work: pubWork, batchId: pubBatchId } = await importWorkFromFixture(villageAId, tagPub);

    // Inspect admin detail of pubWork
    const adminDet = await jsonReq('GET', `/api/v1/works/${pubWork.id}/admin`, editor.token);
    expect(adminDet.status).toBe(200);
    const rev1Id = (adminDet.data!.revisions as Array<{ id: string }>)[0].id;
    const flatSecs = flattenSections(adminDet.data!.sections as SectionTreeNode[]);
    const introSec = flatSecs.find((s) => s.section_type === 'general_intro')!;
    const viNachSec = flatSecs.find((s) => s.title.toLowerCase().includes('vì nách'))!;
    const maiSec = flatSecs.find((s) => s.title.toLowerCase().includes('mái hiên'))!;
    expect(introSec).toBeTruthy();
    expect(viNachSec).toBeTruthy();
    expect(maiSec).toBeTruthy();

    const links = adminDet.data!.mediaLinks as Array<{
      id: string;
      section_id: string;
      asset_id: string;
      role: string;
    }>;
    // Expect 4 links across 3 distinct assets: shared asset in introSec & viNachSec (T25), plus 2 assets from E19#1 & E19#2 (T27)
    expect(links.length).toBe(4);
    const sharedIntroLink = links.find((l) => l.section_id === introSec.id)!;
    const sharedViNachLink = links.find((l) => l.section_id === viNachSec.id)!;
    expect(sharedIntroLink.asset_id).toBe(sharedViNachLink.asset_id);
    const sharedAssetId = sharedIntroLink.asset_id;
    const e19Links = links.filter((l) => l.section_id === maiSec.id);
    expect(e19Links.length).toBe(2);
    const revocableAssetId = e19Links[0].asset_id;
    const thirdAssetId = e19Links[1].asset_id;

    // Upload & grant all 3 assets on pubWork; keep draftWork's assets pending
    const masterHashes: string[] = [];
    masterHashes.push(
      (await uploadAndGrantAsset(sharedAssetId, [140, 110, 90], 'Ảnh dùng chung Vì nách')).masterSha256,
    );
    masterHashes.push(
      (await uploadAndGrantAsset(revocableAssetId, [90, 140, 110], 'Ảnh mái hiên #1')).masterSha256,
    );
    masterHashes.push(
      (await uploadAndGrantAsset(thirdAssetId, [100, 120, 150], 'Ảnh mái hiên #2')).masterSha256,
    );

    // T08 BEFORE publish: even a granted+available asset that is NOT in any published snapshot returns 404 publicly!
    const prePubMedia = await fetch(`${ctx.baseUrl}/api/v1/media/${sharedAssetId}/web`);
    expect(prePubMedia.status).toBe(404);

    // Edit draft: distinct captions on the two links sharing one master (T25), verified narratives + citation,
    // add a formula-injection section title on a helper section to verify CSV neutralization in T27,
    // and intentionally NO verified+public geo features yet so we can test T20 empty FeatureCollection first!
    const patchDraft = await jsonReq('PATCH', `/api/v1/works/${pubWork.id}/draft`, editor.token, {
      sections: {
        add: [
          {
            sectionCode: 'FORMULA_SEC',
            sectionType: 'detail',
            title: '=SUM(A1:A2) Chi tiết thử CSV',
            sortOrder: 99,
          },
        ],
      },
      narratives: [
        {
          sectionId: introSec.id,
          language: 'vi',
          verifiedText: 'Đình cổ làng Cự Đà được khởi dựng từ thế kỷ XVIII với kết cấu gỗ truyền thống.',
          citation: 'Hồ sơ kiểm kê di tích Sở Văn hóa Hà Nội 2024',
        },
        {
          sectionId: viNachSec.id,
          language: 'vi',
          verifiedText: 'Hệ thống vì nách liên kết cột quân và cột cái bằng xà nách chạm khắc hoa văn.',
        },
        {
          sectionId: maiSec.id,
          language: 'vi',
          verifiedText: 'Mái hiên lợp ngói mũi hài cổ truyền, độ dốc hài hòa.',
        },
      ],
      links: {
        update: [
          {
            id: sharedIntroLink.id,
            role: 'cover',
            caption: 'Toàn cảnh đình cổ (caption ở mục Giới thiệu chung)',
          },
          {
            id: sharedViNachLink.id,
            role: 'detail',
            caption: 'Cận cảnh vì nách chạm rồng (caption riêng ở mục Vì nách)',
          },
          {
            id: e19Links[0].id,
            role: 'gallery',
            caption: 'Góc mái hiên phía Đông',
          },
          {
            id: e19Links[1].id,
            role: 'gallery',
            caption: 'Góc mái hiên phía Tây',
          },
        ],
      },
      geoFeatures: {
        add: [
          {
            sectionId: introSec.id,
            geometry: { type: 'Point', coordinates: [105.789, 20.931] },
            source: 'Tọa độ nháp chưa kiểm chứng',
            verification: 'unverified',
            displayPermission: 'hidden',
          },
        ],
      },
    });
    expect(patchDraft.status).toBe(200);

    // Publish pubWork through real workflow: submit -> start-review -> approve -> publish
    expect((await jsonReq('POST', `/api/v1/revisions/${rev1Id}/submit`, editor.token)).status).toBe(
      200,
    );
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev1Id}/start-review`, moderator.token)).status,
    ).toBe(200);
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev1Id}/approve`, moderator.token)).status,
    ).toBe(200);
    const pubRes = await jsonReq('POST', `/api/v1/revisions/${rev1Id}/publish`, owner.token);
    expect(pubRes.status).toBe(200);

    // =========================================================================
    // T13: Draft-only, unknown UUID, and malformed ID return IDENTICAL 404 body
    // =========================================================================
    const randomUuid = crypto.randomUUID();
    const t13ResourceDraft = await jsonReq('GET', `/api/v1/heritage-resources/${draftWork.resource_id}`);
    const t13ResourceUnknown = await jsonReq('GET', `/api/v1/heritage-resources/${randomUuid}`);
    const t13ResourceMalformed = await jsonReq('GET', '/api/v1/heritage-resources/not-a-valid-uuid');
    expect(t13ResourceDraft.status).toBe(404);
    expect(t13ResourceUnknown.status).toBe(404);
    expect(t13ResourceMalformed.status).toBe(404);
    expect(t13ResourceDraft.text).toBe(t13ResourceUnknown.text);
    expect(t13ResourceDraft.text).toBe(t13ResourceMalformed.text);
    expect((t13ResourceDraft.data!.error as { code: string }).code).toBe('not_found');

    const t13SecDraft = await jsonReq('GET', `/api/v1/works/${draftWork.id}/sections`);
    const t13SecUnknown = await jsonReq('GET', `/api/v1/works/${randomUuid}/sections`);
    const t13SecMalformed = await jsonReq('GET', '/api/v1/works/bad-id/sections');
    expect(t13SecDraft.status).toBe(404);
    expect(t13SecDraft.text).toBe(t13SecUnknown.text);
    expect(t13SecDraft.text).toBe(t13SecMalformed.text);

    const t13MediaDraft = await jsonReq('GET', `/api/v1/works/${draftWork.id}/media`);
    expect(t13MediaDraft.status).toBe(404);
    expect(t13MediaDraft.text).toBe(t13SecUnknown.text);

    const t13MapDraft = await jsonReq('GET', `/api/v1/works/${draftWork.id}/map`);
    expect(t13MapDraft.status).toBe(404);
    expect(t13MapDraft.text).toBe(t13SecUnknown.text);

    // =========================================================================
    // CORS parity with existing public /api/v1/villages + 405 on POST
    // =========================================================================
    const existingV1 = await jsonReq('GET', '/api/v1/villages');
    const pubDetailRes = await jsonReq('GET', `/api/v1/heritage-resources/${pubWork.resource_id}`);
    expect(pubDetailRes.status).toBe(200);
    for (const h of [
      'access-control-allow-origin',
      'access-control-allow-methods',
      'access-control-allow-headers',
      'access-control-expose-headers',
      'x-content-type-options',
    ]) {
      expect(pubDetailRes.headers.get(h)).toBe(existingV1.headers.get(h));
    }
    expect(pubDetailRes.headers.get('access-control-allow-credentials')).toBeNull();

    const methodNotAllowed = await jsonReq('POST', `/api/v1/works/${pubWork.id}/sections`);
    expect(methodNotAllowed.status).toBe(405);
    expect((methodNotAllowed.data!.error as { code: string }).code).toBe('method_not_allowed');

    // =========================================================================
    // T14: Shapes match 06 §1 + ETag / Cache-Control / 304 on all public endpoints
    // =========================================================================
    expect(pubDetailRes.headers.get('cache-control')).toBe('public, max-age=60');
    const detailEtag = pubDetailRes.headers.get('etag');
    expect(detailEtag).toBeTruthy();

    const detail304 = await jsonReq(
      'GET',
      `/api/v1/heritage-resources/${pubWork.resource_id}`,
      undefined,
      undefined,
      { 'If-None-Match': detailEtag! },
    );
    expect(detail304.status).toBe(304);
    expect(detail304.text).toBe('');

    expect(pubDetailRes.data!.resourceId).toBe(pubWork.resource_id);
    expect(pubDetailRes.data!.workId).toBe(pubWork.id);
    expect((pubDetailRes.data!.village as { slug: string }).slug).toBe('cu-da');
    expect((pubDetailRes.data!.revision as { no: number }).no).toBe(1);
    expect(pubDetailRes.data!.links).toEqual({
      sections: `/api/v1/works/${pubWork.id}/sections`,
      media: `/api/v1/works/${pubWork.id}/media`,
      map: `/api/v1/works/${pubWork.id}/map`,
    });

    // Village heritage works list (only published work, NOT draftWork) + cursor pagination
    const villageRes = await jsonReq('GET', '/api/v1/villages/cu-da/heritage-works?limit=1');
    expect(villageRes.status).toBe(200);
    expect(villageRes.headers.get('cache-control')).toBe('public, max-age=60');
    const villageCards = villageRes.data!.items as Array<{
      workId: string;
      resourceId: string;
      cover: { id: string; variants: { thumb: string; web: string; large: string } } | null;
      villageSlug: string;
    }>;
    expect(villageCards.some((c) => c.workId === draftWork.id)).toBe(false);
    const pubCard = villageCards.find((c) => c.workId === pubWork.id);
    expect(pubCard).toBeDefined();
    expect(pubCard!.cover?.id).toBe(sharedAssetId);
    expect(pubCard!.cover?.variants).toEqual({
      thumb: `/api/v1/media/${sharedAssetId}/thumb`,
      web: `/api/v1/media/${sharedAssetId}/web`,
      large: `/api/v1/media/${sharedAssetId}/large`,
    });

    // Sections tree
    const sectionsRes = await jsonReq('GET', `/api/v1/works/${pubWork.id}/sections`);
    expect(sectionsRes.status).toBe(200);
    expect(sectionsRes.headers.get('etag')).toBeTruthy();

    // T25: One master asset linked in 2 sections appears twice with its own captions!
    const mediaRes = await jsonReq('GET', `/api/v1/works/${pubWork.id}/media`);
    expect(mediaRes.status).toBe(200);
    const mediaItems = mediaRes.data!.items as Array<{
      linkId: string;
      sectionId: string;
      role: string;
      caption: string | null;
      order: number;
      media: { id: string; code: string; variants: { web: string } };
    }>;
    const sharedAppearances = mediaItems.filter((item) => item.media.id === sharedAssetId);
    expect(sharedAppearances).toHaveLength(2);
    expect(sharedAppearances.map((a) => a.sectionId).sort()).toEqual(
      [introSec.id, viNachSec.id].sort(),
    );
    expect(sharedAppearances.find((a) => a.sectionId === introSec.id)?.caption).toBe(
      'Toàn cảnh đình cổ (caption ở mục Giới thiệu chung)',
    );
    expect(sharedAppearances.find((a) => a.sectionId === viNachSec.id)?.caption).toBe(
      'Cận cảnh vì nách chạm rồng (caption riêng ở mục Vì nách)',
    );

    // Filter media by role
    const coverOnly = await jsonReq('GET', `/api/v1/works/${pubWork.id}/media?role=cover`);
    expect(coverOnly.status).toBe(200);
    expect((coverOnly.data!.items as unknown[]).length).toBe(1);

    // T20: Map returns empty FeatureCollection when no verified+public geo features exist
    const emptyMapRes = await jsonReq('GET', `/api/v1/works/${pubWork.id}/map`);
    expect(emptyMapRes.status).toBe(200);
    expect(emptyMapRes.data).toEqual({ type: 'FeatureCollection', features: [] });

    // T24 & "vi nach" search: finds published "Vì nách", NEVER returns draftWork
    const searchRes = await jsonReq('GET', '/api/v1/heritage-search?q=vi+nach');
    expect(searchRes.status).toBe(200);
    const searchItems = searchRes.data!.items as Array<{ workId: string }>;
    expect(searchItems.some((i) => i.workId === pubWork.id)).toBe(true);
    expect(searchItems.some((i) => i.workId === draftWork.id)).toBe(false);
    const facets = searchRes.data!.facets as {
      villages: Array<{ slug: string; count: number }>;
      types: Array<{ type: string; count: number }>;
    };
    expect(facets.villages.some((v) => v.slug === 'cu-da' && v.count >= 1)).toBe(true);

    // =========================================================================
    // MM-SECURITY-03 Contract Test: walk EVERY public JSON response for forbidden keys & values
    // =========================================================================
    const forbiddenValues = [
      `SECRET_SURVEY_PROMPT_${tagPub}`,
      `SECRET_ORIGINAL_INTRO_${tagPub}`,
      `SECRET_ORIGINAL_VINACH_${tagPub}`,
      `SECRET_ORIGINAL_MAI_${tagPub}`,
      `PUB_SHARED_${tagPub}_1`,
      `PUB_MULTI_${tagPub}_A`,
      `public-fixture-${tagPub}.xlsx`,
      'E19',
      editor.email,
      moderator.email,
      owner.email,
      ...masterHashes,
    ];
    assertNoForbiddenPublicLeak(
      villageRes.data,
      forbiddenValues,
      'GET /villages/:slug/heritage-works',
    );
    assertNoForbiddenPublicLeak(pubDetailRes.data, forbiddenValues, 'GET /heritage-resources/:id');
    assertNoForbiddenPublicLeak(sectionsRes.data, forbiddenValues, 'GET /works/:id/sections');
    assertNoForbiddenPublicLeak(mediaRes.data, forbiddenValues, 'GET /works/:id/media');
    assertNoForbiddenPublicLeak(emptyMapRes.data, forbiddenValues, 'GET /works/:id/map');
    assertNoForbiddenPublicLeak(searchRes.data, forbiddenValues, 'GET /heritage-search');

    // =========================================================================
    // T08: Public media derivative delivery + NEVER master + immediate revocation effect
    // =========================================================================
    // Master is NEVER served publicly
    const masterAttempt = await fetch(`${ctx.baseUrl}/api/v1/media/${sharedAssetId}/master`);
    expect(masterAttempt.status).toBe(404);

    // Pending asset from draftWork is NEVER served publicly
    const draftDet = await jsonReq('GET', `/api/v1/works/${draftWork.id}/admin`, editor.token);
    const pendingAssetId = (draftDet.data!.mediaLinks as Array<{ asset_id: string }>)[0].asset_id;
    const pendingAttempt = await fetch(`${ctx.baseUrl}/api/v1/media/${pendingAssetId}/web`);
    expect(pendingAttempt.status).toBe(404);

    // Granted + published derivative serves WebP with ETag = derivative sha256 & 304 on If-None-Match
    const webRes = await fetch(`${ctx.baseUrl}/api/v1/media/${revocableAssetId}/web`);
    expect(webRes.status).toBe(200);
    expect(webRes.headers.get('content-type')).toBe('image/webp');
    expect(webRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(webRes.headers.get('cache-control')).toBe('public, max-age=300');
    const webBytes = Buffer.from(await webRes.arrayBuffer());
    const expectedDerivSha = crypto.createHash('sha256').update(webBytes).digest('hex');
    expect(webRes.headers.get('etag')).toBe(`"${expectedDerivSha}"`);

    const web304 = await fetch(`${ctx.baseUrl}/api/v1/media/${revocableAssetId}/web`, {
      headers: { 'If-None-Match': `"${expectedDerivSha}"` },
    });
    expect(web304.status).toBe(304);

    // Revoke rights_status of revocableAssetId from granted -> restricted AFTER publish!
    const revokeRes = await jsonReq('PATCH', `/api/v1/media-assets/${revocableAssetId}`, owner.token, {
      rights_status: 'restricted',
    });
    expect(revokeRes.status).toBe(200);

    // Revocation takes effect IMMEDIATELY: media binary -> 404, and /works/:id/media omits it without failing
    const revokedBinary = await fetch(`${ctx.baseUrl}/api/v1/media/${revocableAssetId}/web`);
    expect(revokedBinary.status).toBe(404);

    const mediaAfterRevoke = await jsonReq('GET', `/api/v1/works/${pubWork.id}/media`);
    expect(mediaAfterRevoke.status).toBe(200);
    const remainingIds = (mediaAfterRevoke.data!.items as Array<{ media: { id: string } }>).map(
      (i) => i.media.id,
    );
    expect(remainingIds).not.toContain(revocableAssetId);
    expect(remainingIds).toContain(sharedAssetId);

    // Revoke cover asset too -> cover gracefully becomes eligible fallback (or null), page still 200!
    expect(
      (
        await jsonReq('PATCH', `/api/v1/media-assets/${sharedAssetId}`, owner.token, {
          rights_status: 'restricted',
        })
      ).status,
    ).toBe(200);
    const villageAfterCoverRevoke = await jsonReq('GET', '/api/v1/villages/cu-da/heritage-works');
    expect(villageAfterCoverRevoke.status).toBe(200);
    const updatedCard = (
      villageAfterCoverRevoke.data!.items as Array<{
        workId: string;
        cover: { id: string } | null;
      }>
    ).find((c) => c.workId === pubWork.id);
    expect(updatedCard!.cover?.id).toBe(thirdAssetId);

    // =========================================================================
    // T27: Admin provenance export (JSON + CSV with BOM & formula-injection protection)
    // =========================================================================
    // Auth & scope enforcement
    expect((await jsonReq('GET', `/api/v1/works/${pubWork.id}/provenance-export`)).status).toBe(401);
    const legacyProv = await fetch(`${ctx.baseUrl}/api/v1/works/${pubWork.id}/provenance-export`, {
      headers: { 'x-admin-key': env.adminImportKey! },
    });
    expect(legacyProv.status).toBe(403);
    expect(
      (await jsonReq('GET', `/api/v1/works/${pubWork.id}/provenance-export`, modVillageB.token))
        .status,
    ).toBe(404);

    // JSON export traces sections, narratives, links (incl. E19#2), and assets
    const provJson = await jsonReq(
      'GET',
      `/api/v1/works/${pubWork.id}/provenance-export?format=json`,
      editor.token,
    );
    expect(provJson.status).toBe(200);
    const provRows = provJson.data!.rows as Array<{
      entity_type: string;
      source_file_name: string | null;
      source_sheet: string | null;
      source_cell: string | null;
      url_index: number | null;
      cell_ref: string | null;
      link_origin: string | null;
      batch_id: string | null;
      asset_code: string | null;
      availability: string | null;
      rights_status: string | null;
    }>;
    expect(provRows.some((r) => r.entity_type === 'section')).toBe(true);
    expect(provRows.some((r) => r.entity_type === 'narrative')).toBe(true);
    expect(provRows.some((r) => r.entity_type === 'asset')).toBe(true);
    const e19SecondRow = provRows.find((r) => r.entity_type === 'link' && r.cell_ref === 'E19#2');
    expect(e19SecondRow).toBeDefined();
    expect(e19SecondRow!.source_file_name).toBe(`public-fixture-${tagPub}.xlsx`);
    expect(e19SecondRow!.source_sheet).toBe('Kiến trúc công trình');
    expect(e19SecondRow!.source_cell).toBe('E19');
    expect(e19SecondRow!.url_index).toBe(2);
    expect(e19SecondRow!.batch_id).toBe(pubBatchId);
    expect(e19SecondRow!.asset_code).toBeTruthy();

    // CSV export: UTF-8 BOM + formula-injection neutralization ('=SUM...)
    const provCsvRes = await fetch(
      `${ctx.baseUrl}/api/v1/works/${pubWork.id}/provenance-export?format=csv`,
      { headers: { Authorization: `Bearer ${editor.token}` } },
    );
    expect(provCsvRes.status).toBe(200);
    expect(provCsvRes.headers.get('content-type')).toContain('text/csv');
    const csvBuf = Buffer.from(await provCsvRes.arrayBuffer());
    // UTF-8 BOM bytes: EF BB BF
    expect(csvBuf[0]).toBe(0xef);
    expect(csvBuf[1]).toBe(0xbb);
    expect(csvBuf[2]).toBe(0xbf);
    const csvText = csvBuf.toString('utf8');
    expect(csvText).toContain('E19#2');
    expect(csvText).toContain("'=SUM(A1:A2) Chi tiết thử CSV");
    expect(guardCsvFormulaCell('+1234')).toBe("'+1234");
    expect(guardCsvFormulaCell('-50')).toBe("'-50");
    expect(guardCsvFormulaCell('@cmd')).toBe("'@cmd");

    // =========================================================================
    // T24: Unpublish removes work from search, public detail, and public media immediately
    // =========================================================================
    const unpubRes = await jsonReq('POST', `/api/v1/works/${pubWork.id}/unpublish`, owner.token, {
      reason: 'Gỡ kiểm thử T24',
    });
    expect(unpubRes.status).toBe(200);

    const searchAfterUnpub = await jsonReq('GET', '/api/v1/heritage-search?q=vi+nach');
    expect(searchAfterUnpub.status).toBe(200);
    expect(
      (searchAfterUnpub.data!.items as Array<{ workId: string }>).some(
        (i) => i.workId === pubWork.id,
      ),
    ).toBe(false);

    expect(
      (await jsonReq('GET', `/api/v1/heritage-resources/${pubWork.resource_id}`)).status,
    ).toBe(404);
    expect((await fetch(`${ctx.baseUrl}/api/v1/media/${thirdAssetId}/web`)).status).toBe(404);
  });

  it('T20 verified+public geo feature appears in /map & public derivative serves snapshot version when newer version is uploaded', async () => {
    const tag = crypto.randomBytes(4).toString('hex');
    const { work } = await importWorkFromFixture(villageAId, tag);
    const adminDet = await jsonReq('GET', `/api/v1/works/${work.id}/admin`, editor.token);
    const rev1Id = (adminDet.data!.revisions as Array<{ id: string }>)[0].id;
    const flatSecs = flattenSections(adminDet.data!.sections as SectionTreeNode[]);
    const introSec = flatSecs.find((s) => s.section_type === 'general_intro')!;
    const viNachSec = flatSecs.find((s) => s.title.toLowerCase().includes('vì nách'))!;
    const maiSec = flatSecs.find((s) => s.title.toLowerCase().includes('mái hiên'))!;
    const links = adminDet.data!.mediaLinks as Array<{ id: string; section_id: string; asset_id: string }>;
    const uniqueAssets = [...new Set(links.map((l) => l.asset_id))];

    for (const aId of uniqueAssets) {
      await uploadAndGrantAsset(aId, [60, 120, 180], 'Ảnh v1');
    }
    const targetAssetId = uniqueAssets[0];

    expect(
      (
        await jsonReq('PATCH', `/api/v1/works/${work.id}/draft`, editor.token, {
          narratives: [
            {
              sectionId: introSec.id,
              verifiedText: 'Công trình có tọa độ khảo sát xác minh năm 1905.',
              citation: 'Biên bản đo đạc GPS 2026',
            },
            { sectionId: viNachSec.id, verifiedText: 'Vì nách gỗ lim.' },
            { sectionId: maiSec.id, verifiedText: 'Mái hiên ngói ta.' },
          ],
          geoFeatures: {
            add: [
              {
                sectionId: introSec.id,
                geometry: { type: 'Point', coordinates: [105.788, 20.935] },
                source: 'Đo GPS thực địa 2026',
                precisionM: 1.5,
                verification: 'verified',
                displayPermission: 'public',
              },
              {
                sectionId: maiSec.id,
                geometry: { type: 'Point', coordinates: [105.789, 20.936] },
                source: 'Điểm nội bộ ẩn',
                verification: 'verified',
                displayPermission: 'hidden',
              },
            ],
          },
        })
      ).status,
    ).toBe(200);

    expect((await jsonReq('POST', `/api/v1/revisions/${rev1Id}/submit`, editor.token)).status).toBe(
      200,
    );
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev1Id}/start-review`, moderator.token)).status,
    ).toBe(200);
    expect(
      (await jsonReq('POST', `/api/v1/revisions/${rev1Id}/approve`, moderator.token)).status,
    ).toBe(200);
    expect((await jsonReq('POST', `/api/v1/revisions/${rev1Id}/publish`, owner.token)).status).toBe(
      200,
    );

    // /map returns ONLY the verified+public feature (not the hidden one)
    const mapRes = await jsonReq('GET', `/api/v1/works/${work.id}/map`);
    expect(mapRes.status).toBe(200);
    const fc = mapRes.data as {
      type: string;
      features: Array<{ geometry: { coordinates: number[] }; properties: { source: string } }>;
    };
    expect(fc.type).toBe('FeatureCollection');
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0].geometry.coordinates).toEqual([105.788, 20.935]);
    expect(fc.features[0].properties.source).toBe('Đo GPS thực địa 2026');

    // Capture ETag of v1 web derivative served publicly
    const v1Web = await fetch(`${ctx.baseUrl}/api/v1/media/${targetAssetId}/web`);
    expect(v1Web.status).toBe(200);
    const v1Etag = v1Web.headers.get('etag');
    expect(v1Etag).toBeTruthy();

    // Upload a brand-new v2 master image WITHOUT republishing -> public endpoint STILL serves v1 derivative!
    const v2Jpg = await createSampleJpeg(220, 40, 40);
    const upV2 = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${targetAssetId}/versions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}` },
      body: makeMediaForm(v2Jpg, 'master-v2.jpg'),
    });
    expect(upV2.status).toBe(201);

    const stillV1Web = await fetch(`${ctx.baseUrl}/api/v1/media/${targetAssetId}/web`);
    expect(stillV1Web.status).toBe(200);
    expect(stillV1Web.headers.get('etag')).toBe(v1Etag);
  });
});
