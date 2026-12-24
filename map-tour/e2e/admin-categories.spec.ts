import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  API_BASE,
  authenticatePage,
  createSubmittedSurveyViaApi,
  expect,
  getEvidenceDir,
  setSurveyCategoriesViaApi,
  test,
} from './fixtures';

const EVIDENCE_DIR = getEvidenceDir('AT-41-18');

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    scrollWidth,
    `${label}: scrollWidth (${scrollWidth}) must not exceed clientWidth (${clientWidth})`,
  ).toBeLessThanOrEqual(clientWidth + 2);
}

test.describe('CR-02 Admin Tourism Resource Categories (AT-41-18)', () => {
  test('full category workflow: block approve without primary, search "dinh", suggestions first, 4th secondary disabled, group heading non-selectable, approved recategorization, list filter, public isolation & 375px layout', async ({
    browser,
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    // Seed main submitted 4.1.1 record
    const mainTitle = 'Đình cổ phân loại tài nguyên CR-02';
    const mainRec = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      title: mainTitle,
      contributorName: 'Nguyễn Văn Minh',
      answers: {
        ten_cong_trinh: 'Đình cổ phân loại tài nguyên',
        the_loai_cong_trinh: { value: 'cong_cong' },
        vi_tri_dia_li: { lat: 20.8255, lng: 105.8105 },
      },
    });

    // Seed a second record categorized under branch 1.2 (Lễ hội) and an uncategorized record for list filter checks
    const otherBranchTitle = 'Lễ hội truyền thống nhánh 1.2 CR-02';
    const otherBranchRec = await createSubmittedSurveyViaApi(request, {
      formKey: 'phi_vat_the',
      title: otherBranchTitle,
      contributorName: 'Trần Thị Mai',
    });
    await setSurveyCategoriesViaApi(request, {
      id: otherBranchRec.id,
      revision: otherBranchRec.revision,
      primary: '1.2.1.1',
      secondary: [],
    });

    const uncategorizedTitle = 'Hồ sơ chưa phân loại CR-02';
    await createSubmittedSurveyViaApi(request, {
      formKey: 'san_pham',
      title: uncategorizedTitle,
      contributorName: 'Lê Văn Hùng',
    });

    await authenticatePage(page);
    await page.goto(`/admin/surveys/${mainRec.id}`);

    const panel = page.locator('.survey-review-panel');
    const categoryCard = page.locator('.survey-category-card');
    await expect(categoryCard).toBeVisible({ timeout: 25_000 });
    await expect(categoryCard).toContainText('Chưa chọn danh mục');
    await expect(categoryCard).toContainText('Cần chọn danh mục tài nguyên chính trước khi duyệt.');

    // Screenshot 1: Review panel with empty category state
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await assertNoHorizontalOverflow(page, 'Review page empty category 1440px');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '01-review-panel-empty.png'), fullPage: false });

    // 1. Clicking "Duyệt" without primary category is blocked with clear message (no API approve call)
    let reviewApiCalled = false;
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().includes(`/admin/surveys/${mainRec.id}/review`)) {
        reviewApiCalled = true;
      }
    });

    await panel.getByRole('button', { name: 'Duyệt', exact: true }).click();
    const blockedDialog = page.getByRole('dialog');
    await expect(blockedDialog).toBeVisible();
    await expect(blockedDialog).toContainText('Cần chọn danh mục tài nguyên chính trước khi duyệt');
    await expect(blockedDialog.getByRole('button', { name: 'Xác nhận duyệt' })).toHaveCount(0);
    expect(reviewApiCalled).toBe(false);

    // Screenshot 2: Approve blocked dialog
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '02-approve-blocked.png'), fullPage: false });

    // Make an unsaved field edit first so we prove saving categories preserves unsaved edits!
    await blockedDialog.getByRole('button', { name: 'Huỷ' }).click();
    await expect(blockedDialog).toHaveCount(0);

    const unsavedTitle = `${mainTitle} (nháp chưa lưu)`;
    await page.locator('#survey-title').fill(unsavedTitle);
    await expect(page.locator('.survey-save-status__dirty')).toContainText('Có chỉnh sửa chưa lưu');

    // Re-open via approve-blocked shortcut button ("Chọn danh mục")
    await panel.getByRole('button', { name: 'Duyệt', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Chọn danh mục' }).click();

    const picker = page.getByRole('dialog', { name: /danh mục tài nguyên/i });
    await expect(picker).toBeVisible();

    // 2. Suggestions for kien_truc shown FIRST before the full tree
    const headings = await picker.locator('.survey-cat-section__heading').allInnerTexts();
    expect(headings[0]).toContain('Gợi ý cho nhóm Di sản kiến trúc');
    expect(headings[1]).toBe('Toàn bộ danh mục tài nguyên');

    const suggestedSection = picker.locator('.survey-cat-section--suggested');
    await expect(suggestedSection.locator('[data-category-code="1.1.1.1"]')).toBeVisible();
    await expect(suggestedSection.locator('[data-category-code="1.1.1.4"]')).toBeVisible();

    // 3. Group heading (level 1-3, e.g. 1.1.1) is NOT selectable (only collapse/expand button, no radio/checkbox)
    const branch111 = picker.locator('li[data-category-code="1.1.1"][data-category-leaf="false"]');
    await expect(branch111).toBeVisible();
    const branchToggle = branch111.locator('> button.survey-cat-branch-toggle');
    await expect(branchToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(branch111.locator('> input, > label input')).toHaveCount(0);

    // Verify collapse/expand works on branch heading
    await branchToggle.click();
    await expect(branchToggle).toHaveAttribute('aria-expanded', 'false');
    await branchToggle.click();
    await expect(branchToggle).toHaveAttribute('aria-expanded', 'true');

    // Scroll picker list back to top so the suggestions heading & tree appear unclipped in screenshot
    await picker.locator('.survey-cat-dialog__scroll').evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.waitForTimeout(100);

    // Screenshot 3: Picker open on desktop (1440px)
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '03-picker-desktop.png'), fullPage: false });

    // 4. Diacritics-insensitive search: "dinh" finds 1.1.1.1 ("Công trình tôn giáo tín ngưỡng", examples: "đình, chùa...")
    const searchInput = picker.locator('#category-picker-search');
    await searchInput.fill('dinh');
    await expect(picker.locator('[data-category-code="1.1.1.1"][data-category-leaf="true"]').first()).toBeVisible();
    await expect(picker.locator('[data-category-code="1.2.2.1"]')).toHaveCount(0);

    // Screenshot 4: Search result for "dinh"
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '04-picker-search-dinh.png'), fullPage: false });

    // Clear search and select primary 1.1.1.1
    await picker.getByRole('button', { name: 'Xoá tìm' }).click();
    await expect(searchInput).toHaveValue('');

    const leaf1111 = suggestedSection.locator('[data-category-code="1.1.1.1"][data-category-leaf="true"]');
    await leaf1111.locator('input[type="radio"]').check();
    // Primary's own secondary checkbox must be disabled (cannot equal primary)
    await expect(leaf1111.locator('input[type="checkbox"]')).toBeDisabled();

    // 5. Select 3 secondary categories -> verify 4th secondary is disabled -> uncheck 3rd so we save primary + 2 secondary
    const treeSection = picker.locator('.survey-cat-tree__list--root');
    await treeSection.locator('[data-category-code="1.1.1.5"] input[type="checkbox"]').check();
    await treeSection.locator('[data-category-code="2.1"] input[type="checkbox"]').check();
    await treeSection.locator('[data-category-code="2.3.3"] input[type="checkbox"]').check();

    // 4th secondary (2.2) must now be disabled
    await expect(treeSection.locator('[data-category-code="2.2"] input[type="checkbox"]')).toBeDisabled();

    // Uncheck 2.1 -> 2.2 re-enables; save with primary 1.1.1.1 + 2 secondary (1.1.1.5, 2.3.3)
    await treeSection.locator('[data-category-code="2.1"] input[type="checkbox"]').uncheck();
    await expect(treeSection.locator('[data-category-code="2.2"] input[type="checkbox"]')).toBeEnabled();

    await picker.getByRole('button', { name: 'Lưu danh mục' }).click();
    await expect(picker).toHaveCount(0);

    // Verify unsaved title edit survived category save untouched!
    await expect(page.locator('#survey-title')).toHaveValue(unsavedTitle);
    await expect(page.locator('.survey-save-status__dirty')).toContainText('Có chỉnh sửa chưa lưu');

    // Restore original title & save edits (proves revision was updated by category save and does not 409)
    await page.locator('#survey-title').fill(mainTitle);
    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('.survey-save-status__ok')).toContainText('Đã lưu chỉnh sửa lúc');

    // Verify saved full path, 2 secondary chips, and history entry
    const expectedPath =
      'Tài nguyên du lịch văn hóa › Văn hóa vật thể › Di sản kiến trúc, không gian và sản xuất › Công trình tôn giáo tín ngưỡng';
    await expect(page.getByTestId('primary-category-path')).toHaveText(expectedPath);
    const chips = page.getByTestId('secondary-category-chips');
    await expect(chips).toContainText('Tổ hợp cảnh quan văn hóa – kiến trúc truyền thống');
    await expect(chips).toContainText('Cây di sản, cây cổ thụ có giá trị tự nhiên, cảnh quan');
    await expect(panel).toContainText('Quản trị gán danh mục');
    await expect(panel).toContainText('1.1.1.1');

    // Screenshot 5: Review page with saved categories + history entry
    await page.locator('.survey-category-card').scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '05-review-saved-categories.png'), fullPage: true });

    // 6. Approve now succeeds
    await panel.getByRole('button', { name: 'Duyệt', exact: true }).click();
    const approveDialog = page.getByRole('dialog');
    await expect(approveDialog).toBeVisible();
    await approveDialog.getByRole('button', { name: 'Xác nhận duyệt' }).click();
    await expect(page.locator('.survey-banner--status-approved')).toContainText('Hồ sơ đã được duyệt');
    await expect(page.locator('input, select, textarea')).toHaveCount(0);

    // 7. Change category on an APPROVED record works; clearing primary is disabled; content stays read-only
    await categoryCard.getByRole('button', { name: 'Đổi danh mục' }).click();
    const approvedPicker = page.getByRole('dialog', { name: /danh mục tài nguyên/i });
    await expect(approvedPicker).toBeVisible();
    await expect(approvedPicker.getByRole('button', { name: 'Bỏ mục chính' })).toBeDisabled();
    await expect(approvedPicker).toContainText('Hồ sơ đã duyệt luôn phải có danh mục chính');

    // Change primary to 1.1.1.3 (Công trình sinh hoạt cộng đồng) and keep only secondary 2.3.3
    await approvedPicker
      .locator('.survey-cat-section--suggested [data-category-code="1.1.1.3"] input[type="radio"]')
      .check();
    await approvedPicker
      .locator('.survey-cat-tree__list--root [data-category-code="1.1.1.5"] input[type="checkbox"]')
      .uncheck();
    await approvedPicker.getByRole('button', { name: 'Lưu danh mục' }).click();
    await expect(approvedPicker).toHaveCount(0);

    await expect(page.getByTestId('primary-category-path')).toContainText('Công trình sinh hoạt cộng đồng');
    await expect(page.getByTestId('secondary-category-chips')).toContainText(
      'Cây di sản, cây cổ thụ có giá trị tự nhiên, cảnh quan',
    );
    await expect(page.getByTestId('secondary-category-chips')).not.toContainText(
      'Tổ hợp cảnh quan văn hóa – kiến trúc truyền thống',
    );
    // Content remains strictly read-only
    await expect(page.locator('.survey-banner--status-approved')).toBeVisible();
    await expect(page.locator('input, select, textarea')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Lưu chỉnh sửa' })).toHaveCount(0);
    // Two categorized events in history
    await expect(
      panel.locator('.survey-history-item__action', { hasText: 'Quản trị gán danh mục' }),
    ).toHaveCount(2);

    // 8. Mobile 375px: no horizontal scroll on review page & picker dialog
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, 'Review page approved 375px');
    await categoryCard.getByRole('button', { name: 'Đổi danh mục' }).click();
    await expect(page.getByRole('dialog', { name: /danh mục tài nguyên/i })).toBeVisible();
    await assertNoHorizontalOverflow(page, 'Category picker dialog 375px');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '06-picker-375.png'), fullPage: false });
    await page.getByRole('dialog').getByRole('button', { name: 'Huỷ' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // 9. List page at 375px -> no horizontal scroll
    await page.goto('/admin/surveys');
    await page.getByRole('tab', { name: /Tất cả/ }).click();
    await expect(page.locator('.survey-table tbody tr', { hasText: mainTitle })).toBeVisible();
    await assertNoHorizontalOverflow(page, 'Admin list 375px');

    // 10. List page at 1440px: column shows primary leaf name (with full path tooltip) & "—"; filter by branch 1.1 and by leaf
    await page.setViewportSize({ width: 1440, height: 900 });
    const mainRow = page.locator('.survey-table tbody tr', { hasText: mainTitle });
    await expect(mainRow).toBeVisible();
    const mainCatCell = mainRow.locator('.survey-table__category-name');
    await expect(mainCatCell).toHaveText('Công trình sinh hoạt cộng đồng');
    await expect(mainCatCell).toHaveAttribute(
      'title',
      'Tài nguyên du lịch văn hóa › Văn hóa vật thể › Di sản kiến trúc, không gian và sản xuất › Công trình sinh hoạt cộng đồng',
    );

    const uncatRow = page.locator('.survey-table tbody tr', { hasText: uncategorizedTitle });
    await expect(uncatRow).toBeVisible();
    await expect(uncatRow.locator('.survey-table__category')).toHaveText('—');

    // Filter by branch 1.1 (Văn hóa vật thể) -> shows mainTitle, hides 1.2 record & uncategorized
    await page.locator('#filter-category').selectOption('1.1');
    await expect(page.locator('.survey-table tbody tr', { hasText: mainTitle })).toBeVisible();
    await expect(page.locator('.survey-table tbody tr', { hasText: otherBranchTitle })).toHaveCount(0);
    await expect(page.locator('.survey-table tbody tr', { hasText: uncategorizedTitle })).toHaveCount(0);

    // Screenshot 7: List page with "Danh mục" column & branch filter active
    await assertNoHorizontalOverflow(page, 'Admin list filtered 1440px');
    await page.screenshot({ path: path.join(EVIDENCE_DIR, '07-list-column-and-filter.png'), fullPage: false });

    // Filter by exact primary leaf 1.1.1.3 -> matches mainTitle
    await page.locator('#filter-category').selectOption('1.1.1.3');
    await expect(page.locator('.survey-table tbody tr', { hasText: mainTitle })).toBeVisible();
    await expect(page.locator('.survey-table tbody tr', { hasText: otherBranchTitle })).toHaveCount(0);

    // Filter by secondary leaf 2.3.3 -> also matches mainTitle!
    await page.locator('#filter-category').selectOption('2.3.3');
    await expect(page.locator('.survey-table tbody tr', { hasText: mainTitle })).toBeVisible();
    await expect(page.locator('.survey-table tbody tr', { hasText: otherBranchTitle })).toHaveCount(0);

    // Filter by leaf 1.2.1.1 -> shows only otherBranchTitle
    await page.locator('#filter-category').selectOption('1.2.1.1');
    await expect(page.locator('.survey-table tbody tr', { hasText: otherBranchTitle })).toBeVisible();
    await expect(page.locator('.survey-table tbody tr', { hasText: mainTitle })).toHaveCount(0);

    // 11. Public API & contributor page for the same categorized record show NO category text anywhere
    const publicApiRes = await request.get(`${API_BASE}/public/surveys/${mainRec.id}`, {
      headers: { 'x-survey-token': mainRec.token },
    });
    expect(publicApiRes.status()).toBe(200);
    const publicApiText = await publicApiRes.text();
    expect(publicApiText).not.toContain('categories');
    expect(publicApiText).not.toContain('1.1.1.3');
    expect(publicApiText).not.toContain('2.3.3');
    expect(publicApiText).not.toContain('categorized');

    const publicContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'vi-VN',
    });
    try {
      const publicPage = await publicContext.newPage();
      await publicPage.addInitScript(
        ({ id, token }) => {
          window.sessionStorage.setItem('map-tour.contribution-session', JSON.stringify({ [id]: token }));
        },
        { id: mainRec.id, token: mainRec.token },
      );
      await publicPage.goto(`/lang/${mainRec.villageSlug}/dong-gop/ho-so/${mainRec.id}`);
      await expect(publicPage.locator('.contrib-status-stamp__seal')).toHaveText('Đã tiếp nhận');

      const bodyText = await publicPage.locator('body').innerText();
      expect(bodyText).not.toContain('Danh mục tài nguyên');
      expect(bodyText).not.toContain('Công trình sinh hoạt cộng đồng');
      expect(bodyText).not.toContain('Cây di sản, cây cổ thụ có giá trị tự nhiên');
      expect(bodyText).not.toContain('1.1.1.3');
      expect(bodyText).not.toContain('2.3.3');
      expect(bodyText).not.toContain('Quản trị gán danh mục');
    } finally {
      await publicContext.close();
    }
  });
});
