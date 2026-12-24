import path from 'node:path';
import {
  authenticatePage,
  chooseCategoriesInUi,
  expect,
  getEvidenceDir,
  getFirstVillage,
  test,
} from './fixtures';

const EVIDENCE_DIR = getEvidenceDir('AT-41-19');

test.describe('CR-02 Q3-B — Classification optional ("Không rõ") for residents, required at admin approval (AT-41-19)', () => {
  test('public submits my_thuat with "Không rõ" -> admin approve blocked with 422 + jump link -> admin picks real values, saves, sets category, approves', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const village = await getFirstVillage(request);

    // 1. Public contributor creates a 4.1.2 Mỹ thuật record
    const recordTitle = 'Hiện vật cổ chưa rõ phân loại — CR-02 Q3-B';
    await page.goto(`/lang/${village.slug}/dong-gop/moi/my_thuat`);
    await page.locator('#contrib-start-title').fill(recordTitle);
    await page.locator('#contrib-start-name').fill('Nguyễn Thị Lan');
    await page.locator('#contrib-start-consent').check();
    await page.getByRole('button', { name: 'Bắt đầu điền thông tin' }).click();

    await page.waitForURL(new RegExp(`/lang/${village.slug}/dong-gop/ho-so/([0-9a-f-]+)$`));
    const recordId = page.url().split('/').pop()!;

    // Fill requiredOnSubmit fields in Section 1 (Địa điểm + Vị trí)
    await page.locator('#survey-field-loai_dia_diem').check();
    await page.locator('#survey-field-vi_tri_ban_do').fill('20.825909');
    await page.locator('#survey-field-vi_tri_ban_do-lng').fill('105.810058');

    // 2. Section 2 (Phân loại đối tượng mỹ thuật): NO required asterisk, help line visible, "Không rõ" listed last
    await page.getByRole('button', { name: 'Phần tiếp theo' }).click();
    await expect(page.getByRole('heading', { name: 'Phân loại đối tượng mỹ thuật' })).toBeVisible();

    const loaiHinhField = page.locator('[data-field-key="loai_hinh"]');
    const loaiHinhChiTietField = page.locator('[data-field-key="loai_hinh_chi_tiet"]');
    await expect(loaiHinhField.locator('.survey-field__required')).toHaveCount(0);
    await expect(loaiHinhChiTietField.locator('.survey-field__required')).toHaveCount(0);
    await expect(loaiHinhField).toContainText('Nếu không chắc, chọn “Không rõ” — Ban quản lý sẽ xác định.');

    const loaiHinhOptions = await loaiHinhField.locator('.survey-choice span').allInnerTexts();
    expect(loaiHinhOptions[loaiHinhOptions.length - 1]).toBe('Không rõ');

    // Select "Không rõ" for both Loại hình and Loại hình chi tiết
    await loaiHinhField.locator('#survey-field-loai_hinh-khong_ro').check();
    await expect(loaiHinhChiTietField).toContainText('Không rõ');
    await loaiHinhChiTietField.getByLabel('Không rõ').check();

    // Screenshot 1: Public classification fields with help line & "Không rõ" selected
    await page.evaluate(() => {
      const el = document.querySelector('[data-field-key="loai_hinh"]');
      if (el) {
        const y = el.getBoundingClientRect().top + window.scrollY - 120;
        window.scrollTo(0, Math.max(0, y));
      }
    });
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '01-public-classification-khong-ro.png'), fullPage: false });

    // 3. Review shows "Không rõ" plainly and submit succeeds -> "Đang chờ duyệt"
    await page.getByRole('button', { name: 'Phần tiếp theo' }).click();
    await page.getByRole('button', { name: 'Xem lại trước khi gửi' }).click();
    await expect(page.locator('.survey-review')).toContainText('Không rõ');

    await page.getByRole('button', { name: 'Gửi hồ sơ' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Gửi hồ sơ' }).click();
    await expect(page.locator('.contrib-status-stamp__seal')).toHaveText('Đang chờ duyệt');

    // 4. Admin opens record: verify "Bắt buộc khi duyệt" marker on classification fields
    await authenticatePage(page);
    await page.goto(`/admin/surveys/${recordId}`);
    await expect(page.locator('.survey-category-card')).toBeVisible({ timeout: 25_000 });

    await page.getByRole('button', { name: /2\. Phân loại đối tượng mỹ thuật/ }).click();
    const adminLoaiHinh = page.locator('[data-field-key="loai_hinh"]');
    const adminLoaiHinhChiTiet = page.locator('[data-field-key="loai_hinh_chi_tiet"]');
    await expect(adminLoaiHinh.locator('.survey-badge--approve-required')).toHaveText('Bắt buộc khi duyệt');
    await expect(adminLoaiHinhChiTiet.locator('.survey-badge--approve-required')).toHaveText('Bắt buộc khi duyệt');
    await expect(adminLoaiHinh.locator('.survey-field__required')).toHaveCount(0);

    // Screenshot 2: Admin editor showing "Bắt buộc khi duyệt" marker on classification fields
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '02-admin-approve-required-marker.png'), fullPage: false });

    // Switch back to Section 1 so jump link proves cross-section navigation works
    await page.getByRole('button', { name: /1\. Hình ảnh và địa điểm/ }).click();

    // 5. Admin sets primary resource category, then tries to approve while fields are still "Không rõ" -> 422 errors + jump link
    await chooseCategoriesInUi(page, '1.1.2.1');
    const panel = page.locator('.survey-review-panel');
    await panel.getByRole('button', { name: 'Duyệt', exact: true }).click();
    const approveDialog = page.getByRole('dialog');
    await expect(approveDialog).toBeVisible();
    await approveDialog.getByRole('button', { name: 'Xác nhận duyệt' }).click();

    // Dialog closes and grouped 422 error summary appears with both fields and "Sửa" jump links
    await expect(approveDialog).toHaveCount(0);
    const errorSummary = page.locator('.survey-error-summary--grouped');
    await expect(errorSummary).toBeVisible();
    await expect(errorSummary).toContainText('Loại hình: Ban quản lý cần xác định trước khi duyệt');
    await expect(errorSummary).toContainText('Loại hình chi tiết: Ban quản lý cần xác định trước khi duyệt');
    await expect(page.locator('.survey-header-meta .survey-status-badge--submitted')).toHaveText('Chờ duyệt');

    // Screenshot 3: Admin approve 422 required_on_approve error summary with jump links
    await errorSummary.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '03-admin-approve-422-errors.png'), fullPage: false });

    // 6. Click "Sửa" jump link -> jumps to Section 2 -> select real values -> save -> approve succeeds
    await errorSummary.getByRole('button', { name: 'Sửa' }).first().click();
    await expect(page.locator('[data-field-key="loai_hinh"]')).toBeVisible();
    await page.locator('#survey-field-loai_hinh').check(); // Hội họa
    await page.locator('#survey-field-loai_hinh_chi_tiet-tranh_tho').check(); // Tranh thờ

    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('.survey-save-status__ok')).toContainText('Đã lưu chỉnh sửa lúc');

    await panel.getByRole('button', { name: 'Duyệt', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Xác nhận duyệt' }).click();
    await expect(page.locator('.survey-banner--status-approved')).toContainText('Hồ sơ đã được duyệt');
  });
});
