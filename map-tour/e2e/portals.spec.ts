import path from 'node:path';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import {
  API_BASE,
  apiLoginWithMfa,
  createSubmittedSurveyViaApi,
  expect,
  getEvidenceDir,
  nextTotpCodeForSecret,
  readOwnerCredentials,
  test,
  WRITE_COMMITTED_EVIDENCE,
} from './fixtures';

const PORTAL_VIEWPORTS: ReadonlyArray<{ width: number; height: number }> = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 375, height: 812 },
  { width: 320, height: 568 },
];

const MOBILE_MENU_VIEWPORTS: ReadonlyArray<{ width: number; height: number }> = [
  { width: 390, height: 844 },
  { width: 375, height: 812 },
  { width: 320, height: 568 },
];

async function assertNoHorizontalOverflow(page: Page, contextLabel: string): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    scrollWidth,
    `Horizontal overflow on ${contextLabel} (scrollWidth=${scrollWidth}, innerWidth=${innerWidth})`,
  ).toBeLessThanOrEqual(innerWidth);
}

async function assertCompactPublicHeader(
  page: Page,
  brandSelector: string,
  routeLabel: string,
): Promise<void> {
  for (const vp of MOBILE_MENU_VIEWPORTS) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(80);
    await assertNoHorizontalOverflow(page, `${routeLabel}@${vp.width}x${vp.height}`);
    const brandContentHeight = await page
      .locator(brandSelector)
      .first()
      .evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        const pt = Number.parseFloat(style.paddingTop || '0');
        const pb = Number.parseFloat(style.paddingBottom || '0');
        return Math.round(rect.height - pt - pb);
      });
    expect(
      brandContentHeight,
      `Brand on ${routeLabel}@${vp.width}px should stay <= 2 lines (contentHeight=${brandContentHeight}px)`,
    ).toBeLessThanOrEqual(46);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function capturePortalEvidence(
  page: Page,
  screenName: string,
  options?: {
    viewports?: ReadonlyArray<{ width: number; height: number }>;
    mask?: Locator[];
    beforeViewportCapture?: (vp: { width: number; height: number }) => Promise<void>;
  },
): Promise<void> {
  const viewports = options?.viewports ?? PORTAL_VIEWPORTS;
  const mask = options?.mask ?? [];
  const outDir = WRITE_COMMITTED_EVIDENCE ? getEvidenceDir('AT-PORTAL') : null;

  for (const vp of viewports) {
    await page.setViewportSize(vp);
    if (options?.beforeViewportCapture) {
      await options.beforeViewportCapture(vp);
    }
    await page.waitForTimeout(100);
    await assertNoHorizontalOverflow(page, `${screenName}@${vp.width}x${vp.height}`);
    if (outDir) {
      await page.screenshot({
        path: path.join(outDir, `${screenName}-${vp.width}x${vp.height}.png`),
        fullPage: true,
        mask,
      });
    }
  }

  await page.setViewportSize({ width: 1280, height: 800 });
}

async function registerUserViaApi(
  request: APIRequestContext,
  input: {
    accountType?: 'tourist' | 'resident';
    email: string;
    password: string;
    fullName: string;
    villageSlug?: string;
  },
): Promise<{ accessToken: string; user: { id: string; email: string } }> {
  const reg = await request.post(`${API_BASE}/v1/auth/register`, {
    data: {
      accountType: input.accountType ?? 'tourist',
      email: input.email,
      password: input.password,
      fullName: input.fullName,
      ...(input.villageSlug ? { villageSlug: input.villageSlug } : {}),
    },
  });
  expect(reg.status()).toBe(202);
  return apiLoginWithMfa(request, input.email, input.password);
}

async function enrollMfaViaApi(
  request: APIRequestContext,
  accessToken: string,
  currentPassword: string,
): Promise<{ secretBase32: string; recoveryCodes: string[] }> {
  const setupRes = await request.post(`${API_BASE}/v1/users/me/mfa/totp/setup`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: { currentPassword },
  });
  expect(setupRes.status()).toBe(200);
  const { secretBase32 } = (await setupRes.json()) as { secretBase32: string };
  const code = await nextTotpCodeForSecret(secretBase32);
  const confirmRes = await request.post(`${API_BASE}/v1/users/me/mfa/totp/confirm`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: { code },
  });
  expect(confirmRes.status()).toBe(200);
  const { recoveryCodes } = (await confirmRes.json()) as { recoveryCodes: string[] };
  return { secretBase32, recoveryCodes };
}

async function grantAdminProfileViaApi(
  request: APIRequestContext,
  ownerToken: string,
  userId: string,
  input: {
    profileCode: string;
    scopeType: 'global' | 'village';
    villageIds?: string[];
    reason: string;
  },
): Promise<string> {
  const res = await request.post(`${API_BASE}/v1/users/${userId}/admin-grants`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    data: input,
  });
  expect(res.status()).toBe(201);
  const body = (await res.json()) as { grant?: { id?: string } };
  return body.grant?.id ?? '';
}

async function loginPortalUi(
  page: Page,
  portalPath: '/dang-nhap' | '/admin/login',
  email: string,
  password: string,
  opts?: {
    totpSecret?: string;
    query?: string;
    onMfaStepVisible?: () => Promise<void>;
  },
): Promise<void> {
  await page.goto(`${portalPath}${opts?.query ?? ''}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mật khẩu').fill(password);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  if (opts?.totpSecret) {
    await expect(page.getByLabel('Mã xác thực (6 số)')).toBeVisible({ timeout: 10_000 });
    if (opts.onMfaStepVisible) {
      await opts.onMfaStepVisible();
    }
    const code = await nextTotpCodeForSecret(opts.totpSecret);
    await page.getByLabel('Mã xác thực (6 số)').fill(code);
    await page.getByRole('button', { name: 'Xác nhận' }).click();
  }
}

async function submitSanPhamContributionInUi(
  page: Page,
  villageSlug: string,
  title: string,
  contributorName: string,
): Promise<void> {
  await page.goto(`/lang/${villageSlug}/dong-gop/moi/san_pham`);
  await expect(page.locator('#contrib-start-title')).toBeVisible({ timeout: 15_000 });
  await page.locator('#contrib-start-title').fill(title);
  await page.locator('#contrib-start-name').fill(contributorName);
  await page.locator('#contrib-start-consent').check();
  await page.getByRole('button', { name: 'Bắt đầu điền thông tin' }).click();
  await expect(page).toHaveURL(/\/dong-gop\/ho-so\//, { timeout: 15_000 });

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
}

test.describe('AT-PORTAL-02 — Dual Login Portals, Role Dashboards, Guards & Security (22+ scenarios)', () => {
  let cachedOwnerToken = '';
  let cachedVillages: Array<{ id: string; slug: string; name: string }> = [];

  async function getOwnerToken(request: APIRequestContext): Promise<string> {
    if (cachedOwnerToken) return cachedOwnerToken;
    const owner = readOwnerCredentials();
    const auth = await apiLoginWithMfa(request, owner.email, owner.password, owner.totpSecret);
    cachedOwnerToken = auth.accessToken;
    return cachedOwnerToken;
  }

  async function getVillages(
    request: APIRequestContext,
  ): Promise<Array<{ id: string; slug: string; name: string }>> {
    if (cachedVillages.length >= 2) return cachedVillages;
    const res = await request.get(`${API_BASE}/villages`);
    expect(res.ok()).toBeTruthy();
    cachedVillages = (await res.json()) as Array<{ id: string; slug: string; name: string }>;
    expect(cachedVillages.length).toBeGreaterThanOrEqual(2);
    return cachedVillages;
  }

  test('Scenarios 1–4: Public roles (Tourist, Resident, Merchant, Tour Operator) + public login & personal area evidence', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000);
    const ownerToken = await getOwnerToken(request);
    const villages = await getVillages(request);
    const villageA = villages[0];
    const suffix = Date.now().toString(36);

    // Prepare 4 public role accounts via real APIs
    const touristEmail = `p01.tourist.${suffix}@e2e.local`;
    const touristPw = `TouristPass#${suffix}`;
    await registerUserViaApi(request, {
      accountType: 'tourist',
      email: touristEmail,
      password: touristPw,
      fullName: `Du Khách Portal ${suffix}`,
    });

    const residentEmail = `p02.resident.${suffix}@e2e.local`;
    const residentPw = `ResidentPass#${suffix}`;
    await registerUserViaApi(request, {
      accountType: 'resident',
      email: residentEmail,
      password: residentPw,
      fullName: `Người Dân Portal ${suffix}`,
      villageSlug: villageA.slug,
    });

    const merchantEmail = `p03.merchant.${suffix}@e2e.local`;
    const merchantPw = `MerchantPass#${suffix}`;
    const merchantAuth = await registerUserViaApi(request, {
      accountType: 'tourist',
      email: merchantEmail,
      password: merchantPw,
      fullName: `Hộ Kinh Doanh Portal ${suffix}`,
    });
    const merchantTenantName = `Cơ sở Gốm Sứ ${suffix}`;
    const createMerchantT = await request.post(`${API_BASE}/v1/tenants`, {
      headers: { Authorization: `Bearer ${merchantAuth.accessToken}` },
      data: { kind: 'merchant', name: merchantTenantName, villageSlug: villageA.slug },
    });
    expect(createMerchantT.status()).toBe(201);
    const merchantTenantId = ((await createMerchantT.json()) as { tenant: { id: string } }).tenant.id;
    const approveMerchantT = await request.post(
      `${API_BASE}/v1/tenants/${merchantTenantId}/decision`,
      {
        headers: { Authorization: `Bearer ${ownerToken}` },
        data: { decision: 'approve', note: 'Duyệt hộ kinh doanh AT-PORTAL-02' },
      },
    );
    expect(approveMerchantT.status()).toBe(200);

    const tourOpEmail = `p04.tourop.${suffix}@e2e.local`;
    const tourOpPw = `TourOpPass#${suffix}`;
    const tourOpAuth = await registerUserViaApi(request, {
      accountType: 'tourist',
      email: tourOpEmail,
      password: tourOpPw,
      fullName: `Đơn Vị Lữ Hành Portal ${suffix}`,
    });
    const tourOpTenantName = `Lữ Hành Di Sản ${suffix}`;
    const createTourOpT = await request.post(`${API_BASE}/v1/tenants`, {
      headers: { Authorization: `Bearer ${tourOpAuth.accessToken}` },
      data: { kind: 'tour_operator', name: tourOpTenantName, villageSlug: villageA.slug },
    });
    expect(createTourOpT.status()).toBe(201);
    const tourOpTenantId = ((await createTourOpT.json()) as { tenant: { id: string } }).tenant.id;
    const approveTourOpT = await request.post(
      `${API_BASE}/v1/tenants/${tourOpTenantId}/decision`,
      {
        headers: { Authorization: `Bearer ${ownerToken}` },
        data: { decision: 'approve', note: 'Duyệt lữ hành AT-PORTAL-02' },
      },
    );
    expect(approveTourOpT.status()).toBe(200);

    // ---- Scenario 1: Tourist logs in at /dang-nhap ----
    const touristCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const touristPage = await touristCtx.newPage();
    await touristPage.goto('/dang-nhap');
    await expect(touristPage.getByRole('heading', { level: 1, name: 'Đăng nhập' })).toBeVisible();
    // Human 2026-12-01: the public login page must not advertise the staff portal.
    await expect(touristPage.locator('a[href="/admin/login"]')).toHaveCount(0);
    await expect(touristPage.getByText(/Quên mật khẩu/i)).toHaveCount(0);

    await capturePortalEvidence(touristPage, 'public-login');

    // Verify Hiện/Ẩn mật khẩu toggle preserves value and toggles aria-pressed
    const pwInput = touristPage.getByLabel('Mật khẩu');
    const pwToggle = touristPage.getByRole('button', { name: 'Hiện mật khẩu' });
    await pwInput.fill(touristPw);
    await expect(pwToggle).toHaveAttribute('aria-pressed', 'false');
    await pwToggle.click();
    await expect(touristPage.getByRole('button', { name: 'Ẩn mật khẩu' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(pwInput).toHaveAttribute('type', 'text');
    await expect(pwInput).toHaveValue(touristPw);
    await touristPage.getByRole('button', { name: 'Ẩn mật khẩu' }).click();
    await expect(pwInput).toHaveAttribute('type', 'password');
    await expect(pwInput).toHaveValue(touristPw);

    await touristPage.getByLabel('Email').fill(touristEmail);
    await touristPage.getByRole('button', { name: 'Đăng nhập' }).click();
    await expect(touristPage).toHaveURL(/\/tai-khoan$/, { timeout: 10_000 });
    await expect(touristPage.getByRole('heading', { level: 1, name: 'Tài khoản của tôi' })).toBeVisible();

    await touristPage.locator('.account-menu__trigger').click();
    await expect(touristPage.getByRole('menuitem', { name: 'Tài khoản của tôi' })).toBeVisible();
    await expect(touristPage.getByRole('menuitem', { name: 'Đóng góp của tôi' })).toBeVisible();
    await expect(touristPage.getByRole('menuitem', { name: 'Khu vực quản lý' })).toHaveCount(0);
    await touristPage.keyboard.press('Escape');

    await capturePortalEvidence(touristPage, 'personal-area-tourist');
    await touristCtx.close();

    // ---- Scenario 2: Resident logs in at /dang-nhap ----
    const residentCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const residentPage = await residentCtx.newPage();
    await loginPortalUi(residentPage, '/dang-nhap', residentEmail, residentPw);
    await expect(residentPage).toHaveURL(/\/tai-khoan$/, { timeout: 10_000 });
    await expect(residentPage.getByRole('tab', { name: 'Đóng góp của tôi' })).toBeVisible();
    await residentPage.locator('.account-menu__trigger').click();
    await expect(residentPage.getByRole('menuitem', { name: 'Đóng góp của tôi' })).toBeVisible();
    await expect(residentPage.getByRole('menuitem', { name: 'Khu vực quản lý' })).toHaveCount(0);
    await residentPage.keyboard.press('Escape');

    await capturePortalEvidence(residentPage, 'personal-area-resident');

    // Verify compact <= 2-line public header with zero overflow at 320/375/390 across /, /dang-nhap, /tai-khoan, and village page
    await assertCompactPublicHeader(residentPage, '.portal__brand', '/tai-khoan');
    await residentPage.goto('/');
    await expect(residentPage.locator('.portal__brand')).toBeVisible({ timeout: 10_000 });
    await assertCompactPublicHeader(residentPage, '.portal__brand', '/');
    await residentPage.goto(`/lang/${villageA.slug}`);
    await expect(residentPage.locator('.nav-bar__brand')).toBeVisible({ timeout: 10_000 });
    await assertCompactPublicHeader(residentPage, '.nav-bar__brand', `/lang/${villageA.slug}`);
    await residentPage.getByRole('button', { name: /Người Dân Portal/ }).click();
    await residentPage.getByRole('menuitem', { name: 'Đăng xuất' }).click();
    await residentPage.goto('/dang-nhap');
    await expect(residentPage.locator('.portal__brand')).toBeVisible({ timeout: 10_000 });
    await assertCompactPublicHeader(residentPage, '.portal__brand', '/dang-nhap');
    await residentCtx.close();

    // ---- Scenario 3: Merchant (approved tenant) logs in ----
    const merchantCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const merchantPage = await merchantCtx.newPage();
    await loginPortalUi(merchantPage, '/dang-nhap', merchantEmail, merchantPw);
    await expect(merchantPage).toHaveURL(/\/tai-khoan$/, { timeout: 10_000 });
    await expect(merchantPage.getByRole('link', { name: 'Khu vực quản lý' })).toHaveCount(0);
    await merchantPage.getByRole('tab', { name: 'Tổ chức của tôi' }).click();
    await expect(
      merchantPage.getByRole('row', { name: new RegExp(merchantTenantName) }),
    ).toContainText('Đang hoạt động');
    const merchantBodyText = await merchantPage.locator('.iam-public-main').innerText();
    expect(merchantBodyText).not.toMatch(/Quản lý sản phẩm|Quản lý dịch vụ|Quản lý đặt chỗ|Doanh thu/i);
    const merchantAdminApi = await request.get(`${API_BASE}/v1/users`, {
      headers: { Authorization: `Bearer ${merchantAuth.accessToken}` },
    });
    expect(merchantAdminApi.status()).toBe(403);
    await merchantCtx.close();

    // ---- Scenario 4: Tour operator (approved tenant) logs in ----
    const tourOpCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const tourOpPage = await tourOpCtx.newPage();
    await loginPortalUi(tourOpPage, '/dang-nhap', tourOpEmail, tourOpPw);
    await expect(tourOpPage).toHaveURL(/\/tai-khoan$/, { timeout: 10_000 });
    await expect(tourOpPage.getByRole('link', { name: 'Khu vực quản lý' })).toHaveCount(0);
    await tourOpPage.getByRole('tab', { name: 'Tổ chức của tôi' }).click();
    await expect(
      tourOpPage.getByRole('row', { name: new RegExp(tourOpTenantName) }),
    ).toContainText('Đang hoạt động');
    const tourOpBodyText = await tourOpPage.locator('.iam-public-main').innerText();
    expect(tourOpBodyText).not.toMatch(/Quản lý tour|Đơn đặt tour|Doanh thu/i);
    const tourOpAdminApi = await request.get(`${API_BASE}/v1/users`, {
      headers: { Authorization: `Bearer ${tourOpAuth.accessToken}` },
    });
    expect(tourOpAdminApi.status()).toBe(403);
    await tourOpCtx.close();
  });

  test('Scenarios 5–9: Staff roles (GOV, CONTENT_MODERATOR, DATA_EDITOR, SYSTEM_ADMIN, OWNER) + staff login, MFA step, 5 dashboards & mobile menu evidence', async ({
    browser,
    request,
  }) => {
    test.setTimeout(300_000);
    const ownerCreds = readOwnerCredentials();
    const ownerToken = await getOwnerToken(request);
    const villages = await getVillages(request);
    const villageA = villages[0];
    const villageB = villages[1];
    const suffix = Date.now().toString(36);

    // Seed 2 approved tenants (one in villageA, one in villageB) for Scenario 5 (GOV)
    const tenantAName = `HTX Địa Bàn A ${suffix}`;
    const tenantBName = `HTX Địa Bàn B ${suffix}`;
    for (const [idx, [tName, vSlug]] of [
      [tenantAName, villageA.slug],
      [tenantBName, villageB.slug],
    ].entries()) {
      const applicant = await registerUserViaApi(request, {
        email: `p05.tapp${idx}.${suffix}@e2e.local`,
        password: `TenantApp#${idx}${suffix}`,
        fullName: `Chủ HTX ${idx} ${suffix}`,
      });
      const createT = await request.post(`${API_BASE}/v1/tenants`, {
        headers: { Authorization: `Bearer ${applicant.accessToken}` },
        data: { kind: 'merchant', name: tName, villageSlug: vSlug },
      });
      expect(createT.status()).toBe(201);
      const tId = ((await createT.json()) as { tenant: { id: string } }).tenant.id;
      const approveT = await request.post(`${API_BASE}/v1/tenants/${tId}/decision`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
        data: { decision: 'approve', note: 'Duyệt cho GOV AT-PORTAL-02' },
      });
      expect(approveT.status()).toBe(200);
    }

    // Seed a submitted survey for Scenario 7 (DATA_EDITOR cannot review)
    const survey = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      title: `Phiếu kiểm thử Editor ${suffix}`,
      villageId: villageA.id,
    });

    // ---- Scenario 5: GOV officer (1 village) at /admin/login ----
    const govEmail = `p05.gov.${suffix}@e2e.local`;
    const govPw = `GovPortal#${suffix}`;
    const govUser = await registerUserViaApi(request, {
      email: govEmail,
      password: govPw,
      fullName: `Cán Bộ Địa Bàn ${suffix}`,
    });
    const assignGovRes = await request.post(`${API_BASE}/v1/users/${govUser.user.id}/roles`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
      data: {
        role: 'ROLE_GOV_OFFICER',
        villageIds: [villageA.id],
        reason: 'Phân công địa bàn AT-PORTAL-02',
      },
    });
    expect(assignGovRes.status()).toBe(201);

    const govCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const govPage = await govCtx.newPage();
    await govPage.goto('/admin/login');
    await expect(
      govPage.getByRole('heading', { level: 1, name: 'Đăng nhập hệ thống quản lý' }),
    ).toBeVisible();
    await expect(govPage.getByText('Dành cho cán bộ quản lý và quản trị viên')).toBeVisible();

    await capturePortalEvidence(govPage, 'staff-login');

    await govPage.getByLabel('Email').fill(govEmail);
    await govPage.getByLabel('Mật khẩu').fill(govPw);
    await govPage.getByRole('button', { name: 'Đăng nhập' }).click();
    await expect(govPage).toHaveURL(/\/admin$/, { timeout: 10_000 });
    await expect(govPage.getByTestId('dashboard-gov-jurisdiction')).toContainText(villageA.name);
    await expect(govPage.getByTestId('dashboard-card-gov-tenants')).toBeVisible();
    await expect(govPage.getByTestId('dashboard-card-users')).toHaveCount(0);
    await expect(govPage.getByTestId('dashboard-card-resources')).toHaveCount(0);
    await expect(govPage.getByTestId('dashboard-card-surveys')).toHaveCount(0);

    await capturePortalEvidence(govPage, 'dashboard-gov');

    await govPage.getByRole('link', { name: 'Xem tổ chức thuộc phạm vi quản lý' }).click();
    await expect(govPage).toHaveURL(/\/quan-ly\/to-chuc$/);
    await expect(govPage.getByTestId('gov-tenants-table')).toBeVisible({ timeout: 10_000 });
    const govTableText = await govPage.getByTestId('gov-tenants-table').innerText();
    expect(govTableText).toContain(tenantAName);
    expect(govTableText).not.toContain(tenantBName);

    const govAuthFresh = await apiLoginWithMfa(request, govEmail, govPw);
    const govApiTenants = await request.get(`${API_BASE}/v1/gov/tenants`, {
      headers: { Authorization: `Bearer ${govAuthFresh.accessToken}` },
    });
    expect(govApiTenants.status()).toBe(200);
    const govApiBody = (await govApiTenants.json()) as { items: Array<{ village: { id: string } }> };
    expect(govApiBody.items.length).toBeGreaterThan(0);
    for (const item of govApiBody.items) {
      expect(item.village.id).toBe(villageA.id);
    }
    const govUsersApi = await request.get(`${API_BASE}/v1/users`, {
      headers: { Authorization: `Bearer ${govAuthFresh.accessToken}` },
    });
    expect(govUsersApi.status()).toBe(403);
    await govCtx.close();

    // ---- Scenario 6: CONTENT_MODERATOR at /admin/login (+TOTP) ----
    const modEmail = `p06.mod.${suffix}@e2e.local`;
    const modPw = `ModPortal#${suffix}`;
    const modReg = await registerUserViaApi(request, {
      email: modEmail,
      password: modPw,
      fullName: `Kiểm Duyệt Portal ${suffix}`,
    });
    await grantAdminProfileViaApi(request, ownerToken, modReg.user.id, {
      profileCode: 'CONTENT_MODERATOR',
      scopeType: 'global',
      reason: 'AT-PORTAL-02 moderator',
    });
    const { secretBase32: modSecret } = await enrollMfaViaApi(request, modReg.accessToken, modPw);

    const modCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const modPage = await modCtx.newPage();
    await loginPortalUi(modPage, '/admin/login', modEmail, modPw, {
      totpSecret: modSecret,
      onMfaStepVisible: async () => {
        await capturePortalEvidence(modPage, 'mfa-step', {
          mask: [modPage.getByLabel('Mã xác thực (6 số)')],
        });
      },
    });
    await expect(modPage).toHaveURL(/\/admin$/, { timeout: 10_000 });
    await expect(modPage.getByTestId('dashboard-card-surveys')).toBeVisible();
    await expect(modPage.getByTestId('dashboard-card-users')).toHaveCount(0);
    await expect(modPage.getByTestId('dashboard-card-tenants')).toHaveCount(0);
    await expect(modPage.getByTestId('dashboard-card-audit')).toHaveCount(0);
    await expect(modPage.getByTestId('dashboard-card-resource-import')).toHaveCount(0);
    await expect(modPage.getByTestId('dashboard-card-resource-export')).toHaveCount(0);
    await expect(modPage.getByTestId('dashboard-card-villages')).toHaveCount(0);

    await capturePortalEvidence(modPage, 'dashboard-moderator');

    await modPage.goto('/admin/users');
    await expect(modPage).toHaveURL(/\/admin\/users$/);
    await expect(modPage.getByTestId('forbidden-panel')).toContainText(
      'Bạn không có quyền truy cập trang này.',
    );
    const modMfaAuth = await apiLoginWithMfa(request, modEmail, modPw, modSecret);
    const modUsersRes = await request.get(`${API_BASE}/v1/users`, {
      headers: { Authorization: `Bearer ${modMfaAuth.accessToken}` },
    });
    expect(modUsersRes.status()).toBe(403);
    await modCtx.close();

    // ---- Scenario 7: DATA_EDITOR at /admin/login (+TOTP) ----
    const edEmail = `p07.editor.${suffix}@e2e.local`;
    const edPw = `EditorPortal#${suffix}`;
    const edReg = await registerUserViaApi(request, {
      email: edEmail,
      password: edPw,
      fullName: `Biên Tập Portal ${suffix}`,
    });
    await grantAdminProfileViaApi(request, ownerToken, edReg.user.id, {
      profileCode: 'DATA_EDITOR',
      scopeType: 'global',
      reason: 'AT-PORTAL-02 editor',
    });
    const { secretBase32: edSecret } = await enrollMfaViaApi(request, edReg.accessToken, edPw);

    const edCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const edPage = await edCtx.newPage();
    await loginPortalUi(edPage, '/admin/login', edEmail, edPw, { totpSecret: edSecret });
    await expect(edPage).toHaveURL(/\/admin$/, { timeout: 10_000 });
    await expect(edPage.getByTestId('dashboard-card-resources')).toBeVisible();
    await expect(edPage.getByTestId('dashboard-card-resource-import')).toBeVisible();
    await expect(edPage.getByTestId('dashboard-card-resource-export')).toBeVisible();
    await expect(edPage.getByTestId('dashboard-card-users')).toHaveCount(0);
    await expect(edPage.getByTestId('dashboard-card-audit')).toHaveCount(0);

    await capturePortalEvidence(edPage, 'dashboard-editor');

    await edPage.goto(`/admin/surveys/${survey.id}`);
    await expect(edPage.getByRole('heading', { level: 1, name: survey.title })).toBeVisible({
      timeout: 15_000,
    });
    await expect(edPage.getByRole('button', { name: 'Duyệt' })).toHaveCount(0);
    await expect(edPage.getByRole('button', { name: 'Trả lại' })).toHaveCount(0);
    await expect(edPage.getByRole('button', { name: 'Từ chối' })).toHaveCount(0);

    const edMfaAuth = await apiLoginWithMfa(request, edEmail, edPw, edSecret);
    const edReviewApi = await request.post(`${API_BASE}/admin/surveys/${survey.id}/review`, {
      headers: { Authorization: `Bearer ${edMfaAuth.accessToken}` },
      data: { revision: survey.revision, decision: 'approve' },
    });
    expect(edReviewApi.status()).toBe(403);
    await edCtx.close();

    // ---- Scenario 8: SYSTEM_ADMIN at /admin/login with MFA ----
    const sysEmail = `p08.sysadmin.${suffix}@e2e.local`;
    const sysPw = `SysAdminPortal#${suffix}`;
    const sysReg = await registerUserViaApi(request, {
      email: sysEmail,
      password: sysPw,
      fullName: `Quản Trị Hệ Thống ${suffix}`,
    });
    await grantAdminProfileViaApi(request, ownerToken, sysReg.user.id, {
      profileCode: 'SYSTEM_ADMIN',
      scopeType: 'global',
      reason: 'AT-PORTAL-02 system admin',
    });
    const { secretBase32: sysSecret } = await enrollMfaViaApi(request, sysReg.accessToken, sysPw);

    const sysCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const sysPage = await sysCtx.newPage();
    await loginPortalUi(sysPage, '/admin/login', sysEmail, sysPw, { totpSecret: sysSecret });
    await expect(sysPage).toHaveURL(/\/admin$/, { timeout: 10_000 });
    await expect(sysPage.getByTestId('dashboard-card-users')).toBeVisible();
    await expect(sysPage.getByTestId('dashboard-card-tenants')).toBeVisible();
    await expect(sysPage.getByTestId('dashboard-card-audit')).toBeVisible();
    await expect(sysPage.getByTestId('dashboard-card-villages')).toHaveCount(0);
    await expect(sysPage.getByTestId('dashboard-card-resource-export')).toHaveCount(0);

    await capturePortalEvidence(sysPage, 'dashboard-system-admin');

    const sysMfaAuth = await apiLoginWithMfa(request, sysEmail, sysPw, sysSecret);
    const sysGrantOwnerRes = await request.post(`${API_BASE}/v1/users/${edReg.user.id}/admin-grants`, {
      headers: { Authorization: `Bearer ${sysMfaAuth.accessToken}` },
      data: { profileCode: 'OWNER', scopeType: 'global', reason: 'should be forbidden' },
    });
    expect(sysGrantOwnerRes.status()).toBe(403);
    await sysCtx.close();

    // ---- Scenario 9: Owner at /admin/login with MFA + mobile admin menu open evidence ----
    const ownerCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const ownerPage = await ownerCtx.newPage();
    await loginPortalUi(ownerPage, '/admin/login', ownerCreds.email, ownerCreds.password, {
      totpSecret: ownerCreds.totpSecret,
    });
    await expect(ownerPage).toHaveURL(/\/admin$/, { timeout: 10_000 });
    for (const key of [
      'surveys',
      'resources',
      'villages',
      'sites',
      'heritage-buildings',
      'data',
      'resource-categories',
      'api-catalog',
      'import',
      'kml',
      'resource-import',
      'resource-export',
      'resource-templates',
      'users',
      'tenants',
      'roles',
      'audit',
    ]) {
      await expect(ownerPage.getByTestId(`dashboard-card-${key}`)).toBeVisible();
    }

    await capturePortalEvidence(ownerPage, 'dashboard-owner');

    // Capture mobile admin menu open at 390, 375, 320 ONLY with strict zero horizontal overflow
    await capturePortalEvidence(ownerPage, 'mobile-admin-menu-open', {
      viewports: MOBILE_MENU_VIEWPORTS,
      beforeViewportCapture: async () => {
        const toggle = ownerPage.getByRole('button', { name: /Menu quản trị/ });
        await expect(toggle).toBeVisible();
        if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
          await toggle.click();
        }
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        await expect(ownerPage.locator('#admin-nav-list')).toBeVisible();
      },
    });
    await ownerCtx.close();
  });

  test('Scenarios 10–14: Guest redirect, Tourist forbidden (stable URL, no loop) + evidence, Multi-role, Self-escalation, Village/GOV scope', async ({
    browser,
    request,
  }) => {
    test.setTimeout(240_000);
    const ownerToken = await getOwnerToken(request);
    const villages = await getVillages(request);
    const villageA = villages[0];
    const villageB = villages[1];
    const suffix = Date.now().toString(36);

    // ---- Scenario 10: Guest opens /admin/resources ----
    const guestCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const guestPage = await guestCtx.newPage();
    await guestPage.goto('/admin/resources');
    await expect(guestPage).toHaveURL(/\/admin\/login\?next=%2Fadmin%2Fresources$/, {
      timeout: 10_000,
    });
    const anonApiRes = await request.get(`${API_BASE}/admin/resources`);
    expect(anonApiRes.status()).toBe(401);
    await guestCtx.close();

    // ---- Scenario 11: Tourist opens /admin/resources -> forbidden panel, stable URL for 2s, API 403 ----
    const touristEmail = `p11.tourist.${suffix}@e2e.local`;
    const touristPw = `TouristForbid#${suffix}`;
    const touristAuth = await registerUserViaApi(request, {
      email: touristEmail,
      password: touristPw,
      fullName: `Du Khách Chặn ${suffix}`,
    });

    const touristCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const touristPage = await touristCtx.newPage();
    await loginPortalUi(touristPage, '/dang-nhap', touristEmail, touristPw);
    await expect(touristPage).toHaveURL(/\/tai-khoan$/, { timeout: 10_000 });

    await touristPage.goto('/admin/resources');
    await expect(touristPage.getByTestId('forbidden-panel')).toContainText(
      'Bạn không có quyền truy cập trang này.',
    );
    await expect(touristPage).toHaveURL(/\/admin\/resources$/);
    // Confirm zero redirect loop (URL remains stable for 2 full seconds)
    await touristPage.waitForTimeout(2000);
    await expect(touristPage).toHaveURL(/\/admin\/resources$/);
    await expect(touristPage.getByTestId('forbidden-panel')).toBeVisible();

    await capturePortalEvidence(touristPage, 'forbidden-panel');

    const touristResApi = await request.get(`${API_BASE}/admin/resources`, {
      headers: { Authorization: `Bearer ${touristAuth.accessToken}` },
    });
    expect(touristResApi.status()).toBe(403);
    await touristCtx.close();

    // ---- Scenario 12: Multi-role (resident + DATA_EDITOR) ----
    const multiEmail = `p12.multi.${suffix}@e2e.local`;
    const multiPw = `MultiRole#${suffix}`;
    const multiReg = await registerUserViaApi(request, {
      accountType: 'resident',
      email: multiEmail,
      password: multiPw,
      fullName: `Đa Vai Trò ${suffix}`,
      villageSlug: villageA.slug,
    });
    await grantAdminProfileViaApi(request, ownerToken, multiReg.user.id, {
      profileCode: 'DATA_EDITOR',
      scopeType: 'global',
      reason: 'AT-PORTAL-02 multi-role',
    });
    const { secretBase32: multiSecret } = await enrollMfaViaApi(
      request,
      multiReg.accessToken,
      multiPw,
    );

    const multiCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const multiPage = await multiCtx.newPage();
    // Public login -> /tai-khoan with "Khu vực quản lý" in menu
    await loginPortalUi(multiPage, '/dang-nhap', multiEmail, multiPw, { totpSecret: multiSecret });
    await expect(multiPage).toHaveURL(/\/tai-khoan$/, { timeout: 10_000 });
    await multiPage.locator('.account-menu__trigger').click();
    await expect(multiPage.getByRole('menuitem', { name: 'Khu vực quản lý' })).toBeVisible();
    await multiPage.getByRole('menuitem', { name: 'Đăng xuất' }).click();
    await expect(multiPage).toHaveURL(/\/$/);

    // Staff login -> /admin dashboard
    await loginPortalUi(multiPage, '/admin/login', multiEmail, multiPw, { totpSecret: multiSecret });
    await expect(multiPage).toHaveURL(/\/admin$/, { timeout: 10_000 });
    await expect(multiPage.getByTestId('dashboard-card-resources')).toBeVisible();
    await multiCtx.close();

    // ---- Scenario 13: Self-escalation (editor POST admin-grant OWNER on self => 403) ----
    const multiMfaAuth = await apiLoginWithMfa(request, multiEmail, multiPw, multiSecret);
    const selfEscRes = await request.post(`${API_BASE}/v1/users/${multiReg.user.id}/admin-grants`, {
      headers: { Authorization: `Bearer ${multiMfaAuth.accessToken}` },
      data: { profileCode: 'OWNER', scopeType: 'global', reason: 'self escalation test' },
    });
    expect(selfEscRes.status()).toBe(403);

    // ---- Scenario 14: Village/tenant scope ----
    const createResB = await request.post(`${API_BASE}/admin/resources`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
      data: {
        villageId: villageB.id,
        resourceGroup: 'kien_truc',
        name: `Tài nguyên Làng B Riêng ${suffix}`,
        shortDescription: 'Kiểm thử phạm vi làng B',
      },
    });
    expect(createResB.status()).toBe(201);
    const resBId = ((await createResB.json()) as { id: string }).id;

    const scopedEdEmail = `p14.scoped.${suffix}@e2e.local`;
    const scopedEdPw = `ScopedEd#${suffix}`;
    const scopedEdReg = await registerUserViaApi(request, {
      email: scopedEdEmail,
      password: scopedEdPw,
      fullName: `Biên Tập Làng A ${suffix}`,
    });
    await grantAdminProfileViaApi(request, ownerToken, scopedEdReg.user.id, {
      profileCode: 'DATA_EDITOR',
      scopeType: 'village',
      villageIds: [villageA.id],
      reason: 'AT-PORTAL-02 village scope',
    });
    const { secretBase32: scopedEdSecret } = await enrollMfaViaApi(
      request,
      scopedEdReg.accessToken,
      scopedEdPw,
    );
    const scopedEdMfaAuth = await apiLoginWithMfa(
      request,
      scopedEdEmail,
      scopedEdPw,
      scopedEdSecret,
    );

    // Village-scoped editor cannot open other village resource -> 404
    const otherVillageRes = await request.get(`${API_BASE}/admin/resources/${resBId}`, {
      headers: { Authorization: `Bearer ${scopedEdMfaAuth.accessToken}` },
    });
    expect(otherVillageRes.status()).toBe(404);

    // UI check: navigating directly to /admin/resources/:resBId does not expose villageB resource
    const scopedCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const scopedPage = await scopedCtx.newPage();
    await loginPortalUi(scopedPage, '/admin/login', scopedEdEmail, scopedEdPw, {
      totpSecret: scopedEdSecret,
    });
    await expect(scopedPage).toHaveURL(/\/admin$/, { timeout: 10_000 });
    await scopedPage.goto(`/admin/resources/${resBId}`);
    await expect(scopedPage.locator('body')).not.toContainText(`Tài nguyên Làng B Riêng ${suffix}`);
    await scopedCtx.close();

    // GOV officer scoped to villageA filtering villageB -> 403 out_of_scope
    const govScopeEmail = `p14.gov.${suffix}@e2e.local`;
    const govScopePw = `GovScope#${suffix}`;
    const govScopeReg = await registerUserViaApi(request, {
      email: govScopeEmail,
      password: govScopePw,
      fullName: `Cán Bộ Phạm Vi ${suffix}`,
    });
    await request.post(`${API_BASE}/v1/users/${govScopeReg.user.id}/roles`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
      data: { role: 'ROLE_GOV_OFFICER', villageIds: [villageA.id], reason: 'Phạm vi làng A' },
    });
    const govScopeAuth = await apiLoginWithMfa(request, govScopeEmail, govScopePw);
    const govOtherVillageRes = await request.get(
      `${API_BASE}/v1/gov/tenants?villageId=${encodeURIComponent(villageB.id)}`,
      {
        headers: { Authorization: `Bearer ${govScopeAuth.accessToken}` },
      },
    );
    expect(govOtherVillageRes.status()).toBe(403);
    const govErrBody = (await govOtherVillageRes.json()) as { error?: { code?: string } };
    expect(govErrBody.error?.code).toBe('out_of_scope');
  });

  test('Scenarios 15–20: MFA required, Session expiry, Logout, Permission revocation, Open redirect, Legacy key', async ({
    browser,
    request,
    adminKey,
  }) => {
    test.setTimeout(240_000);
    const ownerCreds = readOwnerCredentials();
    const ownerToken = await getOwnerToken(request);
    const suffix = Date.now().toString(36);

    // ---- Scenario 15: MFA required ----
    const noMfaEmail = `p15.nomfa.${suffix}@e2e.local`;
    const noMfaPw = `NoMfaAdmin#${suffix}`;
    const noMfaReg = await registerUserViaApi(request, {
      email: noMfaEmail,
      password: noMfaPw,
      fullName: `Quản Trị Chưa MFA ${suffix}`,
    });
    await grantAdminProfileViaApi(request, ownerToken, noMfaReg.user.id, {
      profileCode: 'DATA_EDITOR',
      scopeType: 'global',
      reason: 'AT-PORTAL-02 mfa required',
    });

    const noMfaCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const noMfaPage = await noMfaCtx.newPage();
    await loginPortalUi(noMfaPage, '/admin/login', noMfaEmail, noMfaPw);
    await expect(noMfaPage).toHaveURL(/\/tai-khoan\/bao-mat$/, { timeout: 10_000 });
    await expect(noMfaPage.getByTestId('mfa-required-banner')).toBeVisible();
    await noMfaCtx.close();

    const noMfaLogin = await apiLoginWithMfa(request, noMfaEmail, noMfaPw);
    const noMfaApiRes = await request.get(`${API_BASE}/admin/resources`, {
      headers: { Authorization: `Bearer ${noMfaLogin.accessToken}` },
    });
    expect(noMfaApiRes.status()).toBe(403);
    const noMfaErr = (await noMfaApiRes.json()) as { error?: { code?: string } };
    expect(noMfaErr.error?.code).toBe('mfa_enrollment_required');

    // ---- Scenario 16: Session expiry (staff on /admin/... -> /admin/login; public -> /dang-nhap; zero /api/v1/auth/* mocks) ----
    const expStaffEmail = `p16.staff.${suffix}@e2e.local`;
    const expStaffPw = `ExpStaff#${suffix}`;
    const expStaffReg = await registerUserViaApi(request, {
      email: expStaffEmail,
      password: expStaffPw,
      fullName: `Cán Bộ Hết Phiên ${suffix}`,
    });
    await grantAdminProfileViaApi(request, ownerToken, expStaffReg.user.id, {
      profileCode: 'DATA_EDITOR',
      scopeType: 'global',
      reason: 'AT-PORTAL-02 session expiry',
    });
    const { secretBase32: expStaffSecret } = await enrollMfaViaApi(
      request,
      expStaffReg.accessToken,
      expStaffPw,
    );

    const expStaffCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const expStaffPage = await expStaffCtx.newPage();
    await loginPortalUi(expStaffPage, '/admin/login', expStaffEmail, expStaffPw, {
      totpSecret: expStaffSecret,
    });
    await expect(expStaffPage).toHaveURL(/\/admin$/, { timeout: 10_000 });
    await expStaffPage.goto('/admin/resources');
    await expect(expStaffPage.getByTestId('resources-table')).toBeVisible({ timeout: 15_000 });

    // Force 401 session_expired on an admin resource endpoint (not /api/v1/auth/*)
    await expStaffPage.route('**/api/admin/resources**', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'session_expired',
            message: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
          },
        }),
      });
    });
    // Trigger a list reload via tab click
    await expStaffPage.getByRole('tab', { name: 'Dữ liệu có sẵn chưa đăng ký' }).click();
    await expect(expStaffPage).toHaveURL(/\/admin\/login(\?|$)/, { timeout: 10_000 });
    await expect(expStaffPage.getByRole('alert').first()).toContainText(
      'Phiên quản trị đã hết hạn do không hoạt động hoặc quá thời gian cho phép. Vui lòng đăng nhập lại.',
    );
    await expStaffPage.unroute('**/api/admin/resources**');
    await expStaffCtx.close();

    // Public page session expiry -> /dang-nhap
    const expPubEmail = `p16.pub.${suffix}@e2e.local`;
    const expPubPw = `ExpPub#${suffix}`;
    await registerUserViaApi(request, {
      email: expPubEmail,
      password: expPubPw,
      fullName: `Khách Hết Phiên ${suffix}`,
    });
    const expPubCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const expPubPage = await expPubCtx.newPage();
    await loginPortalUi(expPubPage, '/dang-nhap', expPubEmail, expPubPw);
    await expect(expPubPage).toHaveURL(/\/tai-khoan$/, { timeout: 10_000 });
    await expPubPage.route('**/api/v1/users/me/sessions', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'session_expired', message: 'Phiên đăng nhập đã hết hạn.' },
        }),
      });
    });
    await expPubPage.getByRole('tab', { name: 'Phiên đăng nhập' }).click();
    await expect(expPubPage).toHaveURL(/\/dang-nhap$/, { timeout: 10_000 });
    await expect(expPubPage.getByRole('alert')).toContainText('Phiên quản trị đã hết hạn');
    await expPubPage.unroute('**/api/v1/users/me/sessions');
    await expPubCtx.close();

    // ---- Scenario 17: Logout -> old access token 401 & back button shows no protected data ----
    const logoutEmail = `p17.logout.${suffix}@e2e.local`;
    const logoutPw = `LogoutTest#${suffix}`;
    await registerUserViaApi(request, {
      email: logoutEmail,
      password: logoutPw,
      fullName: `Đăng Xuất Test ${suffix}`,
    });
    const loginRes = await request.post(`${API_BASE}/v1/auth/login`, {
      data: { email: logoutEmail, password: logoutPw },
    });
    expect(loginRes.status()).toBe(200);
    const loginBody = (await loginRes.json()) as { accessToken: string };
    const setCookies = loginRes.headersArray().filter((h) => h.name.toLowerCase() === 'set-cookie');
    const cookieHeader = setCookies.map((h) => h.value.split(';', 1)[0]).join('; ');
    const csrfMatch = cookieHeader.match(/mt_csrf=([^;]+)/);
    expect(csrfMatch).toBeTruthy();

    const beforeLogoutMe = await request.get(`${API_BASE}/v1/users/me`, {
      headers: { Authorization: `Bearer ${loginBody.accessToken}` },
    });
    expect(beforeLogoutMe.status()).toBe(200);

    const logoutApiRes = await request.post(`${API_BASE}/v1/auth/logout`, {
      headers: {
        Authorization: `Bearer ${loginBody.accessToken}`,
        Cookie: cookieHeader,
        'X-CSRF-Token': decodeURIComponent(csrfMatch![1]),
        Origin: 'http://127.0.0.1:5173',
      },
    });
    expect(logoutApiRes.status()).toBe(200);

    const afterLogoutMe = await request.get(`${API_BASE}/v1/users/me`, {
      headers: { Authorization: `Bearer ${loginBody.accessToken}` },
    });
    expect(afterLogoutMe.status()).toBe(401);

    // UI back-button check after logout
    const backCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const backPage = await backCtx.newPage();
    await loginPortalUi(backPage, '/admin/login', ownerCreds.email, ownerCreds.password, {
      totpSecret: ownerCreds.totpSecret,
    });
    await expect(backPage).toHaveURL(/\/admin$/, { timeout: 10_000 });
    await backPage.goto('/admin/users');
    await expect(backPage.getByTestId('admin-users-table')).toBeVisible({ timeout: 15_000 });
    await backPage.getByRole('button', { name: 'Đăng xuất' }).click();
    await expect(backPage).toHaveURL(/\/admin\/login$/, { timeout: 10_000 });
    await backPage.goBack();
    await expect(backPage).toHaveURL(/\/admin\/login/, { timeout: 10_000 });
    await expect(backPage.getByTestId('admin-users-table')).toHaveCount(0);
    await backCtx.close();

    // ---- Scenario 18: Permission change (grant revoked -> next API 403 & menu updates after reload) ----
    const revEmail = `p18.revoke.${suffix}@e2e.local`;
    const revPw = `RevokeGrant#${suffix}`;
    const revReg = await registerUserViaApi(request, {
      email: revEmail,
      password: revPw,
      fullName: `Thu Hồi Quyền ${suffix}`,
    });
    const revGrantId = await grantAdminProfileViaApi(request, ownerToken, revReg.user.id, {
      profileCode: 'DATA_EDITOR',
      scopeType: 'global',
      reason: 'AT-PORTAL-02 revocation test',
    });
    expect(revGrantId).toBeTruthy();
    const { secretBase32: revSecret } = await enrollMfaViaApi(request, revReg.accessToken, revPw);
    const revMfaAuth = await apiLoginWithMfa(request, revEmail, revPw, revSecret);

    const revCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const revPage = await revCtx.newPage();
    await loginPortalUi(revPage, '/admin/login', revEmail, revPw, { totpSecret: revSecret });
    await expect(revPage).toHaveURL(/\/admin$/, { timeout: 10_000 });
    await expect(revPage.getByTestId('dashboard-card-resources')).toBeVisible();

    // Confirm API works before revocation
    const preRevokeRes = await request.get(`${API_BASE}/admin/resources`, {
      headers: { Authorization: `Bearer ${revMfaAuth.accessToken}` },
    });
    expect(preRevokeRes.status()).toBe(200);

    // Owner revokes the grant
    const revokeRes = await request.post(
      `${API_BASE}/v1/users/${revReg.user.id}/admin-grants/${revGrantId}/revoke`,
      {
        headers: { Authorization: `Bearer ${ownerToken}` },
        data: { reason: 'Thu hồi kiểm thử AT-PORTAL-02' },
      },
    );
    expect(revokeRes.status()).toBe(200);

    // Next admin API request with same token -> 403 immediately
    const postRevokeRes = await request.get(`${API_BASE}/admin/resources`, {
      headers: { Authorization: `Bearer ${revMfaAuth.accessToken}` },
    });
    expect(postRevokeRes.status()).toBe(403);

    // After reload, dashboard/menu reflects revoked permissions (forbidden panel, no resource card)
    await revPage.reload();
    await expect(revPage.getByTestId('forbidden-panel')).toBeVisible({ timeout: 10_000 });
    await expect(revPage.getByTestId('dashboard-card-resources')).toHaveCount(0);
    await revCtx.close();

    // ---- Scenario 19: Open redirect ----
    const redirCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const redirPage = await redirCtx.newPage();
    await loginPortalUi(redirPage, '/admin/login', ownerCreds.email, ownerCreds.password, {
      totpSecret: ownerCreds.totpSecret,
      query: `?next=${encodeURIComponent('//evil.example')}`,
    });
    await expect(redirPage).toHaveURL(/^http:\/\/127\.0\.0\.1:5173\/admin$/, { timeout: 10_000 });
    await redirPage.getByRole('button', { name: 'Đăng xuất' }).first().click();
    await expect(redirPage).toHaveURL(/\/admin\/login$/);

    await loginPortalUi(redirPage, '/dang-nhap', expPubEmail, expPubPw, {
      query: '?next=/%5Cevil',
    });
    await expect(redirPage).toHaveURL(/^http:\/\/127\.0\.0\.1:5173\/tai-khoan$/, {
      timeout: 10_000,
    });
    await redirCtx.close();

    // ---- Scenario 20: Legacy key cannot reach /api/v1/users (401) & /admin/users does not offer legacy key ----
    const legacyUsersApi = await request.get(`${API_BASE}/v1/users`, {
      headers: { 'x-admin-key': adminKey },
    });
    expect(legacyUsersApi.status()).toBe(401);

    const legacyCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const legacyPage = await legacyCtx.newPage();
    await legacyPage.goto('/admin/users');
    await expect(legacyPage).toHaveURL(/\/admin\/login\?next=%2Fadmin%2Fusers$/, {
      timeout: 10_000,
    });
    await expect(legacyPage.getByTestId('staff-legacy-key-disclosure')).toHaveCount(0);
    await expect(legacyPage.getByLabel('Khóa quản trị')).toHaveCount(0);

    // Even when a legacy key is in sessionStorage, /admin/users does not loop and still requires Bearer login
    await legacyPage.evaluate((key) => window.sessionStorage.setItem('map-tour-admin-key', key), adminKey);
    await legacyPage.goto('/admin/users');
    await expect(legacyPage).toHaveURL(/\/admin\/login\?next=%2Fadmin%2Fusers$/, {
      timeout: 10_000,
    });
    await legacyPage.waitForTimeout(1000);
    await expect(legacyPage).toHaveURL(/\/admin\/login\?next=%2Fadmin%2Fusers$/);
    await expect(legacyPage.getByTestId('staff-legacy-key-disclosure')).toHaveCount(0);
    await legacyCtx.close();
  });

  test('Scenarios 21, 22 & Account switch: Personal data isolation, Anonymous 4.1 contribution, and Account switch clears state', async ({
    browser,
    request,
  }) => {
    test.setTimeout(240_000);
    const ownerCreds = readOwnerCredentials();
    const ownerToken = await getOwnerToken(request);
    const villages = await getVillages(request);
    const villageA = villages[0];
    const suffix = Date.now().toString(36);

    // ---- Scenario 21: Personal data isolation ----
    const userAEmail = `p21.usera.${suffix}@e2e.local`;
    const userAPw = `UserAPass#${suffix}`;
    await registerUserViaApi(request, {
      email: userAEmail,
      password: userAPw,
      fullName: `Người Dùng Riêng A ${suffix}`,
    });

    const userBEmail = `p21.userb.${suffix}@e2e.local`;
    const userBPw = `UserBPass#${suffix}`;
    const userBAuth = await registerUserViaApi(request, {
      email: userBEmail,
      password: userBPw,
      fullName: `Người Dùng Riêng B ${suffix}`,
    });

    const contribTitleA = `Đóng góp riêng tư A ${suffix}`;
    const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pageA = await ctxA.newPage();
    await loginPortalUi(pageA, '/dang-nhap', userAEmail, userAPw);
    await expect(pageA).toHaveURL(/\/tai-khoan$/, { timeout: 10_000 });
    await submitSanPhamContributionInUi(pageA, villageA.slug, contribTitleA, `Người Dùng A ${suffix}`);
    await pageA.goto('/tai-khoan?tab=contributions');
    await expect(pageA.getByRole('row', { name: new RegExp(contribTitleA) })).toBeVisible({
      timeout: 10_000,
    });
    await ctxA.close();

    // User B must NEVER see User A's email or contribution
    const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pageB = await ctxB.newPage();
    await loginPortalUi(pageB, '/dang-nhap', userBEmail, userBPw);
    await expect(pageB).toHaveURL(/\/tai-khoan$/, { timeout: 10_000 });
    await pageB.getByRole('tab', { name: 'Đóng góp của tôi' }).click();
    await pageB.waitForTimeout(500);
    const bodyB = await pageB.locator('body').innerText();
    expect(bodyB).not.toContain(userAEmail);
    expect(bodyB).not.toContain(contribTitleA);
    const apiBContrib = await request.get(`${API_BASE}/v1/users/me/contributions`, {
      headers: { Authorization: `Bearer ${userBAuth.accessToken}` },
    });
    expect(apiBContrib.status()).toBe(200);
    const apiBBody = (await apiBContrib.json()) as { items?: Array<{ title: string }> };
    expect((apiBBody.items ?? []).some((i) => i.title === contribTitleA)).toBe(false);
    await ctxB.close();

    // Moderator & Editor staff dashboards have NO PII lists and fire zero /api/v1/users calls
    for (const profileCode of ['CONTENT_MODERATOR', 'DATA_EDITOR'] as const) {
      const staffEmail = `p21.${profileCode.toLowerCase()}.${suffix}@e2e.local`;
      const staffPw = `StaffPii#${profileCode}${suffix}`;
      const staffReg = await registerUserViaApi(request, {
        email: staffEmail,
        password: staffPw,
        fullName: `Nhân Sự ${profileCode} ${suffix}`,
      });
      await grantAdminProfileViaApi(request, ownerToken, staffReg.user.id, {
        profileCode,
        scopeType: 'global',
        reason: 'AT-PORTAL-02 PII check',
      });
      const { secretBase32 } = await enrollMfaViaApi(request, staffReg.accessToken, staffPw);

      const sCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const sPage = await sCtx.newPage();
      const userListCalls: string[] = [];
      sPage.on('request', (req) => {
        if (req.url().includes('/api/v1/users') && !req.url().includes('/api/v1/users/me')) {
          userListCalls.push(req.url());
        }
      });
      await loginPortalUi(sPage, '/admin/login', staffEmail, staffPw, { totpSecret: secretBase32 });
      await expect(sPage).toHaveURL(/\/admin$/, { timeout: 10_000 });
      await expect(sPage.getByTestId('staff-dashboard')).toBeVisible();
      await sPage.waitForTimeout(500);
      const dashText = await sPage.getByTestId('staff-dashboard').innerText();
      expect(dashText).not.toContain(userAEmail);
      expect(dashText).not.toContain(userBEmail);
      expect(userListCalls).toEqual([]);
      await sCtx.close();
    }

    // ---- Scenario 22: Anonymous 4.1 contribution without login ----
    const anonCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const anonPage = await anonCtx.newPage();
    await submitSanPhamContributionInUi(
      anonPage,
      villageA.slug,
      `Đóng góp ẩn danh Portal ${suffix}`,
      'Người dân ẩn danh',
    );
    await anonCtx.close();

    // ---- Scenario +: Account switch (log out A, log in B -> no A name/menu remains) ----
    const switchCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const switchPage = await switchCtx.newPage();

    // Log in as Owner (Account A) on staff portal
    await loginPortalUi(switchPage, '/admin/login', ownerCreds.email, ownerCreds.password, {
      totpSecret: ownerCreds.totpSecret,
    });
    await expect(switchPage).toHaveURL(/\/admin$/, { timeout: 10_000 });
    const ownerName = (
      await switchPage.locator('.admin-nav-session__name').innerText()
    ).trim();
    expect(ownerName.length).toBeGreaterThan(0);
    await expect(switchPage.getByTestId('dashboard-card-users')).toBeVisible();

    // Log out Account A
    await switchPage.locator('.admin-nav-session__logout').click();
    await expect(switchPage).toHaveURL(/\/admin\/login$/, { timeout: 10_000 });

    // Log in as Tourist B (Account B) on public portal in the SAME context
    await loginPortalUi(switchPage, '/dang-nhap', userBEmail, userBPw);
    await expect(switchPage).toHaveURL(/\/tai-khoan$/, { timeout: 10_000 });
    await expect(switchPage.locator('.account-menu__name')).toHaveText(
      `Người Dùng Riêng B ${suffix}`,
    );
    const pageTextAfterSwitch = await switchPage.locator('body').innerText();
    expect(pageTextAfterSwitch).not.toContain(ownerCreds.email);
    expect(pageTextAfterSwitch).not.toContain(ownerName);

    await switchPage.locator('.account-menu__trigger').click();
    await expect(switchPage.getByRole('menuitem', { name: 'Khu vực quản lý' })).toHaveCount(0);
    await switchPage.keyboard.press('Escape');

    // Direct visit to /admin must show forbidden panel, NOT Account A's dashboard
    await switchPage.goto('/admin');
    await expect(switchPage.getByTestId('forbidden-panel')).toBeVisible({ timeout: 10_000 });
    await expect(switchPage.getByTestId('dashboard-card-users')).toHaveCount(0);

    await switchCtx.close();
  });
});
