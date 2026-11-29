import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { test as base, expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(THIS_DIR, '../..');
export const WRITE_COMMITTED_EVIDENCE = process.env.E2E_WRITE_EVIDENCE === '1';
export const EVIDENCE_DIR = WRITE_COMMITTED_EVIDENCE
  ? path.join(REPO_ROOT, 'docs/ui/evidence/AT-41-11')
  : path.join(REPO_ROOT, 'map-tour/test-results/evidence/AT-41-11');
export const E2E_KEY_FILE_PATH =
  process.env.E2E_ADMIN_KEY_FILE ?? path.join(os.tmpdir(), 'map-tour-e2e-admin-key.txt');
export const E2E_OWNER_FILE_PATH =
  process.env.E2E_OWNER_FILE ?? path.join(os.tmpdir(), 'map-tour-e2e-owner.txt');

export const API_BASE = 'http://127.0.0.1:8787/api';

export type SurveyFormKey = 'kien_truc' | 'my_thuat' | 'phi_vat_the' | 'canh_quan' | 'san_pham';

export function readAdminKey(): string {
  const key = fs.readFileSync(E2E_KEY_FILE_PATH, 'utf-8').trim();
  if (!key) {
    throw new Error(`Admin key file is empty: ${E2E_KEY_FILE_PATH}`);
  }
  return key;
}

export function readOwnerCredentials(): { email: string; password: string } {
  const raw = fs.readFileSync(E2E_OWNER_FILE_PATH, 'utf-8').trim();
  const [email, password] = raw.split(/\r?\n/).map((line) => line.trim());
  if (!email || !password) {
    throw new Error(`Owner credentials file is invalid: ${E2E_OWNER_FILE_PATH}`);
  }
  return { email, password };
}

/**
 * Returns the output directory for E2E screenshots and copied videos.
 * Defaults to git-ignored `map-tour/test-results/evidence/<taskId>` so routine test runs
 * never modify committed files under `docs/ui/evidence/`.
 * Set `E2E_WRITE_EVIDENCE=1` to write directly into `docs/ui/evidence/<taskId>`.
 */
export function getEvidenceDir(taskId: string): string {
  const dir = WRITE_COMMITTED_EVIDENCE
    ? path.join(REPO_ROOT, 'docs/ui/evidence', taskId)
    : path.join(REPO_ROOT, 'map-tour/test-results/evidence', taskId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function ensureEvidenceDir(): string {
  return getEvidenceDir('AT-41-11');
}

export async function authenticatePage(page: Page, adminKey = readAdminKey()): Promise<void> {
  await page.addInitScript((key: string) => {
    window.sessionStorage.setItem('map-tour-admin-key', key);
  }, adminKey);
}

/**
 * Generates a small, valid RGB PNG buffer (heritage vermilion + gold pattern) using Node zlib.
 * Passes server magic-byte PNG validation and renders visibly as an image thumbnail.
 */
export function createValidPngBuffer(width = 96, height = 72): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  function crc32(buf: Buffer): number {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      crc ^= buf[i];
      for (let j = 0; j < 8; j += 1) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function makeChunk(type: string, data: Buffer): Buffer {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([length, typeBuf, data, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rawRows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    row[0] = 0; // filter none
    for (let x = 0; x < width; x += 1) {
      const offset = 1 + x * 3;
      const isBorder = x < 6 || y < 6 || x >= width - 6 || y >= height - 6;
      const isBand = Math.abs(y - height / 2) < 8 || Math.abs(x - width / 2) < 8;
      if (isBorder) {
        row[offset] = 148; // deep lacquer red
        row[offset + 1] = 43;
        row[offset + 2] = 28;
      } else if (isBand) {
        row[offset] = 205; // heritage gold
        row[offset + 1] = 158;
        row[offset + 2] = 56;
      } else {
        row[offset] = 244; // warm parchment
        row[offset + 1] = 236;
        row[offset + 2] = 219;
      }
    }
    rawRows.push(row);
  }

  const compressed = zlib.deflateSync(Buffer.concat(rawRows));
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Generates a minimal valid PDF document passing server magic-byte (%PDF-) validation.
 */
export function createValidPdfBuffer(note = 'Minh chung khao sat 4.1'): Buffer {
  const safeText = note.replace(/[()\\]/g, '');
  const stream = `BT /F1 12 Tf 40 720 Td (${safeText}) Tj ET`;
  const pdf = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(stream, 'utf-8')} >> stream\n${stream}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    'trailer << /Root 1 0 R >>',
    '%%EOF',
  ].join('\n');
  return Buffer.from(pdf, 'utf-8');
}

export async function getFirstVillage(
  request: APIRequestContext,
): Promise<{ id: string; slug: string; name: string }> {
  const res = await request.get(`${API_BASE}/villages`);
  expect(res.ok()).toBeTruthy();
  const villages = (await res.json()) as Array<{ id: string; slug: string; name: string }>;
  expect(villages.length).toBeGreaterThan(0);
  return villages[0];
}

export const MINIMAL_SUBMIT_ANSWERS: Record<SurveyFormKey, Record<string, unknown>> = {
  kien_truc: {
    ten_cong_trinh: 'Công trình mẫu gửi từ cộng đồng',
    the_loai_cong_trinh: { value: 'cong_cong' },
    vi_tri_dia_li: { lat: 20.8255, lng: 105.8105 },
  },
  my_thuat: {
    loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
    vi_tri_ban_do: { lat: 20.825909, lng: 105.810058 },
    loai_hinh: { value: 'dieu_khac' },
    loai_hinh_chi_tiet: { value: 'phu_dieu' },
  },
  phi_vat_the: {
    loai_hinh_di_san_cap_1: { value: 'le_hoi_truyen_thong' },
  },
  canh_quan: {
    thoi_diem_hinh_thanh_lang: { value: 'thoi_phong_kien_938_1884' },
  },
  san_pham: {},
};

export interface PublicContributionHandle {
  id: string;
  token: string;
  revision: number;
  villageId: string;
  villageName: string;
  villageSlug: string;
  media: Array<{ id: string; field: string; url: string }>;
}

/**
 * Creates a new draft contribution via the public CR-01 endpoint (`POST /api/public/surveys`).
 */
export async function createPublicContributionViaApi(
  request: APIRequestContext,
  input: {
    formKey: SurveyFormKey;
    title: string;
    villageId?: string;
    contributorName?: string;
    contributorContact?: string;
  },
): Promise<PublicContributionHandle> {
  const firstVillage = await getFirstVillage(request);
  const villageId = input.villageId ?? firstVillage.id;
  const res = await request.post(`${API_BASE}/public/surveys`, {
    data: {
      formKey: input.formKey,
      villageId,
      title: input.title,
      contributorName: input.contributorName ?? 'Nguyễn Văn Dân',
      contributorContact: input.contributorContact ?? '0912345678',
      consent: true,
    },
  });
  expect(res.status()).toBe(201);
  const body = (await res.json()) as {
    record: {
      id: string;
      revision: number;
      villageId: string;
      villageName: string;
    };
    token: string;
  };
  return {
    id: body.record.id,
    token: body.token,
    revision: body.record.revision,
    villageId: body.record.villageId,
    villageName: body.record.villageName,
    villageSlug: firstVillage.slug,
    media: [],
  };
}

export async function savePublicContributionViaApi(
  request: APIRequestContext,
  input: {
    id: string;
    token: string;
    revision: number;
    title: string;
    answers: Record<string, unknown>;
    restrictedAnswers?: Record<string, unknown>;
  },
): Promise<{ revision: number }> {
  const res = await request.put(`${API_BASE}/public/surveys/${input.id}`, {
    headers: { 'x-survey-token': input.token },
    data: {
      revision: input.revision,
      title: input.title,
      answers: input.answers,
      restrictedAnswers: input.restrictedAnswers ?? {},
    },
  });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { revision: number };
  return { revision: body.revision };
}

export async function uploadPublicMediaViaApi(
  request: APIRequestContext,
  input: {
    id: string;
    token: string;
    field: string;
    file: { name: string; mimeType: string; buffer: Buffer };
  },
): Promise<{ revision: number; media: { id: string; field: string; url: string } }> {
  const res = await request.post(
    `${API_BASE}/public/surveys/${input.id}/media?field=${encodeURIComponent(input.field)}`,
    {
      headers: { 'x-survey-token': input.token },
      multipart: { file: input.file },
    },
  );
  expect(res.status()).toBe(201);
  return (await res.json()) as { revision: number; media: { id: string; field: string; url: string } };
}

export async function submitPublicContributionViaApi(
  request: APIRequestContext,
  input: { id: string; token: string; revision: number },
): Promise<{ revision: number; status: string }> {
  const res = await request.post(`${API_BASE}/public/surveys/${input.id}/submit`, {
    headers: { 'x-survey-token': input.token },
    data: { revision: input.revision },
  });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { revision: number; status: string };
  return { revision: body.revision, status: body.status };
}

/**
 * Creates a public contribution, fills required + optional answers/media via the public API,
 * and submits it so it lands in the admin "Chờ duyệt" (`submitted`) review queue.
 */
export async function createSubmittedSurveyViaApi(
  request: APIRequestContext,
  input: {
    formKey: SurveyFormKey;
    title: string;
    villageId?: string;
    contributorName?: string;
    contributorContact?: string;
    answers?: Record<string, unknown>;
    restrictedAnswers?: Record<string, unknown>;
    mediaUploads?: Array<{ field: string; name: string; mimeType: string; buffer: Buffer }>;
  },
): Promise<PublicContributionHandle> {
  const created = await createPublicContributionViaApi(request, input);
  let revision = created.revision;
  const mediaList: Array<{ id: string; field: string; url: string }> = [];

  if (input.mediaUploads) {
    for (const item of input.mediaUploads) {
      const uploaded = await uploadPublicMediaViaApi(request, {
        id: created.id,
        token: created.token,
        field: item.field,
        file: { name: item.name, mimeType: item.mimeType, buffer: item.buffer },
      });
      revision = uploaded.revision;
      mediaList.push(uploaded.media);
    }
  }

  const mergedAnswers: Record<string, unknown> = {
    ...MINIMAL_SUBMIT_ANSWERS[input.formKey],
    ...(input.answers ?? {}),
  };

  if (Object.keys(mergedAnswers).length > 0 || Object.keys(input.restrictedAnswers ?? {}).length > 0) {
    const saved = await savePublicContributionViaApi(request, {
      id: created.id,
      token: created.token,
      revision,
      title: input.title,
      answers: mergedAnswers,
      restrictedAnswers: input.restrictedAnswers ?? {},
    });
    revision = saved.revision;
  }

  const submitted = await submitPublicContributionViaApi(request, {
    id: created.id,
    token: created.token,
    revision,
  });
  expect(submitted.status).toBe('submitted');

  return {
    ...created,
    revision: submitted.revision,
    media: mediaList,
  };
}

export async function setSurveyCategoriesViaApi(
  request: APIRequestContext,
  input: { id: string; revision: number; primary: string | null; secondary?: string[] },
  adminKey = readAdminKey(),
): Promise<{ revision: number }> {
  const res = await request.put(`${API_BASE}/admin/surveys/${input.id}/categories`, {
    headers: { 'x-admin-key': adminKey },
    data: {
      revision: input.revision,
      primary: input.primary,
      secondary: input.secondary ?? [],
    },
  });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { revision: number };
  return { revision: body.revision };
}

/**
 * Selects a primary category (and optional secondary categories) via the admin category picker dialog UI
 * and waits for the saved path to appear in the review panel.
 */
export async function chooseCategoriesInUi(
  page: Page,
  primaryCode: string,
  secondaryCodes: string[] = [],
): Promise<void> {
  const categoryCard = page.locator('.survey-category-card');
  await categoryCard.getByRole('button', { name: /^(Chọn danh mục|Đổi danh mục)$/ }).click();
  const dialog = page.getByRole('dialog', { name: /danh mục tài nguyên/i });
  await expect(dialog).toBeVisible();

  await dialog
    .locator(`[data-category-code="${primaryCode}"][data-category-leaf="true"] input[type="radio"]`)
    .first()
    .check();

  for (const secCode of secondaryCodes) {
    await dialog
      .locator(`[data-category-code="${secCode}"][data-category-leaf="true"] input[type="checkbox"]`)
      .first()
      .check();
  }

  await dialog.getByRole('button', { name: 'Lưu danh mục' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('primary-category-path')).toHaveAttribute('data-category-code', primaryCode);
}

export const test = base.extend<{ adminKey: string }>({
  adminKey: async ({}, use) => {
    await use(readAdminKey());
  },
});

export { expect };
