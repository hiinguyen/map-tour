import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  authenticatePage,
  chooseCategoriesInUi,
  createValidPngBuffer,
  expect,
  getEvidenceDir,
  getFirstVillage,
  test,
} from './fixtures';

const EVIDENCE_DIR = getEvidenceDir('AT-41-20');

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

test.describe('AT-41-20 — Resident contribution flow without "Tiếp tục bằng mã"', () => {
  test('full no-resume resident lifecycle, session-ended view, /tiep-tuc redirect, legacy localStorage cleanup, admin CR-02 approval, and screenshots', async ({
    browser,
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const village = await getFirstVillage(request);

    // 1. Seed legacy localStorage['map-tour.contributions'] BEFORE loading the app and verify app load deletes it
    await page.addInitScript(() => {
      if (!window.sessionStorage.getItem('__at4120_seeded')) {
        window.localStorage.setItem(
          'map-tour.contributions',
          JSON.stringify([{ id: 'legacy-1', token: 'legacy-secret-token' }]),
        );
        window.sessionStorage.setItem('__at4120_seeded', '1');
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/lang/${village.slug}/dong-gop`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Kể cho chúng tôi về', {
      timeout: 25_000,
    });

    // Legacy localStorage key must be deleted on app load
    expect(await page.evaluate(() => window.localStorage.getItem('map-tour.contributions'))).toBeNull();

    // Landing must NOT have any resume-by-code text, link to /tiep-tuc, or local drafts band
    await expect(page.locator('.contrib-page')).not.toContainText(/Tiếp tục bằng mã|mã tiếp tục|mã bí mật|lưu mã/i);
    await expect(page.locator('a[href*="tiep-tuc"]')).toHaveCount(0);
    await expect(page.locator('.contrib-resume-band')).toHaveCount(0);

    // Onboarding shows exact 3 steps
    const stepItems = page.locator('.contrib-sequence__item strong');
    await expect(stepItems).toHaveText([
      'Chia sẻ điều bạn biết',
      'Điền thông tin và gửi',
      'Ban quản lý xem xét',
    ]);
    await expect(page.locator('.contrib-hero__privacy')).toBeVisible();

    // Screenshots: Landing 1440 & 375
    await assertNoHorizontalOverflow(page, 'Landing 1440');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '01-landing-1440.png'), fullPage: true });
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, 'Landing 375');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '02-landing-375.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 900 });

    // 2. Old /dong-gop/tiep-tuc#abc URL redirects cleanly to landing and strips hash
    await page.goto(`/lang/${village.slug}/dong-gop/tiep-tuc#abc`);
    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop$`));
    expect(await page.evaluate(() => window.location.hash)).toBe('');

    // 3. Choose topic -> Start page (no code text, screenshots at 1440 & 375)
    await page.locator('.contrib-panel[data-group-key="my_thuat"]').click();
    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop/moi/my_thuat$`));
    await expect(page.locator('.contrib-page')).not.toContainText(/mã tiếp tục|mã bí mật|lưu mã/i);

    await assertNoHorizontalOverflow(page, 'Start 1440');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '03-start-1440.png'), fullPage: true });
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, 'Start 375');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '04-start-375.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 900 });

    // Fill start form -> goes STRAIGHT to wizard (no resume-code screen shown)
    const recordTitle = 'Hoành phi sơn son thếp vàng đình làng — AT-41-20';
    await page.locator('#contrib-start-title').fill(recordTitle);
    await page.locator('#contrib-start-name').fill('Trần Văn Minh');
    await page.locator('#contrib-start-contact').fill('0912 345 678');
    await page.locator('#contrib-start-consent').check();
    await page.getByRole('button', { name: 'Bắt đầu điền thông tin' }).click();

    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop/ho-so/[0-9a-f-]+$`));
    const wizardUrl = page.url();
    const recordId = wizardUrl.split('/').pop()!;
    await expect(page.getByTestId('contribution-resume-token')).toHaveCount(0);
    await expect(page.locator('.contrib-page')).not.toContainText(/mã tiếp tục|mã bí mật|lưu mã/i);

    // 4. Fill content + upload evidence PNG + save temporary draft -> reload mid-wizard keeps content
    await page.locator('#survey-field-anh_my_thuat').setInputFiles({
      name: 'hoanh-phi-at4120.png',
      mimeType: 'image/png',
      buffer: createValidPngBuffer(),
    });
    await expect(page.locator('.survey-media__caption', { hasText: 'hoanh-phi-at4120.png' })).toBeVisible();
    await page.getByLabel('Công trình tôn giáo tín ngưỡng').check();
    await page.locator('#survey-field-vi_tri_ban_do').fill('20.825909');
    await page.locator('#survey-field-vi_tri_ban_do-lng').fill('105.810058');

    await page.getByRole('button', { name: 'Phần tiếp theo' }).click();
    await page.getByLabel('Hội họa').check();
    await page.getByLabel('Tranh thờ').check();

    await page.getByRole('button', { name: 'Lưu tạm' }).click();
    await expect(page.locator('.contrib-actionbar .contrib-save-indicator--saved')).toContainText('Đã lưu tạm lúc');

    // Reload mid-wizard in the same tab -> sessionStorage keeps credential & saved content persists
    await page.reload();
    await expect(page.locator('#contrib-record-title')).toHaveValue(recordTitle);
    await expect(page.locator('.survey-media__caption', { hasText: 'hoanh-phi-at4120.png' })).toBeVisible();
    await expect(page.locator('#survey-field-vi_tri_ban_do')).toHaveValue('20.825909');
    await expect(page.locator('.contrib-page')).not.toContainText(/mã tiếp tục|mã bí mật|lưu mã/i);

    // Screenshots: Wizard 1440 & 375
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await assertNoHorizontalOverflow(page, 'Wizard 1440');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '05-wizard-1440.png'), fullPage: false });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await assertNoHorizontalOverflow(page, 'Wizard 375');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '06-wizard-375.png'), fullPage: false });
    await page.setViewportSize({ width: 1440, height: 900 });

    // 5. Review & Submit -> Success screen (no codes/tracking) & token dropped from sessionStorage
    await page.getByRole('button', { name: /Đặc điểm và giá trị/ }).click();
    await page.getByRole('button', { name: 'Xem lại trước khi gửi' }).click();
    await expect(page.getByRole('heading', { name: 'Tóm tắt hồ sơ của bạn' })).toBeVisible();
    await expect(page.locator('.contrib-page')).not.toContainText(/mã tiếp tục|mã bí mật|lưu mã/i);

    await page.getByRole('button', { name: 'Gửi hồ sơ' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Gửi hồ sơ' }).click();

    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Cảm ơn bạn! Thông tin đã được gửi tới Ban quản lý.',
    );
    await expect(page.locator('.contrib-page')).not.toContainText(/mã tiếp tục|mã bí mật|theo dõi kết quả|lưu mã/i);
    await expect(page.getByRole('link', { name: 'Gửi thêm một đóng góp' })).toHaveAttribute(
      'href',
      `/lang/${village.slug}/dong-gop`,
    );
    await expect(page.getByRole('link', { name: 'Về trang làng' })).toHaveAttribute('href', `/lang/${village.slug}`);

    // Session token for this record must have been dropped upon successful submit
    const sessionAfterSubmit = await page.evaluate(() =>
      window.sessionStorage.getItem('map-tour.contribution-session'),
    );
    expect(sessionAfterSubmit === null || !sessionAfterSubmit.includes(recordId)).toBe(true);

    // Screenshots: Success 1440 & 375
    await assertNoHorizontalOverflow(page, 'Success 1440');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '07-success-1440.png'), fullPage: true });
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, 'Success 375');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '08-success-375.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 900 });

    // Reloading the submitted wizard URL in the same tab now shows "Phiên đóng góp đã kết thúc" (token dropped)
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Phiên đóng góp đã kết thúc' })).toBeVisible();
    await expect(page.locator('input')).toHaveCount(0);

    // 6. Fresh browser context visiting the wizard URL -> "Phiên đóng góp đã kết thúc", no input field
    const freshContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: 'vi-VN',
    });
    try {
      const freshPage = await freshContext.newPage();
      await freshPage.goto(wizardUrl);
      await expect(freshPage.getByRole('heading', { name: 'Phiên đóng góp đã kết thúc' })).toBeVisible();
      await expect(freshPage.locator('.contrib-sheet__lead')).toContainText('Vì lý do bảo mật');
      await expect(freshPage.locator('input, textarea, select')).toHaveCount(0);
      await expect(freshPage.getByRole('link', { name: 'Bắt đầu đóng góp mới' })).toHaveAttribute(
        'href',
        `/lang/${village.slug}/dong-gop`,
      );

      // Screenshots: Session-ended 1440 & 375
      await assertNoHorizontalOverflow(freshPage, 'Session-ended 1440');
      await freshPage.screenshot({ path: path.join(EVIDENCE_DIR, '09-session-ended-1440.png'), fullPage: true });
      await freshPage.setViewportSize({ width: 375, height: 812 });
      await assertNoHorizontalOverflow(freshPage, 'Session-ended 375');
      await freshPage.screenshot({ path: path.join(EVIDENCE_DIR, '10-session-ended-375.png'), fullPage: true });
    } finally {
      await freshContext.close();
    }

    // 7. Admin sees the submitted record, assigns CR-02 resource category, and approves cleanly
    await authenticatePage(page);
    await page.goto(`/admin/surveys/${recordId}`);
    await expect(page.locator('#survey-title')).toHaveValue(recordTitle, { timeout: 25_000 });
    await chooseCategoriesInUi(page, '1.1.2.1');
    await page.locator('.survey-review-panel').getByRole('button', { name: 'Duyệt', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Xác nhận duyệt' }).click();
    await expect(page.locator('.survey-banner--status-approved')).toContainText('Hồ sơ đã được duyệt');
  });
});
