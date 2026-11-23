import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  API_BASE,
  authenticatePage,
  createSubmittedSurveyViaApi,
  createValidPngBuffer,
  ensureEvidenceDir,
  expect,
  readAdminKey,
  setSurveyCategoriesViaApi,
  test,
} from './fixtures';

const VIEWPORTS = [
  { label: '1440x900', width: 1440, height: 900 },
  { label: '1280x800', width: 1280, height: 800 },
  { label: '390x844', width: 390, height: 844 },
] as const;

async function assertNoHorizontalOverflow(page: Page, contextLabel: string) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    scrollWidth,
    `Horizontal overflow detected on ${contextLabel}: scrollWidth=${scrollWidth} > innerWidth=${innerWidth}`,
  ).toBeLessThanOrEqual(innerWidth + 2);
}

test.describe('Bằng chứng giao diện §6A trên 3 viewport (1440x900, 1280x800, 390x844)', () => {
  test('chụp đầy đủ các màn hình thật từ ứng dụng đang chạy', async ({ browser, request }) => {
    const evidenceDir = ensureEvidenceDir();
    const adminKey = readAdminKey();

    // Seed a submitted 4.1.2 record with media, map coordinates, and answers for review/edit shots
    const editableRecord = await createSubmittedSurveyViaApi(request, {
      formKey: 'my_thuat',
      title: 'Hồ sơ minh hoạ 4.1.2 — Hoành phi sơn son thếp vàng',
      contributorName: 'Trần Minh Quang',
      contributorContact: '0911223344',
      mediaUploads: [
        {
          field: 'anh_my_thuat',
          name: 'hoanh-phi-son-son.png',
          mimeType: 'image/png',
          buffer: createValidPngBuffer(),
        },
      ],
      answers: {
        loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
        vi_tri_ban_do: { lat: 20.825909, lng: 105.810058 },
        loai_hinh: { value: 'cham_khac_va_trang_tri' },
        loai_hinh_chi_tiet: { value: 'trang_tri_roi_gan_cau_kien' },
        muc_do_noi_tieng: { value: 'cong_dong_lang' },
        tinh_xac_thuc: { value: 'co' },
        nien_dai_the_ky: 19,
        ty_le_bien_doi: 10,
      },
    });

    // Seed an approved 4.1.1 record (with restricted informant info) for the read-only shot
    const approvedRecord = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      title: 'Hồ sơ đã duyệt 4.1.1 — Đình làng mẫu kiểm thử',
      contributorName: 'Lê Thị Hoa',
      answers: {
        ten_cong_trinh: 'Đình làng mẫu kiểm thử',
        the_loai_cong_trinh: { value: 'cong_cong' },
        dia_chi: 'Thôn Trung, xã mẫu',
        vi_tri_dia_li: { lat: 20.826123, lng: 105.811456 },
        dien_tich_dat: 850.5,
        co_xep_hang_di_tich: true,
        nam_xep_hang: 1998,
        cap_do_xep_hang: { value: 'quoc_gia' },
      },
      restrictedAnswers: {
        do_tuoi_nguoi_cap_thong_tin: 64,
        gioi_tinh_nguoi_cap_thong_tin: 'Nam',
        doi_tuong_nguoi_cap_thong_tin: { value: 'nguoi_dan' },
      },
    });
    const catRes = await setSurveyCategoriesViaApi(
      request,
      { id: approvedRecord.id, revision: approvedRecord.revision, primary: '1.1.1.1', secondary: ['1.1.1.5'] },
      adminKey,
    );
    const approveRes = await request.post(`${API_BASE}/admin/surveys/${approvedRecord.id}/review`, {
      headers: { 'x-admin-key': adminKey },
      data: { revision: catRes.revision, decision: 'approve', note: 'Đã kiểm tra đầy đủ thông tin.' },
    });
    expect(approveRes.status()).toBe(200);

    // Seed a submitted 4.1.1 record for capturing server validation errors cleanly
    const errorRecord = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      title: 'Hồ sơ mẫu lỗi kiểm tra dữ liệu',
    });

    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        locale: 'vi-VN',
      });
      const page = await context.newPage();

      try {
        await authenticatePage(page, adminKey);

        // 1. List page with data (default Chờ duyệt tab)
        await page.goto('/admin/surveys');
        await expect(page.locator('.survey-table tbody tr').first()).toBeVisible();
        await assertNoHorizontalOverflow(page, `${vp.label}-list-data`);
        await page.screenshot({ path: path.join(evidenceDir, `${vp.label}-list-data.png`) });

        // 2. List empty state (filter by 4.1.3 + Rejected tab)
        await page.locator('#filter-form-key').selectOption('phi_vat_the');
        await page.getByRole('tab', { name: /Từ chối/ }).click();
        await expect(page.locator('.survey-empty-state')).toBeVisible();
        await assertNoHorizontalOverflow(page, `${vp.label}-list-empty`);
        await page.screenshot({ path: path.join(evidenceDir, `${vp.label}-list-empty.png`) });

        // 3. Edit page top (submitted 4.1.2 with media thumbnail + map + review panel)
        await page.goto(`/admin/surveys/${editableRecord.id}`);
        await expect(page.locator('[data-field-key="anh_my_thuat"] img.survey-media__thumb')).toBeVisible();
        await assertNoHorizontalOverflow(page, `${vp.label}-edit-top`);
        await page.screenshot({ path: path.join(evidenceDir, `${vp.label}-edit-top.png`) });

        // 4. Media field with thumbnail
        await page.locator('[data-field-key="anh_my_thuat"]').scrollIntoViewIfNeeded();
        await page.waitForTimeout(200);
        await page.screenshot({ path: path.join(evidenceDir, `${vp.label}-edit-media.png`) });

        // 5. Map field (GeoPointPicker)
        await page.locator('[data-field-key="vi_tri_ban_do"]').scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        await assertNoHorizontalOverflow(page, `${vp.label}-edit-map`);
        await page.screenshot({ path: path.join(evidenceDir, `${vp.label}-edit-map.png`) });

        // 6. Edit page after substantial scroll
        await page.evaluate(() => window.scrollTo(0, Math.min(document.body.scrollHeight, 850)));
        await page.waitForTimeout(200);
        await assertNoHorizontalOverflow(page, `${vp.label}-edit-scrolled`);
        await page.screenshot({ path: path.join(evidenceDir, `${vp.label}-edit-scrolled.png`) });

        // 7. Original snapshot comparison view
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.getByRole('button', { name: 'Xem bản gốc người gửi' }).click();
        await expect(page.locator('#survey-review-heading')).toHaveText('Bản gốc người gửi');
        await expect(page.locator('.survey-review__media-thumb')).toBeVisible();
        await assertNoHorizontalOverflow(page, `${vp.label}-review`);
        await page.screenshot({ path: path.join(evidenceDir, `${vp.label}-review.png`) });

        // 8. Validation errors section (4.1.1 invalid year 3000)
        await page.goto(`/admin/surveys/${errorRecord.id}`);
        if (vp.width <= 640) {
          await page.locator('.survey-sections-nav__mobile-toggle').click();
        }
        await page.getByRole('button', { name: /2\. Thông tin cơ bản/ }).click();
        await page.locator('#survey-field-co_xep_hang_di_tich').check();
        await page.locator('#survey-field-nam_xep_hang').fill('3000');
        await page
          .locator('.survey-record-header')
          .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
          .click();
        await expect(page.locator('.survey-error-summary--grouped')).toBeVisible();
        await expect(page.locator('#survey-field-nam_xep_hang-error')).toBeVisible();
        await page.locator('.survey-error-summary--grouped').scrollIntoViewIfNeeded();
        await assertNoHorizontalOverflow(page, `${vp.label}-edit-validation-errors`);
        await page.screenshot({ path: path.join(evidenceDir, `${vp.label}-edit-validation-errors.png`) });

        // 9. Approved read-only view (4.1.1 with restricted badge group)
        await page.goto(`/admin/surveys/${approvedRecord.id}`);
        await expect(page.locator('.survey-banner--status-approved')).toContainText('Hồ sơ đã được duyệt');
        await expect(page.locator('.survey-badge--restricted').first()).toBeVisible();
        await assertNoHorizontalOverflow(page, `${vp.label}-submitted-readonly`);
        await page.screenshot({ path: path.join(evidenceDir, `${vp.label}-submitted-readonly.png`) });
      } finally {
        await context.close();
      }
    }
  });
});
