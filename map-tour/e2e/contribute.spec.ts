import path from 'node:path';
import {
  createValidPngBuffer,
  expect,
  getEvidenceDir,
  getFirstVillage,
  test,
} from './fixtures';

const EVIDENCE_DIR = getEvidenceDir('AT-41-15');

async function assertNoHorizontalOverflow(page: import('@playwright/test').Page, label: string) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${label}: scrollWidth (${metrics.scrollWidth}) must not exceed clientWidth (${metrics.clientWidth})`,
  ).toBeLessThanOrEqual(metrics.clientWidth);
}

test.describe('CR-01 Public Contribution Flow ("Đóng góp thông tin")', () => {
  test('4.1.2 Mỹ thuật full public flow, same-tab reload, submit success, and desktop/mobile screenshots', async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const village = await getFirstVillage(request);

    // 1. Visit village HomePage and enter via NavBar "Đóng góp thông tin"
    await page.goto(`/lang/${village.slug}`);
    await expect(page.getByRole('link', { name: 'Đóng góp thông tin' }).first()).toBeVisible();
    await page.getByRole('link', { name: 'Đóng góp thông tin' }).first().click();

    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop$`));
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Kể cho chúng tôi về');
    await expect(page.locator('.contrib-panel')).toHaveCount(5);
    // Internal codes (4.1.1–4.1.5) must not appear on the public landing page
    await expect(page.locator('.contrib-page')).not.toContainText(/4\.1\.[1-5]/);

    // Screenshot 1: Landing desktop
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '01-landing-desktop.png'), fullPage: true });

    // Screenshot 2: Chooser panel hover state
    const myThuatPanel = page.locator('.contrib-panel[data-group-key="my_thuat"]');
    await myThuatPanel.scrollIntoViewIfNeeded();
    await myThuatPanel.hover();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '02-chooser-hover.png'), fullPage: false });

    // 2. Click 4.1.2 panel -> contributor info step
    await myThuatPanel.click();
    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop/moi/my_thuat$`));
    await expect(page.getByRole('heading', { name: 'Về người gửi và hồ sơ mới' })).toBeVisible();

    // Screenshot 3: Contributor info step
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '03-contributor-step.png'), fullPage: true });

    // 3. Test consent unchecked -> cannot start
    await page.locator('#contrib-start-title').fill('Tranh thờ cổ gian giữa đình làng');
    await page.locator('#contrib-start-name').fill('Nguyễn Văn An');
    await page.locator('#contrib-start-contact').fill('0912345678');
    await page.getByRole('button', { name: 'Bắt đầu điền thông tin' }).click();
    await expect(page.locator('#contrib-start-consent-err')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop/moi/my_thuat$`));

    // Check consent and submit -> goes straight into wizard (no resume-code panel)
    await page.locator('#contrib-start-consent').check();
    await page.getByRole('button', { name: 'Bắt đầu điền thông tin' }).click();

    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop/ho-so/[0-9a-f-]+$`));

    // Step 1: Styled Vietnamese dropzone button is visible (not English native "Choose File")
    await expect(page.getByRole('button', { name: 'Chọn ảnh từ máy' })).toBeVisible();
    await expect(page.locator('.contrib-page')).not.toContainText(/4\.1\.[1-5]/);

    // Upload photo + select location category + enter map point
    const pngBuffer = createValidPngBuffer();
    await page.locator('#survey-field-anh_my_thuat').setInputFiles({
      name: 'tranh-tho-dinh.png',
      mimeType: 'image/png',
      buffer: pngBuffer,
    });
    await expect(page.locator('.survey-media__caption', { hasText: 'tranh-tho-dinh.png' })).toBeVisible();

    await page.getByLabel('Công trình tôn giáo tín ngưỡng').check();
    await page.locator('#survey-field-vi_tri_ban_do').fill('20.825909');
    await page.locator('#survey-field-vi_tri_ban_do-lng').fill('105.810058');

    // Screenshot 5: Wizard desktop (scrolled to top so sticky nav and sticky bottom actionbar dock cleanly)
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '05-wizard-desktop.png'), fullPage: false });

    // Step 2: Select classification + dependent sub-classification
    await page.getByRole('button', { name: 'Phần tiếp theo' }).click();
    await expect(page.getByRole('heading', { name: 'Phân loại đối tượng mỹ thuật' })).toBeVisible();
    await page.getByLabel('Hội họa').check();
    await page.getByLabel('Tranh thờ').check();

    // Step 3: Fill century
    await page.getByRole('button', { name: 'Phần tiếp theo' }).click();
    await expect(page.getByRole('heading', { name: 'Đặc điểm và giá trị' })).toBeVisible();
    await page.locator('#survey-field-nien_dai_the_ky').fill('19');

    // Save temporary draft -> reload in same tab -> verify persistence
    await expect(page.locator('.contrib-actionbar .contrib-save-indicator--dirty')).toContainText('Chưa lưu');
    await page.getByRole('button', { name: 'Lưu tạm' }).click();
    await expect(page.locator('.contrib-actionbar .contrib-save-indicator--saved')).toContainText('Đã lưu tạm lúc');

    await page.reload();
    await expect(page.locator('#contrib-record-title')).toHaveValue('Tranh thờ cổ gian giữa đình làng');
    await expect(page.locator('.survey-media__caption', { hasText: 'tranh-tho-dinh.png' })).toBeVisible();
    await expect(page.locator('#survey-field-vi_tri_ban_do')).toHaveValue('20.825909');

    // Check 375px mobile wizard layout before submitting (no horizontal scroll + compact actionbar <= 64px)
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.locator('.contrib-mobile-stepper__toggle')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'Wizard at 375px');
    const actionBarBox = await page.locator('.contrib-actionbar').boundingBox();
    expect(actionBarBox).not.toBeNull();
    expect(actionBarBox!.height).toBeLessThanOrEqual(64);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '09-wizard-375.png'), fullPage: false });

    // Back to desktop 1440px -> jump to last step -> Review -> Submit
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: /Đặc điểm và giá trị/ }).click();
    await expect(page.locator('#survey-field-nien_dai_the_ky')).toHaveValue('19');
    await page.getByRole('button', { name: 'Xem lại trước khi gửi' }).click();

    await expect(page.getByRole('heading', { name: 'Tóm tắt hồ sơ của bạn' })).toBeVisible();
    await expect(page.getByText('Tranh thờ', { exact: true })).toBeVisible();
    await expect(page.getByText('19 thế kỷ')).toBeVisible();

    // Screenshot 6: Review desktop
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '06-review-desktop.png'), fullPage: true });

    // Also verify review has no horizontal overflow at 375px
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, 'Review at 375px');
    await page.setViewportSize({ width: 1440, height: 900 });

    // Submit with confirmation dialog
    await page.getByRole('button', { name: 'Gửi hồ sơ' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Sau khi gửi, bạn sẽ không thể chỉnh sửa nội dung này nữa');
    await dialog.getByRole('button', { name: 'Gửi hồ sơ' }).click();

    // Thank-you page
    await expect(page.locator('.contrib-status-stamp__seal')).toHaveText('Đang chờ duyệt');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Cảm ơn bạn! Thông tin đã được gửi tới Ban quản lý.',
    );

    // Screenshot 7: Thank-you page
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '07-thank-you.png'), fullPage: true });
  });

  test('375px landing has no horizontal page overflow and 4.1.4 Cảnh quan saves multiple geo points via public wizard', async ({
    page,
    request,
  }) => {
    const village = await getFirstVillage(request);

    // 1. Check landing at 375px mobile width
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/lang/${village.slug}/dong-gop`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Kể cho chúng tôi về');
    await assertNoHorizontalOverflow(page, 'Landing at 375px');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '08-landing-375.png'), fullPage: true });

    // 2. Create a 4.1.4 Cảnh quan contribution at desktop and add several geo points
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.contrib-panel[data-group-key="canh_quan"]').click();
    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop/moi/canh_quan$`));

    await page.locator('#contrib-start-title').fill('Cụm cảnh quan đình và nhà cổ đầu làng');
    await page.locator('#contrib-start-name').fill('Trần Thị Bình');
    await page.locator('#contrib-start-consent').check();
    await page.getByRole('button', { name: 'Bắt đầu điền thông tin' }).click();
    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop/ho-so/[0-9a-f-]+$`));

    // Jump to step 2 ("Công trình tín ngưỡng") -> enable "Có đình" -> add 3 geo points with labels
    await page.getByRole('button', { name: 'Phần tiếp theo' }).click();
    const dinhToggle = page.locator('[data-field-key="co_dinh"]').getByLabel('Có');
    await dinhToggle.check();

    const geoField = page.locator('[data-field-key="dia_diem_dinh"]');
    await expect(geoField).toBeVisible();
    const addPointBtn = geoField.getByRole('button', { name: '+ Thêm điểm thủ công' });
    await addPointBtn.click();
    await addPointBtn.click();
    await addPointBtn.click();

    await geoField.locator('#survey-field-dia_diem_dinh-lat-0').fill('20.825100');
    await geoField.locator('#survey-field-dia_diem_dinh-lng-0').fill('105.810100');
    await geoField.locator('#survey-field-dia_diem_dinh-label-0').fill('Cổng tam quan đình');

    await geoField.locator('#survey-field-dia_diem_dinh-lat-1').fill('20.825300');
    await geoField.locator('#survey-field-dia_diem_dinh-lng-1').fill('105.810300');
    await geoField.locator('#survey-field-dia_diem_dinh-label-1').fill('Sân đình chính');

    await geoField.locator('#survey-field-dia_diem_dinh-lat-2').fill('20.825500');
    await geoField.locator('#survey-field-dia_diem_dinh-lng-2').fill('105.810500');
    await geoField.locator('#survey-field-dia_diem_dinh-label-2').fill('Giếng cổ bên đình');

    await page.getByRole('button', { name: 'Lưu tạm' }).click();
    await expect(page.locator('.contrib-actionbar .contrib-save-indicator--saved')).toContainText('Đã lưu tạm lúc');

    // Reload and verify all 3 geo points persisted in the same tab session
    await page.reload();
    await page.getByRole('button', { name: 'Phần tiếp theo' }).click();
    const reloadedGeo = page.locator('[data-field-key="dia_diem_dinh"]');
    await expect(reloadedGeo.locator('.survey-geo__point-row')).toHaveCount(3);
    await expect(reloadedGeo.locator('#survey-field-dia_diem_dinh-label-0')).toHaveValue('Cổng tam quan đình');
    await expect(reloadedGeo.locator('#survey-field-dia_diem_dinh-label-2')).toHaveValue('Giếng cổ bên đình');
  });

  test('(d) consent unchecked prevents starting and creates no record', async ({ page, request }) => {
    const village = await getFirstVillage(request);
    await page.goto(`/lang/${village.slug}/dong-gop/moi/my_thuat`);

    let createRequests = 0;
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().endsWith('/api/public/surveys')) {
        createRequests += 1;
      }
    });

    await page.locator('#contrib-start-title').fill('Hồ sơ chưa đồng ý điều khoản');
    await page.locator('#contrib-start-name').fill('Lê Văn Cường');
    // Consent intentionally left unchecked
    await page.getByRole('button', { name: 'Bắt đầu điền thông tin' }).click();

    await expect(page.locator('#contrib-start-consent-err')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop/moi/my_thuat$`));
    expect(createRequests).toBe(0);
  });

  test('(g) leaving the wizard with unsaved changes triggers the in-app navigation guard', async ({
    page,
    request,
  }) => {
    const village = await getFirstVillage(request);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/lang/${village.slug}/dong-gop/moi/my_thuat`);

    await page.locator('#contrib-start-title').fill('Kiểm thử cảnh báo chưa lưu');
    await page.locator('#contrib-start-name').fill('Phạm Thị Dung');
    await page.locator('#contrib-start-consent').check();
    await page.getByRole('button', { name: 'Bắt đầu điền thông tin' }).click();
    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop/ho-so/[0-9a-f-]+$`));

    // Edit title without saving so isDirty = true
    await page.locator('#contrib-record-title').fill('Kiểm thử cảnh báo chưa lưu (đã sửa)');
    await expect(page.locator('.contrib-actionbar .contrib-save-indicator--dirty')).toContainText('Chưa lưu');

    // 1. Clicking back link triggers confirm dialog; dismissing keeps user on wizard with unsaved edits
    let dialogMessage = '';
    page.once('dialog', async (dialog) => {
      dialogMessage = dialog.message();
      await dialog.dismiss();
    });
    await page.getByRole('button', { name: 'Quay về trang đóng góp' }).click();
    expect(dialogMessage).toContain('thay đổi chưa lưu');
    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop/ho-so/[0-9a-f-]+$`));
    await expect(page.locator('#contrib-record-title')).toHaveValue('Kiểm thử cảnh báo chưa lưu (đã sửa)');

    // 2. Accepting confirm dialog allows leaving to landing page
    page.once('dialog', async (dialog) => {
      await dialog.accept();
    });
    await page.getByRole('button', { name: 'Quay về trang đóng góp' }).click();
    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop$`));
  });
});
