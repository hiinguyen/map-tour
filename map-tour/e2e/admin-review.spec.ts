import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  API_BASE,
  authenticatePage,
  chooseCategoriesInUi,
  createSubmittedSurveyViaApi,
  createValidPngBuffer,
  expect,
  getEvidenceDir,
  readAdminKey,
  test,
} from './fixtures';

const EVIDENCE_DIR = getEvidenceDir('AT-41-16');
const AT4122_EVIDENCE_DIR = getEvidenceDir('AT-41-22');

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    scrollWidth,
    `${label}: scrollWidth (${scrollWidth}) must not exceed clientWidth (${clientWidth})`,
  ).toBeLessThanOrEqual(clientWidth + 2);
}

test.describe('CR-01 Admin Review & Edit Screen (AT-41-16 / AT-41-22)', () => {
  test('full review lifecycle: list default tab, edit + đã sửa vs snapshot, return disabled on public (UI + API 409) -> approve read-only, plus screenshots', async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });

    // Seed a rich submitted 4.1.2 record via public contribution API
    const submittedTitle = 'Cửa võng chạm rồng thếp vàng — hồ sơ duyệt CR-01';
    const contrib = await createSubmittedSurveyViaApi(request, {
      formKey: 'my_thuat',
      title: submittedTitle,
      contributorName: 'Phạm Văn Hiếu',
      contributorContact: '0988776655 (Zalo)',
      mediaUploads: [
        {
          field: 'anh_my_thuat',
          name: 'cua-vong-cham-rong.png',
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
        nien_dai_the_ky: 18,
      },
    });

    // 1. Admin list page: verify no create UI, default "Chờ duyệt" tab, contributor column, counts
    await authenticatePage(page);
    await page.goto('/admin/surveys');

    await expect(page.getByRole('heading', { name: 'Hồ sơ người dân gửi', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Tạo hồ sơ mới' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Tạo hồ sơ mới' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /Chờ duyệt/ })).toHaveAttribute('aria-selected', 'true');

    const row = page.locator('.survey-table tbody tr', { hasText: submittedTitle });
    await expect(row).toBeVisible();
    await expect(row).toContainText('Phạm Văn Hiếu');
    await expect(row.locator('.survey-status-badge--submitted')).toHaveText('Chờ duyệt');

    // Screenshot 1: Admin list desktop (1440px)
    await assertNoHorizontalOverflow(page, 'Admin list 1440px');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '01-admin-list-desktop.png'), fullPage: false });

    // Screenshot 2: Admin list mobile (375px)
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, 'Admin list 375px');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '02-admin-list-375.png'), fullPage: false });

    // Back to desktop and open review page
    await page.setViewportSize({ width: 1440, height: 900 });
    await row.getByRole('link', { name: 'Xem & duyệt' }).click();
    await page.waitForURL(new RegExp(`/admin/surveys/${contrib.id}$`));

    // Verify review panel shows contributor details + "Không công khai" tag + history
    const panel = page.locator('.survey-review-panel');
    await expect(panel).toContainText('Phạm Văn Hiếu');
    await expect(panel).toContainText('0988776655 (Zalo)');
    await expect(panel.locator('.survey-nonpublic-tag')).toHaveText('Không công khai');
    await expect(panel).toContainText('Người gửi tạo hồ sơ');
    await expect(panel).toContainText('Người gửi gửi hồ sơ');

    // 2. Admin edits Section 3 century (18 -> 19) and title -> saves -> "đã sửa" markers appear
    const editedTitle = 'Cửa võng chạm rồng thếp vàng (đã hiệu đính)';
    await page.locator('#survey-title').fill(editedTitle);
    await page.getByRole('button', { name: /3\. Đặc điểm và giá trị/ }).click();
    await page.locator('#survey-field-nien_dai_the_ky').fill('19');

    // Verify per-field "đã sửa" marker on both edited title and edited century field
    await expect(page.locator('.survey-record-header .survey-badge--modified')).toHaveText('đã sửa');
    await expect(
      page.locator('[data-field-key="nien_dai_the_ky"] .survey-badge--modified'),
    ).toHaveText('đã sửa');

    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('.survey-save-status__ok')).toContainText('Đã lưu chỉnh sửa lúc');
    await expect(panel).toContainText('Quản trị chỉnh sửa hồ sơ');
    await expect(panel).toContainText('2 mục đã sửa so với bản gốc');

    // Screenshot 3: Admin review page (submitted, with "đã sửa" marker + review sidebar)
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await assertNoHorizontalOverflow(page, 'Admin review submitted 1440px');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '03-admin-review-submitted.png'), fullPage: false });

    // 3. Toggle "Bản gốc người gửi" -> renders original submittedSnapshot via SurveyReview (18 thế kỷ, original title)
    await panel.getByRole('button', { name: 'Xem bản gốc người gửi' }).click();
    await expect(page.locator('.survey-snapshot-banner')).toContainText('Đang xem Bản gốc người gửi');
    await expect(page.locator('.survey-review')).toContainText(submittedTitle);
    await expect(page.locator('.survey-review')).toContainText('18 thế kỷ');

    // Screenshot 6: History + original snapshot toggled ON
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '06-admin-history-and-original.png'), fullPage: true });

    // Toggle back to current edited view
    await panel.getByRole('button', { name: 'Quay lại bản hiện tại' }).click();
    await expect(page.locator('#survey-title')).toHaveValue(editedTitle);

    // 4. AT-41-22: Return action is NOT offered on public submissions; muted note shown; API bypass returns 409
    const decisionCard = page.locator('section[aria-labelledby="panel-decision-heading"]');
    await expect(decisionCard).toBeVisible();
    await expect(decisionCard.getByRole('button', { name: 'Duyệt', exact: true })).toBeVisible();
    await expect(decisionCard.getByRole('button', { name: 'Từ chối', exact: true })).toBeVisible();
    await expect(decisionCard.getByRole('button', { name: /Trả lại/ })).toHaveCount(0);
    await expect(decisionCard.getByTestId('return-disabled-note')).toHaveText(
      'Hồ sơ của người dân gửi không trả lại được để sửa; Ban quản lý có thể tự chỉnh sửa trước khi duyệt hoặc từ chối.',
    );

    // Screenshot AT-41-22: decision area on public record at 1440px and 375px
    await page.setViewportSize({ width: 1440, height: 900 });
    await decisionCard.scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
    await assertNoHorizontalOverflow(page, 'AT-41-22 decision area 1440px');
    await page.screenshot({ path: path.join(AT4122_EVIDENCE_DIR, 'decision-area-public-1440.png'), fullPage: false });

    await page.setViewportSize({ width: 375, height: 812 });
    await decisionCard.scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
    await assertNoHorizontalOverflow(page, 'AT-41-22 decision area 375px');
    await page.screenshot({ path: path.join(AT4122_EVIDENCE_DIR, 'decision-area-public-375.png'), fullPage: false });

    await page.setViewportSize({ width: 1440, height: 900 });

    // Direct API attempt to return a public submission must fail with 409 return_disabled_public (no mutation)
    const adminKey = readAdminKey();
    const beforeReturnAttemptRes = await request.get(`${API_BASE}/admin/surveys/${contrib.id}`, {
      headers: { 'x-admin-key': adminKey },
    });
    expect(beforeReturnAttemptRes.status()).toBe(200);
    const beforeReturnAttempt = (await beforeReturnAttemptRes.json()) as {
      status: string;
      revision: number;
      returnAllowed: boolean;
    };
    expect(beforeReturnAttempt.status).toBe('submitted');
    expect(beforeReturnAttempt.returnAllowed).toBe(false);

    const apiReturnRes = await request.post(`${API_BASE}/admin/surveys/${contrib.id}/review`, {
      headers: { 'x-admin-key': adminKey },
      data: {
        revision: beforeReturnAttempt.revision,
        decision: 'return',
        note: 'Thử gọi API trả lại hồ sơ công khai.',
      },
    });
    expect(apiReturnRes.status()).toBe(409);
    const apiReturnBody = (await apiReturnRes.json()) as { code?: string; error?: string };
    expect(apiReturnBody.code).toBe('return_disabled_public');

    const afterReturnAttemptRes = await request.get(`${API_BASE}/admin/surveys/${contrib.id}`, {
      headers: { 'x-admin-key': adminKey },
    });
    const afterReturnAttempt = (await afterReturnAttemptRes.json()) as { status: string; revision: number };
    expect(afterReturnAttempt.status).toBe('submitted');
    expect(afterReturnAttempt.revision).toBe(beforeReturnAttempt.revision);

    // 5. Admin assigns primary category (CR-02) -> approves with confirm dialog
    await expect(page.locator('.survey-header-meta .survey-status-badge--submitted')).toHaveText('Chờ duyệt');
    await chooseCategoriesInUi(page, '1.1.2.2');
    await panel.getByRole('button', { name: 'Duyệt', exact: true }).click();
    const approveDialog = page.getByRole('dialog');
    await expect(approveDialog).toBeVisible();
    await expect(approveDialog).toContainText('Duyệt không tự công bố lên trang công khai');
    await approveDialog.locator('#review-decision-note').fill('Thông tin đầy đủ và khớp ảnh chụp.');
    await approveDialog.getByRole('button', { name: 'Xác nhận duyệt' }).click();

    // Admin side is now read-only "Đã duyệt"
    await expect(page.locator('.survey-banner--status-approved')).toContainText('Hồ sơ đã được duyệt');
    await expect(page.locator('input, select, textarea')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Duyệt' })).toHaveCount(0);
    await expect(panel).toContainText('Quản trị duyệt hồ sơ');

    // Screenshot 5: Approved read-only page
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '05-admin-approved-readonly.png'), fullPage: false });

    // Public API confirms approved status and read-only lock (409 on PUT)
    const approvedPublicRes = await request.get(`${API_BASE}/public/surveys/${contrib.id}`, {
      headers: { 'x-survey-token': contrib.token },
    });
    expect(approvedPublicRes.status()).toBe(200);
    const approvedPublic = (await approvedPublicRes.json()) as { status: string; revision: number };
    expect(approvedPublic.status).toBe('approved');
    const lockPutRes = await request.put(`${API_BASE}/public/surveys/${contrib.id}`, {
      headers: { 'x-survey-token': contrib.token },
      data: { revision: approvedPublic.revision, title: 'Sửa sau duyệt', answers: {}, restrictedAnswers: {} },
    });
    expect(lockPutRes.status()).toBe(409);
  });

  test('reject path: reason required, transitions to Từ chối, read-only on both admin and public API sides', async ({
    page,
    request,
  }) => {
    const title = 'Hồ sơ kiểm thử từ chối CR-01';
    const contrib = await createSubmittedSurveyViaApi(request, {
      formKey: 'canh_quan',
      title,
      contributorName: 'Đỗ Thị Lan',
    });

    await authenticatePage(page);
    await page.goto(`/admin/surveys/${contrib.id}`);

    const panel = page.locator('.survey-review-panel');
    await panel.getByRole('button', { name: 'Từ chối', exact: true }).click();
    const rejectDialog = page.getByRole('dialog');
    await expect(rejectDialog).toBeVisible();

    // Reason is required
    await rejectDialog.getByRole('button', { name: 'Xác nhận từ chối' }).click();
    await expect(rejectDialog.locator('#review-decision-note-error')).toContainText('Vui lòng nhập lý do');

    const rejectReason = 'Hồ sơ trùng lặp với đợt khảo sát đã tiếp nhận trước đó.';
    await rejectDialog.locator('#review-decision-note').fill(rejectReason);
    await rejectDialog.getByRole('button', { name: 'Xác nhận từ chối' }).click();

    // Admin side is read-only "Từ chối" with reason & history
    await expect(page.locator('.survey-banner--status-rejected')).toContainText('Hồ sơ đã bị từ chối');
    await expect(page.locator('input, select, textarea')).toHaveCount(0);
    await expect(panel).toContainText(rejectReason);
    await expect(panel).toContainText('Quản trị từ chối hồ sơ');

    // Public API confirms rejected status, reason, and read-only lock (409 on PUT)
    const rejectedPublicRes = await request.get(`${API_BASE}/public/surveys/${contrib.id}`, {
      headers: { 'x-survey-token': contrib.token },
    });
    expect(rejectedPublicRes.status()).toBe(200);
    const rejectedPublic = (await rejectedPublicRes.json()) as {
      status: string;
      reviewNote: string | null;
      revision: number;
    };
    expect(rejectedPublic.status).toBe('rejected');
    expect(rejectedPublic.reviewNote).toBe(rejectReason);
    const lockPutRes = await request.put(`${API_BASE}/public/surveys/${contrib.id}`, {
      headers: { 'x-survey-token': contrib.token },
      data: { revision: rejectedPublic.revision, title: 'Sửa sau từ chối', answers: {}, restrictedAnswers: {} },
    });
    expect(lockPutRes.status()).toBe(409);
  });
});
