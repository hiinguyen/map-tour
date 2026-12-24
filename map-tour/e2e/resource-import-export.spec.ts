import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Download, Page } from '@playwright/test';
import {
  API_BASE,
  authenticatePage,
  expect,
  getEvidenceDir,
  getFirstVillage,
  test,
} from './fixtures';

const EVIDENCE_DIR = getEvidenceDir('AT-42-03');

// Reuse exceljs already installed in map-tour/server without adding any frontend dependency
const serverRequire = createRequire(new URL('../server/package.json', import.meta.url));
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const ExcelJS = serverRequire('exceljs') as typeof import('../server/node_modules/exceljs/index.d.ts');

const TECHNICAL_TEXT_REGEX =
  /OPEN-\d|\bCR-\d|\bAT-\d|\bGate\b|(?<![\p{L}\p{N}])ô [A-Z]{1,2}\d|\bcột [A-Z]{1,2}(?![\p{L}\p{N}])|\bhàng \d|[Gg]iả định|[Mm]ặc định an toàn|[Mm]igration|[Ss]chema|[Rr]estricted|\b4\.1\.\d+\b/u;

const EXPECTED_TEMPLATE_SHEETS = [
  'Hướng dẫn',
  'Dữ liệu tài nguyên',
  'Danh mục tham chiếu',
  'Mô tả trường',
  'Thông tin mẫu',
];

const EXPECTED_API_CATALOG_17_HEADERS = [
  'STT',
  'Mã API',
  'Nhóm chức năng',
  'Tên API',
  'Mục đích sử dụng',
  'HTTP Method',
  'Endpoint',
  'Đối tượng sử dụng',
  'Yêu cầu xác thực',
  'Tham số đầu vào',
  'Dữ liệu trả về',
  'Mã phản hồi HTTP',
  'Điều kiện lọc/phân trang',
  'Ví dụ request',
  'Ví dụ response hoặc liên kết tài liệu',
  'Mức độ sẵn sàng',
  'Ghi chú',
];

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

async function readDownloadBuffer(download: Download): Promise<Buffer> {
  const downloadPath = await download.path();
  expect(downloadPath, 'Playwright download path must exist').toBeTruthy();
  return fs.readFile(downloadPath!);
}

async function loadWorkbookFromBuffer(buf: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as Parameters<typeof wb.xlsx.load>[0]);
  return wb;
}

async function buildMixedImportXlsxBuffer(input: {
  villageSlug: string;
  duplicateName: string;
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Dữ liệu tài nguyên');
  ws.addRow([
    'external_ref',
    'name',
    'village_slug',
    'resource_group',
    'primary_category',
    'short_description',
    'latitude',
    'longitude',
  ]);
  ws.addRow([
    'Mã tham chiếu ngoài',
    'Tên tài nguyên',
    'Làng',
    'Nhóm tài nguyên',
    'Danh mục chính',
    'Mô tả ngắn',
    'Vĩ độ',
    'Kinh độ',
  ]);
  // Row 3: valid new resource
  ws.addRow([
    'E2E-MIXED-VALID-01',
    'Giếng cổ kiểm thử nhập hỗn hợp',
    input.villageSlug,
    'kien_truc',
    '1.1.1.1',
    'Mô tả ngắn dòng hợp lệ.',
    20.8262,
    105.8109,
  ]);
  // Row 4: error row (invalid village + parent category 1.1.1)
  ws.addRow([
    'E2E-MIXED-ERR-02',
    'Dòng lỗi kiểm thử danh mục cha',
    'lang-khong-ton-tai-xyz',
    'kien_truc',
    '1.1.1',
    'Dòng này phải báo lỗi theo cột.',
    20.8262,
    105.8109,
  ]);
  // Row 5: duplicate suspect (exact same village + name as existing resource)
  ws.addRow([
    'E2E-MIXED-DUP-03',
    input.duplicateName,
    input.villageSlug,
    'kien_truc',
    '1.1.1.1',
    'Dòng nghi trùng tên trong cùng làng.',
    20.8268,
    105.8114,
  ]);

  const raw = await wb.xlsx.writeBuffer();
  return Buffer.from(raw);
}

test.describe('Module 4.2 — Templates, Import, Export, API Catalog & Compact Mobile Nav (AT-42-03)', () => {
  test('compact mobile AdminNav before/after 375px, templates download & exceljs parse, sample(5) import + re-upload already_imported, mixed error+duplicate, JSON/XML/bad-file, export filter verification & API catalog downloads', async ({
    browser,
    request,
    adminKey,
  }) => {
    test.setTimeout(300_000);

    const firstVillage = await getFirstVillage(request);

    // =========================================================================
    // Flow A (recorded video: import-main-flow.webm):
    // Mobile AdminNav before/after 375px + Templates + Full Import flows
    // =========================================================================
    const importVideoDir = path.join(os.tmpdir(), 'map-tour-e2e-video-at42-03-import');
    await fs.mkdir(importVideoDir, { recursive: true });
    const importContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
      recordVideo: { dir: importVideoDir, size: { width: 1280, height: 720 } },
    });
    const page = await importContext.newPage();
    const importVideo = page.video();
    await authenticatePage(page, adminKey);

    try {
      // -----------------------------------------------------------------------
      // 1. Compact Mobile AdminNav verification + before/after screenshots @ 375
      // -----------------------------------------------------------------------
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto('/admin/resources');
      await expect(page.locator('.admin-nav')).toBeVisible({ timeout: 25_000 });
      await assertNoHorizontalOverflow(page, 'AdminNav compact 375px');

      const compactNavHeight = await page
        .locator('.admin-nav')
        .evaluate((el) => Math.round(el.getBoundingClientRect().height));
      expect(compactNavHeight, 'Compact mobile AdminNav at 375px must stay a single compact row <= 64px').toBeLessThanOrEqual(64);

      // Capture "before" (wrapped 13-item nav) vs "after" (new compact single-row strip) at 375px
      await page.locator('.admin-nav-wrap').evaluate((wrap) => {
        (wrap as HTMLElement).style.borderRadius = '12px';
        (wrap as HTMLElement).style.overflow = 'visible';
      });
      await page.locator('.admin-nav').evaluate((el) => {
        el.setAttribute('data-e2e-prev-style', el.getAttribute('style') ?? '');
        (el as HTMLElement).style.flexWrap = 'wrap';
        (el as HTMLElement).style.borderRadius = '12px';
        (el as HTMLElement).style.overflowX = 'visible';
      });
      await captureEvidence(page, '00-nav-before-375.png', 'AdminNav before (wrapped) 375px', false);

      await page.locator('.admin-nav-wrap').evaluate((wrap) => {
        wrap.removeAttribute('style');
      });
      await page.locator('.admin-nav').evaluate((el) => {
        const prev = el.getAttribute('data-e2e-prev-style');
        if (prev) el.setAttribute('style', prev);
        else el.removeAttribute('style');
        el.removeAttribute('data-e2e-prev-style');
      });
      await captureEvidence(page, '00-nav-after-375.png', 'AdminNav after (compact strip) 375px', false);

      // Also verify 320px single-row AdminNav with zero horizontal page overflow
      await page.setViewportSize({ width: 320, height: 568 });
      await assertNoHorizontalOverflow(page, 'AdminNav compact 320px');
      const compactNavHeight320 = await page
        .locator('.admin-nav')
        .evaluate((el) => Math.round(el.getBoundingClientRect().height));
      expect(compactNavHeight320).toBeLessThanOrEqual(64);

      // -----------------------------------------------------------------------
      // 2. Mẫu Excel (/admin/resource-templates)
      // -----------------------------------------------------------------------
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/admin/resource-templates');
      await expect(page.getByRole('heading', { level: 1, name: 'Mẫu Excel nhập tài nguyên' })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId('template-general-section')).toBeVisible();
      await expect(page.getByTestId('template-groups-section').locator('[data-template-group]')).toHaveCount(6);

      // Clean Vietnamese copy audit & styled inline link (non-default browser blue/purple)
      const templatesText = await page.locator('.res-page').innerText();
      expect(templatesText.match(TECHNICAL_TEXT_REGEX)).toBeNull();
      const templatesInlineLinkColor = await page
        .locator('a.admin-inline-link')
        .first()
        .evaluate((el) => window.getComputedStyle(el).color);
      expect(templatesInlineLinkColor).not.toBe('rgb(0, 0, 238)');
      expect(templatesInlineLinkColor).not.toBe('rgb(85, 26, 139)');

      // Category search (diacritic-free) shows selectable leaves ONLY; parents like 1.1.1 NOT offered
      await expect(page.locator('[data-template-category="1.1.1"]')).toHaveCount(0);
      await page.locator('#template-cat-search').fill('ton giao');
      await expect(page.locator('[data-template-category="1.1.1.1"]')).toBeVisible();

      // Capture templates evidence at 1440, 1280, 768, 390, 375, 320
      await captureEvidence(page, '01-templates-1440.png', 'Templates 1440px', true);
      for (const vp of [
        { label: '1280', width: 1280, height: 800 },
        { label: '768', width: 768, height: 1024 },
        { label: '390', width: 390, height: 844 },
        { label: '375', width: 375, height: 812 },
        { label: '320', width: 320, height: 568 },
      ]) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await captureEvidence(page, `01-templates-${vp.label}.png`, `Templates ${vp.label}px`, true);
      }
      await page.setViewportSize({ width: 1440, height: 900 });

      // 2a. Download & parse general.xlsx
      const [generalDownload] = await Promise.all([
        page.waitForEvent('download'),
        page.getByTestId('download-general-template-btn').click(),
      ]);
      const generalWb = await loadWorkbookFromBuffer(await readDownloadBuffer(generalDownload));
      expect(generalWb.worksheets.map((w) => w.name)).toEqual(EXPECTED_TEMPLATE_SHEETS);
      const generalKeys = (generalWb.getWorksheet('Dữ liệu tài nguyên')!.getRow(1).values as unknown[])
        .filter((v): v is string => typeof v === 'string');
      expect(generalKeys).toContain('name');
      expect(generalKeys).toContain('village_slug');
      expect(generalKeys).toContain('resource_group');
      expect(generalKeys).toContain('primary_category');

      // 2b. Download & parse group template (kien_truc)
      const [groupDownload] = await Promise.all([
        page.waitForEvent('download'),
        page.getByTestId('download-group-template-kien_truc').click(),
      ]);
      const groupWb = await loadWorkbookFromBuffer(await readDownloadBuffer(groupDownload));
      expect(groupWb.worksheets.map((w) => w.name)).toEqual(EXPECTED_TEMPLATE_SHEETS);
      const groupKeys = (groupWb.getWorksheet('Dữ liệu tài nguyên')!.getRow(1).values as unknown[])
        .filter((v): v is string => typeof v === 'string');
      expect(groupKeys).toContain('name');
      expect(groupKeys.some((k) => k.startsWith('attr.'))).toBe(true);

      // 2c. Download & parse category template (1.1.1.1)
      const [catDownload] = await Promise.all([
        page.waitForEvent('download'),
        page.getByTestId('download-category-template-1.1.1.1').click(),
      ]);
      const catWb = await loadWorkbookFromBuffer(await readDownloadBuffer(catDownload));
      expect(catWb.worksheets.map((w) => w.name)).toEqual(EXPECTED_TEMPLATE_SHEETS);
      const catKeys = (catWb.getWorksheet('Dữ liệu tài nguyên')!.getRow(1).values as unknown[])
        .filter((v): v is string => typeof v === 'string');
      expect(catKeys).toContain('primary_category');

      // 2d. Download sample(5) workbook to test full import flow
      await page.locator('#sample-rows-input').fill('5');
      const [sampleDownload] = await Promise.all([
        page.waitForEvent('download'),
        page.getByTestId('download-sample-template-btn').click(),
      ]);
      const sampleBuf = await readDownloadBuffer(sampleDownload);
      const sampleWb = await loadWorkbookFromBuffer(sampleBuf);
      const sampleSheet = sampleWb.getWorksheet('Dữ liệu tài nguyên')!;
      const firstSampleName = String(sampleSheet.getRow(3).getCell(2).value ?? '').trim();
      const firstSampleVillageSlug = String(sampleSheet.getRow(3).getCell(3).value ?? '').trim();
      expect(firstSampleName.length).toBeGreaterThan(0);

      // -----------------------------------------------------------------------
      // 3. Nhập tài nguyên (/admin/resource-import): sample(5) -> preview -> commit -> list
      // -----------------------------------------------------------------------
      await page.goto('/admin/resource-import');
      await expect(page.getByRole('heading', { level: 1, name: 'Nhập tài nguyên du lịch' })).toBeVisible({
        timeout: 20_000,
      });

      const sourceLabel = 'Sở VHTTDL Kiểm thử nhập E2E';
      await page.locator('#import-source-name').fill(sourceLabel);
      await page.locator('#import-file-input').setInputFiles({
        name: 'mau-du-lieu-thu-5-dong.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: sampleBuf,
      });
      await page.getByTestId('import-preview-submit-btn').click();

      await expect(page.getByTestId('import-step-2')).toBeVisible({ timeout: 25_000 });
      await expect(page.getByTestId('outcome-count-new')).toContainText('5');
      await expect(page.getByTestId('outcome-count-error')).toContainText('0');

      const importPreviewText = await page.locator('.res-page').innerText();
      expect(importPreviewText.match(TECHNICAL_TEXT_REGEX)).toBeNull();

      // Evidence: import preview across all 6 viewports
      await captureEvidence(page, '02-import-preview-1440.png', 'Import preview 1440px', true);
      for (const vp of [
        { label: '1280', width: 1280, height: 800 },
        { label: '768', width: 768, height: 1024 },
        { label: '390', width: 390, height: 844 },
        { label: '375', width: 375, height: 812 },
        { label: '320', width: 320, height: 568 },
      ]) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await captureEvidence(page, `02-import-preview-${vp.label}.png`, `Import preview ${vp.label}px`, true);
      }
      await page.setViewportSize({ width: 1440, height: 900 });

      // Step 3 confirm dialog -> Step 4 result
      await page.getByTestId('import-open-confirm-btn').click();
      const confirmDialog = page.getByRole('dialog', { name: 'Xác nhận nhập tài nguyên du lịch' });
      await expect(confirmDialog).toBeVisible();
      await expect(confirmDialog.getByTestId('import-confirm-summary')).toContainText('Tổng số tài nguyên sẽ tạo: 5');
      await confirmDialog.getByTestId('import-confirm-commit-btn').click();
      await expect(confirmDialog).toHaveCount(0);

      await expect(page.getByTestId('import-step-4')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('import-result-table').locator('tbody tr[data-result-outcome="imported"]')).toHaveCount(5);

      // Verify newly imported resources appear in /admin/resources
      await page.goto('/admin/resources?status=pending_review');
      await expect(page.getByTestId('resources-table')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('resources-table')).toContainText(firstSampleName);

      // -----------------------------------------------------------------------
      // 4. Re-upload the exact same file -> "Đã nhập trước đó" (5 rows) + cancel batch
      // -----------------------------------------------------------------------
      await page.goto('/admin/resource-import');
      await page.locator('#import-source-name').fill(sourceLabel);
      await page.locator('#import-file-input').setInputFiles({
        name: 'mau-du-lieu-thu-5-dong.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: sampleBuf,
      });
      await page.getByTestId('import-preview-submit-btn').click();
      await expect(page.getByTestId('import-step-2')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('outcome-count-already_imported')).toContainText('5');
      await expect(page.getByTestId('import-open-confirm-btn')).toBeDisabled();

      await page.getByTestId('import-cancel-batch-btn').click();
      await expect(page.getByTestId('import-toast')).toContainText('Đã huỷ lô nhập');

      // -----------------------------------------------------------------------
      // 5. Mixed .xlsx (1 valid + 1 error row + 1 duplicate) -> accept duplicate -> 2 created
      // -----------------------------------------------------------------------
      const mixedBuf = await buildMixedImportXlsxBuffer({
        villageSlug: firstSampleVillageSlug || firstVillage.slug,
        duplicateName: firstSampleName,
      });
      await page.locator('#import-source-name').fill('Nguồn kiểm thử hỗn hợp');
      await page.locator('#import-file-input').setInputFiles({
        name: 'nhap-hon-hop.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: mixedBuf,
      });
      await page.getByTestId('import-preview-submit-btn').click();
      await expect(page.getByTestId('import-step-2')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('outcome-count-new')).toContainText('1');
      await expect(page.getByTestId('outcome-count-error')).toContainText('1');
      await expect(page.getByTestId('outcome-count-duplicate_suspect')).toContainText('1');

      // Error row lists errors cleanly as "Cột <letter> · <label> — <message>" with NO "<label>: <label>:" duplication
      const errRow = page.locator('[data-testid="import-preview-table"] tbody tr[data-import-row="4"]');
      await expect(errRow).toContainText(/Cột [A-Z]+ · (Làng|Danh mục chính) — /);
      const errRowText = await errRow.innerText();
      expect(
        /([^:\n]{2,40}):\s*\1:/iu.test(errRowText),
        `Row error text must not repeat column label: ${errRowText}`,
      ).toBe(false);

      // Duplicate row links to existing resource in a new tab & has "Vẫn tạo mới" checkbox
      const dupRow = page.locator('[data-testid="import-preview-table"] tbody tr[data-import-row="5"]');
      await expect(dupRow.locator('a[target="_blank"]')).toHaveAttribute('href', /^\/admin\/resources\/[0-9a-f-]+$/);
      await page.getByTestId('accept-dup-row-5').check();

      await page.getByTestId('import-open-confirm-btn').click();
      await page.getByTestId('import-confirm-commit-btn').click();
      await expect(page.getByTestId('import-step-4')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('import-result-table').locator('tbody tr[data-result-outcome="imported"]')).toHaveCount(2);
      await expect(page.getByTestId('import-result-table').locator('tbody tr[data-result-outcome="skipped"]')).toHaveCount(1);

      // -----------------------------------------------------------------------
      // 6. JSON upload happy path & XML upload happy path
      // -----------------------------------------------------------------------
      await page.getByRole('button', { name: 'Nhập tệp khác' }).click();
      const jsonPayload = JSON.stringify({
        templateVersion: 'TR-1',
        resources: [
          {
            external_ref: 'E2E-JSON-01',
            name: 'Cổng làng kiểm thử nhập JSON',
            village_slug: firstVillage.slug,
            resource_group: 'kien_truc',
            primary_category: '1.1.1.1',
            short_description: 'Nhập từ định dạng JSON.',
          },
        ],
      });
      await page.locator('#import-source-name').fill('Hệ thống đối tác JSON');
      await page.locator('#import-file-input').setInputFiles({
        name: 'tai-nguyen.json',
        mimeType: 'application/json',
        buffer: Buffer.from(jsonPayload, 'utf-8'),
      });
      await page.getByTestId('import-preview-submit-btn').click();
      await expect(page.getByTestId('outcome-count-new')).toContainText('1');
      await page.getByTestId('import-open-confirm-btn').click();
      await page.getByTestId('import-confirm-commit-btn').click();
      await expect(page.getByTestId('import-step-4')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('import-result-table').locator('tbody tr[data-result-outcome="imported"]')).toHaveCount(1);

      await page.getByRole('button', { name: 'Nhập tệp khác' }).click();
      const xmlPayload = `<?xml version="1.0" encoding="UTF-8"?>
<resources version="TR-1">
  <resource>
    <external_ref>E2E-XML-01</external_ref>
    <name>Cây đa cổ thụ kiểm thử nhập XML</name>
    <village_slug>${firstVillage.slug}</village_slug>
    <resource_group>canh_quan</resource_group>
    <primary_category>1.1.1.5</primary_category>
    <short_description>Nhập từ định dạng XML.</short_description>
  </resource>
</resources>`;
      await page.locator('#import-source-name').fill('Hệ thống đối tác XML');
      await page.locator('#import-file-input').setInputFiles({
        name: 'tai-nguyen.xml',
        mimeType: 'application/xml',
        buffer: Buffer.from(xmlPayload, 'utf-8'),
      });
      await page.getByTestId('import-preview-submit-btn').click();
      await expect(page.getByTestId('outcome-count-new')).toContainText('1');
      await page.getByTestId('import-open-confirm-btn').click();
      await page.getByTestId('import-confirm-commit-btn').click();
      await expect(page.getByTestId('import-step-4')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('import-result-table').locator('tbody tr[data-result-outcome="imported"]')).toHaveCount(1);

      // -----------------------------------------------------------------------
      // 7. Bad file (plain .txt renamed to .xlsx) -> clear Vietnamese error message
      // -----------------------------------------------------------------------
      await page.getByRole('button', { name: 'Nhập tệp khác' }).click();
      await page.locator('#import-source-name').fill('Nguồn tệp lỗi');
      await page.locator('#import-file-input').setInputFiles({
        name: 'tep-gia-mao.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: Buffer.from('Day la noi dung van ban thuan khong phai file Excel.', 'utf-8'),
      });
      await page.getByTestId('import-preview-submit-btn').click();
      const importErr = page.getByTestId('import-error');
      await expect(importErr).toBeVisible({ timeout: 10_000 });
      await expect(importErr).toContainText(/Định dạng tệp không được hỗ trợ/);
      expect((await importErr.innerText()).match(TECHNICAL_TEXT_REGEX)).toBeNull();

      // Verify Lịch sử nhập lists our committed & cancelled batches
      await page.getByRole('tab', { name: 'Lịch sử nhập' }).click();
      await expect(page.getByTestId('import-history-table')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('import-history-table')).toContainText('tai-nguyen.xml');
      await expect(page.getByTestId('import-history-table')).toContainText('tai-nguyen.json');
    } finally {
      await importContext.close();
      if (importVideo) {
        await importVideo.saveAs(path.join(EVIDENCE_DIR, 'import-main-flow.webm'));
      }
    }

    // =========================================================================
    // Flow B (recorded video: export-main-flow.webm):
    // Export with filters (both /admin/resource-export & /admin/resources) + API Catalog
    // =========================================================================
    const exportVideoDir = path.join(os.tmpdir(), 'map-tour-e2e-video-at42-03-export');
    await fs.mkdir(exportVideoDir, { recursive: true });
    const exportContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
      recordVideo: { dir: exportVideoDir, size: { width: 1280, height: 720 } },
    });
    const exportPage = await exportContext.newPage();
    const exportVideo = exportPage.video();
    await authenticatePage(exportPage, adminKey);

    try {
      // -----------------------------------------------------------------------
      // 8. Xuất tài nguyên (/admin/resource-export): filter -> live count -> download & compare rows
      // -----------------------------------------------------------------------
      await exportPage.goto('/admin/resource-export');
      await expect(exportPage.getByRole('heading', { level: 1, name: 'Xuất tài nguyên du lịch' })).toBeVisible({
        timeout: 20_000,
      });

      await exportPage.locator('#export-filter-group').selectOption('kien_truc');
      await exportPage.locator('#export-filter-status').selectOption('pending_review');

      // Query backend list API with the exact same filter to compare expected count & codes
      const expectedListRes = await request.get(
        `${API_BASE}/admin/resources?group=kien_truc&status=pending_review&pageSize=100`,
        { headers: { 'x-admin-key': adminKey } },
      );
      expect(expectedListRes.ok()).toBeTruthy();
      const expectedListJson = (await expectedListRes.json()) as {
        total: number;
        items: Array<{ code: string; name: string }>;
      };
      expect(expectedListJson.total).toBeGreaterThan(0);

      await expect(exportPage.getByTestId('export-matching-count')).toContainText(
        `Số tài nguyên sẽ xuất: ${expectedListJson.total}`,
        { timeout: 10_000 },
      );

      const exportPageText = await exportPage.locator('.res-page').innerText();
      expect(exportPageText.match(TECHNICAL_TEXT_REGEX)).toBeNull();

      // Evidence: export page at all 6 viewports
      await captureEvidence(exportPage, '03-export-1440.png', 'Export page 1440px', true);
      for (const vp of [
        { label: '1280', width: 1280, height: 800 },
        { label: '768', width: 768, height: 1024 },
        { label: '390', width: 390, height: 844 },
        { label: '375', width: 375, height: 812 },
        { label: '320', width: 320, height: 568 },
      ]) {
        await exportPage.setViewportSize({ width: vp.width, height: vp.height });
        await captureEvidence(exportPage, `03-export-${vp.label}.png`, `Export page ${vp.label}px`, true);
      }
      await exportPage.setViewportSize({ width: 1440, height: 900 });

      const [exportDownload] = await Promise.all([
        exportPage.waitForEvent('download'),
        exportPage.getByTestId('export-excel-submit-btn').click(),
      ]);
      const exportWb = await loadWorkbookFromBuffer(await readDownloadBuffer(exportDownload));
      expect(exportWb.worksheets.map((w) => w.name)).toEqual(['Tài nguyên', 'Điều kiện xuất', 'Danh mục']);

      const dataSheet = exportWb.getWorksheet('Tài nguyên')!;
      const exportedCodes: string[] = [];
      for (let r = 4; r <= dataSheet.rowCount; r += 1) {
        const codeVal = String(dataSheet.getRow(r).getCell(1).value ?? '').trim();
        if (codeVal) exportedCodes.push(codeVal);
      }
      expect(exportedCodes.sort()).toEqual(expectedListJson.items.map((it) => it.code).sort());

      // Also verify "Xuất Excel" button on /admin/resources exports the CURRENT filters
      await exportPage.goto('/admin/resources?group=kien_truc&status=pending_review');
      await expect(exportPage.getByTestId('resources-table')).toBeVisible({ timeout: 20_000 });
      const [listExportDownload] = await Promise.all([
        exportPage.waitForEvent('download'),
        exportPage.getByTestId('list-export-excel-btn').click(),
      ]);
      const listExportWb = await loadWorkbookFromBuffer(await readDownloadBuffer(listExportDownload));
      const listSheet = listExportWb.getWorksheet('Tài nguyên')!;
      const listExportedCodes: string[] = [];
      for (let r = 4; r <= listSheet.rowCount; r += 1) {
        const codeVal = String(listSheet.getRow(r).getCell(1).value ?? '').trim();
        if (codeVal) listExportedCodes.push(codeVal);
      }
      expect(listExportedCodes.sort()).toEqual(expectedListJson.items.map((it) => it.code).sort());

      // -----------------------------------------------------------------------
      // 9. Danh mục API (/admin/api-catalog): filters + download xlsx (17 headers) & openapi.json
      // -----------------------------------------------------------------------
      await exportPage.goto('/admin/api-catalog');
      await expect(exportPage.getByRole('heading', { level: 1, name: 'Danh mục API hệ thống' })).toBeVisible({
        timeout: 20_000,
      });
      await expect(exportPage.getByTestId('api-catalog-table')).toBeVisible();
      await expect(exportPage.getByTestId('api-readiness-legend')).toContainText('LIVE');
      await expect(exportPage.getByTestId('api-readiness-legend')).toContainText('BLOCKED');

      const catalogPageText = await exportPage.locator('.res-page').innerText();
      expect(catalogPageText.match(TECHNICAL_TEXT_REGEX)).toBeNull();

      // Evidence: API catalog at all 6 viewports
      await captureEvidence(exportPage, '04-api-catalog-1440.png', 'API Catalog 1440px', true);
      for (const vp of [
        { label: '1280', width: 1280, height: 800 },
        { label: '768', width: 768, height: 1024 },
        { label: '390', width: 390, height: 844 },
        { label: '375', width: 375, height: 812 },
        { label: '320', width: 320, height: 568 },
      ]) {
        await exportPage.setViewportSize({ width: vp.width, height: vp.height });
        await captureEvidence(exportPage, `04-api-catalog-${vp.label}.png`, `API Catalog ${vp.label}px`, true);
      }
      await exportPage.setViewportSize({ width: 1440, height: 900 });

      // Filter by BLOCKED -> shows /api/v1/resources
      await exportPage.locator('#api-filter-readiness').selectOption('BLOCKED');
      await expect(exportPage.getByTestId('api-catalog-table')).toContainText('/api/v1/resources');

      // Download MAP_TOUR_API_CATALOG.xlsx and verify all 17 exact headers
      const [apiXlsxDownload] = await Promise.all([
        exportPage.waitForEvent('download'),
        exportPage.getByTestId('download-api-catalog-xlsx-btn').click(),
      ]);
      const apiWb = await loadWorkbookFromBuffer(await readDownloadBuffer(apiXlsxDownload));
      const apiSheet = apiWb.getWorksheet('Danh mục API')!;
      const actual17Headers = EXPECTED_API_CATALOG_17_HEADERS.map((_, idx) =>
        String(apiSheet.getRow(1).getCell(idx + 1).value ?? ''),
      );
      expect(actual17Headers).toEqual(EXPECTED_API_CATALOG_17_HEADERS);

      // Download openapi.json and verify OpenAPI 3.0.3 structure
      const [openApiDownload] = await Promise.all([
        exportPage.waitForEvent('download'),
        exportPage.getByTestId('download-openapi-json-btn').click(),
      ]);
      const openApiText = (await readDownloadBuffer(openApiDownload)).toString('utf-8');
      const openApiParsed = JSON.parse(openApiText) as { openapi: string; paths: Record<string, unknown> };
      expect(openApiParsed.openapi).toBe('3.0.3');
      expect(Object.keys(openApiParsed.paths).length).toBeGreaterThan(20);
    } finally {
      await exportContext.close();
      if (exportVideo) {
        await exportVideo.saveAs(path.join(EVIDENCE_DIR, 'export-main-flow.webm'));
      }
    }
  });
});
