import fs from 'node:fs';
import path from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  API_BASE,
  apiLoginWithMfa,
  expect,
  nextTotpCodeForSecret,
  readOwnerCredentials,
  REPO_ROOT,
  test,
} from './fixtures';
import {
  createSyntheticPng,
  findVillageBySlug,
  getOrCreateWorkSeedActors,
} from './heritageWorksHelper';

const SCREENSHOT_DIR = path.join(REPO_ROOT, 'map-tour/test-results/work-admin');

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

async function loginStaffViaUi(
  page: Page,
  creds: { email: string; password: string; totpSecret: string },
  targetPath: string,
): Promise<void> {
  await page.goto('/admin/login');
  await expect(page.getByLabel('Email')).toBeVisible({ timeout: 15_000 });
  await page.getByLabel('Email').fill(creds.email);
  await page.getByLabel('Mật khẩu').fill(creds.password);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await expect(page.getByLabel('Mã xác thực (6 số)')).toBeVisible({ timeout: 10_000 });
  const code = await nextTotpCodeForSecret(creds.totpSecret);
  await page.getByLabel('Mã xác thực (6 số)').fill(code);
  await page.getByRole('button', { name: 'Xác nhận' }).click();
  await expect(page.getByTestId('admin-identity-bar')).toBeVisible({ timeout: 15_000 });
  await page.goto(targetPath);
}

async function createModeratorCredentials(
  request: APIRequestContext,
  ownerToken: string,
): Promise<{ email: string; password: string; totpSecret: string; accessToken: string }> {
  const suffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  const email = `admin.mod.${suffix}@e2e.local`;
  const password = `ModAdminPass#${suffix}!`;

  const regRes = await request.post(`${API_BASE}/v1/auth/register`, {
    data: {
      accountType: 'tourist',
      email,
      password,
      fullName: `Kiểm Duyệt Quản Trị ${suffix}`,
    },
  });
  expect(regRes.status()).toBe(202);
  const initialLogin = await apiLoginWithMfa(request, email, password);

  const grantRes = await request.post(`${API_BASE}/v1/users/${initialLogin.user.id}/admin-grants`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    data: {
      profileCode: 'CONTENT_MODERATOR',
      scopeType: 'global',
      reason: 'E2E moderator for AT-346-014',
    },
  });
  expect(grantRes.status()).toBe(201);

  const setupRes = await request.post(`${API_BASE}/v1/users/me/mfa/totp/setup`, {
    headers: { Authorization: `Bearer ${initialLogin.accessToken}` },
    data: { currentPassword: password },
  });
  expect(setupRes.status()).toBe(200);
  const { secretBase32 } = (await setupRes.json()) as { secretBase32: string };

  const confirmCode = await nextTotpCodeForSecret(secretBase32);
  const confirmRes = await request.post(`${API_BASE}/v1/users/me/mfa/totp/confirm`, {
    headers: { Authorization: `Bearer ${initialLogin.accessToken}` },
    data: { code: confirmCode },
  });
  expect(confirmRes.status()).toBe(200);

  const mfaLogin = await apiLoginWithMfa(request, email, password, secretBase32);
  return { email, password, totpSecret: secretBase32, accessToken: mfaLogin.accessToken };
}

test.describe('WP 3.4.6 — Admin UI end-to-end workflow (AT-346-014)', () => {
  test('import preview (keyboard smoke + mapping edit) -> draft edit -> upload -> self-review block -> return -> fix -> grant -> publish blocked -> publish -> public page + 1280/390 screenshots', async ({
    browser,
    request,
  }) => {
    test.setTimeout(150_000);
    const outDir = ensureScreenshotDir();

    const ownerCreds = readOwnerCredentials();
    const { ownerToken } = await getOrCreateWorkSeedActors(request);
    const modCreds = await createModeratorCredentials(request, ownerToken);
    const village = await findVillageBySlug(request, 'lang-uoc-le');

    const ownerContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'vi-VN',
    });
    const modContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'vi-VN',
    });
    const ownerPage = await ownerContext.newPage();
    const modPage = await modContext.newPage();

    try {
      // =========================================================================
      // 1. Owner/Editor logs into /admin/cong-trinh/nhap
      // =========================================================================
      await loginStaffViaUi(ownerPage, ownerCreds, '/admin/cong-trinh/nhap');
      await expect(ownerPage.getByTestId('admin-work-import-page')).toBeVisible({
        timeout: 15_000,
      });

      // Verify AdminNav shows "Hồ sơ công trình" (active item renders with aria-current="page")
      await expect(ownerPage.locator('#admin-nav-list').getByText('Hồ sơ công trình')).toBeVisible();

      const fixturePath = path.join(
        REPO_ROOT,
        'map-tour/server/test/fixtures/wp346/profileA.synthetic.xlsx',
      );
      await ownerPage.locator('#work-import-file').setInputFiles(fixturePath);
      await ownerPage.locator('#work-import-profile').selectOption('A');
      await ownerPage.locator('#work-import-sheet').fill('Kiến trúc công trình');
      await ownerPage.locator('#work-import-village').selectOption(village.id);
      await ownerPage.getByRole('button', { name: 'Phân tích & xem trước' }).click();

      // Verify quality report + muted survey prompts + preview groups
      await expect(ownerPage.getByTestId('import-quality-report')).toBeVisible({ timeout: 15_000 });
      await expect(ownerPage.getByTestId('import-survey-prompts')).toContainText(
        'Câu hỏi khảo sát (không công bố)',
      );
      await expect(ownerPage.getByTestId('import-preview-groups')).toBeVisible();

      // Keyboard-only smoke on import preview: Tab through mapping control and change E5 role -> cover
      const e5RoleSelect = ownerPage
        .getByTestId('import-item-E5')
        .getByRole('combobox', { name: /Vai trò tư liệu/ });
      await e5RoleSelect.focus();
      await ownerPage.keyboard.press('Tab');
      const focusedAfterTab = await ownerPage.evaluate(
        () => document.activeElement?.tagName.toLowerCase() ?? '',
      );
      expect(['input', 'select', 'button']).toContain(focusedAfterTab);

      await e5RoleSelect.selectOption('cover');
      await expect(ownerPage.getByText(/Đã cập nhật ánh xạ cho ô E5/)).toBeVisible({
        timeout: 10_000,
      });

      // Also exercise the "skip" checkbox on E8 (keeps shared Drive ID SYNTHETIC_08 free for panorama tests)
      const e8Skip = ownerPage.getByTestId('import-item-E8').locator('input[type="checkbox"]');
      await e8Skip.click();
      await expect(e8Skip).toBeChecked({ timeout: 10_000 });
      await expect(ownerPage.getByText(/Đã cập nhật ánh xạ cho ô E8/)).toBeVisible({
        timeout: 10_000,
      });

      // Commit with confirmation
      await ownerPage.getByRole('button', { name: /Ghi hồ sơ công trình/ }).click();
      await expect(ownerPage.getByTestId('import-confirm-box')).toBeVisible();
      await ownerPage
        .getByTestId('import-confirm-box')
        .getByRole('button', { name: 'Xác nhận' })
        .click();

      await expect(ownerPage.getByTestId('import-commit-result')).toBeVisible({ timeout: 15_000 });
      await ownerPage.getByRole('button', { name: 'Mở hồ sơ công trình' }).click();

      // =========================================================================
      // 2. Work Editor: verify original_text read-only next to verified_text + citation,
      //    upload a synthetic image on Media tab, verify separate availability & rights badges, submit
      // =========================================================================
      await expect(ownerPage.getByTestId('admin-work-detail-page')).toBeVisible({
        timeout: 15_000,
      });
      const workUrl = ownerPage.url();
      const workId = workUrl.split('/admin/cong-trinh/')[1].split('?')[0];

      const gtCard = ownerPage.getByTestId('section-editor-GT');
      await expect(gtCard.getByTestId('original-text-GT')).toContainText('Đình mẫu An Hòa');
      await gtCard
        .locator('textarea')
        .fill(
          'Đình mẫu An Hòa tại Làng Ước Lễ được khởi dựng vào thế kỷ XVIII, mang kiến trúc chữ Đinh truyền thống.',
        );
      await gtCard.locator('input[placeholder*="Hồ sơ kiểm kê"]').fill('Hồ sơ kiểm kê di tích 2024');
      await gtCard.getByRole('button', { name: 'Lưu thuyết minh' }).click();
      await expect(ownerPage.getByTestId('work-admin-notice')).toContainText(
        'Đã lưu văn bản thuyết minh',
      );

      // Switch to Tư liệu & Bản quyền tab and upload synthetic PNG master to first asset via UI
      await ownerPage.getByRole('tab', { name: 'Tư liệu & Bản quyền' }).click();
      await expect(ownerPage.getByTestId('work-media-tab')).toBeVisible();
      const firstAssetCard = ownerPage.locator('[data-testid^="media-asset-card-"]').first();
      await expect(firstAssetCard.getByTestId('asset-availability-badge')).toBeVisible();
      await expect(firstAssetCard.getByTestId('asset-rights-badge')).toContainText('Chờ duyệt quyền');

      const samplePng = createSyntheticPng(640, 480, [130, 100, 80]);
      await firstAssetCard.locator('input[type="file"]').setInputFiles({
        name: 'dinh-mau-goc.png',
        mimeType: 'image/png',
        buffer: samplePng,
      });
      await expect(firstAssetCard.getByTestId('asset-availability-badge')).toContainText(
        'Tệp gốc sẵn sàng',
        { timeout: 15_000 },
      );
      // Availability is now 'available' while rights remains 'pending' (never conflated!)
      await expect(firstAssetCard.getByTestId('asset-rights-badge')).toContainText('Chờ duyệt quyền');

      // Check Quality tab metrics with numerators/denominators
      await ownerPage.getByRole('tab', { name: 'Chất lượng & Lịch sử' }).click();
      await expect(ownerPage.getByTestId('work-quality-panel')).toBeVisible();
      await expect(ownerPage.getByTestId('quality-narratives')).toContainText('/');

      // Submit rev #1
      await ownerPage.getByRole('button', { name: 'Gửi duyệt' }).click();
      await expect(ownerPage.getByTestId('revision-locked-banner')).toBeVisible({ timeout: 10_000 });

      // =========================================================================
      // 3. Same editor/owner tries "Nhận kiểm duyệt" -> 403 self_review_forbidden message shown!
      // =========================================================================
      await ownerPage.getByRole('button', { name: 'Nhận kiểm duyệt' }).click();
      await expect(ownerPage.getByTestId('work-admin-error')).toContainText(
        'Không thể tự kiểm duyệt',
        { timeout: 10_000 },
      );

      // =========================================================================
      // 4. Moderator logs into /admin/cong-trinh/duyet -> starts review -> returns with reason
      // =========================================================================
      await loginStaffViaUi(modPage, modCreds, '/admin/cong-trinh/duyet');
      await expect(modPage.getByTestId('admin-review-queue-page')).toBeVisible({ timeout: 15_000 });
      await expect(modPage.getByTestId('review-queue-list')).toContainText('Kiến trúc công trình');
      await modPage
        .getByTestId('review-queue-list')
        .getByRole('button', { name: /Xem & kiểm duyệt/ })
        .first()
        .click();

      await expect(modPage.getByTestId('review-detail-panel')).toBeVisible({ timeout: 10_000 });
      await modPage
        .getByTestId('review-detail-panel')
        .getByRole('button', { name: 'Nhận kiểm duyệt' })
        .click();
      await expect(modPage.locator('#queue-decision-reason')).toBeVisible({ timeout: 10_000 });
      await modPage
        .locator('#queue-decision-reason')
        .fill('Vui lòng xác minh đủ thuyết minh các hạng mục và tải toàn bộ ảnh gốc.');
      await modPage.getByRole('button', { name: 'Trả lại' }).click();
      await expect(modPage.getByText(/Đã trả lại phiên bản/)).toBeVisible({ timeout: 10_000 });

      // =========================================================================
      // 5. Editor/Owner opens new draft (rev #2), completes remaining narratives & uploads all assets
      //    (keeping ONE asset rights_status='pending' to verify publication_blocked list!)
      // =========================================================================
      await ownerPage.reload();
      await expect(ownerPage.getByTestId('admin-work-detail-page')).toBeVisible({ timeout: 15_000 });
      await ownerPage.getByRole('button', { name: 'Mở bản nháp mới' }).click();
      await expect(ownerPage.getByTestId('open-revision-badge')).toContainText('#2: Bản nháp', {
        timeout: 10_000,
      });

      // Remediate all narratives & remaining media masters via admin APIs, leaving 1 asset pending
      const detRes = await request.get(`${API_BASE}/v1/works/${workId}/admin`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      expect(detRes.status()).toBe(200);
      const detBody = (await detRes.json()) as {
        narratives: Array<{ section_id: string; language: string; verified_text: string | null }>;
        mediaLinks: Array<{
          asset_id: string;
          asset_code: string;
          availability: string;
          rights_status: string;
        }>;
      };

      const remainingNarratives = detBody.narratives
        .filter((n) => !n.verified_text)
        .map((n) => ({
          sectionId: n.section_id,
          language: n.language,
          verifiedText: 'Nội dung thuyết minh đã được biên tập và kiểm chứng đầy đủ.',
        }));
      if (remainingNarratives.length > 0) {
        const pRes = await request.patch(`${API_BASE}/v1/works/${workId}/draft`, {
          headers: { Authorization: `Bearer ${ownerToken}` },
          data: { narratives: remainingNarratives },
        });
        expect(pRes.status()).toBe(200);
      }

      const uniqueAssets = [...new Map(detBody.mediaLinks.map((l) => [l.asset_id, l])).values()];
      const pendingAsset = uniqueAssets[0];
      for (let i = 0; i < uniqueAssets.length; i += 1) {
        const a = uniqueAssets[i];
        if (a.availability !== 'available') {
          const upRes = await request.post(`${API_BASE}/v1/media-assets/${a.asset_id}/versions`, {
            headers: { Authorization: `Bearer ${ownerToken}` },
            multipart: {
              file: {
                name: `asset-${i + 1}.png`,
                mimeType: 'image/png',
                buffer: createSyntheticPng(640, 480, [100 + i * 7, 110, 90]),
              },
            },
          });
          expect(upRes.status()).toBe(201);
        }
        const metaRes = await request.patch(`${API_BASE}/v1/media-assets/${a.asset_id}`, {
          headers: { Authorization: `Bearer ${ownerToken}` },
          data: {
            title: `Ảnh công trình #${i + 1}`,
            alt_text: `Ảnh tư liệu kiến trúc số ${i + 1}`,
            creator: 'Đoàn khảo sát Di sản Hà Nội',
            rights_holder: 'Sở Văn hóa Hà Nội',
            license: 'CC-BY-4.0',
            // Keep the very first asset 'pending' so Owner's first Publish attempt shows publication_blocked!
            ...(a.asset_id !== pendingAsset.asset_id ? { rights_status: 'granted' } : {}),
          },
        });
        expect(metaRes.status()).toBe(200);
      }

      // Submit rev #2 via UI
      await ownerPage.reload();
      await ownerPage.getByRole('button', { name: 'Gửi duyệt' }).click();
      await expect(ownerPage.getByTestId('open-revision-badge')).toContainText('#2: Chờ duyệt', {
        timeout: 10_000,
      });

      // =========================================================================
      // 6. Moderator reviews & approves rev #2 (sees warning), Owner hits publish_blocked,
      //    Moderator grants rights via UI, Owner publishes -> Public page reachable!
      // =========================================================================
      await modPage.goto('/admin/cong-trinh/duyet');
      await expect(modPage.getByTestId('review-queue-list')).toContainText('#2', {
        timeout: 15_000,
      });
      await modPage
        .getByTestId('review-queue-list')
        .getByRole('button', { name: /Xem & kiểm duyệt/ })
        .first()
        .click();
      await modPage
        .getByTestId('review-detail-panel')
        .getByRole('button', { name: 'Nhận kiểm duyệt' })
        .click();
      await modPage.getByRole('button', { name: 'Duyệt', exact: true }).click();
      await expect(modPage.getByTestId('approve-warnings')).toBeVisible({ timeout: 10_000 });
      // Moderator does NOT have resource.P -> Công bố button is NOT shown
      await expect(modPage.getByRole('button', { name: /^Công bố/ })).toHaveCount(0);

      // Owner attempts publish -> blocked with publication-violations list!
      await ownerPage.reload();
      await expect(ownerPage.getByRole('button', { name: 'Công bố hồ sơ' })).toBeVisible({
        timeout: 10_000,
      });
      await ownerPage.getByRole('button', { name: 'Công bố hồ sơ' }).click();
      await expect(ownerPage.getByTestId('publication-violations')).toBeVisible({
        timeout: 10_000,
      });
      await expect(ownerPage.getByTestId('publication-violations')).toContainText(
        pendingAsset.asset_code,
      );

      // Capture 1280x800 and 390x844 screenshots of admin work detail (with violations panel)
      await assertNoHorizontalOverflow(ownerPage, 'work-admin-1280');
      await ownerPage.screenshot({
        path: path.join(outDir, 'work-admin-1280.png'),
        fullPage: true,
      });
      await ownerPage.setViewportSize({ width: 390, height: 844 });
      await ownerPage.waitForTimeout(200);
      await assertNoHorizontalOverflow(ownerPage, 'work-admin-390');
      await ownerPage.screenshot({
        path: path.join(outDir, 'work-admin-390.png'),
        fullPage: true,
      });
      await ownerPage.setViewportSize({ width: 1280, height: 800 });

      // Moderator opens Media tab on the work and grants rights on the pending asset via UI
      await modPage.goto(`/admin/cong-trinh/${workId}?tab=media`);
      const pendingCard = modPage.getByTestId(`media-asset-card-${pendingAsset.asset_code}`);
      await expect(pendingCard).toBeVisible({ timeout: 15_000 });
      await pendingCard.locator('select').selectOption('granted');
      await expect(pendingCard.getByTestId('asset-rights-badge')).toContainText(
        'Đã cấp quyền công khai',
        { timeout: 10_000 },
      );

      // Owner clicks "Công bố hồ sơ" -> succeeds!
      await ownerPage.getByRole('button', { name: 'Công bố hồ sơ' }).click();
      await expect(ownerPage.getByTestId('public-work-link')).toBeVisible({ timeout: 15_000 });

      // Verify public page is reachable and displays published content!
      await ownerPage.getByTestId('public-work-link').click();
      await expect(ownerPage).toHaveURL(new RegExp(`/lang/${village.slug}/cong-trinh/${workId}`));
      await expect(ownerPage.getByTestId('work-profile-page')).toBeVisible({ timeout: 15_000 });
      await expect(ownerPage.getByTestId('work-general-intro')).toContainText(
        'Đình mẫu An Hòa tại Làng Ước Lễ',
      );
    } finally {
      await ownerContext.close();
      await modContext.close();
    }
  });
});
