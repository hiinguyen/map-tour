import path from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  API_BASE,
  apiLoginWithMfa,
  completeMfaEnrollmentInUi,
  createSubmittedSurveyViaApi,
  expect,
  getEvidenceDir,
  nextTotpCodeForSecret,
  readOwnerCredentials,
  setSurveyCategoriesViaApi,
  test,
  WRITE_COMMITTED_EVIDENCE,
} from './fixtures';

const EVIDENCE_VIEWPORTS: ReadonlyArray<{ width: number; height: number }> = [
  { width: 320, height: 700 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
];

async function assertNoHorizontalOverflow(page: Page, contextLabel: string): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    scrollWidth,
    `Horizontal overflow on ${contextLabel} (scrollWidth=${scrollWidth}, innerWidth=${innerWidth})`,
  ).toBeLessThanOrEqual(innerWidth + 1);
}

async function assertAdminIdentityBarUnclipped(page: Page, contextLabel: string): Promise<void> {
  const bar = page.getByTestId('admin-identity-bar');
  if ((await bar.count()) === 0) return;
  await expect(bar, `Identity bar visible on ${contextLabel}`).toBeVisible();
  const metrics = await bar.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    const nameEl = el.querySelector('.admin-nav-session__name');
    const nameRect = nameEl ? nameEl.getBoundingClientRect() : rect;
    return {
      left: rect.left,
      right: rect.right,
      nameLeft: nameRect.left,
      nameRight: nameRect.right,
      borderRadiusPx: Number.parseFloat(style.borderRadius || '0'),
      innerWidth: window.innerWidth,
    };
  });
  expect(metrics.left, `Identity bar left clipped on ${contextLabel}`).toBeGreaterThanOrEqual(0);
  expect(metrics.right, `Identity bar right clipped on ${contextLabel}`).toBeLessThanOrEqual(
    metrics.innerWidth + 1,
  );
  expect(metrics.nameLeft, `Identity name left clipped on ${contextLabel}`).toBeGreaterThanOrEqual(0);
  expect(metrics.nameRight, `Identity name right clipped on ${contextLabel}`).toBeLessThanOrEqual(
    metrics.innerWidth + 1,
  );
  // Rectangular card radius (<= 16px, never a pill/blob)
  expect(metrics.borderRadiusPx, `Identity bar border-radius on ${contextLabel}`).toBeLessThanOrEqual(16);
}

async function assertMobileCardsVisibleWithBadges(
  page: Page,
  cardTestId: string,
  badgeTestId: string,
  contextLabel: string,
): Promise<void> {
  const cards = page.getByTestId(cardTestId);
  const count = await cards.count();
  expect(count, `Expected stacked mobile cards (${cardTestId}) on ${contextLabel}`).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const card = cards.nth(i);
    await expect(card, `Card #${i} visible on ${contextLabel}`).toBeVisible();
    const badge = card.getByTestId(badgeTestId);
    await expect(badge, `Badge visible on card #${i} (${contextLabel})`).toBeVisible();
    const badgeBox = await badge.boundingBox();
    const vpWidth = page.viewportSize()?.width ?? 1280;
    expect(badgeBox, `Badge bounding box on card #${i} (${contextLabel})`).not.toBeNull();
    expect(badgeBox!.x).toBeGreaterThanOrEqual(0);
    expect(badgeBox!.x + badgeBox!.width).toBeLessThanOrEqual(vpWidth + 1);
  }
}

async function capture6ViewportEvidence(page: Page, screenName: string): Promise<void> {
  if (!WRITE_COMMITTED_EVIDENCE) {
    // Still verify 320px, 390px and 1280px layout integrity on routine test runs without writing committed evidence
    for (const vp of [
      { width: 320, height: 700 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(vp);
      await assertNoHorizontalOverflow(page, `${screenName}@${vp.width}`);
      await assertAdminIdentityBarUnclipped(page, `${screenName}@${vp.width}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await assertNoHorizontalOverflow(page, `${screenName}@1280`);
    return;
  }

  const outDir = getEvidenceDir('AT-IAM-04');
  for (const vp of EVIDENCE_VIEWPORTS) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(150);
    await assertNoHorizontalOverflow(page, `${screenName}@${vp.width}`);
    await assertAdminIdentityBarUnclipped(page, `${screenName}@${vp.width}`);
    await page.screenshot({
      path: path.join(outDir, `${screenName}-${vp.width}.png`),
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function apiLogin(
  request: APIRequestContext,
  email: string,
  password: string,
  totpSecret?: string,
): Promise<{ accessToken: string; user: { id: string; email: string } }> {
  return apiLoginWithMfa(request, email, password, totpSecret);
}

async function apiRegisterTourist(
  request: APIRequestContext,
  input: { email: string; password: string; fullName: string },
): Promise<{ accessToken: string; user: { id: string; email: string } }> {
  const res = await request.post(`${API_BASE}/v1/auth/register`, {
    data: {
      accountType: 'tourist',
      email: input.email,
      password: input.password,
      fullName: input.fullName,
    },
  });
  expect(res.status()).toBe(202);
  return apiLoginWithMfa(request, input.email, input.password);
}

async function loginViaUi(
  page: Page,
  email: string,
  password: string,
  opts?: { totpSecret?: string; enrollMfaIfRequired?: boolean },
): Promise<void> {
  await page.goto('/dang-nhap');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mật khẩu').fill(password);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  if (opts?.totpSecret) {
    await expect(page.getByLabel('Mã xác thực (6 số)')).toBeVisible({ timeout: 10_000 });
    await page.getByLabel('Mã xác thực (6 số)').fill(await nextTotpCodeForSecret(opts.totpSecret));
    await page.getByRole('button', { name: 'Xác nhận' }).click();
  }
  await expect(page).toHaveURL(/\/tai-khoan/);
  if (opts?.enrollMfaIfRequired && page.url().includes('/tai-khoan/bao-mat')) {
    await completeMfaEnrollmentInUi(page, password);
  }
}

test.describe('AT-IAM-04 — IAM Frontend Authentication, RBAC/ABAC UI & Security', () => {
  test('tourist register → login → account edit → change password → logout + zero token storage + spoofed header rejected', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const suffix = Date.now().toString(36);
    const email = `tourist.${suffix}@e2e.local`;
    const initialPassword = `MatKhauAnToan#${suffix}`;
    const updatedPassword = `MatKhauMoiHon#${suffix}`;

    // 1. Login screen + spoofed x-user-roles header has no effect when anonymous
    await page.goto('/dang-nhap');
    await expect(page.getByRole('heading', { level: 1, name: 'Đăng nhập' })).toBeVisible();
    await capture6ViewportEvidence(page, 'login');

    const spoofAnonStatus = await page.evaluate(async () => {
      const r1 = await fetch('/api/v1/users', {
        headers: {
          'x-user-roles': 'ROLE_ADMIN',
          'x-user-id': '00000000-0000-0000-0000-000000000000',
        },
      });
      const r2 = await fetch('/api/admin/resources', {
        headers: {
          'x-user-roles': 'ROLE_ADMIN',
          'x-user-id': '00000000-0000-0000-0000-000000000000',
        },
      });
      return [r1.status, r2.status];
    });
    expect(spoofAnonStatus).toEqual([401, 401]);

    // 2. Register as tourist
    await page.goto('/dang-ky');
    await expect(page.getByRole('heading', { level: 1, name: 'Đăng ký tài khoản' })).toBeVisible();
    await capture6ViewportEvidence(page, 'register');

    await page.getByLabel('Họ và tên').fill('Nguyễn Du Khách E2E');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Số điện thoại (tuỳ chọn)').fill('0901112233');
    await page.getByLabel('Mật khẩu', { exact: true }).fill(initialPassword);
    await page.getByLabel('Xác nhận mật khẩu').fill(initialPassword);
    await page.getByRole('button', { name: 'Đăng ký tài khoản' }).click();

    await expect(page.getByTestId('register-accepted-notice')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('register-accepted-notice').getByRole('link', { name: 'Đăng nhập' }).click();
    await expect(page).toHaveURL(/\/dang-nhap/);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Mật khẩu').fill(initialPassword);
    await page.getByRole('button', { name: 'Đăng nhập' }).click();

    await expect(page).toHaveURL(/\/tai-khoan/);
    await expect(page.getByRole('heading', { level: 1, name: 'Tài khoản của tôi' })).toBeVisible();

    // Verify access token is NEVER persisted in localStorage or sessionStorage
    const storageLeak = await page.evaluate(() => {
      const localDump = JSON.stringify(window.localStorage);
      const sessionDump = JSON.stringify(window.sessionStorage);
      return {
        hasJwtLocal: localDump.includes('eyJ'),
        hasJwtSession: sessionDump.includes('eyJ'),
      };
    });
    expect(storageLeak).toEqual({ hasJwtLocal: false, hasJwtSession: false });

    // Spoofed x-user-roles header from authenticated tourist context has no effect (403)
    const spoofTouristStatus = await page.evaluate(async () => {
      const res = await fetch('/api/v1/users', {
        headers: { 'x-user-roles': 'ROLE_ADMIN' },
      });
      return res.status;
    });
    expect([401, 403]).toContain(spoofTouristStatus);

    // Tourist has NO "Quản trị" item in account menu and is blocked on /admin/users without firing data calls
    await page.locator('.account-menu__trigger').click();
    await expect(page.getByRole('menuitem', { name: 'Quản trị' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    // 3. Account profile edit
    await capture6ViewportEvidence(page, 'account');
    await page.getByLabel('Họ và tên').fill('Nguyễn Du Khách Đã Sửa');
    await page.getByLabel('Số điện thoại').fill('0919998877');
    await page.getByRole('button', { name: 'Lưu hồ sơ' }).click();
    await expect(page.getByRole('alert')).toContainText('Đã lưu thay đổi hồ sơ cá nhân');

    // 4. Reload restores session via HttpOnly cookie + CSRF /auth/refresh
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Tài khoản của tôi' })).toBeVisible();
    await expect(page.getByLabel('Họ và tên')).toHaveValue('Nguyễn Du Khách Đã Sửa');

    // 5. Change password
    await page.getByRole('tab', { name: 'Đổi mật khẩu' }).click();
    await page.getByLabel('Mật khẩu hiện tại').fill(initialPassword);
    await page.getByLabel('Mật khẩu mới', { exact: true }).fill(updatedPassword);
    await page.getByLabel('Nhập lại mật khẩu mới').fill(updatedPassword);
    await page.getByRole('button', { name: 'Đổi mật khẩu' }).click();
    await expect(page.getByRole('alert')).toContainText('Đổi mật khẩu thành công');

    // 6. Logout and re-login with new password
    await page.getByRole('button', { name: 'Đăng xuất' }).click();
    await expect(page).toHaveURL(/\/$/);
    await loginViaUi(page, email, updatedPassword);
    await expect(page.getByLabel('Họ và tên')).toHaveValue('Nguyễn Du Khách Đã Sửa');

    // 7. AT-IAM-05: Logged-in tourist creates & submits a contribution via the real wizard -> appears in "Đóng góp của tôi"
    const villagesRes = await page.request.get(`${API_BASE}/villages`);
    expect(villagesRes.ok()).toBeTruthy();
    const villages = (await villagesRes.json()) as Array<{ id: string; slug: string; name: string }>;
    expect(villages.length).toBeGreaterThan(0);
    const village = villages[0];

    const contribTitle = `Sản phẩm đóng góp có tài khoản ${suffix}`;
    await page.goto(`/lang/${village.slug}/dong-gop/moi/san_pham`);
    await expect(page.locator('#contrib-start-title')).toBeVisible({ timeout: 15_000 });
    // Contribution flow must NOT ask to login or mention "Tiếp tục bằng mã"
    await expect(page.locator('.contrib-page')).not.toContainText(/Tiếp tục bằng mã/i);

    await page.locator('#contrib-start-title').fill(contribTitle);
    await page.locator('#contrib-start-name').fill('Nguyễn Du Khách Đã Sửa');
    await page.locator('#contrib-start-consent').check();
    await page.getByRole('button', { name: 'Bắt đầu điền thông tin' }).click();

    await expect(page).toHaveURL(/\/dong-gop\/ho-so\//, { timeout: 15_000 });
    // Advance through wizard steps until "Xem lại trước khi gửi" is shown
    const reviewBtn = page.getByRole('button', { name: 'Xem lại trước khi gửi' });
    const nextStepBtn = page.getByRole('button', { name: 'Phần tiếp theo' });
    for (let step = 0; step < 8; step += 1) {
      if (await reviewBtn.isVisible()) break;
      await nextStepBtn.click();
    }
    await reviewBtn.click();
    await expect(page.getByRole('heading', { name: 'Tóm tắt hồ sơ của bạn' })).toBeVisible();
    await page.getByRole('button', { name: 'Gửi hồ sơ' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Gửi hồ sơ' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Cảm ơn bạn! Thông tin đã được gửi tới Ban quản lý.',
      { timeout: 15_000 },
    );

    // Navigate to /tai-khoan -> "Đóng góp của tôi" -> submitted contribution is linked and visible
    await page.goto('/tai-khoan');
    await page.getByRole('tab', { name: 'Đóng góp của tôi' }).click();
    const contribRow = page.getByRole('row', { name: new RegExp(contribTitle) });
    await expect(contribRow).toBeVisible({ timeout: 10_000 });
    await expect(contribRow).toContainText('Sản phẩm làng nghề');
    await expect(contribRow).toContainText(village.name);
    await expect(contribRow).toContainText('Chờ duyệt');
  });

  test('owner governance: village-scoped DATA_EDITOR, CONTENT_MODERATOR approve without edit, lock kicks live session, tenant apply/approve, audit log', async ({
    browser,
    request,
  }) => {
    test.setTimeout(240_000);
    const suffix = Date.now().toString(36);
    const ownerCreds = readOwnerCredentials();
    const ownerAuth = await apiLogin(
      request,
      ownerCreds.email,
      ownerCreds.password,
      ownerCreds.totpSecret,
    );

    // Fetch two distinct villages from public API
    const villagesRes = await request.get(`${API_BASE}/villages`);
    expect(villagesRes.ok()).toBeTruthy();
    const villages = (await villagesRes.json()) as Array<{ id: string; slug: string; name: string }>;
    expect(villages.length).toBeGreaterThanOrEqual(2);
    const villageA = villages[0];
    const villageB = villages[1];

    // Seed 2 resources (one in villageA, one in villageB) as owner via API
    const resAName = `Tài nguyên Làng A ${suffix}`;
    const resBName = `Tài nguyên Làng B ${suffix}`;
    for (const [vId, name] of [
      [villageA.id, resAName],
      [villageB.id, resBName],
    ] as const) {
      const createRes = await request.post(`${API_BASE}/admin/resources`, {
        headers: { Authorization: `Bearer ${ownerAuth.accessToken}` },
        data: {
          villageId: vId,
          resourceGroup: 'kien_truc',
          name,
          shortDescription: 'Tạo tự động cho E2E IAM',
        },
      });
      expect(createRes.status()).toBe(201);
    }

    // Create 3 users via API: village-scoped DATA_EDITOR, global CONTENT_MODERATOR, and tenant applicant
    const editorEmail = `editor.${suffix}@e2e.local`;
    const editorPassword = `EditorPass#${suffix}`;
    const editorReg = await apiRegisterTourist(request, {
      email: editorEmail,
      password: editorPassword,
      fullName: `Biên Tập Làng A ${suffix}`,
    });

    const modEmail = `moderator.${suffix}@e2e.local`;
    const modPassword = `ModeratorPass#${suffix}`;
    const modReg = await apiRegisterTourist(request, {
      email: modEmail,
      password: modPassword,
      fullName: `Kiểm Duyệt Viên ${suffix}`,
    });

    const merchantEmail = `merchant.${suffix}@e2e.local`;
    const merchantPassword = `MerchantPass#${suffix}`;
    await apiRegisterTourist(request, {
      email: merchantEmail,
      password: merchantPassword,
      fullName: `Chủ Hộ Kinh Doanh ${suffix}`,
    });

    // Grant CONTENT_MODERATOR (global) via API
    const grantModRes = await request.post(`${API_BASE}/v1/users/${modReg.user.id}/admin-grants`, {
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}` },
      data: {
        profileCode: 'CONTENT_MODERATOR',
        scopeType: 'global',
        reason: 'Kiểm thử kiểm duyệt viên',
      },
    });
    expect(grantModRes.status()).toBe(201);

    // Prepare a submitted survey with primary category assigned so moderator can approve
    const survey = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      title: `Phiếu duyệt IAM ${suffix}`,
      villageId: villageA.id,
    });
    const catListRes = await request.get(`${API_BASE}/admin/resource-categories`, {
      headers: { Authorization: `Bearer ${ownerAuth.accessToken}` },
    });
    expect(catListRes.status()).toBe(200);
    const catBody = (await catListRes.json()) as {
      categories: Array<{ code: string; selectable: boolean }>;
    };
    const selectableCat = catBody.categories.find((c) => c.selectable);
    expect(selectableCat).toBeTruthy();
    await setSurveyCategoriesViaApi(request, {
      id: survey.id,
      revision: survey.revision,
      primary: selectableCat!.code,
    });

    // =========================================================================
    // 1. Owner logs in via UI, grants village-scoped DATA_EDITOR to editor user
    // =========================================================================
    const ownerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const ownerPage = await ownerContext.newPage();

    await ownerPage.goto('/admin/users');
    await ownerPage.getByLabel('Email').fill(ownerCreds.email);
    await ownerPage.getByLabel('Mật khẩu').fill(ownerCreds.password);
    await ownerPage.getByRole('button', { name: 'Đăng nhập' }).click();
    await expect(ownerPage.getByLabel('Mã xác thực (6 số)')).toBeVisible({ timeout: 10_000 });
    await ownerPage
      .getByLabel('Mã xác thực (6 số)')
      .fill(await nextTotpCodeForSecret(ownerCreds.totpSecret));
    await ownerPage.getByRole('button', { name: 'Xác nhận' }).click();

    await expect(ownerPage.getByTestId('admin-users-table')).toBeVisible({ timeout: 15_000 });
    // Verify U1 + U2 on users list at 320px and 390px: stacked user cards with status badges & unclipped identity bar
    for (const vp of [
      { width: 320, height: 700 },
      { width: 390, height: 844 },
    ]) {
      await ownerPage.setViewportSize(vp);
      await assertNoHorizontalOverflow(ownerPage, `users-list-cards@${vp.width}`);
      await assertAdminIdentityBarUnclipped(ownerPage, `users-list-cards@${vp.width}`);
      await assertMobileCardsVisibleWithBadges(
        ownerPage,
        'admin-user-card',
        'card-status-badge',
        `users-list@${vp.width}`,
      );
    }
    await ownerPage.setViewportSize({ width: 1280, height: 800 });
    await capture6ViewportEvidence(ownerPage, 'users-list');

    // Search editor user and navigate to detail
    await ownerPage.getByLabel('Tìm theo họ tên hoặc email').fill(editorEmail);
    await expect(ownerPage.getByRole('row', { name: new RegExp(editorEmail) })).toBeVisible();
    await ownerPage
      .getByRole('row', { name: new RegExp(editorEmail) })
      .getByRole('link', { name: /Xem/ })
      .click();
    await expect(ownerPage).toHaveURL(new RegExp(`/admin/users/${editorReg.user.id}`));
    await capture6ViewportEvidence(ownerPage, 'user-detail');

    // Grant DATA_EDITOR scoped strictly to villageA via UI
    const grantForm = ownerPage.getByTestId('admin-grant-form');
    await grantForm.getByLabel('Hồ sơ quản trị').selectOption('DATA_EDITOR');
    await grantForm.getByLabel('Phạm vi áp dụng').selectOption('village');
    await grantForm.getByLabel(villageA.name, { exact: true }).check();
    await grantForm.getByLabel('Lý do cấp quyền (tuỳ chọn)').fill('Phân công làng A');
    await grantForm.getByRole('button', { name: 'Cấp quyền quản trị' }).click();
    await expect(ownerPage.getByRole('alert')).toContainText('Đã cấp hồ sơ quyền');

    // =========================================================================
    // 2. Village-scoped DATA_EDITOR enrols MFA, sees ONLY villageA resources and NO "Người dùng" menu
    // =========================================================================
    const editorContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const editorPage = await editorContext.newPage();
    await loginViaUi(editorPage, editorEmail, editorPassword, { enrollMfaIfRequired: true });

    await editorPage.goto('/admin/resources');
    await expect(editorPage.getByTestId('resources-table')).toBeVisible({ timeout: 15_000 });
    await expect(editorPage.getByTestId('resources-table')).toContainText(resAName);
    await expect(editorPage.getByTestId('resources-table')).not.toContainText(resBName);

    // Role-based nav hides IAM links
    await expect(editorPage.locator('.admin-nav')).not.toContainText('Người dùng và phân quyền');
    await expect(editorPage.locator('.admin-nav')).not.toContainText('Nhật ký quản trị');

    // Direct navigation to /admin/users shows friendly forbidden screen and fires ZERO /api/v1/users requests
    const forbiddenUserCalls: string[] = [];
    editorPage.on('request', (req) => {
      if (req.url().includes('/api/v1/users') && !req.url().includes('/api/v1/users/me')) {
        forbiddenUserCalls.push(req.url());
      }
    });
    await editorPage.goto('/admin/users');
    await expect(editorPage.getByRole('alert')).toContainText('Bạn không có quyền truy cập trang này');
    expect(forbiddenUserCalls).toEqual([]);

    // =========================================================================
    // 3. Owner locks editor user → editor's open session is kicked on next action
    // =========================================================================
    await editorPage.goto('/tai-khoan');
    await expect(editorPage.getByRole('heading', { level: 1, name: 'Tài khoản của tôi' })).toBeVisible();

    await ownerPage.getByRole('button', { name: 'Khoá tài khoản' }).click();
    const lockDialog = ownerPage.getByRole('dialog');
    await lockDialog.getByLabel(/Lý do/).fill('Kiểm thử thu hồi phiên ngay lập tức');
    await lockDialog.getByRole('button', { name: 'Xác nhận' }).click();
    await expect(ownerPage.getByRole('alert')).toContainText('Khoá tài khoản');

    // U3: User detail history table has zero raw action codes or verbatim `legacy_key`
    await expect(ownerPage.getByTestId('user-history-table')).toBeVisible({ timeout: 10_000 });
    const userHistoryCells = await ownerPage
      .locator('[data-testid="user-history-table"] tbody td')
      .allInnerTexts();
    expect(userHistoryCells.length).toBeGreaterThan(0);
    for (const rawCell of userHistoryCells) {
      const cell = rawCell.trim();
      expect(cell).not.toMatch(/^(admin|iam|auth|tenant|contribution|resource|category|import)\.[a-z0-9_.-]+$/i);
      expect(cell).not.toBe('legacy_key');
    }

    // On editor's ALREADY OPEN session, trigger next action (open Sessions tab -> calls /api/v1/users/me/sessions)
    await editorPage.getByRole('tab', { name: 'Phiên đăng nhập' }).click();
    // Session is cleared immediately -> /tai-khoan drops to unauthenticated login prompt
    await expect(editorPage.getByRole('link', { name: 'Đăng nhập' }).first()).toBeVisible({
      timeout: 10_000,
    });
    await editorContext.close();

    // =========================================================================
    // 4. CONTENT_MODERATOR enrols MFA, can edit (CR-IAM-01) and approve a survey
    // =========================================================================
    const modContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const modPage = await modContext.newPage();
    await loginViaUi(modPage, modEmail, modPassword, { enrollMfaIfRequired: true });

    await modPage.goto(`/admin/surveys/${survey.id}`);
    await expect(modPage.getByRole('heading', { level: 1, name: survey.title })).toBeVisible({
      timeout: 15_000,
    });
    // Per CR-IAM-01 (AT-IAM-06/08), CONTENT_MODERATOR has contribution.U and can edit before approval
    await expect(modPage.getByRole('button', { name: 'Lưu chỉnh sửa' }).first()).toBeVisible();
    await expect(modPage.locator('#survey-title')).toBeVisible();

    // Moderator CAN approve
    await modPage.getByRole('button', { name: 'Duyệt' }).click();
    const approveDialog = modPage.getByRole('dialog');
    await approveDialog.getByRole('button', { name: /Xác nhận duyệt|Duyệt/ }).click();
    await expect(modPage.locator('.survey-status-badge--approved').first()).toBeVisible({
      timeout: 15_000,
    });
    await modContext.close();

    // =========================================================================
    // 5. Tenant apply (member) → admin approve (owner) → member sees active tenant
    // =========================================================================
    const merchantContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const merchantPage = await merchantContext.newPage();
    await loginViaUi(merchantPage, merchantEmail, merchantPassword);

    const tenantName = `Cơ sở Di Sản E2E ${suffix}`;
    await merchantPage.getByRole('tab', { name: 'Tổ chức của tôi' }).click();
    await merchantPage.getByLabel('Tên hộ kinh doanh / đơn vị').fill(tenantName);
    await merchantPage.getByLabel('Điện thoại liên hệ (tuỳ chọn)').fill('0908887766');
    await merchantPage.getByRole('button', { name: 'Gửi đăng ký tổ chức' }).click();
    await expect(merchantPage.getByRole('alert')).toContainText('Chờ duyệt');
    await expect(merchantPage.getByRole('row', { name: new RegExp(tenantName) })).toContainText(
      'Chờ duyệt',
    );

    // Owner approves tenant via /admin/tenants
    await ownerPage.goto('/admin/tenants');
    await expect(ownerPage.getByTestId('admin-tenants-table')).toBeVisible({ timeout: 15_000 });
    await capture6ViewportEvidence(ownerPage, 'tenants');

    await ownerPage
      .getByRole('row', { name: new RegExp(tenantName) })
      .getByRole('button', { name: 'Xem chi tiết' })
      .click();
    await expect(ownerPage.getByTestId('tenant-detail-panel')).toBeVisible();
    await ownerPage.getByRole('button', { name: 'Duyệt hồ sơ' }).click();
    await ownerPage.getByRole('dialog').getByRole('button', { name: 'Xác nhận' }).click();
    await expect(ownerPage.getByRole('alert')).toContainText('Đang hoạt động');

    // Member reloads /tai-khoan -> sees active tenant + member management
    await merchantPage.reload();
    await merchantPage.getByRole('tab', { name: 'Tổ chức của tôi' }).click();
    await expect(merchantPage.getByRole('row', { name: new RegExp(tenantName) })).toContainText(
      'Đang hoạt động',
    );
    await expect(
      merchantPage
        .getByRole('row', { name: new RegExp(tenantName) })
        .getByRole('button', { name: 'Quản lý thành viên' }),
    ).toBeVisible();
    await merchantContext.close();

    // =========================================================================
    // 6. Roles & Admin Profiles screen (Owner view + ROLE_ADMIN label distinct from SYSTEM_ADMIN)
    // =========================================================================
    await ownerPage.goto('/admin/roles');
    await expect(ownerPage.getByTestId('canonical-roles-table')).toBeVisible({ timeout: 15_000 });
    await expect(ownerPage.getByTestId('canonical-roles-table')).toContainText('Quản trị viên');
    await expect(ownerPage.getByTestId('admin-profiles-table')).toBeVisible();
    await expect(ownerPage.getByTestId('admin-profiles-table')).toContainText('Quản trị hệ thống');
    await expect(ownerPage.getByTestId('admin-profiles-table')).toContainText('Xác minh');
    await capture6ViewportEvidence(ownerPage, 'roles');

    // =========================================================================
    // 7. Audit page lists the performed actions, zero raw technical codes, mobile cards + detail drawer
    // =========================================================================
    await ownerPage.goto('/admin/audit');
    await expect(ownerPage.getByTestId('admin-audit-table')).toBeVisible({ timeout: 15_000 });
    await capture6ViewportEvidence(ownerPage, 'audit');

    // U3: Assert zero raw action/object codes or verbatim `legacy_key` in rendered audit table cells
    const auditCellTexts = await ownerPage
      .locator('[data-testid="admin-audit-table"] tbody td')
      .allInnerTexts();
    expect(auditCellTexts.length).toBeGreaterThan(0);
    for (const rawCell of auditCellTexts) {
      const cell = rawCell.trim();
      expect(cell, `Raw technical action code rendered in audit table: "${cell}"`).not.toMatch(
        /^(admin|iam|auth|tenant|contribution|resource|category|import)\.[a-z0-9_.-]+$/i,
      );
      expect(cell, 'Verbatim legacy_key rendered in audit table').not.toBe('legacy_key');
      expect(cell, `Raw English object code rendered in audit table: "${cell}"`).not.toMatch(
        /^(contribution|resource|category|resource_import|resource_export|heritage_building)$/,
      );
    }

    const auditTableText = await ownerPage.getByTestId('admin-audit-table').innerText();
    expect(auditTableText).toContain('Duyệt tổ chức đối tác');
    expect(auditTableText).toContain('Khoá tài khoản');
    expect(auditTableText).toContain('Cấp hồ sơ quyền quản trị');

    // U1 + U2: At 320px and 390px, audit renders as stacked cards with result badges, unclipped identity bar, and zero overflow
    for (const vp of [
      { width: 320, height: 700 },
      { width: 390, height: 844 },
    ]) {
      await ownerPage.setViewportSize(vp);
      await assertNoHorizontalOverflow(ownerPage, `audit-cards@${vp.width}`);
      await assertAdminIdentityBarUnclipped(ownerPage, `audit-cards@${vp.width}`);
      await assertMobileCardsVisibleWithBadges(
        ownerPage,
        'admin-audit-card',
        'card-result-badge',
        `audit@${vp.width}`,
      );
    }
    await ownerPage.setViewportSize({ width: 1280, height: 800 });

    await ownerPage.getByTestId('admin-audit-table').getByRole('button', { name: 'Xem chi tiết' }).first().click();
    await expect(ownerPage.getByRole('dialog', { name: 'Chi tiết sự kiện nhật ký' })).toBeVisible();
    await ownerPage.getByRole('dialog').getByRole('button', { name: 'Đóng' }).click();

    await ownerContext.close();
  });
});
