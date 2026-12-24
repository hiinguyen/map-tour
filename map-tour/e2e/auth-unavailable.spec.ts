import type { Page } from '@playwright/test';
import { expect, getFirstVillage, test } from './fixtures';

const PANEL_TITLE = 'Khu vực nội bộ';
const PANEL_TEXT =
  'Chức năng đăng nhập và quản trị hiện chỉ sử dụng nội bộ. Vui lòng quay lại trang chủ để tiếp tục tham quan.';

const VIEWPORTS = [
  { name: 'desktop-1280', width: 1280, height: 800 },
  { name: 'mobile-390', width: 390, height: 844 },
] as const;

const BLOCKED_ROUTES = [
  '/dang-nhap',
  '/dang-ky',
  '/admin/login',
  '/admin/resources',
  '/tai-khoan',
  '/tai-khoan/bao-mat',
  '/quan-ly/to-chuc',
  '/admin',
  '/admin/surveys',
  '/admin/data',
  '/admin/users',
  '/admin/nonexistent',
] as const;

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${label}: scrollWidth (${metrics.scrollWidth}) must not exceed clientWidth (${metrics.clientWidth})`,
  ).toBeLessThanOrEqual(metrics.clientWidth);
}

test.describe('AT-REL-02: Auth unavailable mode (GET /api/v1/auth/config -> 403)', () => {
  for (const viewport of VIEWPORTS) {
    test(`blocks auth/admin surfaces with zero inputs & keeps public site + 4.1 contribution working at ${viewport.width}px`, async ({
      browser,
      request,
      adminKey,
    }) => {
      test.setTimeout(120_000);
      const village = await getFirstVillage(request);

      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
      });

      // Seed both a legacy key in sessionStorage and a CSRF cookie before page scripts run:
      // neither may bypass the gate, trigger /refresh, or send x-admin-key in unavailable mode.
      await context.addInitScript((key: string) => {
        window.sessionStorage.setItem('map-tour-admin-key', key);
      }, adminKey);
      await context.addCookies([
        {
          name: 'mt_csrf',
          value: 'e2e-stale-csrf-token',
          url: 'http://127.0.0.1:5173',
        },
      ]);

      const page = await context.newPage();

      const forbiddenAuthRequests: string[] = [];
      const legacyKeyHeaderRequests: string[] = [];
      page.on('request', (req) => {
        const url = req.url();
        if (/\/api\/v1\/auth\/(login|refresh|register|mfa\/verify)/.test(url)) {
          forbiddenAuthRequests.push(`${req.method()} ${url}`);
        }
        if (req.headers()['x-admin-key']) {
          legacyKeyHeaderRequests.push(`${req.method()} ${url}`);
        }
      });

      // Simulate Nginx returning 403 for /api/v1/auth/config on public HTTP
      await page.route('**/api/v1/auth/config', async (route) => {
        await route.fulfill({
          status: 403,
          contentType: 'text/html',
          body: '<html><body>403 Forbidden</body></html>',
        });
      });

      try {
        // 1. Portal homepage: renders villages and has NO "Đăng nhập" button or account menu
        await page.goto('/');
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(page.locator('.portal__header')).not.toContainText('Đăng nhập');
        await expect(page.locator('.account-menu')).toHaveCount(0);
        await assertNoHorizontalOverflow(page, `${viewport.name} /`);

        // 2. Every auth, account, gov, and admin route shows ONE neutral panel with 0 inputs
        for (const routePath of BLOCKED_ROUTES) {
          await page.goto(routePath);
          const panel = page.getByTestId('auth-unavailable-panel');
          await expect(panel, `${viewport.name} ${routePath}: neutral panel visible`).toBeVisible();
          await expect(panel.getByRole('heading', { name: PANEL_TITLE })).toBeVisible();
          await expect(panel).toContainText(PANEL_TEXT);
          await expect(panel.getByRole('link', { name: 'Về trang chủ' })).toBeVisible();
          await expect(
            page.locator('input'),
            `${viewport.name} ${routePath}: zero <input> elements`,
          ).toHaveCount(0);
          await expect(page.locator('.account-menu')).toHaveCount(0);
          await assertNoHorizontalOverflow(page, `${viewport.name} ${routePath}`);
        }

        // Verify "Về trang chủ" link navigates cleanly back to /
        await page.getByTestId('auth-unavailable-panel').getByRole('link', { name: 'Về trang chủ' }).click();
        await expect(page).toHaveURL(/\/$/);

        // 3. Village page + map page render with NO "Đăng nhập" in NavBar header
        await page.goto(`/lang/${village.slug}`);
        await expect(page.locator('.nav-bar')).toBeVisible();
        await expect(page.locator('.nav-bar')).not.toContainText('Đăng nhập');
        await expect(page.locator('.account-menu')).toHaveCount(0);
        await assertNoHorizontalOverflow(page, `${viewport.name} /lang/${village.slug}`);

        await page.goto(`/lang/${village.slug}/map`);
        await expect(page.locator('.map-page')).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Điểm tham quan' })).toBeVisible();
        await expect(page.locator('.app__map')).toBeVisible();
        await expect(page.locator('.nav-bar')).not.toContainText('Đăng nhập');
        await assertNoHorizontalOverflow(page, `${viewport.name} /lang/${village.slug}/map`);

        // 4. Anonymous 4.1 contribution wizard still creates a record cleanly
        await page.goto(`/lang/${village.slug}/dong-gop/moi/san_pham`);
        await expect(page.getByRole('heading', { name: 'Về người gửi và hồ sơ mới' })).toBeVisible();
        await page.locator('#contrib-start-title').fill(`Đóng góp ẩn danh HTTP ${viewport.width}`);
        await page.locator('#contrib-start-name').fill('Người Dân Tham Quan');
        await page.locator('#contrib-start-contact').fill('0912345678');
        await page.locator('#contrib-start-consent').check();
        await page.getByRole('button', { name: 'Bắt đầu điền thông tin' }).click();
        await expect(page).toHaveURL(
          new RegExp(`/lang/${village.slug}/dong-gop/ho-so/[0-9a-f-]+$`),
          { timeout: 15_000 },
        );

        // 5. Security invariants: zero calls to /api/v1/auth/login|refresh|... and zero x-admin-key headers
        expect(forbiddenAuthRequests).toEqual([]);
        expect(legacyKeyHeaderRequests).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  test('shows loading state with zero form/input flash while /api/v1/auth/config is still pending', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    let releaseConfig!: () => void;
    const configGate = new Promise<void>((resolve) => {
      releaseConfig = resolve;
    });

    await page.route('**/api/v1/auth/config', async (route) => {
      await configGate;
      await route.fulfill({ status: 403, body: 'Forbidden' });
    });

    try {
      await page.goto('/dang-nhap', { waitUntil: 'domcontentloaded' });
      // While authAvailable === null, loading state is shown and 0 inputs are rendered (no form flash)
      await expect(page.locator('.survey-state')).toBeVisible();
      await expect(page.locator('input')).toHaveCount(0);

      releaseConfig();

      // Once 403 arrives, transitions directly to the neutral panel with still 0 inputs
      await expect(page.getByTestId('auth-unavailable-panel')).toBeVisible();
      await expect(page.locator('input')).toHaveCount(0);
    } finally {
      releaseConfig();
      await context.close();
    }
  });
});
