import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { APIRequestContext } from '@playwright/test';
import {
  API_BASE,
  apiLoginWithMfa,
  expect,
  nextTotpCodeForSecret,
  readOwnerCredentials,
  REPO_ROOT,
} from './fixtures';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Generates a valid synthetic RGB PNG buffer in memory with exact width x height
 * (e.g. 640x480 standard image or 800x400 2:1 equirectangular panorama).
 */
export function createSyntheticPng(
  width: number,
  height: number,
  rgb: [number, number, number],
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter None
    const shade = (y * 25) / Math.max(height, 1);
    const r = Math.min(255, Math.max(0, Math.round(rgb[0] + shade)));
    const g = Math.min(255, Math.max(0, Math.round(rgb[1] - shade * 0.5)));
    const b = Math.min(255, Math.max(0, Math.round(rgb[2] + shade * 0.3)));
    for (let x = 0; x < width; x += 1) {
      const px = rowOff + 1 + x * 3;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export interface IamActors {
  ownerToken: string;
  reviewerToken: string;
}

let cachedOwnerToken: string | null = null;
let cachedActors: IamActors | null = null;

/**
 * Logs in as the ephemeral bootstrap Owner and creates + MFA-enrolls a second
 * CONTENT_MODERATOR reviewer user so real review transitions satisfy T12 (no self-review).
 */
export async function getOrCreateWorkSeedActors(request: APIRequestContext): Promise<IamActors> {
  if (cachedActors) return cachedActors;

  if (!cachedOwnerToken) {
    const ownerCreds = readOwnerCredentials();
    const ownerLogin = await apiLoginWithMfa(
      request,
      ownerCreds.email,
      ownerCreds.password,
      ownerCreds.totpSecret,
    );
    cachedOwnerToken = ownerLogin.accessToken;
  }
  const ownerToken = cachedOwnerToken;

  const suffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  const revEmail = `work.reviewer.${suffix}@e2e.local`;
  const revPassword = `ReviewerPass#${suffix}!`;

  const regRes = await request.post(`${API_BASE}/v1/auth/register`, {
    data: {
      accountType: 'tourist',
      email: revEmail,
      password: revPassword,
      fullName: `Kiểm Duyệt Hồ Sơ ${suffix}`,
    },
  });
  expect(regRes.status()).toBe(202);
  const initialLogin = await apiLoginWithMfa(request, revEmail, revPassword);

  const grantRes = await request.post(`${API_BASE}/v1/users/${initialLogin.user.id}/admin-grants`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    data: {
      profileCode: 'CONTENT_MODERATOR',
      scopeType: 'global',
      reason: 'E2E reviewer for AT-346-015',
    },
  });
  expect(grantRes.status()).toBe(201);

  // Enroll TOTP for the reviewer, confirm, then re-login with MFA
  const setupRes = await request.post(`${API_BASE}/v1/users/me/mfa/totp/setup`, {
    headers: { Authorization: `Bearer ${initialLogin.accessToken}` },
    data: { currentPassword: revPassword },
  });
  expect(setupRes.status()).toBe(200);
  const setupBody = (await setupRes.json()) as { secretBase32: string };

  const confirmCode = await nextTotpCodeForSecret(setupBody.secretBase32);
  const confirmRes = await request.post(`${API_BASE}/v1/users/me/mfa/totp/confirm`, {
    headers: { Authorization: `Bearer ${initialLogin.accessToken}` },
    data: { code: confirmCode },
  });
  expect(confirmRes.status()).toBe(200);

  const reviewerLogin = await apiLoginWithMfa(
    request,
    revEmail,
    revPassword,
    setupBody.secretBase32,
  );

  cachedActors = {
    ownerToken,
    reviewerToken: reviewerLogin.accessToken,
  };
  return cachedActors;
}

interface AdminSectionNode {
  id: string;
  section_code: string;
  section_type: string;
  title: string;
  children?: AdminSectionNode[];
}

function flattenAdminSections(nodes: AdminSectionNode[]): AdminSectionNode[] {
  const out: AdminSectionNode[] = [];
  const walk = (list: AdminSectionNode[]) => {
    for (const n of list) {
      out.push(n);
      if (Array.isArray(n.children) && n.children.length > 0) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

export interface SeededWorkResult {
  workId: string;
  resourceId: string;
  villageId: string;
  villageSlug: string;
  sharedAssetId: string;
  introCaption: string;
  roofCaption: string;
  textOnlySectionTitle: string;
}

export async function findVillageBySlug(
  request: APIRequestContext,
  slug: string,
): Promise<{ id: string; slug: string; name: string }> {
  const res = await request.get(`${API_BASE}/villages`);
  expect(res.status()).toBe(200);
  const villages = (await res.json()) as Array<{ id: string; slug: string; name: string }>;
  const found = villages.find((v) => v.slug === slug);
  if (!found) {
    throw new Error(`Village "${slug}" not found in ephemeral E2E DB`);
  }
  return found;
}

/**
 * Seeds a full published heritage work through the REAL admin API pipeline:
 * stage (profileA.synthetic.xlsx) -> optional panorama mapping -> commit ->
 * upload synthetic PNG masters -> grant rights & attribution -> draft edits ->
 * submit (owner) -> start-review & approve (reviewer) -> publish (owner).
 */
export async function seedPublishedWorkViaRealApis(
  request: APIRequestContext,
  options: {
    villageSlug: string;
    includePanorama: boolean;
    includeGeo: boolean;
  },
): Promise<SeededWorkResult> {
  const { ownerToken, reviewerToken } = await getOrCreateWorkSeedActors(request);
  const village = await findVillageBySlug(request, options.villageSlug);

  const fixturePath = path.join(
    REPO_ROOT,
    'map-tour/server/test/fixtures/wp346/profileA.synthetic.xlsx',
  );
  const xlsxBuffer = fs.readFileSync(fixturePath);

  // 1. Stage import
  const stageRes = await request.post(`${API_BASE}/v1/imports`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    multipart: {
      file: {
        name: 'profileA.synthetic.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: xlsxBuffer,
      },
      profile: 'A',
      sheet: 'Kiến trúc công trình',
      villageId: village.id,
    },
  });
  expect([200, 201]).toContain(stageRes.status());
  const stageBody = (await stageRes.json()) as { batch: { id: string } };
  const batchId = stageBody.batch.id;

  // Fetch staged batch items
  const batchDetailRes = await request.get(`${API_BASE}/v1/imports/${batchId}`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  expect(batchDetailRes.status()).toBe(200);
  const batchDetail = (await batchDetailRes.json()) as {
    items: Array<{
      id: string;
      item_kind: string;
      source_cell: string | null;
      parsed: Record<string, unknown>;
    }>;
  };

  // On E8: when includePanorama=true remap to role='panorama' (creates PANORAMA_360 asset);
  // when includePanorama=false skip E8 so its shared Drive ID isn't pre-created as IMAGE before Test 2.
  const panoItem = batchDetail.items.find(
    (it) => it.item_kind === 'media_ref' && it.source_cell === 'E8',
  );
  if (panoItem) {
    const mapRes = await request.patch(
      `${API_BASE}/v1/imports/${batchId}/items/${panoItem.id}`,
      {
        headers: { Authorization: `Bearer ${ownerToken}` },
        data: options.includePanorama ? { role: 'panorama' } : { skip: true },
      },
    );
    expect(mapRes.status()).toBe(200);
  }

  // 2. Commit import
  const commitRes = await request.post(`${API_BASE}/v1/imports/${batchId}/commit`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  expect(commitRes.status()).toBe(200);
  const commitBody = (await commitRes.json()) as {
    work: { id: string; resource_id: string };
  };
  const workId = commitBody.work.id;
  const resourceId = commitBody.work.resource_id;

  // 3. Read admin work detail
  const adminRes = await request.get(`${API_BASE}/v1/works/${workId}/admin`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  expect(adminRes.status()).toBe(200);
  const adminDetail = (await adminRes.json()) as {
    sections: AdminSectionNode[];
    narratives: Array<{ section_id: string; language: string; original_text: string | null }>;
    mediaLinks: Array<{
      id: string;
      section_id: string;
      asset_id: string;
      role: string;
      media_type: string;
    }>;
    revisions: Array<{ id: string; state: string }>;
  };

  const revId = adminDetail.revisions[0].id;
  const flatSections = flattenAdminSections(adminDetail.sections);
  const introSection = flatSections.find((s) => s.section_type === 'general_intro')!;
  const roofSection = flatSections.find((s) => s.title.toLowerCase().includes('mái'))!;

  // Deduplicate assets and upload synthetic PNG masters (2:1 for PANORAMA_360, 4:3 for IMAGE/DRAWING)
  const assetMetaById = new Map<string, string>();
  for (const link of adminDetail.mediaLinks) {
    if (!assetMetaById.has(link.asset_id)) {
      assetMetaById.set(link.asset_id, link.media_type);
    }
  }

  let idx = 0;
  for (const [assetId, mediaType] of assetMetaById.entries()) {
    const isPano = mediaType === 'PANORAMA_360';
    const pngBuf = isPano
      ? createSyntheticPng(800, 400, [130, 95, 70])
      : createSyntheticPng(640, 480, [110 + (idx * 17) % 90, 90 + (idx * 23) % 80, 75]);
    idx += 1;

    const upRes = await request.post(`${API_BASE}/v1/media-assets/${assetId}/versions`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
      multipart: {
        file: {
          name: isPano ? 'pano-synthetic.png' : `photo-${idx}.png`,
          mimeType: 'image/png',
          buffer: pngBuf,
        },
      },
    });
    expect(upRes.status()).toBe(201);

    const grantAssetRes = await request.patch(`${API_BASE}/v1/media-assets/${assetId}`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
      data: {
        title: isPano ? 'Toàn cảnh sân đình 360°' : `Ảnh kiến trúc công trình #${idx}`,
        alt_text: isPano
          ? 'Ảnh toàn cảnh 360 độ không gian sân đình truyền thống'
          : `Ảnh tư liệu kiến trúc truyền thống số ${idx}`,
        creator: 'Nhóm khảo sát Kiến trúc Hà Nội',
        rights_holder: 'Sở Văn hóa Hà Nội',
        license: 'CC-BY-4.0',
        rights_status: 'granted',
      },
    });
    expect(grantAssetRes.status()).toBe(200);
  }

  // Find the shared asset linked to 2 distinct sections (SYNTHETIC_05 in profileA.synthetic.xlsx -> T25!)
  const linksByAsset = new Map<string, typeof adminDetail.mediaLinks>();
  for (const link of adminDetail.mediaLinks) {
    const arr = linksByAsset.get(link.asset_id) ?? [];
    arr.push(link);
    linksByAsset.set(link.asset_id, arr);
  }
  let sharedIntroLink = adminDetail.mediaLinks[0];
  let sharedRoofLink = adminDetail.mediaLinks[1];
  for (const group of linksByAsset.values()) {
    const distinctSecIds = new Set(group.map((g) => g.section_id));
    if (distinctSecIds.size >= 2) {
      const roofHit = group.find((g) => g.section_id === roofSection?.id);
      const otherHit = group.find((g) => g.section_id !== roofSection?.id);
      if (roofHit && otherHit) {
        sharedIntroLink = otherHit;
        sharedRoofLink = roofHit;
        break;
      }
      sharedIntroLink = group[0];
      sharedRoofLink = group[1];
      break;
    }
  }

  const introCaption = 'Toàn cảnh mặt đứng đình cổ (chú thích mục Giới thiệu chung)';
  const roofCaption = 'Chi tiết kết cấu mái ngói mũi hài (chú thích riêng mục Mái)';
  const textOnlySectionTitle = 'Tư liệu văn bia (chỉ có văn bản)';

  // 4. Draft patch: verify ALL existing narratives + add text-only section (T15) + update shared captions (T25) + optional verified geo (T20)
  const verifiedNarratives = adminDetail.narratives.map((n) => ({
    sectionId: n.section_id,
    language: n.language,
    verifiedText:
      n.section_id === introSection.id
        ? 'Đình mẫu An Hòa nằm giữa không gian trung tâm làng, mang bố cục chữ Đinh truyền thống với sân gạch rộng và kết cấu gỗ cổ truyền.'
        : `Văn bản đã kiểm chứng cho hạng mục ${flatSections.find((s) => s.id === n.section_id)?.title ?? n.section_id}.`,
    citation:
      n.section_id === introSection.id
        ? 'Hồ sơ kiểm kê di tích kiến trúc Hà Nội, 2024'
        : undefined,
  }));

  const patch1Res = await request.patch(`${API_BASE}/v1/works/${workId}/draft`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    data: {
      sections: {
        add: [
          {
            sectionCode: 'TEXT_ONLY_T15',
            sectionType: 'other',
            title: textOnlySectionTitle,
            sortOrder: 95,
          },
        ],
      },
      narratives: verifiedNarratives,
      links: {
        update: [
          { id: sharedIntroLink.id, role: 'cover', caption: introCaption },
          { id: sharedRoofLink.id, role: 'gallery', caption: roofCaption },
        ],
      },
      ...(options.includeGeo
        ? {
            geoFeatures: {
              add: [
                {
                  sectionId: introSection.id,
                  geometry: { type: 'Point', coordinates: [105.7885, 20.9315] },
                  source: 'Đo GPS thực địa 2026',
                  precisionM: 2.0,
                  verification: 'verified',
                  displayPermission: 'public',
                },
              ],
            },
          }
        : {}),
    },
  });
  expect(patch1Res.status()).toBe(200);

  // Add verified narrative to the newly created text-only section (T15)
  const adminAfterSec = await request.get(`${API_BASE}/v1/works/${workId}/admin`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  const afterSecBody = (await adminAfterSec.json()) as { sections: AdminSectionNode[] };
  const textOnlySec = flattenAdminSections(afterSecBody.sections).find(
    (s) => s.section_code === 'TEXT_ONLY_T15',
  )!;
  const patch2Res = await request.patch(`${API_BASE}/v1/works/${workId}/draft`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    data: {
      narratives: [
        {
          sectionId: textOnlySec.id,
          language: 'vi',
          verifiedText:
            'Nội dung văn bia ghi nhận quá trình trùng tu đình vào cuối thế kỷ XIX, hiện lưu giữ bằng văn bản kiểm chứng chưa kèm hình ảnh.',
        },
      ],
    },
  });
  expect(patch2Res.status()).toBe(200);

  // 5. Workflow transitions: submit (owner) -> start-review & approve (reviewer) -> publish (owner)
  const subRes = await request.post(`${API_BASE}/v1/revisions/${revId}/submit`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  expect(subRes.status()).toBe(200);

  const startRes = await request.post(`${API_BASE}/v1/revisions/${revId}/start-review`, {
    headers: { Authorization: `Bearer ${reviewerToken}` },
  });
  expect(startRes.status()).toBe(200);

  const appRes = await request.post(`${API_BASE}/v1/revisions/${revId}/approve`, {
    headers: { Authorization: `Bearer ${reviewerToken}` },
  });
  expect(appRes.status()).toBe(200);

  const pubRes = await request.post(`${API_BASE}/v1/revisions/${revId}/publish`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  expect(pubRes.status()).toBe(200);

  return {
    workId,
    resourceId,
    villageId: village.id,
    villageSlug: village.slug,
    sharedAssetId: sharedIntroLink.asset_id,
    introCaption,
    roofCaption,
    textOnlySectionTitle,
  };
}

/**
 * Seeds a DRAFT-ONLY work (never published) using profileB.synthetic.xlsx to test T13 / draft not-found screen.
 */
export async function seedDraftOnlyWork(
  request: APIRequestContext,
  villageSlug: string,
): Promise<{ workId: string; villageSlug: string }> {
  const { ownerToken } = await getOrCreateWorkSeedActors(request);
  const village = await findVillageBySlug(request, villageSlug);

  const fixturePath = path.join(
    REPO_ROOT,
    'map-tour/server/test/fixtures/wp346/profileB.synthetic.xlsx',
  );
  const xlsxBuffer = fs.readFileSync(fixturePath);

  const stageRes = await request.post(`${API_BASE}/v1/imports`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    multipart: {
      file: {
        name: 'profileB.synthetic.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: xlsxBuffer,
      },
      profile: 'B',
      sheet: 'Công trình mẫu B',
      villageId: village.id,
    },
  });
  expect([200, 201]).toContain(stageRes.status());
  const stageBody = (await stageRes.json()) as { batch: { id: string } };

  const commitRes = await request.post(`${API_BASE}/v1/imports/${stageBody.batch.id}/commit`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  expect(commitRes.status()).toBe(200);
  const commitBody = (await commitRes.json()) as { work: { id: string } };
  return { workId: commitBody.work.id, villageSlug: village.slug };
}
