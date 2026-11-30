import path from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  API_BASE,
  createSubmittedSurveyViaApi,
  createValidPngBuffer,
  expect,
  getEvidenceDir,
  readAdminKey,
  setSurveyCategoriesViaApi,
  test,
} from './fixtures';

const EVIDENCE_DIR = getEvidenceDir('AT-44-02');

const TECHNICAL_TEXT_REGEX =
  /OPEN-\d|\bCR-\d|\bAT-\d|\bGate\b|(?<![\p{L}\p{N}])ô [A-Z]{1,2}\d|\bcột [A-Z]{1,2}(?![\p{L}\p{N}])|\bhàng \d|[Gg]iả định|[Mm]ặc định an toàn|[Mm]igration|[Ss]chema|[Rr]estricted|[a-z]+_[a-z_]+|\b4\.1\.\d+\b/u;

async function waitForFontsAndPaint(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    scrollWidth,
    `${label}: scrollWidth (${scrollWidth}) must not exceed clientWidth (${clientWidth})`,
  ).toBeLessThanOrEqual(clientWidth + 1);
}

async function captureEvidence(page: Page, filename: string, label: string, fullPage = true) {
  await waitForFontsAndPaint(page);
  await assertNoHorizontalOverflow(page, label);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, filename), fullPage });
}

async function approveSurveyViaApi(
  request: APIRequestContext,
  input: { id: string; revision: number; primaryCategory: string },
  adminKey = readAdminKey(),
): Promise<void> {
  const catResult = await setSurveyCategoriesViaApi(
    request,
    { id: input.id, revision: input.revision, primary: input.primaryCategory, secondary: [] },
    adminKey,
  );
  const res = await request.post(`${API_BASE}/admin/surveys/${input.id}/review`, {
    headers: { 'x-admin-key': adminKey },
    data: { revision: catResult.revision, decision: 'approve' },
  });
  expect(res.status()).toBe(200);
}

function stripDiacritics(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

test.describe('Module 4.4 — Admin Tourism Resources Management (AT-44-02)', () => {
  test('401 key gate, register unregistered entities, override/reset, manual create with duplicate warning, map, categories, private blob media, survey link rules, lifecycle, archive/restore, filters, URL sync & mobile 320-1440px evidence', async ({
    page,
    request,
    adminKey,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    // =========================================================================
    // 1. 401 -> Key gate enforcement (missing key -> /admin/login -> invalid key -> valid key)
    // =========================================================================
    await page.goto('/admin/resources');
    await expect(page).toHaveURL(/\/admin\/login\?next=%2Fadmin%2Fresources/, { timeout: 25_000 });
    await expect(page.getByRole('heading', { level: 1, name: 'Đăng nhập hệ thống quản lý' })).toBeVisible();
    await page.getByText('Dùng khoá quản trị (chế độ chuyển tiếp)').click();
    const keyInput = page.locator('#admin-key');
    await expect(keyInput).toBeVisible();
    await expect(page.getByTestId('resources-table')).toHaveCount(0);

    // Submit an invalid key -> backend returns 401 -> gate redirects back to /admin/login with Vietnamese error alert
    await keyInput.fill('invalid-admin-key-e2e-401');
    await page.getByRole('button', { name: 'Tiếp tục' }).click();
    await expect(page).toHaveURL(/\/admin\/login\?next=%2Fadmin%2Fresources/, { timeout: 15_000 });
    await expect(page.getByRole('alert')).toContainText(/Khóa quản trị không đúng|hết hiệu lực/);
    await expect(page.getByTestId('resources-table')).toHaveCount(0);

    // Submit the valid admin key -> unlocks the management UI
    const legacyDetails = page.getByTestId('staff-legacy-key-disclosure');
    if (!(await page.locator('#admin-key').isVisible())) {
      await legacyDetails.locator('summary').click();
    }
    await page.locator('#admin-key').fill(adminKey);
    await page.getByRole('button', { name: 'Tiếp tục' }).click();
    await expect(page).toHaveURL(/\/admin\/resources/, { timeout: 25_000 });
    await expect(page.getByRole('tab', { name: 'Danh sách tài nguyên' })).toBeVisible({ timeout: 25_000 });
    await expect(page.locator('.admin-nav [aria-current="page"]')).toHaveText('Quản lý tài nguyên');

    // Verify no "Công bố" button anywhere
    await expect(page.getByRole('button', { name: /Công bố/i })).toHaveCount(0);

    // =========================================================================
    // 2. Register a site and a craft_product from "Dữ liệu có sẵn chưa đăng ký"
    // =========================================================================
    await page.getByRole('tab', { name: 'Dữ liệu có sẵn chưa đăng ký' }).click();
    await expect(page.getByTestId('unregistered-section')).toBeVisible();
    await expect(page.getByTestId('unregistered-table')).toBeVisible({ timeout: 20_000 });

    // Evidence: unregistered tab at 1440 & 1280
    await captureEvidence(page, '03-unregistered-1440.png', 'Unregistered tab 1440px', true);
    await page.setViewportSize({ width: 1280, height: 800 });
    await captureEvidence(page, '03-unregistered-1280.png', 'Unregistered tab 1280px', true);
    await page.setViewportSize({ width: 1440, height: 900 });

    // 2a. Filter to site & register first site
    await page.locator('#unreg-filter-type').selectOption('site');
    const firstSiteRow = page.locator('[data-testid="unregistered-table"] tbody tr[data-unreg-type="site"]').first();
    await expect(firstSiteRow).toBeVisible({ timeout: 20_000 });
    const siteEntityName = (await firstSiteRow.locator('td').nth(1).locator('strong').innerText()).trim();
    const siteVillageName = (await firstSiteRow.locator('td').nth(3).innerText()).trim();

    await firstSiteRow.getByRole('button', { name: 'Đăng ký quản lý' }).click();
    const regDialog = page.getByRole('dialog', { name: /Xác nhận đăng ký quản lý tài nguyên/ });
    await expect(regDialog).toBeVisible();
    const siteGroupSelect = regDialog.locator('select').first();
    if ((await siteGroupSelect.inputValue()) === '') {
      await siteGroupSelect.selectOption('kien_truc');
    }
    await regDialog.getByRole('button', { name: 'Xác nhận đăng ký' }).click();
    await expect(regDialog).toHaveCount(0);

    const regBanner = page.getByTestId('register-success-banner');
    await expect(regBanner).toBeVisible();
    await expect(regBanner).toContainText(siteEntityName);
    const siteResourceHref = await regBanner.locator('a').first().getAttribute('href');
    expect(siteResourceHref).toMatch(/^\/admin\/resources\/[0-9a-f-]+$/);

    // 2b. Filter to craft_product & register via checkbox + bulk button
    await page.locator('#unreg-filter-type').selectOption('craft_product');
    const firstCraftRow = page
      .locator('[data-testid="unregistered-table"] tbody tr[data-unreg-type="craft_product"]')
      .first();
    await expect(firstCraftRow).toBeVisible({ timeout: 20_000 });
    const craftEntityName = (await firstCraftRow.locator('td').nth(1).locator('strong').innerText()).trim();
    await firstCraftRow.locator('input[type="checkbox"]').check();
    await page.getByRole('button', { name: /Đăng ký các mục đã chọn \(1\)/ }).click();

    const craftDialog = page.getByRole('dialog', { name: /Xác nhận đăng ký quản lý tài nguyên/ });
    await expect(craftDialog).toBeVisible();
    await expect(craftDialog.locator('select').first()).toHaveValue('san_pham');
    await craftDialog.getByRole('button', { name: 'Xác nhận đăng ký' }).click();
    await expect(craftDialog).toHaveCount(0);
    await expect(page.getByTestId('register-success-banner')).toContainText(craftEntityName);

    // =========================================================================
    // 3. Linked resource detail: override name + reset ("Dùng lại dữ liệu gốc")
    // =========================================================================
    await page.goto(siteResourceHref!);
    await expect(page.getByTestId('resource-detail-title')).toHaveText(siteEntityName, { timeout: 20_000 });

    const nameFieldWrapper = page.locator('[data-field-override="name"]');
    await expect(nameFieldWrapper).toContainText('Theo dữ liệu gốc');

    const overriddenName = `${siteEntityName} (hiệu chỉnh tên)`;
    await page.locator('#detail-name').fill(overriddenName);
    await page.getByRole('button', { name: 'Lưu thông tin chung' }).click();

    await expect(page.getByTestId('resource-detail-title')).toHaveText(overriddenName);
    await expect(nameFieldWrapper).toContainText('Đã chỉnh riêng');
    const resetNameBtn = nameFieldWrapper.getByRole('button', { name: 'Dùng lại dữ liệu gốc' });
    await expect(resetNameBtn).toBeVisible();

    await resetNameBtn.click();
    await expect(page.getByTestId('resource-detail-title')).toHaveText(siteEntityName);
    await expect(page.locator('#detail-name')).toHaveValue(siteEntityName);
    await expect(nameFieldWrapper).toContainText('Theo dữ liệu gốc');

    // Capture the villageId of this resource via API so we can seed surveys in the exact same village
    const siteResourceId = siteResourceHref!.split('/').pop()!;
    const siteDetailRes = await request.get(`${API_BASE}/admin/resources/${siteResourceId}`, {
      headers: { 'x-admin-key': adminKey },
    });
    expect(siteDetailRes.ok()).toBeTruthy();
    const siteDetailJson = (await siteDetailRes.json()) as { villageId: string; villageSlug: string };

    // =========================================================================
    // 4. Create manual resource with live duplicate warning (non-blocking) + map
    // =========================================================================
    await page.goto('/admin/resources/new');
    await expect(page.getByRole('heading', { level: 1, name: 'Thêm tài nguyên du lịch mới' })).toBeVisible({
      timeout: 20_000,
    });

    await page.locator('#create-village').selectOption(siteDetailJson.villageId);
    await page.locator('#create-group').selectOption('kien_truc');
    // Same village + same name triggers non-blocking duplicate warning panel
    await page.locator('#create-name').fill(siteEntityName);
    const dupPanel = page.getByTestId('duplicate-warnings-panel');
    await expect(dupPanel).toBeVisible({ timeout: 10_000 });
    await expect(dupPanel).toContainText(siteEntityName);

    await page.locator('#create-short-desc').fill('Hồ sơ tạo thủ công để kiểm thử quy trình quản lý tài nguyên.');
    await page.locator('#create-desc').fill('Mô tả chi tiết công trình kiến trúc truyền thống của làng nghề.');
    await page.locator('#create-address').fill(`Khu trung tâm ${siteVillageName}`);
    await page.locator('#create-resource-position').fill('20.826100');
    await page.locator('#create-resource-position-lng').fill('105.810800');
    await page.locator('#create-source-name').fill('Sổ kiểm kê di tích địa phương');

    // Evidence: create page with live duplicate warning at 1440 & 1280
    await captureEvidence(page, '04-create-duplicate-1440.png', 'Create + duplicate warning 1440px', true);
    await page.setViewportSize({ width: 1280, height: 800 });
    await captureEvidence(page, '04-create-duplicate-1280.png', 'Create + duplicate warning 1280px', true);
    await page.setViewportSize({ width: 1440, height: 900 });

    // Duplicate warning does NOT block creation -> submit succeeds
    await page.getByRole('button', { name: 'Tạo tài nguyên' }).click();
    await expect(page).toHaveURL(/\/admin\/resources\/[0-9a-f-]+$/, { timeout: 20_000 });
    await expect(page.getByTestId('resource-status-badge')).toHaveText('Hồ sơ mới');
    const manualResourceUrl = page.url();
    const manualResourceId = manualResourceUrl.split('/').pop()!;

    // =========================================================================
    // 5. Detail page: map position, categories, private blob media + cover
    // =========================================================================
    // 5a. Update position via GeoPointPicker and save
    await page.locator('#detail-resource-position').fill('20.826450');
    await page.locator('#detail-resource-position-lng').fill('105.811250');
    await page.getByRole('button', { name: 'Lưu vị trí' }).click();
    await expect(page.getByTestId('resource-toast')).toContainText('Đã lưu vị trí');

    // 5b. Assign primary + secondary categories via ResourceCategoryPickerDialog
    await page.getByTestId('resource-categories-section').getByRole('button', { name: 'Chọn danh mục' }).click();
    const catDialog = page.getByRole('dialog', { name: /danh mục tài nguyên/i });
    await expect(catDialog).toBeVisible();
    await catDialog
      .locator('[data-category-code="1.1.1.1"][data-category-leaf="true"] input[type="radio"]')
      .first()
      .check();
    await catDialog
      .locator('[data-category-code="1.1.2.1"][data-category-leaf="true"] input[type="checkbox"]')
      .first()
      .check();
    await catDialog.getByRole('button', { name: 'Lưu danh mục' }).click();
    await expect(catDialog).toHaveCount(0);
    await expect(page.getByTestId('resource-primary-category')).toHaveAttribute('data-category-code', '1.1.1.1');
    await expect(page.getByTestId('resource-categories-section')).toContainText('1.1.2.1');

    // 5c. Specialized attributes: collapsed by default, compact page height <= 4500px, open panel to edit & save
    const toc = page.getByTestId('resource-section-toc');
    await expect(toc).toBeVisible();
    await expect(toc.locator('a')).toHaveCount(10);

    const attrPanels = page.locator('[data-testid="resource-attributes-form"] details[data-attr-section]');
    const panelCount = await attrPanels.count();
    expect(panelCount).toBeGreaterThan(1);
    for (let i = 0; i < panelCount; i += 1) {
      await expect(attrPanels.nth(i)).not.toHaveAttribute('open', '');
      await expect(attrPanels.nth(i).locator('summary')).toContainText(/đã điền \d+\/\d+ trường/);
    }

    // Open the first specialized attribute panel, edit a field, save, verify count increments, then collapse via keyboard
    const firstAttrPanel = attrPanels.first();
    const firstAttrSummary = firstAttrPanel.locator('summary');
    await firstAttrSummary.click();
    await expect(firstAttrPanel).toHaveAttribute('open', '');
    const firstTextInput = firstAttrPanel.locator('input[type="text"]').first();
    await expect(firstTextInput).toBeVisible();
    await firstTextInput.fill('Chùa cổ Làng Chuông');
    await page.getByRole('button', { name: 'Lưu thông tin chuyên ngành' }).click();
    await expect(page.getByTestId('resource-toast')).toContainText('Đã lưu thông tin chuyên ngành');
    await expect(firstAttrSummary).toContainText(/đã điền 1\/\d+ trường/);

    // Collapse panel back using keyboard Enter to verify keyboard accessibility
    await firstAttrSummary.focus();
    await page.keyboard.press('Enter');
    await expect(firstAttrPanel).not.toHaveAttribute('open', '');

    // 5d. Upload private PNG image + set cover -> image loads via authenticated blob URL
    const pngBuffer = createValidPngBuffer(120, 90);
    await page.locator('#resource-media-file').setInputFiles({
      name: 'mat-tien-dinh.png',
      mimeType: 'image/png',
      buffer: pngBuffer,
    });
    await page.locator('#resource-media-caption').fill('Ảnh mặt tiền công trình');
    await page.getByTestId('resource-media-section').getByRole('button', { name: 'Tải lên' }).click();

    const ownMediaCard = page.locator('[data-testid="own-media-grid"] .res-media-card').first();
    await expect(ownMediaCard).toBeVisible({ timeout: 20_000 });
    const mediaImg = ownMediaCard.locator('img');
    await expect(mediaImg).toBeVisible({ timeout: 15_000 });
    await expect(mediaImg).toHaveAttribute('src', /^blob:/);
    await expect
      .poll(async () => mediaImg.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 10_000 })
      .toBeGreaterThan(0);

    await ownMediaCard.getByRole('button', { name: 'Đặt ảnh đại diện' }).click();
    await expect(ownMediaCard).toHaveAttribute('data-is-cover', 'true');
    await expect(ownMediaCard).toContainText('Ảnh đại diện');

    // =========================================================================
    // 6. Link survey: refused for non-approved survey (UI message), succeeds for approved
    // =========================================================================
    const unapprovedSurvey = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      villageId: siteDetailJson.villageId,
      title: 'Khảo sát chưa duyệt kiểm thử liên kết tài nguyên',
    });
    const approvedSurveyTitle = 'Khảo sát đã duyệt kiểm thử liên kết tài nguyên';
    const approvedSurvey = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      villageId: siteDetailJson.villageId,
      title: approvedSurveyTitle,
    });
    await approveSurveyViaApi(
      request,
      { id: approvedSurvey.id, revision: approvedSurvey.revision, primaryCategory: '1.1.1.1' },
      adminKey,
    );

    // Reload to refresh same-village survey options
    await page.reload();
    await expect(page.getByTestId('resource-detail-title')).toBeVisible({ timeout: 20_000 });

    // Attempt to link the non-approved survey -> refused with clear Vietnamese message (no raw error codes)
    await page.locator('#link-survey-select').selectOption(unapprovedSurvey.id);
    await page.getByRole('button', { name: 'Liên kết hồ sơ' }).click();
    const linkErr = page.getByTestId('survey-link-error');
    await expect(linkErr).toBeVisible({ timeout: 10_000 });
    await expect(linkErr).toContainText(/đã được duyệt/);
    const linkErrText = await linkErr.innerText();
    expect(linkErrText.match(TECHNICAL_TEXT_REGEX)).toBeNull();

    // Now link the approved survey -> succeeds and renders clickable link to /admin/surveys/:id
    await page.locator('#link-survey-select').selectOption(approvedSurvey.id);
    await page.getByRole('button', { name: 'Liên kết hồ sơ' }).click();
    const linkedList = page.getByTestId('linked-surveys-list');
    await expect(linkedList).toBeVisible();
    await expect(linkedList.locator(`a[href="/admin/surveys/${approvedSurvey.id}"]`)).toContainText(
      approvedSurveyTitle,
    );

    // =========================================================================
    // 7. Lifecycle: submit -> verify -> edit returns to "Chờ kiểm tra"; NO "Công bố"
    // =========================================================================
    await expect(page.getByRole('button', { name: /Công bố/i })).toHaveCount(0);
    await page.getByRole('button', { name: 'Gửi kiểm tra' }).click();
    await expect(page.getByTestId('resource-status-badge')).toHaveText('Chờ kiểm tra');

    await expect(page.getByRole('button', { name: /Công bố/i })).toHaveCount(0);
    await page.getByRole('button', { name: 'Xác minh' }).click();
    await expect(page.getByTestId('resource-status-badge')).toHaveText('Đã xác minh');
    await expect(page.getByRole('button', { name: /Công bố/i })).toHaveCount(0);

    // Evidence: detail page in rich verified state at 1440 & 1280 (panels collapsed by default -> compact <= 4500px)
    const collapsedDetailHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    expect(
      collapsedDetailHeight,
      `Detail page height at 1440px (${collapsedDetailHeight}px) must be <= 4500px with attribute panels collapsed`,
    ).toBeLessThanOrEqual(4500);
    await captureEvidence(page, '02-detail-1440.png', 'Detail page 1440px', true);
    await page.setViewportSize({ width: 1280, height: 800 });
    await captureEvidence(page, '02-detail-1280.png', 'Detail page 1280px', true);
    await page.setViewportSize({ width: 1440, height: 900 });

    // Edit content while verified -> automatically reverts to "Chờ kiểm tra"
    await page
      .locator('#detail-short-desc')
      .fill('Mô tả ngắn cập nhật sau khi xác minh — kiểm tra tự động chuyển về Chờ kiểm tra.');
    await page.getByRole('button', { name: 'Lưu thông tin chung' }).click();
    await expect(page.getByTestId('resource-status-badge')).toHaveText('Chờ kiểm tra');
    await expect(page.getByTestId('resource-toast')).toContainText('Chờ kiểm tra');

    // =========================================================================
    // 8. Archive with reason -> restore
    // =========================================================================
    await page.getByTestId('resource-status-section').getByRole('button', { name: 'Lưu trữ' }).click();
    const archiveDialog = page.getByRole('dialog', { name: 'Chuyển tài nguyên vào lưu trữ' });
    await expect(archiveDialog).toBeVisible();
    await expect(archiveDialog.getByRole('button', { name: 'Xác nhận lưu trữ' })).toBeDisabled();
    await archiveDialog.locator('#archive-reason-input').fill('Tạm lưu trữ để đối chiếu lại thông tin di tích.');
    await archiveDialog.getByRole('button', { name: 'Xác nhận lưu trữ' }).click();
    await expect(archiveDialog).toHaveCount(0);

    await expect(page.getByTestId('resource-status-badge')).toHaveText('Lưu trữ');
    await expect(page.locator('#detail-name')).toBeDisabled();
    await expect(page.getByTestId('resource-status-section')).toContainText('Tạm lưu trữ để đối chiếu lại thông tin');

    await page.getByRole('button', { name: 'Khôi phục' }).click();
    await expect(page.getByTestId('resource-status-badge')).toHaveText('Chờ kiểm tra');
    await expect(page.locator('#detail-name')).toBeEnabled();

    // =========================================================================
    // 9. Events history + clean Vietnamese copy audit (zero internal/technical jargon)
    // =========================================================================
    const eventsSection = page.getByTestId('resource-events-section');
    await expect(eventsSection).toContainText('Quản trị (khoá chung)');
    await expect(eventsSection.locator('[data-event-action="created"]')).toBeVisible();
    await expect(eventsSection.locator('[data-event-action="categorized"]')).toBeVisible();
    await expect(eventsSection.locator('[data-event-action="media_added"]')).toBeVisible();
    await expect(eventsSection.locator('[data-event-action="survey_linked"]')).toBeVisible();
    await expect(eventsSection.locator('[data-event-action="archived"]')).toBeVisible();
    await expect(eventsSection.locator('[data-event-action="restored"]')).toBeVisible();

    const detailBodyText = await page.locator('.res-page').evaluate((root) => {
      const clone = root.cloneNode(true) as HTMLElement;
      // Exclude option labels from #link-survey-select because earlier E2E specs seed survey titles containing "4.1.x" / "AT-41-xx"
      clone.querySelector('#link-survey-select')?.remove();
      return clone.innerText;
    });
    expect(detailBodyText.match(TECHNICAL_TEXT_REGEX)).toBeNull();

    // Mobile & tablet evidence for detail page (768, 390, 375, 320)
    for (const vp of [
      { label: '768', width: 768, height: 1024 },
      { label: '390', width: 390, height: 844 },
      { label: '375', width: 375, height: 812 },
      { label: '320', width: 320, height: 568 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await captureEvidence(page, `06-detail-${vp.label}.png`, `Detail page ${vp.label}px`, true);
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // =========================================================================
    // 10. List page: evidence, filters, diacritic-free search, URL query persistence
    // =========================================================================
    await page.goto('/admin/resources');
    await expect(page.getByTestId('resources-table')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(`tr[data-resource-id="${manualResourceId}"]`)).toBeVisible();
    await expect(page.locator(`tr[data-resource-id="${siteResourceId}"]`)).toBeVisible();

    const listBodyText = await page.locator('.res-page').innerText();
    expect(listBodyText.match(TECHNICAL_TEXT_REGEX)).toBeNull();

    // Evidence: desktop list at 1440 & 1280
    await captureEvidence(page, '01-list-1440.png', 'Resources list 1440px', true);
    await page.setViewportSize({ width: 1280, height: 800 });
    await captureEvidence(page, '01-list-1280.png', 'Resources list 1280px', true);
    await page.setViewportSize({ width: 1440, height: 900 });

    // Mobile & tablet evidence for list page (768, 390, 375, 320) — verify cards replace table at <= 768px
    for (const vp of [
      { label: '768', width: 768, height: 1024 },
      { label: '390', width: 390, height: 844 },
      { label: '375', width: 375, height: 812 },
      { label: '320', width: 320, height: 568 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(page.getByTestId('resources-cards')).toBeVisible();
      await expect(page.getByTestId('resources-table')).toBeHidden();
      await captureEvidence(page, `05-list-${vp.label}.png`, `Resources list ${vp.label}px`, true);
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // Diacritic-free search + group + status filters + URL persistence across reload
    const asciiSearchQuery = stripDiacritics(siteEntityName).split(/\s+/).slice(0, 2).join(' ');
    await page.locator('#res-search-input').fill(asciiSearchQuery);
    await page.locator('#res-filter-group').selectOption('kien_truc');
    await page.locator('#res-filter-status').selectOption('pending_review');

    await expect(page).toHaveURL(/q=/, { timeout: 5_000 });
    await expect(page).toHaveURL(/group=kien_truc/);
    await expect(page).toHaveURL(/status=pending_review/);
    await expect(page.locator(`tr[data-resource-id="${manualResourceId}"]`)).toBeVisible();
    // Registered site is still in draft so it must not appear under status=pending_review
    await expect(page.locator(`tr[data-resource-id="${siteResourceId}"]`)).toHaveCount(0);

    // Reload -> filters and filtered rows persist from URL query params
    await page.reload();
    await expect(page.locator('#res-search-input')).toHaveValue(asciiSearchQuery, { timeout: 20_000 });
    await expect(page.locator('#res-filter-group')).toHaveValue('kien_truc');
    await expect(page.locator('#res-filter-status')).toHaveValue('pending_review');
    await expect(page.locator(`tr[data-resource-id="${manualResourceId}"]`)).toBeVisible();
    await expect(page.locator(`tr[data-resource-id="${siteResourceId}"]`)).toHaveCount(0);
  });
});
