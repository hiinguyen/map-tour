import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, REPO_ROOT, test } from './fixtures';
import { seedDraftOnlyWork, seedPublishedWorkViaRealApis } from './heritageWorksHelper';

const SCREENSHOT_DIR = path.join(REPO_ROOT, 'map-tour/test-results/work-profile');

function ensureScreenshotDir(): string {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  return SCREENSHOT_DIR;
}

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    scrollWidth,
    `Horizontal overflow on ${label}: scrollWidth=${scrollWidth} > clientWidth=${clientWidth}`,
  ).toBeLessThanOrEqual(clientWidth + 2);
}

test.describe('WP 3.4.6 — Public Work Profile Page E2E (AT-346-015: T14–T23, T25)', () => {
  test('T14/T15/T16/T17/T18/T20/T23/T25 + draft not-found + HeritageListPage link + 1280/390 screenshots', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const outDir = ensureScreenshotDir();

    // Seed published work WITHOUT panorama and WITHOUT geo (T18, T20) + a draft-only work
    const work = await seedPublishedWorkViaRealApis(request, {
      villageSlug: 'cu-da',
      includePanorama: false,
      includeGeo: false,
    });
    const draft = await seedDraftOnlyWork(request, 'cu-da');

    // 1. Draft-only work URL renders Not Found state (never leaks draft content)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/lang/${draft.villageSlug}/cong-trinh/${draft.workId}`);
    await expect(page.getByTestId('work-not-found')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('heading', { name: 'Không tìm thấy hồ sơ công trình' })).toBeVisible();

    // 2. HeritageListPage renders "Xem hồ sơ công trình" link for published work (DR-08)
    await page.goto(`/lang/${work.villageSlug}/di-san`);
    const pubStrip = page.getByTestId('heritage-published-works');
    await expect(pubStrip).toBeVisible({ timeout: 15_000 });
    const profileLink = pubStrip.getByRole('link', { name: 'Xem hồ sơ công trình' }).first();
    await expect(profileLink).toBeVisible();
    await profileLink.click();

    // 3. T14: Public Work Profile renders published data cleanly
    await expect(page).toHaveURL(new RegExp(`/lang/${work.villageSlug}/cong-trinh/${work.workId}`));
    await expect(page.getByTestId('work-profile-page')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('work-hero')).toBeVisible();
    await expect(page.getByTestId('work-general-intro')).toContainText('Đình mẫu An Hòa');
    await expect(page.getByTestId('work-general-intro')).toContainText(
      'Hồ sơ kiểm kê di tích kiến trúc Hà Nội, 2024',
    );
    await expect(page.getByTestId('work-metadata-panel')).toContainText(
      'Nhóm khảo sát Kiến trúc Hà Nội',
    );

    // 4. T18 & T20: NO "Xem 360°" button and NO "Xem bản đồ" button when neither exists
    await expect(page.getByRole('button', { name: 'Xem 360°' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Xem bản đồ' })).toHaveCount(0);
    await expect(page.getByTestId('work-map')).toHaveCount(0);

    // 5. T17 & T25: Shared image appears in Giới thiệu chung AND in Công trình -> Mái with distinct captions
    await expect(page.getByTestId('work-general-intro')).toContainText(work.introCaption);
    const buildingTab = page.getByRole('tab', { name: /Công trình/ });
    await buildingTab.click();
    await expect(page.getByTestId('work-sections-block')).toContainText(work.roofCaption);

    // Verify all rendered images have non-empty, non-filename alt text (MM-PUBLIC-11)
    const imgAlts = await page.locator('article.work-profile img').evaluateAll((imgs) =>
      imgs.map((img) => img.getAttribute('alt') ?? ''),
    );
    expect(imgAlts.length).toBeGreaterThan(0);
    for (const alt of imgAlts) {
      expect(alt.trim().length).toBeGreaterThan(0);
      expect(alt).not.toMatch(/\.(jpe?g|png|webp)$/i);
    }

    // 6. T15: Text-only section still displays verified narrative text even with zero media
    const textOnlyTab = page.getByRole('tab', { name: work.textOnlySectionTitle });
    await textOnlyTab.click();
    await expect(page.getByTestId('work-sections-block')).toContainText(
      'Nội dung văn bia ghi nhận quá trình trùng tu đình',
    );

    // 7. T16: Keyboard-only navigation through tabs -> gallery -> ImageViewer (focus trap + Esc restores focus)
    await buildingTab.focus();
    await page.keyboard.press('ArrowRight');
    const activeRoleAfterArrow = await page.evaluate(() =>
      document.activeElement?.getAttribute('role'),
    );
    expect(activeRoleAfterArrow).toBe('tab');

    // Return to Công trình tab via keyboard/click and open ImageViewer via Enter
    await buildingTab.click();
    const firstThumbBtn = page
      .getByTestId('work-sections-block')
      .locator('.work-gallery__thumb-btn')
      .first();
    await firstThumbBtn.focus();
    await page.keyboard.press('Enter');
    const imageViewer = page.getByTestId('work-image-viewer');
    await expect(imageViewer).toBeVisible();

    // Navigate inside ImageViewer with ArrowRight & verify Tab keeps focus trapped inside dialog
    await page.keyboard.press('ArrowRight');
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press('Tab');
      const insideDialog = await page.evaluate(() =>
        Boolean(document.activeElement?.closest('[data-testid="work-image-viewer"]')),
      );
      expect(insideDialog).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(imageViewer).toHaveCount(0);
    const focusRestored = await firstThumbBtn.evaluate((el) => document.activeElement === el);
    expect(focusRestored).toBe(true);

    // Verify >= 44px touch targets on primary interactive tabs/buttons
    const minTabHeight = await buildingTab.evaluate((el) => el.getBoundingClientRect().height);
    expect(minTabHeight).toBeGreaterThanOrEqual(44);

    // Capture 1280x800 desktop screenshot + overflow check
    await assertNoHorizontalOverflow(page, 'work-profile-1280');
    await page.screenshot({ path: path.join(outDir, 'work-profile-1280.png'), fullPage: true });

    // Capture 390x844 mobile screenshot + overflow check + collapsible metadata
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    await assertNoHorizontalOverflow(page, 'work-profile-390');
    await page.screenshot({ path: path.join(outDir, 'work-profile-390.png'), fullPage: true });

    // 8. T23: Route an image to 500 -> replacement tile with "Tải lại ảnh" -> reload succeeds!
    await page.setViewportSize({ width: 1280, height: 800 });
    let failNextRequest = true;
    const targetMediaUrlPattern = `**/api/v1/media/${work.sharedAssetId}/*`;
    await page.route(targetMediaUrlPattern, async (route) => {
      if (failNextRequest) {
        await route.fulfill({ status: 500, body: 'Simulated image failure' });
      } else {
        await route.continue();
      }
    });

    await page.reload();
    await expect(page.getByTestId('work-profile-page')).toBeVisible({ timeout: 15_000 });
    const failedTile = page.getByTestId('work-image-failed-tile').first();
    await expect(failedTile).toBeVisible({ timeout: 10_000 });
    const reloadImgBtn = failedTile.getByRole('button', { name: 'Tải lại ảnh' });
    await expect(reloadImgBtn).toBeVisible();

    failNextRequest = false;
    await reloadImgBtn.click();
    await expect(page.locator('.work-hero__img')).toBeVisible({ timeout: 10_000 });
    const loadedWidth = await page
      .locator('.work-hero__img')
      .evaluate((img: HTMLImageElement) => img.naturalWidth);
    expect(loadedWidth).toBeGreaterThan(0);
    await page.unroute(targetMediaUrlPattern);
  });

  test('T19/T20/T21/T22 — deferred 360° panorama load, drag/zoom, mobile bottom sheet, verified map & throttled hero LCP', async ({
    browser,
    request,
  }) => {
    test.setTimeout(120_000);
    const outDir = ensureScreenshotDir();

    // Seed published work WITH 2:1 panorama AND verified+public geo feature on ha-thai
    const richWork = await seedPublishedWorkViaRealApis(request, {
      villageSlug: 'ha-thai',
      includePanorama: true,
      includeGeo: true,
    });

    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'vi-VN',
    });
    const page = await context.newPage();

    try {
      // Track all script/module requests BEFORE clicking "Xem 360°" (T22)
      const psvRequestsBeforeClick: string[] = [];
      let clickedPanorama = false;
      page.on('request', (req) => {
        const url = req.url();
        if (
          !clickedPanorama &&
          (url.includes('photo-sphere-viewer') || url.includes('PanoramaViewer'))
        ) {
          psvRequestsBeforeClick.push(url);
        }
      });

      // Install PerformanceObserver for LCP before navigation + apply simulated 4G / 4x CPU throttling (T22)
      await page.addInitScript(() => {
        (window as unknown as { __lcpMs?: number }).__lcpMs = 0;
        const obs = new PerformanceObserver((list) => {
          const entries = list.getEntries();
          const last = entries[entries.length - 1];
          if (last) {
            (window as unknown as { __lcpMs?: number }).__lcpMs = Math.round(last.startTime);
          }
        });
        obs.observe({ type: 'largest-contentful-paint', buffered: true });
      });

      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 150,
        downloadThroughput: (1.6 * 1024 * 1024) / 8,
        uploadThroughput: (750 * 1024) / 8,
      });

      await page.goto(`/lang/${richWork.villageSlug}/cong-trinh/${richWork.workId}`);
      await expect(page.getByTestId('work-profile-page')).toBeVisible({ timeout: 45_000 });
      await expect(page.locator('.work-hero__img')).toBeVisible({ timeout: 25_000 });
      const simulatedLcpMs = await page.evaluate(
        () => (window as unknown as { __lcpMs?: number }).__lcpMs ?? 0,
      );
      console.info(
        `[AT-346-015 T22] Simulated throttled (4x CPU, 1.6 Mbps / 150 ms RTT) Hero LCP: ${simulatedLcpMs} ms (Playwright emulation, not a real device)`,
      );

      // Remove throttling for interactive checks
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });

      // T22: Assert NO Photo Sphere Viewer network request AND NO PSV DOM before click!
      expect(psvRequestsBeforeClick).toEqual([]);
      await expect(page.locator('.psv-container')).toHaveCount(0);

      // T20 positive: verified geo renders "Xem bản đồ" button and MapLibre canvas
      await expect(page.getByRole('button', { name: 'Xem bản đồ' })).toBeVisible();
      await expect(page.getByTestId('work-map')).toBeVisible();

      // T19: Click "Xem 360°" -> PanoramaViewer initializes on demand, supports drag & zoom
      const panoBtn = page.getByRole('button', { name: 'Xem 360°' });
      await expect(panoBtn).toBeVisible();
      clickedPanorama = true;
      await panoBtn.click();

      const panoSheet = page.getByTestId('work-panorama-sheet');
      await expect(panoSheet).toBeVisible({ timeout: 15_000 });
      const psvCanvas = panoSheet.locator('.psv-container canvas').first();
      await expect(psvCanvas).toBeVisible({ timeout: 15_000 });

      // Drag and zoom inside PSV canvas
      const box = await psvCanvas.boundingBox();
      expect(box).not.toBeNull();
      const cx = box!.x + box!.width / 2;
      const cy = box!.y + box!.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + 120, cy - 20, { steps: 6 });
      await page.mouse.up();
      await page.mouse.wheel(0, -180);
      await expect(psvCanvas).toBeVisible();

      // Esc closes panorama and restores focus
      await page.keyboard.press('Escape');
      await expect(panoSheet).toHaveCount(0);

      // T21: Mobile 390x844 bottom sheet
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(200);
      await assertNoHorizontalOverflow(page, 'work-rich-390');
      await panoBtn.click();
      await expect(panoSheet).toBeVisible({ timeout: 15_000 });
      const sheetBox = await panoSheet.boundingBox();
      expect(sheetBox).not.toBeNull();
      // Bottom-sheet layout: full viewport width and anchored to bottom edge
      expect(sheetBox!.width).toBeGreaterThanOrEqual(385);
      expect(sheetBox!.y + sheetBox!.height).toBeGreaterThanOrEqual(840);
      await page.screenshot({ path: path.join(outDir, 'work-panorama-390-bottomsheet.png') });
      await page.keyboard.press('Escape');
      await expect(panoSheet).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
