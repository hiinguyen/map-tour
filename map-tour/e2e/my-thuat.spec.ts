import os from 'node:os';
import path from 'node:path';
import {
  authenticatePage,
  chooseCategoriesInUi,
  createValidPngBuffer,
  ensureEvidenceDir,
  expect,
  getFirstVillage,
  test,
} from './fixtures';

test.describe('4.1.2 Mỹ thuật làng truyền thống — luồng chính đầy đủ (công khai → quản trị duyệt)', () => {
  test('tạo qua trang công khai, điền dữ liệu, tải ảnh, lưu nháp, tải lại, báo lỗi 422, gửi hồ sơ và quản trị duyệt chỉ đọc', async ({
    browser,
    request,
  }) => {
    const evidenceDir = ensureEvidenceDir();
    const village = await getFirstVillage(request);

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: 'vi-VN',
      recordVideo: {
        dir: path.join(os.tmpdir(), 'map-tour-e2e-video-my-thuat'),
        size: { width: 1280, height: 800 },
      },
    });
    const page = await context.newPage();
    const video = page.video();

    try {
      // 1. Create a new 4.1.2 contribution via the public flow
      const recordTitle = 'Phù điêu rồng đình làng — khảo sát 4.1.2';
      await page.goto(`/lang/${village.slug}/dong-gop/moi/my_thuat`);
      await page.locator('#contrib-start-title').fill(recordTitle);
      await page.locator('#contrib-start-name').fill('Nguyễn Văn Mỹ Thuật');
      await page.locator('#contrib-start-contact').fill('0901234567');
      await page.locator('#contrib-start-consent').check();
      await page.getByRole('button', { name: 'Bắt đầu điền thông tin' }).click();

      await page.waitForURL(new RegExp(`/lang/${village.slug}/dong-gop/ho-so/([0-9a-f-]+)$`));
      const recordId = page.url().split('/').pop()!;
      await expect(page.locator('#contrib-record-title')).toHaveValue(recordTitle);

      // 2. Section 1: Upload generated PNG & check thumbnail
      const pngBuffer = createValidPngBuffer();
      await page.locator('#survey-field-anh_my_thuat').setInputFiles({
        name: 'phu-dieu-rong.png',
        mimeType: 'image/png',
        buffer: pngBuffer,
      });

      const thumbImg = page.locator('[data-field-key="anh_my_thuat"] img.survey-media__thumb');
      await expect(thumbImg).toBeVisible();
      await expect(page.locator('[data-field-key="anh_my_thuat"]')).toContainText('phu-dieu-rong.png');
      await expect(page.locator('[data-field-key="anh_my_thuat"]')).toContainText('Còn 3/4 ảnh');

      // Select Địa điểm
      await page.locator('#survey-field-loai_dia_diem').check();

      // Set map point: try clicking the map canvas first; fall back to manual lat/lng if WebGL unavailable
      const mapEl = page.locator('[data-field-key="vi_tri_ban_do"] .survey-geo__map');
      await expect(mapEl).toBeVisible();
      const mapBox = await mapEl.boundingBox();
      if (mapBox) {
        await page.mouse.click(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);
      }

      const latInput = page.locator('#survey-field-vi_tri_ban_do');
      const lngInput = page.locator('#survey-field-vi_tri_ban_do-lng');
      await page.waitForTimeout(400);
      const latAfterClick = (await latInput.inputValue()).trim();
      const lngAfterClick = (await lngInput.inputValue()).trim();
      if (!latAfterClick || !lngAfterClick) {
        await latInput.fill('20.825909');
        await lngInput.fill('105.810058');
      }
      const savedLat = await latInput.inputValue();
      const savedLng = await lngInput.inputValue();
      expect(Number.isFinite(Number(savedLat))).toBe(true);
      expect(Number.isFinite(Number(savedLng))).toBe(true);

      // 3. Section 2: Loại hình -> Loại hình chi tiết filtered by parent
      await page.getByRole('button', { name: 'Phần tiếp theo' }).click();
      await expect(page.getByRole('heading', { name: 'Phân loại đối tượng mỹ thuật' })).toBeVisible();

      await page.locator('#survey-field-loai_hinh-dieu_khac').check();
      const childField = page.locator('[data-field-key="loai_hinh_chi_tiet"]');
      await expect(childField).toContainText('Phù điêu');
      await expect(childField).toContainText('Tượng thờ');
      await expect(childField).not.toContainText('Tranh dân gian');
      await page.locator('#survey-field-loai_hinh_chi_tiet-phu_dieu').check();

      // 4. Section 3: Đặc điểm và giá trị
      await page.getByRole('button', { name: 'Phần tiếp theo' }).click();
      await expect(page.getByRole('heading', { name: 'Đặc điểm và giá trị' })).toBeVisible();

      await page.locator('#survey-field-muc_do_noi_tieng-cong_dong_lang').check();
      await page.locator('#survey-field-nien_dai_the_ky').fill('18');
      await page.locator('#survey-field-ty_le_bien_doi').fill('12.5');

      // 5. Save temporary draft and reload to prove persistence in real PostgreSQL
      await page.getByRole('button', { name: 'Lưu tạm' }).click();
      await expect(page.locator('.contrib-actionbar .contrib-save-indicator--saved')).toContainText('Đã lưu tạm lúc');

      await page.reload();
      await expect(page.locator('#contrib-record-title')).toHaveValue(recordTitle);
      await expect(page.locator('[data-field-key="anh_my_thuat"] img.survey-media__thumb')).toBeVisible();
      await expect(page.locator('#survey-field-loai_dia_diem')).toBeChecked();
      await expect(page.locator('#survey-field-vi_tri_ban_do')).toHaveValue(savedLat);
      await expect(page.locator('#survey-field-vi_tri_ban_do-lng')).toHaveValue(savedLng);

      await page.getByRole('button', { name: /Phân loại đối tượng mỹ thuật/ }).click();
      await expect(page.locator('#survey-field-loai_hinh-dieu_khac')).toBeChecked();
      await expect(page.locator('#survey-field-loai_hinh_chi_tiet-phu_dieu')).toBeChecked();

      await page.getByRole('button', { name: /Đặc điểm và giá trị/ }).click();
      await expect(page.locator('#survey-field-muc_do_noi_tieng-cong_dong_lang')).toBeChecked();
      await expect(page.locator('#survey-field-nien_dai_the_ky')).toHaveValue('18');
      await expect(page.locator('#survey-field-ty_le_bien_doi')).toHaveValue('12.5');

      // 6. Clear a requiredOnSubmit field (Địa điểm) and trigger 422 on submit
      await page.getByRole('button', { name: /Hình ảnh và địa điểm/ }).click();
      await page.locator('[data-field-key="loai_dia_diem"]').getByRole('button', { name: 'Bỏ chọn' }).click();

      await page.getByRole('button', { name: /Đặc điểm và giá trị/ }).click();
      await page.getByRole('button', { name: 'Xem lại trước khi gửi' }).click();
      await expect(page.getByRole('heading', { name: 'Tóm tắt hồ sơ của bạn' })).toBeVisible();

      await page.getByRole('button', { name: 'Gửi hồ sơ' }).click();
      const submitDialog = page.getByRole('dialog');
      await expect(submitDialog).toBeVisible();
      await submitDialog.getByRole('button', { name: 'Gửi hồ sơ' }).click();

      // Verify 422 error grouped by section with "Đi tới mục này" jump button
      const errorSummary = page.locator('.contrib-error-summary');
      await expect(errorSummary).toBeVisible();
      await expect(errorSummary).toContainText('Hình ảnh và địa điểm');
      await errorSummary.getByRole('button', { name: 'Đi tới mục này' }).first().click();

      // Jumps back to edit mode on Section 1; re-select required option
      await expect(
        page.getByRole('heading', { name: 'Hình ảnh và địa điểm', exact: true }),
      ).toBeVisible();
      await page.locator('#survey-field-loai_dia_diem').check();

      // 7. Review again and submit cleanly
      await page.getByRole('button', { name: /Đặc điểm và giá trị/ }).click();
      await page.getByRole('button', { name: 'Xem lại trước khi gửi' }).click();
      await expect(page.locator('.survey-review')).toContainText('Phù điêu');
      await expect(page.locator('.survey-review')).toContainText('18 thế kỷ');

      await page.getByRole('button', { name: 'Gửi hồ sơ' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Gửi hồ sơ' }).click();
      await expect(page.locator('.contrib-status-stamp__seal')).toHaveText('Đang chờ duyệt');

      // 8. Admin opens /admin/surveys/:id, sees submitted data, assigns category (CR-02), approves -> read-only
      await authenticatePage(page);
      await page.goto(`/admin/surveys/${recordId}`);
      await expect(page.locator('#survey-title')).toHaveValue(recordTitle);
      await expect(page.locator('[data-field-key="anh_my_thuat"] img.survey-media__thumb')).toBeVisible();

      await chooseCategoriesInUi(page, '1.1.2.3');

      await page.locator('.survey-review-panel').getByRole('button', { name: 'Duyệt', exact: true }).click();
      const approveDialog = page.getByRole('dialog');
      await expect(approveDialog).toBeVisible();
      await expect(approveDialog).toContainText('Duyệt không tự công bố lên trang công khai');
      await approveDialog.getByRole('button', { name: 'Xác nhận duyệt' }).click();

      // 9. Verify read-only approved view
      await expect(page.locator('.survey-banner--status-approved')).toContainText('Hồ sơ đã được duyệt');
      await expect(page.locator('.survey-banner--status-approved')).toContainText('chỉ xem');
      await expect(page.locator('input, select, textarea')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Lưu chỉnh sửa' })).toHaveCount(0);

      // 10. List page shows record under "Đã duyệt" tab
      await page.getByRole('link', { name: '← Quay lại danh sách hồ sơ người dân gửi' }).click();
      await page.waitForURL(/\/admin\/surveys$/);
      await page.getByRole('tab', { name: /Đã duyệt/ }).click();
      const row = page.locator('.survey-table tbody tr', { hasText: recordTitle });
      await expect(row).toBeVisible();
      await expect(row.locator('.survey-status-badge--approved')).toHaveText('Đã duyệt');
      await expect(row.getByRole('link', { name: 'Xem' })).toBeVisible();
    } finally {
      await context.close();
      if (video) {
        await video.saveAs(path.join(evidenceDir, 'my-thuat-main-flow.webm'));
      }
    }
  });
});
