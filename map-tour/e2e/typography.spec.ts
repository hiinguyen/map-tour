import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  authenticatePage,
  createSubmittedSurveyViaApi,
  createValidPngBuffer,
  expect,
  getEvidenceDir,
  getFirstVillage,
  test,
} from './fixtures';

const EVIDENCE_ROOT = getEvidenceDir('AT-41-21');
const AFTER_DIR = path.join(EVIDENCE_ROOT, 'after');

const PUBLIC_VIEWPORTS = [
  { label: '1440', width: 1440, height: 900 },
  { label: '1280', width: 1280, height: 800 },
  { label: '768', width: 768, height: 1024 },
  { label: '390', width: 390, height: 844 },
  { label: '375', width: 375, height: 812 },
  { label: '320', width: 320, height: 568 },
] as const;

const ADMIN_VIEWPORTS = [
  { label: '1440', width: 1440, height: 900 },
  { label: '768', width: 768, height: 1024 },
  { label: '375', width: 375, height: 812 },
] as const;

async function waitForFonts(page: Page) {
  await page.evaluate(() => document.fonts.ready);
}

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    scrollWidth,
    `${label}: scrollWidth (${scrollWidth}) must be <= clientWidth (${clientWidth})`,
  ).toBeLessThanOrEqual(clientWidth);
}

async function getPlatformFontsForSelector(page: Page, selector: string): Promise<string[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument', { depth: 1 });
    const { nodeId } = await cdp.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector,
    });
    expect(nodeId, `CDP querySelector found no node for ${selector}`).toBeGreaterThan(0);
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    return fonts.map((f) => f.familyName);
  } finally {
    await cdp.detach();
  }
}

test.describe('AT-41-21 — Vietnamese typography (Noto Serif Display) + visual refinement + 6-viewport QA', () => {
  test('public & admin screens render Noto Serif Display with zero fallback, NFC strings, zero 320px overflow, specimen & 6-viewport screenshots', async ({
    browser,
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    fs.mkdirSync(AFTER_DIR, { recursive: true });
    const village = await getFirstVillage(request);

    // 1. Landing page: font checks, CDP platform font check, NFC check, specimen, 6-viewport screenshots
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/lang/${village.slug}/dong-gop`);
    const heroH1 = page.locator('.contrib-hero__title');
    await expect(heroH1).toContainText('Kể cho chúng tôi về', { timeout: 25_000 });
    await waitForFonts(page);

    // Explicitly trigger loading of Noto Serif Display Vietnamese glyphs & verify document.fonts.check
    const vietnameseProbe = 'ẩẫậềểễệổỗộờởỡợừửữựỳỷỹỵđ';
    await page.evaluate((text) => document.fonts.load('700 40px "Noto Serif Display"', text), vietnameseProbe);
    const fontsReady = await page.evaluate(
      (text) => document.fonts.check('700 40px "Noto Serif Display"', text),
      vietnameseProbe,
    );
    expect(fontsReady).toBe(true);

    // Hero h1 text must be NFC
    const heroText = (await heroH1.innerText()).trim();
    expect(heroText).toBe(heroText.normalize('NFC'));

    // CDP platform font check: hero h1 & chooser h2 must use ONLY "Noto Serif Display" (no fallback)
    const heroFonts = await getPlatformFontsForSelector(page, '.contrib-hero__title');
    const chooserFonts = await getPlatformFontsForSelector(page, '.contrib-chooser__title');
    expect(heroFonts.length).toBeGreaterThan(0);
    expect(chooserFonts.length).toBeGreaterThan(0);
    for (const family of [...heroFonts, ...chooserFonts]) {
      expect(family).toBe('Noto Serif Display');
    }

    // Capture 6-viewport landing screenshots & assert zero overflow at all widths (incl. 320px)
    for (const vp of PUBLIC_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await waitForFonts(page);
      await assertNoHorizontalOverflow(page, `landing-${vp.label}`);
      await page.screenshot({ path: path.join(AFTER_DIR, `landing-${vp.label}.png`), fullPage: true });
    }

    // Specimen screenshot rendered in real app CSS context (test-only injected node, removed right after)
    await page.evaluate(() => {
      const container = document.createElement('section');
      container.id = 'at4121-specimen';
      container.style.cssText =
        'position:fixed;inset:0;z-index:99999;overflow:auto;background:var(--color-background);padding:2rem clamp(1rem,3vw,2.5rem);color:var(--color-on-surface);';
      container.innerHTML = `
        <div style="max-width:1040px;margin:0 auto;display:flex;flex-direction:column;gap:1.25rem;">
          <p style="margin:0;font-size:var(--text-xs);font-weight:700;color:var(--gold-deep);">Kiểm chứng dấu tiếng Việt — Noto Serif Display + Be Vietnam Pro</p>
          <h1 style="margin:0;font-family:var(--font-display);font-size:var(--text-h1);font-weight:700;line-height:var(--leading-display);letter-spacing:var(--tracking-display);color:var(--color-primary);">
            Kể cho chúng tôi về làng Chuông
          </h1>
          <h2 style="margin:0;font-family:var(--font-display);font-size:var(--text-h2);font-weight:600;line-height:var(--leading-heading);letter-spacing:var(--tracking-display);color:var(--color-primary);">
            Chọn chủ đề bạn muốn kể
          </h2>
          <h3 style="margin:0;font-family:var(--font-display);font-size:var(--text-h3);font-weight:600;line-height:var(--leading-heading);color:var(--color-primary);">
            Đình, chùa, miếu, nhà thờ họ
          </h3>
          <p style="margin:0;font-family:var(--font-sans);font-size:var(--text-body-lg);line-height:var(--leading-body);color:var(--color-on-surface);">
            Lễ hội rước nước, hát ả đào, ẩm thực Đồng bằng sông Hồng
          </p>
          <label style="display:block;font-family:var(--font-sans);font-size:0.96rem;font-weight:600;line-height:1.45;color:var(--color-on-surface);">
            Nhãn trường: Lễ hội rước nước, hát ả đào, ẩm thực Đồng bằng sông Hồng
          </label>
          <div style="padding:1rem 1.25rem;background:var(--color-panel);border:1px solid var(--color-outline-variant);border-top:2px solid var(--gold);border-radius:var(--radius-sm);">
            <p style="margin:0 0 0.5rem;font-size:var(--text-sm);font-weight:700;color:var(--color-on-surface-variant);">Hàng kiểm thử dấu kép (Display 700 / 600 &amp; Sans 400 / 600)</p>
            <p style="margin:0 0 0.65rem;font-family:var(--font-display);font-size:2rem;font-weight:700;line-height:1.35;color:var(--color-primary);">
              Ầ Ấ Ẩ Ẫ Ậ ằ ắ ẳ ẵ ặ ề ế ể ễ ệ ồ ố ổ ỗ ộ ờ ớ ở ỡ ợ ừ ứ ử ữ ự ỳ ý ỷ ỹ ỵ
            </p>
            <p style="margin:0 0 0.65rem;font-family:var(--font-display);font-size:1.5rem;font-weight:600;line-height:1.35;color:var(--color-on-surface);">
              Ầ Ấ Ẩ Ẫ Ậ ằ ắ ẳ ẵ ặ ề ế ể ễ ệ ồ ố ổ ỗ ộ ờ ớ ở ỡ ợ ừ ứ ử ữ ự ỳ ý ỷ ỹ ỵ
            </p>
            <p style="margin:0;font-family:var(--font-sans);font-size:1.05rem;font-weight:500;line-height:1.6;color:var(--color-on-surface);">
              Ầ Ấ Ẩ Ẫ Ậ ằ ắ ẳ ẵ ặ ề ế ể ễ ệ ồ ố ổ ỗ ộ ờ ớ ở ỡ ợ ừ ứ ử ữ ự ỳ ý ỷ ỹ ỵ
            </p>
          </div>
        </div>
      `;
      document.body.appendChild(container);
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await waitForFonts(page);
    await page.screenshot({ path: path.join(AFTER_DIR, 'specimen-1440.png'), fullPage: false });
    await page.setViewportSize({ width: 375, height: 812 });
    await waitForFonts(page);
    await page.screenshot({ path: path.join(AFTER_DIR, 'specimen-375.png'), fullPage: false });
    await page.evaluate(() => document.getElementById('at4121-specimen')?.remove());

    // 2. Start page (contributor info) across 6 viewports
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.contrib-panel[data-group-key="my_thuat"]').click();
    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop/moi/my_thuat$`));
    for (const vp of PUBLIC_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await waitForFonts(page);
      await assertNoHorizontalOverflow(page, `start-${vp.label}`);
      await page.screenshot({ path: path.join(AFTER_DIR, `start-${vp.label}.png`), fullPage: true });
    }

    // Start error state (unchecked consent) + create contribution
    await page.setViewportSize({ width: 1440, height: 900 });
    const recordTitle = 'Hoành phi sơn son thếp vàng đình làng — AT-41-21';
    await page.locator('#contrib-start-title').fill(recordTitle);
    await page.locator('#contrib-start-name').fill('Nguyễn Văn An');
    await page.locator('#contrib-start-contact').fill('0912 345 678');
    await page.getByRole('button', { name: 'Bắt đầu điền thông tin' }).click();
    await expect(page.locator('#contrib-start-consent-err')).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(AFTER_DIR, 'start-error-1440.png'), fullPage: true });

    await page.locator('#contrib-start-consent').check();
    await page.getByRole('button', { name: 'Bắt đầu điền thông tin' }).click();
    await expect(page).toHaveURL(new RegExp(`/lang/${village.slug}/dong-gop/ho-so/[0-9a-f-]+$`));
    const wizardUrl = page.url();
    const recordId = wizardUrl.split('/').pop()!;
    await expect(page.locator('#contrib-record-title')).toBeVisible({ timeout: 25_000 });

    // 3. Wizard step 1 (with evidence upload) across 6 viewports
    await page.locator('#survey-field-anh_my_thuat').setInputFiles({
      name: 'hoanh-phi-dinh-lang.png',
      mimeType: 'image/png',
      buffer: createValidPngBuffer(),
    });
    await expect(page.locator('.survey-media__caption', { hasText: 'hoanh-phi-dinh-lang.png' })).toBeVisible();
    await page.getByLabel('Công trình tôn giáo tín ngưỡng').check();
    await page.locator('#survey-field-vi_tri_ban_do').fill('20.825909');
    await page.locator('#survey-field-vi_tri_ban_do-lng').fill('105.810058');

    for (const vp of PUBLIC_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate(() => window.scrollTo(0, 0));
      await waitForFonts(page);
      await page.waitForTimeout(120);
      await assertNoHorizontalOverflow(page, `wizard-${vp.label}`);
      await page.screenshot({ path: path.join(AFTER_DIR, `wizard-${vp.label}.png`), fullPage: false });
    }

    // Check Step 2 at 320px (all 3 actionbar buttons visible) for zero overflow
    await page.setViewportSize({ width: 320, height: 568 });
    await page.getByRole('button', { name: 'Phần tiếp theo' }).click();
    await expect(page.getByRole('heading', { name: 'Phân loại đối tượng mỹ thuật' })).toBeVisible();
    await assertNoHorizontalOverflow(page, 'wizard-step2-320');

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByLabel('Hội họa').check();
    await page.getByLabel('Tranh thờ').check();
    await page.getByRole('button', { name: 'Phần tiếp theo' }).click();
    await page.getByRole('button', { name: 'Xem lại trước khi gửi' }).click();
    await expect(page.getByRole('heading', { name: 'Tóm tắt hồ sơ của bạn' })).toBeVisible();

    // 4. Review step across 6 viewports
    for (const vp of PUBLIC_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await waitForFonts(page);
      await assertNoHorizontalOverflow(page, `review-${vp.label}`);
      await page.screenshot({ path: path.join(AFTER_DIR, `review-${vp.label}.png`), fullPage: true });
    }

    // 5. Submit -> Success screen across 6 viewports
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Gửi hồ sơ' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Gửi hồ sơ' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Cảm ơn bạn! Thông tin đã được gửi tới Ban quản lý.',
    );
    for (const vp of PUBLIC_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await waitForFonts(page);
      await assertNoHorizontalOverflow(page, `success-${vp.label}`);
      await page.screenshot({ path: path.join(AFTER_DIR, `success-${vp.label}.png`), fullPage: true });
    }

    // 6. Session-ended screen in fresh browser context across 6 viewports
    const freshCtx = await browser.newContext({ locale: 'vi-VN' });
    try {
      const freshPage = await freshCtx.newPage();
      await freshPage.setViewportSize({ width: 1440, height: 900 });
      await freshPage.goto(wizardUrl);
      await expect(freshPage.getByRole('heading', { name: 'Phiên đóng góp đã kết thúc' })).toBeVisible();
      for (const vp of PUBLIC_VIEWPORTS) {
        await freshPage.setViewportSize({ width: vp.width, height: vp.height });
        await waitForFonts(freshPage);
        await assertNoHorizontalOverflow(freshPage, `session-ended-${vp.label}`);
        await freshPage.screenshot({ path: path.join(AFTER_DIR, `session-ended-${vp.label}.png`), fullPage: true });
      }
    } finally {
      await freshCtx.close();
    }

    // 7. Admin screens (1440, 768, 375): list, review/edit, category picker, return dialog
    const adminRec = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      title: 'Đình cổ làng Chuông — hồ sơ kiểm thử chữ Việt',
      contributorName: 'Trần Thị Bình',
      contributorContact: '0912 345 678',
    });

    await authenticatePage(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/admin/surveys');
    await expect(page.locator('.survey-table tbody tr', { hasText: adminRec.id ? 'Đình cổ làng Chuông' : recordId })).toBeVisible({
      timeout: 25_000,
    });

    // Verify no uppercase text-transform on admin table headers
    const thTransform = await page
      .locator('.survey-table th')
      .first()
      .evaluate((el) => getComputedStyle(el).textTransform);
    expect(thTransform).toBe('none');

    for (const vp of ADMIN_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await waitForFonts(page);
      await assertNoHorizontalOverflow(page, `admin-list-${vp.label}`);
      await page.screenshot({ path: path.join(AFTER_DIR, `admin-list-${vp.label}.png`), fullPage: false });
    }

    // Admin review/edit page
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/admin/surveys/${adminRec.id}`);
    await expect(page.locator('.survey-category-card')).toBeVisible({ timeout: 25_000 });

    const stepTransform = await page
      .locator('.survey-section-header__step')
      .evaluate((el) => getComputedStyle(el).textTransform);
    const panelDtTransform = await page
      .locator('.survey-panel-dl dt')
      .first()
      .evaluate((el) => getComputedStyle(el).textTransform);
    expect(stepTransform).toBe('none');
    expect(panelDtTransform).toBe('none');

    for (const vp of ADMIN_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate(() => window.scrollTo(0, 0));
      await waitForFonts(page);
      await page.waitForTimeout(120);
      await assertNoHorizontalOverflow(page, `admin-review-${vp.label}`);
      await page.screenshot({ path: path.join(AFTER_DIR, `admin-review-${vp.label}.png`), fullPage: false });
    }

    // Category picker dialog (1440, 768, 375)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.survey-category-card').getByRole('button', { name: 'Chọn danh mục' }).click();
    const catDialog = page.getByRole('dialog', { name: /danh mục tài nguyên/i });
    await expect(catDialog).toBeVisible();
    for (const vp of ADMIN_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await waitForFonts(page);
      await assertNoHorizontalOverflow(page, `category-picker-${vp.label}`);
      await page.screenshot({ path: path.join(AFTER_DIR, `category-picker-${vp.label}.png`), fullPage: false });
    }
    await catDialog.getByRole('button', { name: 'Huỷ' }).click();
    await expect(catDialog).toHaveCount(0);

    // Review decision dialog (1440, 768, 375) — reject dialog on public record (AT-41-22 disables return on public)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.survey-review-panel').getByRole('button', { name: 'Từ chối', exact: true }).click();
    const reviewDialog = page.getByRole('dialog');
    await expect(reviewDialog).toBeVisible();
    for (const vp of ADMIN_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await waitForFonts(page);
      await assertNoHorizontalOverflow(page, `review-dialog-${vp.label}`);
      await page.screenshot({ path: path.join(AFTER_DIR, `review-dialog-${vp.label}.png`), fullPage: false });
    }
    await reviewDialog.getByRole('button', { name: 'Huỷ' }).click();
  });
});
