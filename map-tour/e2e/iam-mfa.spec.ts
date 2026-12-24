import path from 'node:path';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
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

const AT08_VIEWPORTS: ReadonlyArray<{ width: number; height: number }> = [
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1366, height: 768 },
  { width: 1920, height: 1080 },
];

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    scrollWidth,
    `Horizontal overflow on ${label} (scrollWidth=${scrollWidth}, innerWidth=${innerWidth})`,
  ).toBeLessThanOrEqual(innerWidth + 1);
}

async function captureAt08Evidence(
  page: Page,
  screenName: string,
  maskLocators: Locator[] = [],
): Promise<void> {
  if (!WRITE_COMMITTED_EVIDENCE) {
    // Always verify narrow mobile (360px) and desktop (1366px) layout integrity
    for (const vp of [
      { width: 360, height: 800 },
      { width: 1366, height: 768 },
    ]) {
      await page.setViewportSize(vp);
      await assertNoHorizontalOverflow(page, `${screenName}@${vp.width}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    return;
  }

  const outDir = getEvidenceDir('AT-IAM-08');
  for (const vp of AT08_VIEWPORTS) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(120);
    await assertNoHorizontalOverflow(page, `${screenName}@${vp.width}`);
    await page.screenshot({
      path: path.join(outDir, `${screenName}-${vp.width}.png`),
      fullPage: true,
      mask: maskLocators,
    });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function registerUserViaApi(
  request: APIRequestContext,
  input: { email: string; password: string; fullName: string },
): Promise<{ accessToken: string; user: { id: string; email: string } }> {
  const reg = await request.post(`${API_BASE}/v1/auth/register`, {
    data: {
      accountType: 'tourist',
      email: input.email,
      password: input.password,
      fullName: input.fullName,
    },
  });
  expect(reg.status()).toBe(202);
  return apiLoginWithMfa(request, input.email, input.password);
}

test.describe('AT-IAM-08 — MFA UI, Registration 202, CR-IAM-01 Contribution Controls, GOV Jurisdiction & Safe Redirect', () => {
  let sharedOwnerToken = '';

  async function getBootstrapOwnerToken(request: APIRequestContext): Promise<string> {
    if (sharedOwnerToken) return sharedOwnerToken;
    const ownerCreds = readOwnerCredentials();
    const auth = await apiLoginWithMfa(
      request,
      ownerCreds.email,
      ownerCreds.password,
      ownerCreds.totpSecret,
    );
    sharedOwnerToken = auth.accessToken;
    return sharedOwnerToken;
  }

  test('1. First-time Owner forced MFA enrolment → local QR + recovery codes once → admin usable → logout → TOTP login → recovery-code login → security tab', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000);
    const ownerToken = await getBootstrapOwnerToken(request);
    const suffix = Date.now().toString(36);
    const newOwnerEmail = `newowner.${suffix}@e2e.local`;
    const newOwnerPassword = `NewOwnerPass#${suffix}`;

    const newOwner = await registerUserViaApi(request, {
      email: newOwnerEmail,
      password: newOwnerPassword,
      fullName: `Chủ Sở Hữu Mới ${suffix}`,
    });

    // Bootstrap Owner grants OWNER (global) to newOwner (who has NO MFA yet)
    const grantRes = await request.post(`${API_BASE}/v1/users/${newOwner.user.id}/admin-grants`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
      data: {
        profileCode: 'OWNER',
        scopeType: 'global',
        reason: 'Kiểm thử thiết lập MFA bắt buộc cho Chủ sở hữu mới',
      },
    });
    expect(grantRes.status()).toBe(201);

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();

    // First login -> forced redirect to /tai-khoan/bao-mat with mandatory MFA notice
    await page.goto('/dang-nhap');
    await page.getByLabel('Email').fill(newOwnerEmail);
    await page.getByLabel('Mật khẩu').fill(newOwnerPassword);
    await page.getByRole('button', { name: 'Đăng nhập' }).click();

    await expect(page).toHaveURL(/\/tai-khoan\/bao-mat/, { timeout: 10_000 });
    await expect(page.getByTestId('mfa-required-banner')).toContainText(
      'Tài khoản quản trị phải bật xác thực hai lớp trước khi sử dụng chức năng quản trị.',
    );

    // Direct navigation to /admin/users is blocked & replaced by /tai-khoan/bao-mat
    await page.goto('/admin/users');
    await expect(page).toHaveURL(/\/tai-khoan\/bao-mat/);

    // Step 1: re-enter password -> Step 2: local QR (data:image/png;base64) + manual secret
    await page.getByLabel('Mật khẩu hiện tại').fill(newOwnerPassword);
    await page.getByRole('button', { name: 'Bắt đầu thiết lập MFA' }).click();

    const qrImg = page.getByTestId('mfa-qr-image');
    await expect(qrImg).toBeVisible({ timeout: 10_000 });
    const qrSrc = await qrImg.getAttribute('src');
    expect(qrSrc).toMatch(/^data:image\/png;base64,/);

    const secretEl = page.getByTestId('mfa-secret-base32');
    const secretBase32 = (await secretEl.innerText()).trim();
    expect(secretBase32).toMatch(/^[A-Z2-7]{16,}$/);
    await captureAt08Evidence(page, 'mfa-enrolment-qr', [secretEl]);

    // Confirm with valid RFC 6238 TOTP code -> 10 recovery codes displayed ONCE
    const confirmCode = await nextTotpCodeForSecret(secretBase32);
    await page.getByLabel('Mã xác thực (6 số)').fill(confirmCode);
    await page.getByRole('button', { name: 'Xác nhận kích hoạt' }).click();

    const codesContainer = page.getByTestId('mfa-recovery-codes');
    await expect(codesContainer).toBeVisible({ timeout: 10_000 });
    const recoveryCodes = (await codesContainer.locator('code').allInnerTexts()).map((c) => c.trim());
    expect(recoveryCodes).toHaveLength(10);
    await captureAt08Evidence(page, 'mfa-recovery-codes', [codesContainer]);

    // Verify neither secret nor recovery codes are stored in browser storage
    const storageLeak = await page.evaluate(
      ({ secret, firstCode }) => {
        const dump = JSON.stringify(window.localStorage) + JSON.stringify(window.sessionStorage);
        return dump.includes(secret) || dump.includes(firstCode);
      },
      { secret: secretBase32, firstCode: recoveryCodes[0] },
    );
    expect(storageLeak).toBe(false);

    // Confirm saved -> security tab shows Active, 10 codes remaining, no disable button (privileged)
    await page.getByRole('button', { name: 'Tôi đã lưu mã khôi phục' }).click();
    await expect(page.getByTestId('mfa-status-badge')).toHaveText('Đã bật');
    await expect(page.getByTestId('mfa-remaining-codes')).toContainText('10');
    await expect(page.getByRole('button', { name: 'Tắt xác thực hai lớp' })).toHaveCount(0);
    await captureAt08Evidence(page, 'security-tab');

    // Admin area is now usable!
    await page.goto('/admin/users');
    await expect(page.getByTestId('admin-users-table')).toBeVisible({ timeout: 15_000 });

    // Logout
    await page.goto('/tai-khoan');
    await page.getByRole('button', { name: 'Đăng xuất' }).click();
    await expect(page).toHaveURL(/\/$/);

    // Login again -> Step 2 MFA prompt -> wrong code generic error -> valid TOTP succeeds
    await page.goto('/dang-nhap');
    await page.getByLabel('Email').fill(newOwnerEmail);
    await page.getByLabel('Mật khẩu').fill(newOwnerPassword);
    await page.getByRole('button', { name: 'Đăng nhập' }).click();

    await expect(page.getByLabel('Mã xác thực (6 số)')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.iam-auth-card')).toContainText(
      'Mở ứng dụng xác thực (Google Authenticator, Microsoft Authenticator…)',
    );
    await captureAt08Evidence(page, 'login-mfa-step');

    await page.getByLabel('Mã xác thực (6 số)').fill('000000');
    await page.getByRole('button', { name: 'Xác nhận' }).click();
    await expect(page.getByRole('alert')).toContainText('Mã xác thực không đúng hoặc đã hết hạn');

    const loginTotp = await nextTotpCodeForSecret(secretBase32);
    await page.getByLabel('Mã xác thực (6 số)').fill(loginTotp);
    await page.getByRole('button', { name: 'Xác nhận' }).click();
    await expect(page).toHaveURL(/\/tai-khoan/, { timeout: 10_000 });

    // Logout again -> Login using recovery code #0
    await page.getByRole('button', { name: 'Đăng xuất' }).click();
    await expect(page).toHaveURL(/\/$/);

    await page.goto('/dang-nhap');
    await page.getByLabel('Email').fill(newOwnerEmail);
    await page.getByLabel('Mật khẩu').fill(newOwnerPassword);
    await page.getByRole('button', { name: 'Đăng nhập' }).click();
    await expect(page.getByLabel('Mã xác thực (6 số)')).toBeVisible({ timeout: 10_000 });

    await page.getByRole('button', { name: 'Dùng mã khôi phục' }).click();
    await page.getByLabel('Mã khôi phục').fill(recoveryCodes[0]);
    await page.getByRole('button', { name: 'Xác nhận' }).click();
    await expect(page).toHaveURL(/\/tai-khoan/, { timeout: 10_000 });

    // Security tab shows 9 remaining codes
    await page.goto('/tai-khoan/bao-mat');
    await expect(page.getByTestId('mfa-remaining-codes')).toContainText('9');

    await ctx.close();
  });

  test('2. Registration shows identical generic 202 message for new & existing email + login works for new + registrationOpen=false hides links and blocks /dang-ky', async ({
    page,
  }) => {
    const suffix = Date.now().toString(36);
    const email = `reg202.${suffix}@e2e.local`;
    const password = `RegSafePass#${suffix}`;

    // 1. Register brand-new email
    await page.goto('/dang-ky');
    await page.getByLabel('Họ và tên').fill('Người Dùng Mới 202');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Mật khẩu', { exact: true }).fill(password);
    await page.getByLabel('Xác nhận mật khẩu').fill(password);
    await page.getByRole('button', { name: 'Đăng ký tài khoản' }).click();

    const firstNotice = page.getByTestId('register-accepted-notice');
    await expect(firstNotice).toBeVisible({ timeout: 10_000 });
    const firstText = (await firstNotice.innerText()).trim();
    expect(firstText).not.toMatch(/email đã tồn tại|đã gửi email/i);
    await expect(firstNotice.getByRole('link', { name: 'Đăng nhập' })).toBeVisible();
    await captureAt08Evidence(page, 'register-result');

    // 2. Register EXISTING email -> exact same visible text
    await page.goto('/dang-ky');
    await page.getByLabel('Họ và tên').fill('Trùng Email 202');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Mật khẩu', { exact: true }).fill(`OtherPass#${suffix}`);
    await page.getByLabel('Xác nhận mật khẩu').fill(`OtherPass#${suffix}`);
    await page.getByRole('button', { name: 'Đăng ký tài khoản' }).click();

    const secondNotice = page.getByTestId('register-accepted-notice');
    await expect(secondNotice).toBeVisible({ timeout: 10_000 });
    const secondText = (await secondNotice.innerText()).trim();
    expect(secondText).toBe(firstText);

    // 3. Click "Đăng nhập" and log in with original new account -> works!
    await secondNotice.getByRole('link', { name: 'Đăng nhập' }).click();
    await expect(page).toHaveURL(/\/dang-nhap/);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Mật khẩu').fill(password);
    await page.getByRole('button', { name: 'Đăng nhập' }).click();
    await expect(page).toHaveURL(/\/tai-khoan/);
    await page.getByRole('button', { name: 'Đăng xuất' }).click();

    // 4. When /api/v1/auth/config returns registrationOpen=false -> hide "Đăng ký ngay" and show closed notice on /dang-ky
    await page.route('**/api/v1/auth/config', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          registrationOpen: false,
          mfaRequiredForAdmins: true,
          legacyAdminKeyEnabled: false,
          accessTtlSeconds: 600,
        }),
      });
    });

    await page.goto('/dang-nhap');
    await expect(page.getByRole('link', { name: 'Đăng ký ngay' })).toHaveCount(0);

    await page.goto('/dang-ky');
    await expect(page.getByTestId('registration-closed-banner')).toContainText(
      'Đăng ký tài khoản đang tạm đóng.',
    );
    await expect(page.getByRole('button', { name: 'Đăng ký tài khoản' })).toHaveCount(0);
    await page.unroute('**/api/v1/auth/config');
  });

  test('3. DATA_EDITOR cannot see/edit contribution edit controls & gets 403 via API; CONTENT_MODERATOR can edit before approval', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000);
    const ownerToken = await getBootstrapOwnerToken(request);
    const suffix = Date.now().toString(36);

    const villages = (await (await request.get(`${API_BASE}/villages`)).json()) as Array<{
      id: string;
      name: string;
    }>;
    const villageA = villages[0];

    // Seed a submitted survey with primary category so moderator can approve after editing
    const survey = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      title: `Hồ sơ đóng góp CR01 ${suffix}`,
      villageId: villageA.id,
    });
    const catBody = (await (
      await request.get(`${API_BASE}/admin/resource-categories`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      })
    ).json()) as { categories: Array<{ code: string; selectable: boolean }> };
    const selectableCat = catBody.categories.find((c) => c.selectable)!;
    await setSurveyCategoriesViaApi(request, {
      id: survey.id,
      revision: survey.revision,
      primary: selectableCat.code,
    });

    // Create DATA_EDITOR (villageA) and CONTENT_MODERATOR (global)
    const editorEmail = `ed-cr01.${suffix}@e2e.local`;
    const editorPw = `EditorCr01#${suffix}`;
    const editor = await registerUserViaApi(request, {
      email: editorEmail,
      password: editorPw,
      fullName: `Biên Tập CR01 ${suffix}`,
    });
    const modEmail = `mod-cr01.${suffix}@e2e.local`;
    const modPw = `ModCr01#${suffix}`;
    const mod = await registerUserViaApi(request, {
      email: modEmail,
      password: modPw,
      fullName: `Kiểm Duyệt CR01 ${suffix}`,
    });

    await request.post(`${API_BASE}/v1/users/${editor.user.id}/admin-grants`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
      data: {
        profileCode: 'DATA_EDITOR',
        scopeType: 'village',
        villageIds: [villageA.id],
        reason: 'Kiểm thử CR-IAM-01 DATA_EDITOR',
      },
    });
    await request.post(`${API_BASE}/v1/users/${mod.user.id}/admin-grants`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
      data: {
        profileCode: 'CONTENT_MODERATOR',
        scopeType: 'global',
        reason: 'Kiểm thử CR-IAM-01 CONTENT_MODERATOR',
      },
    });

    // DATA_EDITOR enrols MFA, visits survey -> NO edit controls, API PUT returns 403
    const editorCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const editorPage = await editorCtx.newPage();
    await editorPage.goto('/dang-nhap');
    await editorPage.getByLabel('Email').fill(editorEmail);
    await editorPage.getByLabel('Mật khẩu').fill(editorPw);
    await editorPage.getByRole('button', { name: 'Đăng nhập' }).click();
    const { secretBase32: editorSecret } = await completeMfaEnrollmentInUi(editorPage, editorPw);

    await editorPage.goto(`/admin/surveys/${survey.id}`);
    await expect(editorPage.getByRole('heading', { level: 1, name: survey.title })).toBeVisible({
      timeout: 15_000,
    });
    await expect(editorPage.getByRole('button', { name: 'Lưu chỉnh sửa' })).toHaveCount(0);
    await expect(editorPage.locator('#survey-title')).toHaveCount(0);
    await expect(editorPage.getByRole('button', { name: /^(Chọn danh mục|Đổi danh mục)$/ })).toHaveCount(0);
    await expect(editorPage.getByRole('button', { name: 'Duyệt' })).toHaveCount(0);

    // Direct API PUT with DATA_EDITOR's MFA-verified token MUST return 403
    const editorMfaAuth = await apiLoginWithMfa(request, editorEmail, editorPw, editorSecret);
    const editorPutRes = await request.put(`${API_BASE}/admin/surveys/${survey.id}`, {
      headers: { Authorization: `Bearer ${editorMfaAuth.accessToken}` },
      data: {
        revision: survey.revision + 1,
        title: 'DATA_EDITOR không được phép sửa',
        villageId: villageA.id,
        answers: {},
        restrictedAnswers: {},
      },
    });
    expect(editorPutRes.status()).toBe(403);
    await editorCtx.close();

    // CONTENT_MODERATOR enrols MFA, edits title, saves, and approves
    const modCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const modPage = await modCtx.newPage();
    await modPage.goto('/dang-nhap');
    await modPage.getByLabel('Email').fill(modEmail);
    await modPage.getByLabel('Mật khẩu').fill(modPw);
    await modPage.getByRole('button', { name: 'Đăng nhập' }).click();
    await completeMfaEnrollmentInUi(modPage, modPw);

    await modPage.goto(`/admin/surveys/${survey.id}`);
    await expect(modPage.locator('#survey-title')).toBeVisible({ timeout: 15_000 });
    const editedTitle = `${survey.title} (đã biên tập trước duyệt)`;
    await modPage.locator('#survey-title').fill(editedTitle);
    await modPage.getByRole('button', { name: 'Lưu chỉnh sửa' }).first().click();
    await expect(modPage.locator('.survey-save-status__ok')).toContainText('Đã lưu chỉnh sửa', {
      timeout: 10_000,
    });

    await modPage.getByRole('button', { name: 'Duyệt' }).click();
    await modPage.getByRole('dialog').getByRole('button', { name: /Xác nhận duyệt|Duyệt/ }).click();
    await expect(modPage.locator('.survey-status-badge--approved').first()).toBeVisible({
      timeout: 15_000,
    });
    await modCtx.close();
  });

  test('4. GOV officer jurisdiction (empty message vs 1-village tenant list without contact data) + Admin User Detail MFA status, Owner MFA reset & jurisdiction editor', async ({
    browser,
    request,
  }) => {
    test.setTimeout(210_000);
    const ownerToken = await getBootstrapOwnerToken(request);
    const ownerCreds = readOwnerCredentials();
    const suffix = Date.now().toString(36);

    const villages = (await (await request.get(`${API_BASE}/villages`)).json()) as Array<{
      id: string;
      slug: string;
      name: string;
    }>;
    expect(villages.length).toBeGreaterThanOrEqual(2);
    const villageA = villages[0];
    const villageB = villages[1];

    // Seed 2 active approved tenants: one in villageA (with secret contact info), one in villageB
    const merchantA = await registerUserViaApi(request, {
      email: `gov-ma.${suffix}@e2e.local`,
      password: `MerchAPass#${suffix}`,
      fullName: `Chủ Làng A ${suffix}`,
    });
    const merchantB = await registerUserViaApi(request, {
      email: `gov-mb.${suffix}@e2e.local`,
      password: `MerchBPass#${suffix}`,
      fullName: `Chủ Làng B ${suffix}`,
    });

    const tenantAName = `HTX Làng A GOV ${suffix}`;
    const tenantBName = `HTX Làng B GOV ${suffix}`;
    const secretContactPhone = '0987654321';
    const secretContactEmail = `bi-mat-lien-he.${suffix}@shop.local`;

    for (const [mAuth, name, vSlug] of [
      [merchantA, tenantAName, villageA.slug],
      [merchantB, tenantBName, villageB.slug],
    ] as const) {
      const createT = await request.post(`${API_BASE}/v1/tenants`, {
        headers: { Authorization: `Bearer ${mAuth.accessToken}` },
        data: {
          kind: 'merchant',
          name,
          villageSlug: vSlug,
          contactPhone: secretContactPhone,
          contactEmail: secretContactEmail,
        },
      });
      expect(createT.status()).toBe(201);
      const tId = ((await createT.json()) as { tenant: { id: string } }).tenant.id;
      const approveT = await request.post(`${API_BASE}/v1/tenants/${tId}/decision`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
        data: { decision: 'approve', note: 'Duyệt cho kiểm thử GOV' },
      });
      expect(approveT.status()).toBe(200);
    }

    // Create GOV officer user + another admin user whose MFA Owner will reset
    const govEmail = `gov.${suffix}@e2e.local`;
    const govPw = `GovOfficer#${suffix}`;
    const govUser = await registerUserViaApi(request, {
      email: govEmail,
      password: govPw,
      fullName: `Cán Bộ Cơ Quan Quản Lý ${suffix}`,
    });

    const resetTargetEmail = `reset-mfa.${suffix}@e2e.local`;
    const resetTargetPw = `ResetMfa#${suffix}`;
    const resetTarget = await registerUserViaApi(request, {
      email: resetTargetEmail,
      password: resetTargetPw,
      fullName: `Quản Trị Cần Đặt Lại MFA ${suffix}`,
    });
    await request.post(`${API_BASE}/v1/users/${resetTarget.user.id}/admin-grants`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
      data: { profileCode: 'DATA_EDITOR', scopeType: 'global', reason: 'Kiểm thử đặt lại MFA' },
    });

    // Target enrols MFA so status becomes "Đã bật"
    const targetCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const targetPage = await targetCtx.newPage();
    await targetPage.goto('/dang-nhap');
    await targetPage.getByLabel('Email').fill(resetTargetEmail);
    await targetPage.getByLabel('Mật khẩu').fill(resetTargetPw);
    await targetPage.getByRole('button', { name: 'Đăng nhập' }).click();
    await completeMfaEnrollmentInUi(targetPage, resetTargetPw);
    await targetCtx.close();

    // Owner logs in via UI
    const ownerCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const ownerPage = await ownerCtx.newPage();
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

    // Owner opens resetTarget detail -> sees MFA "Đã bật" -> clicks "Đặt lại xác thực hai lớp" -> confirms
    await ownerPage.goto(`/admin/users/${resetTarget.user.id}`);
    await expect(ownerPage.getByTestId('user-detail-mfa-status')).toHaveText('Đã bật');
    await ownerPage.getByRole('button', { name: 'Đặt lại xác thực hai lớp' }).click();
    const resetDialog = ownerPage.getByRole('dialog');
    await resetDialog.getByLabel(/Lý do đặt lại MFA/).fill('Người dùng mất thiết bị xác thực');
    await resetDialog.getByRole('button', { name: 'Xác nhận đặt lại' }).click();
    await expect(ownerPage.getByRole('alert')).toContainText('Đã đặt lại xác thực hai lớp');
    await expect(ownerPage.getByTestId('user-detail-mfa-status')).toHaveText('Chưa bật');

    // Owner opens govUser detail -> assigns ROLE_GOV_OFFICER with EMPTY jurisdiction first
    await ownerPage.goto(`/admin/users/${govUser.user.id}`);
    await ownerPage.getByLabel('Gán thêm vai trò nghiệp vụ').selectOption('ROLE_GOV_OFFICER');
    await ownerPage.getByLabel('Lý do phân công (bắt buộc)').fill('Bổ nhiệm cán bộ quản lý địa bàn');
    await ownerPage.getByRole('button', { name: 'Gán vai trò' }).click();
    await expect(ownerPage.getByTestId('gov-jurisdiction-empty-badge')).toContainText(
      'Chỉ xem dữ liệu công khai',
    );

    // GOV officer without jurisdiction logs in -> sees empty jurisdiction message on /tai-khoan & /quan-ly/to-chuc
    const govCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const govPage = await govCtx.newPage();
    await govPage.goto('/dang-nhap');
    await govPage.getByLabel('Email').fill(govEmail);
    await govPage.getByLabel('Mật khẩu').fill(govPw);
    await govPage.getByRole('button', { name: 'Đăng nhập' }).click();
    await expect(govPage).toHaveURL(/\/tai-khoan/);
    await expect(govPage.getByTestId('account-gov-jurisdiction')).toContainText(
      'Bạn chưa được phân công phạm vi quản lý. Bạn chỉ xem được dữ liệu công khai.',
    );

    await govPage.getByRole('link', { name: 'Xem tổ chức thuộc phạm vi quản lý' }).click();
    await expect(govPage).toHaveURL(/\/quan-ly\/to-chuc/);
    await expect(govPage.getByTestId('gov-no-jurisdiction')).toContainText(
      'Bạn chưa được phân công phạm vi quản lý. Bạn chỉ xem được dữ liệu công khai.',
    );

    // Owner updates GOV jurisdiction on admin user detail to ONLY villageA
    const jurEditor = ownerPage.getByTestId('gov-jurisdiction-editor');
    await jurEditor.getByLabel(villageA.name, { exact: true }).check();
    await jurEditor
      .getByLabel('Lý do cập nhật phạm vi quản lý (bắt buộc)')
      .fill('Phân công phụ trách làng A');
    await jurEditor.getByRole('button', { name: 'Lưu phạm vi quản lý' }).click();
    await expect(ownerPage.getByRole('alert')).toContainText('Đã cập nhật phạm vi quản lý');
    await captureAt08Evidence(ownerPage, 'admin-user-detail-mfa-jurisdiction');

    // GOV officer reloads -> /tai-khoan lists villageA -> /quan-ly/to-chuc shows ONLY villageA tenant and NO contact info
    await govPage.goto('/tai-khoan');
    await expect(govPage.getByTestId('account-gov-jurisdiction')).toContainText(villageA.name);
    await govPage.getByRole('link', { name: 'Xem tổ chức thuộc phạm vi quản lý' }).click();
    await expect(govPage.getByTestId('gov-tenants-table')).toBeVisible({ timeout: 10_000 });
    const govTableText = await govPage.getByTestId('gov-tenants-table').innerText();
    expect(govTableText).toContain(tenantAName);
    expect(govTableText).not.toContain(tenantBName);
    expect(govTableText).not.toContain(secretContactPhone);
    expect(govTableText).not.toContain(secretContactEmail);
    await captureAt08Evidence(govPage, 'gov-jurisdiction-tenants');

    await govCtx.close();
    await ownerCtx.close();
  });

  test('5. Gate 4 Security Fix: safeRedirect blocks open redirects in browser & 401 session_expired kicks to /dang-nhap with exact notice', async ({
    page,
    request,
  }) => {
    const suffix = Date.now().toString(36);
    const email = `redir.${suffix}@e2e.local`;
    const password = `RedirSafe#${suffix}`;
    await registerUserViaApi(request, {
      email,
      password,
      fullName: `Redirect Test ${suffix}`,
    });

    // Malicious ?next= values MUST land on /tai-khoan (never open redirect)
    const maliciousNexts = [
      '//evil.example',
      '/\\evil.example',
      '/%5Cevil.example',
      '/%2F%2Fevil.example',
      'https://evil.example',
      'javascript:alert(1)',
      '/\t/evil',
    ];
    for (const badNext of maliciousNexts) {
      await page.goto(`/dang-nhap?next=${encodeURIComponent(badNext)}`);
      await page.getByLabel('Email').fill(email);
      await page.getByLabel('Mật khẩu').fill(password);
      await page.getByRole('button', { name: 'Đăng nhập' }).click();
      await expect(page).toHaveURL(/\/tai-khoan$/, { timeout: 10_000 });
      await page.getByRole('button', { name: 'Đăng xuất' }).click();
      await expect(page).toHaveURL(/\/$/);
    }

    // Valid internal path with query params is preserved (public user uses allowed non-admin path)
    await page.goto(`/dang-nhap?next=${encodeURIComponent('/tai-khoan/bao-mat?x=1')}`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Mật khẩu').fill(password);
    await page.getByRole('button', { name: 'Đăng nhập' }).click();
    await expect(page).toHaveURL(/\/tai-khoan\/bao-mat\?x=1$/, { timeout: 10_000 });

    // Simulate 401 session_expired on an authenticated IAM call -> clears memory state and redirects to /dang-nhap with exact notice
    await page.goto('/tai-khoan');
    await expect(page.getByRole('heading', { level: 1, name: 'Tài khoản của tôi' })).toBeVisible();

    await page.route('**/api/v1/users/me/sessions', async (route) => {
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

    await page.getByRole('tab', { name: 'Phiên đăng nhập' }).click();
    await expect(page).toHaveURL(/\/dang-nhap/, { timeout: 10_000 });
    await expect(page.getByRole('alert')).toContainText(
      'Phiên quản trị đã hết hạn do không hoạt động hoặc quá thời gian cho phép. Vui lòng đăng nhập lại.',
    );
    await page.unroute('**/api/v1/users/me/sessions');
  });
});
