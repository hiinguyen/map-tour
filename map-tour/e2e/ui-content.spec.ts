import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import {
  authenticatePage,
  createPublicContributionViaApi,
  createSubmittedSurveyViaApi,
  expect,
  getEvidenceDir,
  getFirstVillage,
  test,
  type SurveyFormKey,
} from './fixtures';

const EVIDENCE_AFTER_DIR = path.join(getEvidenceDir('AT-41-23'), 'after');
const EVIDENCE_AT4124_DIR = getEvidenceDir('AT-41-24');
const EVIDENCE_AT4125_DIR = getEvidenceDir('AT-41-25');

const AT4125_VIEWPORTS = [
  { label: '1440', width: 1440, height: 900 },
  { label: '1280', width: 1280, height: 800 },
  { label: '768', width: 768, height: 1024 },
  { label: '390', width: 390, height: 844 },
  { label: '375', width: 375, height: 812 },
  { label: '320', width: 320, height: 568 },
] as const;

const AT4124_LANDING_VIEWPORTS = [
  { label: '1440', width: 1440, height: 900 },
  { label: '768', width: 768, height: 1024 },
  { label: '375', width: 375, height: 812 },
  { label: '320', width: 320, height: 568 },
] as const;

const AT4124_START_VIEWPORTS = [
  { label: '1440', width: 1440, height: 900 },
  { label: '375', width: 375, height: 812 },
] as const;

const TIME_ESTIMATE_RANGE_REGEX = /\d+\s*[–-]\s*\d+\s*phút/i;

const VIEWPORTS = [
  { label: '1440', width: 1440, height: 900 },
  { label: '1280', width: 1280, height: 800 },
  { label: '390', width: 390, height: 844 },
  { label: '375', width: 375, height: 812 },
  { label: '320', width: 320, height: 568 },
] as const;

const TECHNICAL_TEXT_REGEX =
  /OPEN-\d|\bCR-\d|\bAT-\d|\bGate\b|(?<![\p{L}\p{N}])ô [A-Z]{1,2}\d|\bcột [A-Z]{1,2}(?![\p{L}\p{N}])|\bhàng \d|[Ee]xcel|[Gg]iả định|[Mm]ặc định an toàn|[Mm]igration|[Ss]chema|[Rr]estricted|[a-z]+_[a-z_]+|\b4\.1\.\d+\b/u;

const FORBIDDEN_PUBLIC_PHRASES = ['Khoá', 'Chỉ Ban quản lý xem', 'Thông tin nội bộ'];
const FORBIDDEN_ADMIN_PHRASES = ['Khoá ·', 'Chỉ Ban quản lý xem', 'Thông tin nội bộ'];

function assertCleanText(text: string, contextLabel: string, forbiddenPhrases: readonly string[]) {
  const techMatch = text.match(TECHNICAL_TEXT_REGEX);
  expect(
    techMatch,
    `${contextLabel}: found forbidden technical token "${techMatch?.[0] ?? ''}"`,
  ).toBeNull();

  for (const phrase of forbiddenPhrases) {
    expect(
      text.includes(phrase),
      `${contextLabel}: found forbidden UI phrase "${phrase}"`,
    ).toBe(false);
  }
}

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    scrollWidth,
    `${label}: scrollWidth (${scrollWidth}) must be <= clientWidth (${clientWidth})`,
  ).toBeLessThanOrEqual(clientWidth + 1);
}

async function assertNumberUnitsOnSameRow(page: Page, contextLabel: string) {
  const rows = await page.locator('.survey-number-row').evaluateAll((els) => {
    const vw = document.documentElement.clientWidth;
    return els
      .map((row) => {
        const input = row.querySelector<HTMLElement>('input');
        const unit = row.querySelector<HTMLElement>('.survey-field__unit');
        if (!input || !unit) return null;
        const ir = input.getBoundingClientRect();
        const ur = unit.getBoundingClientRect();
        if (ir.width === 0 || ur.width === 0) return null;
        return {
          id: input.id,
          unitText: unit.textContent?.trim() ?? '',
          inputTop: ir.top,
          inputBottom: ir.bottom,
          inputRight: ir.right,
          unitTop: ur.top,
          unitBottom: ur.bottom,
          unitLeft: ur.left,
          unitRight: ur.right,
          viewportWidth: vw,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  });

  expect(rows.length, `${contextLabel}: expected at least one visible number+unit row`).toBeGreaterThan(0);

  for (const r of rows) {
    expect(
      r.unitTop < r.inputBottom && r.unitBottom > r.inputTop,
      `${contextLabel} (${r.id} "${r.unitText}"): unit must be on same row as input (unit ${r.unitTop}..${r.unitBottom}, input ${r.inputTop}..${r.inputBottom})`,
    ).toBe(true);
    expect(
      r.unitLeft >= r.inputRight - 1,
      `${contextLabel} (${r.id} "${r.unitText}"): unit must sit to the right of input`,
    ).toBe(true);
    expect(
      r.unitRight <= r.viewportWidth + 1 && r.unitLeft >= 0,
      `${contextLabel} (${r.id} "${r.unitText}"): unit (${r.unitLeft}..${r.unitRight}) must stay inside viewport (${r.viewportWidth})`,
    ).toBe(true);
  }
}

async function captureAt4125AcrossViewports(
  page: Page,
  screenSlug: string,
  checkNumberUnits = false,
) {
  fs.mkdirSync(EVIDENCE_AT4125_DIR, { recursive: true });
  for (const vp of AT4125_VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(100);
    await assertNoHorizontalOverflow(page, `at4125-${screenSlug}-${vp.label}`);
    if (checkNumberUnits) {
      await assertNumberUnitsOnSameRow(page, `at4125-${screenSlug}-${vp.label}`);
    }
    await page.screenshot({
      path: path.join(EVIDENCE_AT4125_DIR, `${screenSlug}-${vp.label}.png`),
      fullPage: true,
    });
  }
}

async function captureAcrossViewports(
  page: Page,
  screenSlug: string,
  afterViewportSet?: () => Promise<void>,
) {
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.evaluate(() => window.scrollTo(0, 0));
    if (afterViewportSet) {
      await afterViewportSet();
    }
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(100);
    await assertNoHorizontalOverflow(page, `${screenSlug}-${vp.label}`);
    await page.screenshot({
      path: path.join(EVIDENCE_AFTER_DIR, `${screenSlug}-${vp.label}.png`),
      fullPage: true,
    });
  }
}

async function getAdminTextExcludingGlobalNav(page: Page): Promise<string> {
  return page.evaluate(() => {
    const clone = document.body.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.admin-nav').forEach((el) => el.remove());
    return clone.innerText;
  });
}

async function getAdminListNonTitleText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const clone = document.body.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.admin-nav').forEach((el) => el.remove());
    // Exclude user-entered titles & contributor names from unrelated specs that may share the DB
    clone
      .querySelectorAll('tbody td[data-label="Tiêu đề"], tbody td[data-label="Người gửi"]')
      .forEach((el) => el.remove());
    // Include <option> labels from selects so filter dropdown copy is also verified
    const optionTexts = Array.from(clone.querySelectorAll('select option'))
      .map((opt) => opt.textContent ?? '')
      .join('\n');
    return `${clone.innerText}\n${optionTexts}`;
  });
}

async function expectSectionCount(page: Page): Promise<number> {
  return page.locator('.contrib-step-tab').count();
}

async function openPublicWizard(
  page: Page,
  villageSlug: string,
  recordId: string,
  token: string,
) {
  await page.addInitScript(
    ({ id, tk }) => {
      window.sessionStorage.setItem('map-tour.contribution-session', JSON.stringify({ [id]: tk }));
    },
    { id: recordId, tk: token },
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/lang/${villageSlug}/dong-gop/ho-so/${recordId}`);
  await expect(page.locator('#contrib-record-title')).toBeVisible({ timeout: 25_000 });
}

test.describe('AT-41-23 — User-facing UI content cleanup & 5-viewport visual QA', () => {
  test('all 5 public wizard forms (every section), review/success/session-ended, and admin screens contain zero technical notes or old restricted badges + 5-viewport evidence', async ({
    browser,
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    fs.mkdirSync(EVIDENCE_AFTER_DIR, { recursive: true });
    const village = await getFirstVillage(request);

    // 1. Public landing & start page (also asserts AT-41-24: no estimated completion time + captures evidence)
    fs.mkdirSync(EVIDENCE_AT4124_DIR, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/lang/${village.slug}/dong-gop`);
    await expect(page.locator('.contrib-hero__title')).toBeVisible({ timeout: 25_000 });
    const landingText = await page.locator('body').innerText();
    assertCleanText(landingText, 'Public landing', FORBIDDEN_PUBLIC_PHRASES);
    expect(landingText).not.toMatch(TIME_ESTIMATE_RANGE_REGEX);
    expect(landingText).not.toMatch(/phút/i);
    await expect(page.locator('.contrib-panel__foot')).toHaveCount(0);
    await expect(page.locator('.contrib-panel__effort')).toHaveCount(0);

    // Equal height check across all 5 lacquer panels on desktop 1440
    const panelHeights = await page
      .locator('.contrib-panel')
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
    expect(panelHeights).toHaveLength(5);
    expect(Math.max(...panelHeights) - Math.min(...panelHeights)).toBeLessThanOrEqual(2);

    for (const vp of AT4124_LANDING_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(100);
      await assertNoHorizontalOverflow(page, `at4124-landing-${vp.label}`);
      await page.screenshot({
        path: path.join(EVIDENCE_AT4124_DIR, `landing-${vp.label}.png`),
        fullPage: true,
      });
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.contrib-panel[data-group-key="kien_truc"]').click();
    await expect(page.locator('#contrib-start-heading')).toBeVisible();
    const startText = await page.locator('body').innerText();
    assertCleanText(startText, 'Public start page', FORBIDDEN_PUBLIC_PHRASES);
    expect(startText).not.toMatch(TIME_ESTIMATE_RANGE_REGEX);
    expect(startText).not.toMatch(/phút/i);
    await expect(page.locator('.contrib-sheet__group-name')).toHaveText('Di sản kiến trúc');

    for (const vp of AT4124_START_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(100);
      await assertNoHorizontalOverflow(page, `at4124-start-${vp.label}`);
      await page.screenshot({
        path: path.join(EVIDENCE_AT4124_DIR, `start-${vp.label}.png`),
        fullPage: true,
      });
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // 2. Visit EVERY section of ALL 5 public forms & capture representative 5-viewport screenshots
    const formSpecs: Array<{
      formKey: SurveyFormKey;
      title: string;
      representativeStepIndex: number;
      captureContributorSection?: boolean;
    }> = [
      {
        formKey: 'kien_truc',
        title: 'Đình cổ làng truyền thống',
        representativeStepIndex: 1, // Section 2: Thông tin cơ bản (mixed section)
        captureContributorSection: true,
      },
      {
        formKey: 'my_thuat',
        title: 'Hoành phi sơn son thếp vàng',
        representativeStepIndex: 1, // Section 2: Phân loại đối tượng mỹ thuật
      },
      {
        formKey: 'phi_vat_the',
        title: 'Lễ hội truyền thống đầu xuân',
        representativeStepIndex: 1, // Section 2: Đặc trưng và quy mô
      },
      {
        formKey: 'canh_quan',
        title: 'Cụm cổng làng cây đa ao đình',
        representativeStepIndex: 0, // Section 1: Lịch sử hình thành & bối cảnh làng
      },
      {
        formKey: 'san_pham',
        title: 'Nghề làm nón truyền thống',
        representativeStepIndex: 0, // Section 1: Thông tin cơ bản & quy mô kinh tế
      },
    ];

    for (const spec of formSpecs) {
      const draft = await createPublicContributionViaApi(request, {
        formKey: spec.formKey,
        title: spec.title,
        contributorName: 'Nguyễn Văn An',
      });

      await openPublicWizard(page, village.slug, draft.id, draft.token);
      const totalSections = await expectSectionCount(page);
      expect(totalSections).toBeGreaterThan(0);

      for (let stepIdx = 0; stepIdx < totalSections; stepIdx += 1) {
        if (stepIdx > 0) {
          await page.setViewportSize({ width: 1440, height: 900 });
          await page.locator('.contrib-step-tab').nth(stepIdx).click();
        }
        await expect(page.locator('.contrib-wizard__section-title')).toBeVisible();
        const sectionTitle = (await page.locator('.contrib-wizard__section-title').innerText()).trim();

        const bodyText = await page.locator('body').innerText();
        assertCleanText(
          bodyText,
          `Public wizard ${spec.formKey} step ${stepIdx + 1} (${sectionTitle})`,
          FORBIDDEN_PUBLIC_PHRASES,
        );
        await expect(page.locator('.survey-badge--restricted')).toHaveCount(0);

        // Contributor section checks + evidence capture
        if (spec.captureContributorSection && stepIdx === 0) {
          await expect(page.locator('.contrib-wizard__section-title')).toHaveText('Người cung cấp thông tin');
          const contributorLabels = await page
            .locator('.contrib-fields-stack .survey-field__label-text')
            .allInnerTexts();
          expect(contributorLabels.map((s) => s.trim())).toEqual(['Độ tuổi', 'Giới tính', 'Đối tượng']);

          const privacyLines = page.locator('.contrib-wizard__section-privacy');
          await expect(privacyLines).toHaveCount(1);
          await expect(privacyLines.first()).toHaveText('Những thông tin này không hiển thị công khai.');
          expect(bodyText.split('Những thông tin này không hiển thị công khai.').length - 1).toBe(1);

          await captureAcrossViewports(page, 'contributor-section');
          await captureAt4125AcrossViewports(page, 'public-contributor', true);
        }

        if (spec.formKey === 'kien_truc' && stepIdx === 5) {
          // Step 6: Hình thức — has several measurement unit fields (tầng, m, cm, cm)
          await captureAt4125AcrossViewports(page, 'public-kien_truc-measurements', true);
        }

        if (spec.formKey === 'phi_vat_the' && stepIdx === 1) {
          expect(bodyText).not.toContain('DSVH PVT');
          await expect(
            page.getByText('Được ghi nhận vào danh mục di sản văn hóa phi vật thể cấp nào?', { exact: true }),
          ).toBeVisible();
          await expect(page.getByText('Nội vùng', { exact: true })).toBeVisible();
          await expect(page.getByText('Toàn thể cộng đồng tham gia', { exact: true })).toBeVisible();
          await expect(page.getByText('Không có', { exact: true })).toBeVisible();
          await expect(page.getByText('Nhiều (hơn 3)', { exact: true })).toBeVisible();
          await captureAt4125AcrossViewports(page, 'public-phi_vat_the-noi-vung');
        }

        if (spec.formKey === 'canh_quan' && stepIdx === 1) {
          // Step 2: Công trình tín ngưỡng — enable "Đình = Có" so "Cấp quốc gia" options appear
          await page.locator('[data-field-key="co_dinh"]').getByLabel('Có').check();
          await expect(page.getByText('Cấp Quốc gia đặc biệt', { exact: true })).toBeVisible();
          await expect(page.getByText('Cấp quốc gia', { exact: true })).toBeVisible();
          await expect(page.getByText('Cấp tỉnh', { exact: true })).toBeVisible();
          await captureAt4125AcrossViewports(page, 'public-canh_quan-cap-quoc-gia');
        }

        if (spec.formKey === 'san_pham' && stepIdx === 0) {
          // Verify VNĐ, %, người units stay on same row even at 320px
          for (const vp of [
            { label: '390', width: 390, height: 844 },
            { label: '320', width: 320, height: 568 },
          ]) {
            await page.setViewportSize({ width: vp.width, height: vp.height });
            await assertNoHorizontalOverflow(page, `san_pham-units-${vp.label}`);
            await assertNumberUnitsOnSameRow(page, `san_pham-units-${vp.label}`);
          }
          await page.setViewportSize({ width: 1440, height: 900 });
        }

        if (spec.formKey === 'san_pham' && stepIdx === 3) {
          await expect(page.getByText('Truy xuất nguồn gốc bằng mã QR', { exact: true })).toBeVisible();
        }

        // Mixed section in kien_truc (step 2) must NOT show the all-restricted privacy line; verify m² units on same row
        if (spec.formKey === 'kien_truc' && stepIdx === 1) {
          await expect(page.locator('.contrib-wizard__section-privacy')).toHaveCount(0);
          for (const vp of [
            { label: '390', width: 390, height: 844 },
            { label: '320', width: 320, height: 568 },
          ]) {
            await page.setViewportSize({ width: vp.width, height: vp.height });
            await assertNumberUnitsOnSameRow(page, `kien_truc-step2-units-${vp.label}`);
          }
          await page.setViewportSize({ width: 1440, height: 900 });
        }

        // Representative section screenshot for this form across all 5 viewports
        if (stepIdx === spec.representativeStepIndex) {
          await captureAcrossViewports(page, `form-${spec.formKey}`);
        }
      }
    }

    // 3. Complete submit flow on a clean kien_truc record: review step, success page, and session-ended page
    const submitDraft = await createPublicContributionViaApi(request, {
      formKey: 'kien_truc',
      title: 'Nhà thờ họ cổ giữa làng',
      contributorName: 'Trần Thị Bình',
    });
    await openPublicWizard(page, village.slug, submitDraft.id, submitDraft.token);
    const submitUrl = page.url();

    // Fill contributor section (restricted) + required fields in section 2
    await page.locator('#survey-field-do_tuoi_nguoi_cap_thong_tin').fill('52');
    await page.locator('.contrib-step-tab').nth(1).click();
    await page.locator('#survey-field-ten_cong_trinh').fill('Nhà thờ họ cổ giữa làng');
    await page.locator('#survey-field-vi_tri_dia_li').fill('20.8255');
    await page.locator('#survey-field-vi_tri_dia_li-lng').fill('105.8105');

    // Jump to final step -> Review step
    const kienTrucSteps = await expectSectionCount(page);
    await page.locator('.contrib-step-tab').nth(kienTrucSteps - 1).click();
    await page.getByRole('button', { name: 'Xem lại trước khi gửi' }).click();
    await expect(page.getByRole('heading', { name: 'Tóm tắt hồ sơ của bạn' })).toBeVisible();
    assertCleanText(await page.locator('body').innerText(), 'Public review step', FORBIDDEN_PUBLIC_PHRASES);
    await expect(page.locator('.survey-badge--restricted')).toHaveCount(0);

    // Confirm submit -> Success page
    await page.getByRole('button', { name: 'Gửi hồ sơ' }).click();
    const confirmDialog = page.getByRole('dialog');
    await expect(confirmDialog).toBeVisible();
    assertCleanText(await confirmDialog.innerText(), 'Public confirm submit dialog', FORBIDDEN_PUBLIC_PHRASES);
    await confirmDialog.getByRole('button', { name: 'Gửi hồ sơ' }).click();

    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Cảm ơn bạn! Thông tin đã được gửi tới Ban quản lý.',
    );
    assertCleanText(await page.locator('body').innerText(), 'Public success page', FORBIDDEN_PUBLIC_PHRASES);

    // Session-ended page in a fresh browser context
    const freshCtx = await browser.newContext({ locale: 'vi-VN' });
    try {
      const freshPage = await freshCtx.newPage();
      await freshPage.setViewportSize({ width: 1440, height: 900 });
      await freshPage.goto(submitUrl);
      await expect(freshPage.getByRole('heading', { name: 'Phiên đóng góp đã kết thúc' })).toBeVisible();
      assertCleanText(
        await freshPage.locator('body').innerText(),
        'Public session-ended page',
        FORBIDDEN_PUBLIC_PHRASES,
      );
    } finally {
      await freshCtx.close();
    }

    // 4. Admin screens: list, review page of a record with restricted answers, category picker, decision dialog
    const adminTitle = 'Ngôi đình cổ bên bờ sông';
    const adminRecord = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      title: adminTitle,
      contributorName: 'Lê Văn Cường',
      contributorContact: '0912 345 678',
      restrictedAnswers: {
        do_tuoi_nguoi_cap_thong_tin: 64,
        gioi_tinh_nguoi_cap_thong_tin: 'Nam',
        doi_tuong_nguoi_cap_thong_tin: { value: 'nguoi_dan' },
      },
    });

    await authenticatePage(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/admin/surveys');
    const adminRow: Locator = page.locator('.survey-table tbody tr', { hasText: adminTitle });
    await expect(adminRow).toBeVisible({ timeout: 25_000 });

    // Admin list copy check (chrome, filters, options, headers, all non-title cells + our own row)
    assertCleanText(
      await getAdminListNonTitleText(page),
      'Admin list chrome & filters',
      FORBIDDEN_ADMIN_PHRASES,
    );
    assertCleanText(await adminRow.innerText(), 'Admin list clean row', FORBIDDEN_ADMIN_PHRASES);
    await expect(adminRow.locator('td[data-label="Nhóm"]')).toHaveText('Di sản kiến trúc');

    await captureAcrossViewports(page, 'admin-list');

    // Admin review/edit page
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/admin/surveys/${adminRecord.id}`);
    await expect(page.locator('.survey-category-card')).toBeVisible({ timeout: 25_000 });

    assertCleanText(
      await getAdminTextExcludingGlobalNav(page),
      'Admin review page (section 1)',
      FORBIDDEN_ADMIN_PHRASES,
    );
    const adminRestrictedBadges = page.locator('.survey-badge--restricted');
    await expect(adminRestrictedBadges).toHaveCount(3);
    for (let i = 0; i < 3; i += 1) {
      await expect(adminRestrictedBadges.nth(i)).toHaveText('Không công khai');
    }

    await captureAcrossViewports(page, 'admin-review');
    await captureAt4125AcrossViewports(page, 'admin-review-contributor', true);

    // Category picker dialog
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.survey-category-card').getByRole('button', { name: 'Chọn danh mục' }).click();
    const pickerDialog = page.getByRole('dialog', { name: /danh mục tài nguyên/i });
    await expect(pickerDialog).toBeVisible();
    assertCleanText(await pickerDialog.innerText(), 'Admin category picker dialog', FORBIDDEN_ADMIN_PHRASES);
    await expect(pickerDialog.locator('.survey-cat-section__heading').first()).toContainText(
      'Gợi ý cho nhóm Di sản kiến trúc',
    );

    await captureAcrossViewports(page, 'category-picker', async () => {
      await pickerDialog.locator('.survey-cat-dialog__scroll').evaluate((el) => {
        el.scrollTop = 0;
      });
    });

    await pickerDialog.getByRole('button', { name: 'Huỷ' }).click();
    await expect(pickerDialog).toHaveCount(0);

    // Review decision dialogs (Approve & Reject)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.survey-review-panel').getByRole('button', { name: 'Duyệt', exact: true }).click();
    const approveDialog = page.getByRole('dialog');
    await expect(approveDialog).toBeVisible();
    assertCleanText(await approveDialog.innerText(), 'Admin approve dialog', FORBIDDEN_ADMIN_PHRASES);
    await approveDialog.getByRole('button', { name: 'Huỷ' }).click();
    await expect(approveDialog).toHaveCount(0);

    await page.locator('.survey-review-panel').getByRole('button', { name: 'Từ chối', exact: true }).click();
    const rejectDialog = page.getByRole('dialog');
    await expect(rejectDialog).toBeVisible();
    assertCleanText(await rejectDialog.innerText(), 'Admin reject dialog', FORBIDDEN_ADMIN_PHRASES);
    await rejectDialog.getByRole('button', { name: 'Huỷ' }).click();
    await expect(rejectDialog).toHaveCount(0);
  });
});
