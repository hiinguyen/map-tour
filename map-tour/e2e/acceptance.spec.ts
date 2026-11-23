import path from 'node:path';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import {
  API_BASE,
  authenticatePage,
  chooseCategoriesInUi,
  createSubmittedSurveyViaApi,
  createValidPdfBuffer,
  createValidPngBuffer,
  expect,
  getEvidenceDir,
  readAdminKey,
  test,
  type SurveyFormKey,
} from './fixtures';

function ensureAcceptanceEvidenceDir(): string {
  return getEvidenceDir('AT-41-12');
}

test.use({
  viewport: { width: 1440, height: 900 },
  locale: 'vi-VN',
});

async function seedAndOpenSubmittedInAdmin(
  request: APIRequestContext,
  page: Page,
  formKey: SurveyFormKey,
  title: string,
): Promise<string> {
  const created = await createSubmittedSurveyViaApi(request, { formKey, title });
  await page.goto(`/admin/surveys/${created.id}`);
  await expect(page.locator('#survey-title')).toHaveValue(title);
  return created.id;
}

async function saveEditsAndWait(page: Page): Promise<void> {
  await page
    .locator('.survey-record-header')
    .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
    .click();
  await expect(page.locator('.survey-save-status__ok')).toContainText('Đã lưu chỉnh sửa lúc');
}

async function readDisplayedRevision(page: Page): Promise<number> {
  const revText = await page.locator('.survey-header-meta dd').nth(4).innerText();
  const match = /#(\d+)/.exec(revText);
  expect(match, `Could not parse revision from "${revText}"`).not.toBeNull();
  return Number.parseInt(match![1], 10);
}

async function closeToListAndReopen(page: Page, title: string): Promise<void> {
  await page.getByRole('link', { name: '← Quay lại danh sách hồ sơ người dân gửi' }).click();
  await page.waitForURL(/\/admin\/surveys$/);
  const row = page.locator('.survey-table tbody tr', { hasText: title });
  await expect(row).toBeVisible();
  await row.getByRole('link', { name: 'Xem & duyệt' }).click();
  await page.waitForURL(/\/admin\/surveys\/[0-9a-f-]+$/);
  await expect(page.locator('#survey-title')).toHaveValue(title);
}

async function pickSingleMapPoint(
  page: Page,
  fieldKey: string,
  fallbackLat: string,
  fallbackLng: string,
): Promise<{ lat: string; lng: string }> {
  const field = page.locator(`[data-field-key="${fieldKey}"]`);
  const mapEl = field.locator('.survey-geo__map');
  await expect(mapEl).toBeVisible();
  const box = await mapEl.boundingBox();
  if (box) {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
  const latInput = page.locator(`#survey-field-${fieldKey}`);
  const lngInput = page.locator(`#survey-field-${fieldKey}-lng`);
  await page.waitForTimeout(350);
  const latVal = (await latInput.inputValue()).trim();
  const lngVal = (await lngInput.inputValue()).trim();
  if (!latVal || !lngVal) {
    await latInput.fill(fallbackLat);
    await lngInput.fill(fallbackLng);
  }
  const finalLat = Number((await latInput.inputValue()).trim());
  const finalLng = Number((await lngInput.inputValue()).trim());
  expect(Number.isFinite(finalLat)).toBe(true);
  expect(Number.isFinite(finalLng)).toBe(true);
  return { lat: String(finalLat), lng: String(finalLng) };
}

async function pickFirstMultiMapPoint(
  page: Page,
  fieldKey: string,
  fallbackLat: string,
  fallbackLng: string,
  label: string,
): Promise<{ lat: string; lng: string }> {
  const field = page.locator(`[data-field-key="${fieldKey}"]`);
  const mapEl = field.locator('.survey-geo__map');
  await expect(mapEl).toBeVisible();
  const box = await mapEl.boundingBox();
  if (box) {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
  await page.waitForTimeout(350);
  const lat0 = page.locator(`#survey-field-${fieldKey}-lat-0`);
  if ((await lat0.count()) === 0) {
    await field.getByRole('button', { name: '+ Thêm điểm thủ công' }).click();
    await lat0.fill(fallbackLat);
    await page.locator(`#survey-field-${fieldKey}-lng-0`).fill(fallbackLng);
  }
  await page.locator(`#survey-field-${fieldKey}-label-0`).fill(label);
  const finalLat = Number((await lat0.inputValue()).trim());
  const finalLng = Number((await page.locator(`#survey-field-${fieldKey}-lng-0`).inputValue()).trim());
  expect(Number.isFinite(finalLat)).toBe(true);
  expect(Number.isFinite(finalLng)).toBe(true);
  return { lat: String(finalLat), lng: String(finalLng) };
}

const DEFAULT_CATEGORY_BY_FORM: Record<SurveyFormKey, string> = {
  kien_truc: '1.1.1.1',
  my_thuat: '1.1.2.6',
  phi_vat_the: '1.2.1.1',
  canh_quan: '1.1.1.5',
  san_pham: '1.2.3.2',
};

async function approveAndVerifyReadOnly(
  page: Page,
  formKey: SurveyFormKey,
  title: string,
): Promise<void> {
  const evidenceDir = ensureAcceptanceEvidenceDir();

  // CR-02: choose a primary resource category through the UI before approving
  await chooseCategoriesInUi(page, DEFAULT_CATEGORY_BY_FORM[formKey]);

  await page.locator('.survey-review-panel').getByRole('button', { name: 'Duyệt', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Duyệt không tự công bố lên trang công khai');
  await dialog.getByRole('button', { name: 'Xác nhận duyệt' }).click();

  // Read-only approved view assertions
  await expect(page.locator('.survey-banner--status-approved')).toContainText('Hồ sơ đã được duyệt');
  await expect(page.locator('.survey-banner--status-approved')).toContainText('chỉ xem');
  await expect(page.locator('.survey-header-meta .survey-status-badge--approved')).toHaveText('Đã duyệt');
  await expect(page.locator('input, select, textarea')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Gỡ', exact: true })).toHaveCount(0);

  await page.screenshot({ path: path.join(evidenceDir, `${formKey}-submitted.png`) });

  // Verify list shows "Đã duyệt" badge under Đã duyệt tab
  await page.getByRole('link', { name: '← Quay lại danh sách hồ sơ người dân gửi' }).click();
  await page.waitForURL(/\/admin\/surveys$/);
  await page.getByRole('tab', { name: /Đã duyệt/ }).click();
  const row = page.locator('.survey-table tbody tr', { hasText: title });
  await expect(row).toBeVisible();
  await expect(row.locator('.survey-status-badge--approved')).toHaveText('Đã duyệt');
  await expect(row.getByRole('link', { name: 'Xem' })).toBeVisible();
}

async function verifyApprovedApiLock(
  request: APIRequestContext,
  recordId: string,
  mediaUploadField: string,
  isDocField = false,
): Promise<void> {
  const adminKey = readAdminKey();
  const getRes = await request.get(`${API_BASE}/admin/surveys/${recordId}`, {
    headers: { 'x-admin-key': adminKey },
  });
  expect(getRes.status()).toBe(200);
  const rec = (await getRes.json()) as {
    status: string;
    revision: number;
    villageId: string;
    title: string;
    media: Array<{ id: string }>;
  };
  expect(rec.status).toBe('approved');
  expect(rec.media.length).toBeGreaterThan(0);

  // PUT on approved record -> 409
  const putRes = await request.put(`${API_BASE}/admin/surveys/${recordId}`, {
    headers: { 'x-admin-key': adminKey },
    data: {
      revision: rec.revision,
      title: `${rec.title} (sửa trái phép)`,
      villageId: rec.villageId,
      links: {
        heritageBuildingId: null,
        siteId: null,
        intangibleHeritageItemId: null,
        craftProductId: null,
      },
      answers: {},
      restrictedAnswers: {},
    },
  });
  expect(putRes.status()).toBe(409);

  // POST media on approved record -> 409
  const postMediaRes = await request.post(
    `${API_BASE}/admin/surveys/${recordId}/media?field=${encodeURIComponent(mediaUploadField)}`,
    {
      headers: { 'x-admin-key': adminKey },
      multipart: {
        file: isDocField
          ? {
              name: 'locked.pdf',
              mimeType: 'application/pdf',
              buffer: createValidPdfBuffer('Locked upload attempt'),
            }
          : {
              name: 'locked.png',
              mimeType: 'image/png',
              buffer: createValidPngBuffer(),
            },
      },
    },
  );
  expect(postMediaRes.status()).toBe(409);

  // DELETE media on approved record -> 409
  const delMediaRes = await request.delete(
    `${API_BASE}/admin/surveys/${recordId}/media/${rec.media[0].id}`,
    {
      headers: { 'x-admin-key': adminKey },
    },
  );
  expect(delMediaRes.status()).toBe(409);
}

async function openSection(page: Page, pattern: RegExp): Promise<void> {
  const btn: Locator = page.locator('.survey-sections-nav').getByRole('button', { name: pattern });
  await btn.click();
}

test.describe('AT-41-12 — Nghiệm thu nghiệp vụ toàn bộ 5 nhóm 4.1.1–4.1.5 & kiểm tra trái phép', () => {
  test('4.1.1 (kien_truc): vòng đời đầy đủ từ gửi công khai đến duyệt khóa', async ({ page, request }) => {
    const evidenceDir = ensureAcceptanceEvidenceDir();
    await authenticatePage(page);

    const title = 'Nghiệm thu 4.1.1 — Đình Trung cổ mẫu kiến trúc';
    const recordId = await seedAndOpenSubmittedInAdmin(request, page, 'kien_truc', title);

    // Step 2: Fill informant numeric (unit tuổi), required fields, map, numeric (unit m²), dependent fields, multi + PNG
    await page.locator('#survey-field-do_tuoi_nguoi_cap_thong_tin').fill('55');

    await openSection(page, /2\. Thông tin cơ bản/);
    await page.locator('#survey-field-ten_cong_trinh').fill('Đình Trung cổ');
    await page.locator('#survey-field-the_loai_cong_trinh').check(); // Công cộng
    const geo = await pickSingleMapPoint(page, 'vi_tri_dia_li', '20.825500', '105.810500');
    await page.locator('#survey-field-dien_tich_dat').fill('920.5');
    await page.locator('#survey-field-co_xep_hang_di_tich').check(); // Có -> shows nam_xep_hang & cap_do_xep_hang
    await expect(page.locator('#survey-field-nam_xep_hang')).toBeVisible();
    await page.locator('#survey-field-nam_xep_hang').fill('1992');
    await page.locator('#survey-field-cap_do_xep_hang-quoc_gia').check();

    await openSection(page, /3\. Nguồn gốc/);
    await page.locator('#survey-field-giay_to_chung_minh_nguon_goc-bia').check();
    await page.locator('#survey-field-giay_to_chung_minh_nguon_goc-sac_phong').check();
    await expect(page.locator('#survey-field-anh_chup_sac_phong')).toBeVisible();
    await page.locator('#survey-field-anh_chup_sac_phong').setInputFiles({
      name: 'sac-phong-dinh-trung.png',
      mimeType: 'image/png',
      buffer: createValidPngBuffer(),
    });
    await expect(page.locator('[data-field-key="anh_chup_sac_phong"] img.survey-media__thumb')).toBeVisible();

    // Step 3: Save -> close to list -> reopen -> assert every entered value & capture screenshot
    await saveEditsAndWait(page);
    await closeToListAndReopen(page, title);

    await expect(page.locator('#survey-field-do_tuoi_nguoi_cap_thong_tin')).toHaveValue('55');
    await openSection(page, /2\. Thông tin cơ bản/);
    await expect(page.locator('#survey-field-ten_cong_trinh')).toHaveValue('Đình Trung cổ');
    await expect(page.locator('#survey-field-the_loai_cong_trinh')).toBeChecked();
    await expect(page.locator('#survey-field-vi_tri_dia_li')).toHaveValue(geo.lat);
    await expect(page.locator('#survey-field-vi_tri_dia_li-lng')).toHaveValue(geo.lng);
    await expect(page.locator('#survey-field-dien_tich_dat')).toHaveValue('920.5');
    await expect(page.locator('#survey-field-co_xep_hang_di_tich')).toBeChecked();
    await expect(page.locator('#survey-field-nam_xep_hang')).toHaveValue('1992');
    await expect(page.locator('#survey-field-cap_do_xep_hang-quoc_gia')).toBeChecked();
    await page.screenshot({ path: path.join(evidenceDir, 'kien_truc-reopened.png') });

    await openSection(page, /3\. Nguồn gốc/);
    await expect(page.locator('#survey-field-giay_to_chung_minh_nguon_goc-bia')).toBeChecked();
    await expect(page.locator('#survey-field-giay_to_chung_minh_nguon_goc-sac_phong')).toBeChecked();
    await expect(page.locator('[data-field-key="anh_chup_sac_phong"] img.survey-media__thumb')).toBeVisible();

    // Step 4: Edit one value -> save -> reload -> assert persisted & revision increased
    await openSection(page, /2\. Thông tin cơ bản/);
    const revBeforeEdit = await readDisplayedRevision(page);
    await page.locator('#survey-field-dien_tich_dat').fill('950.25');
    await saveEditsAndWait(page);
    await page.reload();
    await openSection(page, /2\. Thông tin cơ bản/);
    await expect(page.locator('#survey-field-dien_tich_dat')).toHaveValue('950.25');
    expect(await readDisplayedRevision(page)).toBeGreaterThan(revBeforeEdit);

    // Step 5: Trigger out-of-range validation error (year 3000) -> error shown on field -> fix -> save OK
    await page.locator('#survey-field-nam_xep_hang').fill('3000');
    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('#survey-field-nam_xep_hang-error')).toBeVisible();
    await page.locator('#survey-field-nam_xep_hang').fill('1994');
    await saveEditsAndWait(page);

    // Step 6: Toggle dependency trigger off -> save -> reload -> dependent value stripped
    await page.locator('#survey-field-co_xep_hang_di_tich-false').check();
    await expect(page.locator('#survey-field-nam_xep_hang')).toHaveCount(0);
    await saveEditsAndWait(page);
    await page.reload();
    await openSection(page, /2\. Thông tin cơ bản/);
    await expect(page.locator('#survey-field-co_xep_hang_di_tich-false')).toBeChecked();
    await page.locator('#survey-field-co_xep_hang_di_tich').check();
    await expect(page.locator('#survey-field-nam_xep_hang')).toHaveValue('');
    await page.locator('#survey-field-co_xep_hang_di_tich-false').check();
    await saveEditsAndWait(page);

    // Step 7 & 8: Approve -> read-only view + screenshot -> list badge -> API lock 409
    await approveAndVerifyReadOnly(page, 'kien_truc', title);
    await verifyApprovedApiLock(request, recordId, 'anh_tong_the_tu_cong_chinh', false);
  });

  test('4.1.2 (my_thuat): vòng đời đầy đủ từ gửi công khai đến duyệt khóa', async ({ page, request }) => {
    const evidenceDir = ensureAcceptanceEvidenceDir();
    await authenticatePage(page);

    const title = 'Nghiệm thu 4.1.2 — Tượng thờ cổ gỗ mít';
    const recordId = await seedAndOpenSubmittedInAdmin(request, page, 'my_thuat', title);

    // Step 2: Upload PNG, required location type + map point, parent->child dependent type, numeric with unit
    await page.locator('#survey-field-anh_my_thuat').setInputFiles({
      name: 'tuong-tho-co.png',
      mimeType: 'image/png',
      buffer: createValidPngBuffer(),
    });
    await expect(page.locator('[data-field-key="anh_my_thuat"] img.survey-media__thumb')).toBeVisible();
    await page.locator('#survey-field-loai_dia_diem').check();
    const geo = await pickSingleMapPoint(page, 'vi_tri_ban_do', '20.825909', '105.810058');

    await openSection(page, /2\. Phân loại/);
    await page.locator('#survey-field-loai_hinh-dieu_khac').check();
    await expect(page.locator('#survey-field-loai_hinh_chi_tiet')).toBeVisible();
    await page.locator('#survey-field-loai_hinh_chi_tiet').check(); // Tượng thờ

    await openSection(page, /3\. Đặc điểm/);
    await page.locator('#survey-field-nien_dai_the_ky').fill('17');
    await page.locator('#survey-field-ty_le_bien_doi').fill('15');

    // Step 3: Save -> close to list -> reopen -> assert values & capture screenshot
    await saveEditsAndWait(page);
    await closeToListAndReopen(page, title);

    await expect(page.locator('[data-field-key="anh_my_thuat"] img.survey-media__thumb')).toBeVisible();
    await expect(page.locator('#survey-field-loai_dia_diem')).toBeChecked();
    await expect(page.locator('#survey-field-vi_tri_ban_do')).toHaveValue(geo.lat);
    await expect(page.locator('#survey-field-vi_tri_ban_do-lng')).toHaveValue(geo.lng);
    await page.screenshot({ path: path.join(evidenceDir, 'my_thuat-reopened.png') });

    await openSection(page, /2\. Phân loại/);
    await expect(page.locator('#survey-field-loai_hinh-dieu_khac')).toBeChecked();
    await expect(page.locator('#survey-field-loai_hinh_chi_tiet')).toBeChecked();

    await openSection(page, /3\. Đặc điểm/);
    await expect(page.locator('#survey-field-nien_dai_the_ky')).toHaveValue('17');
    await expect(page.locator('#survey-field-ty_le_bien_doi')).toHaveValue('15');

    // Step 4: Edit -> save -> reload -> assert persisted & revision increased
    const revBeforeEdit = await readDisplayedRevision(page);
    await page.locator('#survey-field-ty_le_bien_doi').fill('18.5');
    await saveEditsAndWait(page);
    await page.reload();
    await openSection(page, /3\. Đặc điểm/);
    await expect(page.locator('#survey-field-ty_le_bien_doi')).toHaveValue('18.5');
    expect(await readDisplayedRevision(page)).toBeGreaterThan(revBeforeEdit);

    // Step 5: Out-of-range century 30 (> 21) -> error shown -> fix -> save OK
    await page.locator('#survey-field-nien_dai_the_ky').fill('30');
    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('#survey-field-nien_dai_the_ky-error')).toBeVisible();
    await page.locator('#survey-field-nien_dai_the_ky').fill('18');
    await saveEditsAndWait(page);

    // Step 6: Switch parent loại hình -> incompatible child cleared & stripped after save/reload -> re-select valid child for approve
    await openSection(page, /2\. Phân loại/);
    await page.locator('#survey-field-loai_hinh-bia').check();
    await expect(page.locator('#survey-field-loai_hinh_chi_tiet')).not.toBeChecked();
    await saveEditsAndWait(page);
    await page.reload();
    await openSection(page, /2\. Phân loại/);
    await expect(page.locator('#survey-field-loai_hinh-bia')).toBeChecked();
    await expect(page.locator('[data-field-key="loai_hinh_chi_tiet"] input:checked')).toHaveCount(0);
    await page.locator('#survey-field-loai_hinh_chi_tiet').check(); // Bia chữ
    await saveEditsAndWait(page);

    // Step 7 & 8
    await approveAndVerifyReadOnly(page, 'my_thuat', title);
    await verifyApprovedApiLock(request, recordId, 'anh_my_thuat', false);
  });

  test('4.1.3 (phi_vat_the): vòng đời đầy đủ từ gửi công khai đến duyệt khóa', async ({ page, request }) => {
    const evidenceDir = ensureAcceptanceEvidenceDir();
    await authenticatePage(page);

    const title = 'Nghiệm thu 4.1.3 — Hát Chèo làng truyền thống';
    const recordId = await seedAndOpenSubmittedInAdmin(request, page, 'phi_vat_the', title);

    // Step 2: Required level 1 + dependent level 2, multi, numeric, PNG + PDF upload
    await page.locator('#survey-field-loai_hinh_di_san_cap_1').selectOption('nghe_thuat_trinh_dien_dan_gian');
    await expect(page.locator('[data-field-key="loai_hinh_di_san_cap_2"]')).toBeVisible();
    await page.locator('#survey-field-loai_hinh_di_san_cap_2').check(); // Chèo

    await openSection(page, /2\. Tính độc đáo/);
    await page.locator('#survey-field-cap_ghi_nhan_danh_muc-quoc_gia').check();
    await page.locator('#survey-field-cap_ghi_nhan_danh_muc-dia_phuong_tinh_thanh').check();
    await page.locator('#survey-field-so_chi_tiet_dac_trung').fill('4');
    await page.locator('#survey-field-anh_nen_tang_lan_toa').setInputFiles({
      name: 'dien-xuong-cheo.png',
      mimeType: 'image/png',
      buffer: createValidPngBuffer(),
    });
    await expect(page.locator('[data-field-key="anh_nen_tang_lan_toa"] img.survey-media__thumb')).toBeVisible();

    await openSection(page, /4\. Tính bền vững/);
    await page.locator('#survey-field-tai_lieu_chinh_sach_bao_ton').setInputFiles({
      name: 'chinh-sach-bao-ton.pdf',
      mimeType: 'application/pdf',
      buffer: createValidPdfBuffer('Chinh sach bao ton 4.1.3'),
    });
    await expect(page.locator('[data-field-key="tai_lieu_chinh_sach_bao_ton"]')).toContainText(
      'chinh-sach-bao-ton.pdf',
    );

    // Step 3: Save -> close to list -> reopen -> assert values & capture screenshot
    await saveEditsAndWait(page);
    await closeToListAndReopen(page, title);

    await expect(page.locator('#survey-field-loai_hinh_di_san_cap_1')).toHaveValue('nghe_thuat_trinh_dien_dan_gian');
    await expect(page.locator('#survey-field-loai_hinh_di_san_cap_2')).toBeChecked();
    await page.screenshot({ path: path.join(evidenceDir, 'phi_vat_the-reopened.png') });

    await openSection(page, /2\. Tính độc đáo/);
    await expect(page.locator('#survey-field-cap_ghi_nhan_danh_muc-quoc_gia')).toBeChecked();
    await expect(page.locator('#survey-field-cap_ghi_nhan_danh_muc-dia_phuong_tinh_thanh')).toBeChecked();
    await expect(page.locator('#survey-field-so_chi_tiet_dac_trung')).toHaveValue('4');
    await expect(page.locator('[data-field-key="anh_nen_tang_lan_toa"] img.survey-media__thumb')).toBeVisible();

    await openSection(page, /4\. Tính bền vững/);
    await expect(page.locator('[data-field-key="tai_lieu_chinh_sach_bao_ton"]')).toContainText(
      'chinh-sach-bao-ton.pdf',
    );

    // Step 4: Edit -> save -> reload -> assert persisted & revision increased
    await openSection(page, /2\. Tính độc đáo/);
    const revBeforeEdit = await readDisplayedRevision(page);
    await page.locator('#survey-field-so_chi_tiet_dac_trung').fill('6');
    await saveEditsAndWait(page);
    await page.reload();
    await openSection(page, /2\. Tính độc đáo/);
    await expect(page.locator('#survey-field-so_chi_tiet_dac_trung')).toHaveValue('6');
    expect(await readDisplayedRevision(page)).toBeGreaterThan(revBeforeEdit);

    // Step 5: Validation error (>100 words on mo_ta_chi_tiet_dac_trung) -> error shown -> fix -> save OK
    const over100 = Array.from({ length: 105 }, (_, i) => `dacdiem${i + 1}`).join(' ');
    await page.locator('#survey-field-mo_ta_chi_tiet_dac_trung').fill(over100);
    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('#survey-field-mo_ta_chi_tiet_dac_trung-error')).toBeVisible();
    await page
      .locator('#survey-field-mo_ta_chi_tiet_dac_trung')
      .fill('Nghệ thuật trình diễn dân gian đặc trưng của cộng đồng làng.');
    await saveEditsAndWait(page);

    // Step 6: Switch level 1 to a category without level 2 -> save -> reload -> switch back -> level 2 stripped
    await openSection(page, /1\. Loại hình/);
    await page.locator('#survey-field-loai_hinh_di_san_cap_1').selectOption('le_hoi_truyen_thong');
    await expect(page.locator('[data-field-key="loai_hinh_di_san_cap_2"]')).toHaveCount(0);
    await saveEditsAndWait(page);
    await page.reload();
    await expect(page.locator('#survey-field-loai_hinh_di_san_cap_1')).toHaveValue('le_hoi_truyen_thong');
    await page.locator('#survey-field-loai_hinh_di_san_cap_1').selectOption('nghe_thuat_trinh_dien_dan_gian');
    await expect(page.locator('[data-field-key="loai_hinh_di_san_cap_2"] input:checked')).toHaveCount(0);
    await page.locator('#survey-field-loai_hinh_di_san_cap_1').selectOption('le_hoi_truyen_thong');
    await saveEditsAndWait(page);

    // Step 7 & 8
    await approveAndVerifyReadOnly(page, 'phi_vat_the', title);
    await verifyApprovedApiLock(request, recordId, 'tai_lieu_chinh_sach_bao_ton', true);
  });

  test('4.1.4 (canh_quan): vòng đời đầy đủ từ gửi công khai đến duyệt khóa', async ({ page, request }) => {
    const evidenceDir = ensureAcceptanceEvidenceDir();
    await authenticatePage(page);

    const title = 'Nghiệm thu 4.1.4 — Tổ hợp cảnh quan đình giếng cổ';
    const recordId = await seedAndOpenSubmittedInAdmin(request, page, 'canh_quan', title);

    // Step 2: Fill space info + detail, dependent Đình fields (map geo_points + rank + PNG), plus non-dependent PNG
    await page.locator('#survey-field-thoi_diem_hinh_thanh_lang-thoi_phong_kien_938_1884').check();
    await page.locator('#survey-field-co_nui').check();
    await page.locator('#survey-field-quan_niem_dan_gian_mat_bang_lang').check();
    await page.locator('#survey-field-quan_niem_dan_gian_mat_bang_lang-detail').fill('Thế đất hình rồng');

    await openSection(page, /2\. Công trình tín ngưỡng/);
    await page.locator('#survey-field-co_dinh').check();
    const pt = await pickFirstMultiMapPoint(
      page,
      'dia_diem_dinh',
      '20.825111',
      '105.810111',
      'Đình cổ trung tâm',
    );
    await page.locator('#survey-field-xep_hang_dinh-quoc_gia').check();
    await page.locator('#survey-field-anh_dinh').setInputFiles({
      name: 'dinh-canh-quan.png',
      mimeType: 'image/png',
      buffer: createValidPngBuffer(),
    });
    await expect(page.locator('[data-field-key="anh_dinh"] img.survey-media__thumb')).toBeVisible();

    await openSection(page, /4\. Nhà cổ/);
    await page.locator('#survey-field-anh_nha_co').setInputFiles({
      name: 'nha-co-lang.png',
      mimeType: 'image/png',
      buffer: createValidPngBuffer(),
    });
    await expect(page.locator('[data-field-key="anh_nha_co"] img.survey-media__thumb')).toBeVisible();

    // Step 3: Save -> close to list -> reopen -> assert values & capture screenshot
    await saveEditsAndWait(page);
    await closeToListAndReopen(page, title);

    await expect(page.locator('#survey-field-thoi_diem_hinh_thanh_lang-thoi_phong_kien_938_1884')).toBeChecked();
    await expect(page.locator('#survey-field-co_nui')).toBeChecked();
    await expect(page.locator('#survey-field-quan_niem_dan_gian_mat_bang_lang-detail')).toHaveValue('Thế đất hình rồng');

    await openSection(page, /2\. Công trình tín ngưỡng/);
    await expect(page.locator('#survey-field-co_dinh')).toBeChecked();
    await expect(page.locator('#survey-field-dia_diem_dinh-lat-0')).toHaveValue(pt.lat);
    await expect(page.locator('#survey-field-dia_diem_dinh-lng-0')).toHaveValue(pt.lng);
    await expect(page.locator('#survey-field-dia_diem_dinh-label-0')).toHaveValue('Đình cổ trung tâm');
    await expect(page.locator('#survey-field-xep_hang_dinh-quoc_gia')).toBeChecked();
    await expect(page.locator('[data-field-key="anh_dinh"] img.survey-media__thumb')).toBeVisible();
    await page.screenshot({ path: path.join(evidenceDir, 'canh_quan-reopened.png') });

    // Step 4: Edit detail -> save -> reload -> assert persisted & revision increased
    await openSection(page, /1\. Không gian làng/);
    const revBeforeEdit = await readDisplayedRevision(page);
    await page.locator('#survey-field-quan_niem_dan_gian_mat_bang_lang-detail').fill('Thế đất hình rồng chầu');
    await saveEditsAndWait(page);
    await page.reload();
    await expect(page.locator('#survey-field-quan_niem_dan_gian_mat_bang_lang-detail')).toHaveValue(
      'Thế đất hình rồng chầu',
    );
    expect(await readDisplayedRevision(page)).toBeGreaterThan(revBeforeEdit);

    // Step 5: Validation error (empty title rejected by server) -> error shown -> fix -> save OK
    await page.locator('#survey-title').fill('   ');
    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('#survey-title-error')).toBeVisible();
    await page.locator('#survey-title').fill(title);
    await saveEditsAndWait(page);

    // Step 6: Toggle co_dinh off -> save -> reload -> toggle back on -> dependent rank & geo points stripped
    await openSection(page, /2\. Công trình tín ngưỡng/);
    await page.locator('#survey-field-co_dinh-false').check();
    await expect(page.locator('[data-field-key="dia_diem_dinh"]')).toHaveCount(0);
    await saveEditsAndWait(page);
    await page.reload();
    await openSection(page, /2\. Công trình tín ngưỡng/);
    await expect(page.locator('#survey-field-co_dinh-false')).toBeChecked();
    await page.locator('#survey-field-co_dinh').check();
    await expect(page.locator('[data-field-key="dia_diem_dinh"]')).toContainText('Đã chọn 0/50 điểm');
    await expect(page.locator('[data-field-key="xep_hang_dinh"] input:checked')).toHaveCount(0);
    await page.locator('#survey-field-co_dinh-false').check();
    await saveEditsAndWait(page);

    // Step 7 & 8
    await approveAndVerifyReadOnly(page, 'canh_quan', title);
    await verifyApprovedApiLock(request, recordId, 'anh_nha_co', false);
  });

  test('4.1.5 (san_pham): vòng đời đầy đủ từ gửi công khai đến duyệt khóa', async ({ page, request }) => {
    const evidenceDir = ensureAcceptanceEvidenceDir();
    await authenticatePage(page);

    const title = 'Nghiệm thu 4.1.5 — Nón lá truyền thống';
    const recordId = await seedAndOpenSubmittedInAdmin(request, page, 'san_pham', title);

    // Step 2: Numeric with units (VNĐ, %, năm), restricted fields + PDF upload, multi, conditional detail
    await page.locator('#survey-field-doanh_thu_nam_goc').fill('2400000000');
    await page.locator('#survey-field-muc_doanh_thu_nam-tu_2_den_5_ty').check();
    await page.locator('#survey-field-minh_chung_doanh_thu').setInputFiles({
      name: 'bao-cao-doanh-thu-non-la.pdf',
      mimeType: 'application/pdf',
      buffer: createValidPdfBuffer('Bao cao doanh thu non la'),
    });
    await expect(page.locator('[data-field-key="minh_chung_doanh_thu"]')).toContainText(
      'bao-cao-doanh-thu-non-la.pdf',
    );
    await page.locator('#survey-field-ty_le_tieu_thu_ngoai_dia_phuong_goc').fill('65');

    await openSection(page, /2\. Truyền thống/);
    await page.locator('#survey-field-tuoi_nghe_goc').fill('120');
    await page.locator('#survey-field-loai_minh_chung_tuoi_nghe').check();
    await page.locator('#survey-field-loai_minh_chung_tuoi_nghe-tai_lieu').check();

    await openSection(page, /3\. Trải nghiệm/);
    await page.locator('#survey-field-kha_nang_to_chuc_trai_nghiem-chua_to_chuc_duoc').check();
    await expect(page.locator('#survey-field-kha_nang_to_chuc_trai_nghiem-detail')).toBeVisible();
    await page.locator('#survey-field-kha_nang_to_chuc_trai_nghiem-detail').fill('Cần bổ sung khu đón khách');

    // Step 3: Save -> close to list -> reopen -> assert values & capture screenshot
    await saveEditsAndWait(page);
    await closeToListAndReopen(page, title);

    await expect(page.locator('#survey-field-doanh_thu_nam_goc')).toHaveValue('2400000000');
    await expect(page.locator('#survey-field-muc_doanh_thu_nam-tu_2_den_5_ty')).toBeChecked();
    await expect(page.locator('[data-field-key="minh_chung_doanh_thu"]')).toContainText(
      'bao-cao-doanh-thu-non-la.pdf',
    );
    await expect(page.locator('#survey-field-ty_le_tieu_thu_ngoai_dia_phuong_goc')).toHaveValue('65');
    await page.screenshot({ path: path.join(evidenceDir, 'san_pham-reopened.png') });

    await openSection(page, /2\. Truyền thống/);
    await expect(page.locator('#survey-field-tuoi_nghe_goc')).toHaveValue('120');
    await expect(page.locator('#survey-field-loai_minh_chung_tuoi_nghe')).toBeChecked();
    await expect(page.locator('#survey-field-loai_minh_chung_tuoi_nghe-tai_lieu')).toBeChecked();

    await openSection(page, /3\. Trải nghiệm/);
    await expect(page.locator('#survey-field-kha_nang_to_chuc_trai_nghiem-chua_to_chuc_duoc')).toBeChecked();
    await expect(page.locator('#survey-field-kha_nang_to_chuc_trai_nghiem-detail')).toHaveValue(
      'Cần bổ sung khu đón khách',
    );

    // Step 4: Edit -> save -> reload -> assert persisted & revision increased
    await openSection(page, /2\. Truyền thống/);
    const revBeforeEdit = await readDisplayedRevision(page);
    await page.locator('#survey-field-tuoi_nghe_goc').fill('135');
    await saveEditsAndWait(page);
    await page.reload();
    await openSection(page, /2\. Truyền thống/);
    await expect(page.locator('#survey-field-tuoi_nghe_goc')).toHaveValue('135');
    expect(await readDisplayedRevision(page)).toBeGreaterThan(revBeforeEdit);

    // Step 5: Out-of-range percentage 150 (> 100) -> error shown -> fix -> save OK
    await openSection(page, /1\. Hiệu quả kinh tế/);
    await page.locator('#survey-field-ty_le_tieu_thu_ngoai_dia_phuong_goc').fill('150');
    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('#survey-field-ty_le_tieu_thu_ngoai_dia_phuong_goc-error')).toBeVisible();
    await page.locator('#survey-field-ty_le_tieu_thu_ngoai_dia_phuong_goc').fill('75');
    await saveEditsAndWait(page);

    // Step 6: Switch conditional detail option off -> save -> reload -> switch back -> detail text stripped
    await openSection(page, /3\. Trải nghiệm/);
    await page.locator('#survey-field-kha_nang_to_chuc_trai_nghiem').check(); // tuong_doi_hoan_chinh (no detail)
    await expect(page.locator('#survey-field-kha_nang_to_chuc_trai_nghiem-detail')).toHaveCount(0);
    await saveEditsAndWait(page);
    await page.reload();
    await openSection(page, /3\. Trải nghiệm/);
    await expect(page.locator('#survey-field-kha_nang_to_chuc_trai_nghiem')).toBeChecked();
    await page.locator('#survey-field-kha_nang_to_chuc_trai_nghiem-chua_to_chuc_duoc').check();
    await expect(page.locator('#survey-field-kha_nang_to_chuc_trai_nghiem-detail')).toHaveValue('');
    await page.locator('#survey-field-kha_nang_to_chuc_trai_nghiem').check();
    await saveEditsAndWait(page);

    // Step 7 & 8
    await approveAndVerifyReadOnly(page, 'san_pham', title);
    await verifyApprovedApiLock(request, recordId, 'minh_chung_doanh_thu', true);
  });

  test('truy cập trái phép: không có khóa và sai khóa đều trả 401 ở mọi API và file minh chứng không public', async ({
    request,
  }) => {
    const adminKey = readAdminKey();

    // Seed one real submitted record with an uploaded image so we test real existing IDs + real media URL
    const created = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      title: 'Hồ sơ kiểm tra bảo mật trái phép',
      mediaUploads: [
        {
          field: 'anh_tong_the_tu_cong_chinh',
          name: 'private-evidence.png',
          mimeType: 'image/png',
          buffer: createValidPngBuffer(),
        },
      ],
    });
    const mediaItem = created.media[0];
    expect(mediaItem).toBeDefined();

    const headerVariants: Array<{ label: string; headers: Record<string, string> }> = [
      { label: 'no key', headers: {} },
      { label: 'wrong key', headers: { 'x-admin-key': 'wrong-acceptance-key-401' } },
    ];

    for (const variant of headerVariants) {
      // 1. forms
      const formsRes = await request.get(`${API_BASE}/admin/surveys/forms`, { headers: variant.headers });
      expect(formsRes.status(), `forms (${variant.label})`).toBe(401);

      // 2. list
      const listRes = await request.get(`${API_BASE}/admin/surveys`, { headers: variant.headers });
      expect(listRes.status(), `list (${variant.label})`).toBe(401);

      // 3. get
      const getRes = await request.get(`${API_BASE}/admin/surveys/${created.id}`, { headers: variant.headers });
      expect(getRes.status(), `get (${variant.label})`).toBe(401);

      // 4. put
      const putRes = await request.put(`${API_BASE}/admin/surveys/${created.id}`, {
        headers: variant.headers,
        data: {
          revision: created.revision,
          title: 'Unauthorized edit',
          villageId: created.villageId,
          links: {
            heritageBuildingId: null,
            siteId: null,
            intangibleHeritageItemId: null,
            craftProductId: null,
          },
          answers: {},
          restrictedAnswers: {},
        },
      });
      expect(putRes.status(), `put (${variant.label})`).toBe(401);

      // 5. review
      const reviewRes = await request.post(`${API_BASE}/admin/surveys/${created.id}/review`, {
        headers: variant.headers,
        data: { revision: created.revision, decision: 'approve' },
      });
      expect(reviewRes.status(), `review (${variant.label})`).toBe(401);

      // 6. link-options
      const linkOptsRes = await request.get(`${API_BASE}/admin/surveys/${created.id}/link-options`, {
        headers: variant.headers,
      });
      expect(linkOptsRes.status(), `link-options (${variant.label})`).toBe(401);

      // 7. media upload
      const mediaUpRes = await request.post(
        `${API_BASE}/admin/surveys/${created.id}/media?field=anh_tong_the_tu_cong_chinh`,
        {
          headers: variant.headers,
          multipart: {
            file: {
              name: 'unauth.png',
              mimeType: 'image/png',
              buffer: createValidPngBuffer(),
            },
          },
        },
      );
      expect(mediaUpRes.status(), `media upload (${variant.label})`).toBe(401);

      // 8. media file
      const mediaFileRes = await request.get(
        `${API_BASE}/admin/surveys/${created.id}/media/${mediaItem.id}/file`,
        { headers: variant.headers },
      );
      expect(mediaFileRes.status(), `media file (${variant.label})`).toBe(401);

      // 9. media delete
      const mediaDelRes = await request.delete(
        `${API_BASE}/admin/surveys/${created.id}/media/${mediaItem.id}`,
        { headers: variant.headers },
      );
      expect(mediaDelRes.status(), `media delete (${variant.label})`).toBe(401);
    }

    // Existing admin media URL without key -> 401
    const adminMediaUrlRes = await request.get(
      `${API_BASE}/admin/surveys/${created.id}/media/${mediaItem.id}/file`,
    );
    expect(adminMediaUrlRes.status()).toBe(401);

    // Same file is NOT reachable under public /api/uploads/...
    const publicProbePaths = [
      `/api/uploads/${mediaItem.id}.png`,
      `/api/uploads/${created.id}/${mediaItem.id}.png`,
      `/api/uploads/surveys/${created.id}/${mediaItem.id}.png`,
    ];
    for (const probePath of publicProbePaths) {
      const noKeyProbe = await request.get(`http://127.0.0.1:8787${probePath}`);
      expect(noKeyProbe.status(), `public probe no-key ${probePath}`).not.toBe(200);
      const withKeyProbe = await request.get(`http://127.0.0.1:8787${probePath}`, {
        headers: { 'x-admin-key': adminKey },
      });
      expect(withKeyProbe.status(), `public probe with-key ${probePath}`).toBe(404);
    }
  });
});
