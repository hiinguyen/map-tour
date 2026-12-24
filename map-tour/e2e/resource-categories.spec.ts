import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  authenticatePage,
  createSubmittedSurveyViaApi,
  expect,
  getEvidenceDir,
  setSurveyCategoriesViaApi,
  test,
} from './fixtures';

const EVIDENCE_DIR = getEvidenceDir('AT-43-02');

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

test.describe('Module 4.3 — Admin Tourism Resource Category Management (AT-43-02)', () => {
  test('complete catalog management workflow, Module 4.1 picker/filter integration, mobile 320-1440px checks & evidence', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    // Seed two submitted survey records for picker, deactivation, and post-move branch filter checks
    const recAssigned = await createSubmittedSurveyViaApi(request, {
      formKey: 'canh_quan',
      title: 'Cảnh quan kiểm thử danh mục 4.3 (đã gán)',
      contributorName: 'Nguyễn Văn An',
    });
    const recOther = await createSubmittedSurveyViaApi(request, {
      formKey: 'canh_quan',
      title: 'Cảnh quan kiểm thử khung chọn 4.3 (chưa gán)',
      contributorName: 'Trần Thị Bình',
    });
    const recForMovedNode = await createSubmittedSurveyViaApi(request, {
      formKey: 'san_pham',
      title: 'Chiếu cói làng nghề kiểm thử chuyển nhánh 4.3',
      contributorName: 'Phạm Văn Cường',
    });

    // Assign standard leaf 2.2 (Các yếu tố địa chất, địa mạo) to recAssigned
    await setSurveyCategoriesViaApi(request, {
      id: recAssigned.id,
      revision: recAssigned.revision,
      primary: '2.2',
      secondary: [],
    });

    await authenticatePage(page);

    // 1. Navigate via AdminNav "Danh mục tài nguyên" to /admin/resource-categories
    await page.goto('/admin/surveys');
    await expect(page.getByRole('link', { name: 'Danh mục tài nguyên' })).toBeVisible({ timeout: 25_000 });
    await page.getByRole('link', { name: 'Danh mục tài nguyên' }).click();
    await expect(page).toHaveURL(/\/admin\/resource-categories$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Danh mục tài nguyên du lịch' })).toBeVisible();
    await expect(page.getByTestId('cat-tree-container')).toBeVisible();

    // Check clean Vietnamese copy (no technical tokens in page main content outside nav)
    const mainBodyText = await page.locator('.cat-mgmt-layout').innerText();
    expect(mainBodyText.match(TECHNICAL_TEXT_REGEX)).toBeNull();

    // Select a rich standard leaf (1.1.1.1) and verify D-5: "Thêm mục con" disabled with hint
    const tree = page.getByTestId('cat-tree-container');
    await tree.locator('li[data-category-code="1.1.1.1"] button.cat-tree-node-btn').click();
    await expect(page.getByTestId('detail-code')).toHaveText('1.1.1.1');
    await expect(page.getByTestId('detail-origin')).toHaveText('Danh mục chuẩn');
    await expect(
      page.getByTestId('cat-detail-pane').getByRole('button', { name: 'Thêm mục con' }),
    ).toBeDisabled();
    await expect(page.getByTestId('standard-leaf-hint')).toHaveText(
      'Mục chuẩn có thể chọn — không thêm mục con',
    );

    await captureEvidence(page, '01-tree-details-1440.png', 'Tree + details 1440px', true);

    await page.setViewportSize({ width: 1280, height: 800 });
    await captureEvidence(page, '02-tree-details-1280.png', 'Tree + details 1280px', true);
    await page.setViewportSize({ width: 1440, height: 900 });

    // 2. Diacritics-insensitive search: "den" finds 1.1.1.1 ("đình, chùa, đền, miếu...") with ancestors expanded
    const searchInput = page.locator('#cat-mgmt-search');
    await searchInput.fill('den');
    await expect(tree.locator('li[data-category-code="1.1.1.1"]')).toBeVisible();
    await expect(tree.locator('li[data-category-code="1.1.1"]')).toBeVisible(); // ancestor expanded
    await expect(tree.locator('li[data-category-code="1.2.2.1"]')).toHaveCount(0);

    await captureEvidence(page, '03-search-den-1440.png', 'Search "den" 1440px', true);

    await page.getByRole('button', { name: 'Xoá tìm' }).click();
    await expect(searchInput).toHaveValue('');

    // 3. Standard node Edit dialog: name and parentCode are disabled/read-only with specialist hint
    await page.getByTestId('cat-detail-pane').getByRole('button', { name: 'Sửa', exact: true }).click();
    const stdEditDialog = page.getByRole('dialog', { name: 'Sửa danh mục tài nguyên' });
    await expect(stdEditDialog).toBeVisible();
    await expect(stdEditDialog.locator('#cat-form-name')).toBeDisabled();
    await expect(stdEditDialog.locator('#cat-form-code')).toBeDisabled();
    await expect(stdEditDialog.locator('#cat-form-parent')).toBeDisabled();
    await expect(stdEditDialog).toContainText('Theo tài liệu chuyên môn — không sửa');

    await captureEvidence(page, '04-edit-standard-locked-1440.png', 'Edit standard node dialog 1440px', false);

    // Close via Escape (verifies keyboard accessibility)
    await page.keyboard.press('Escape');
    await expect(stdEditDialog).toHaveCount(0);

    // 4. Add a child under group 1.2.3 ("Nghề thủ công truyền thống") -> appears with "Quản trị thêm"
    await tree.locator('li[data-category-code="1.2.3"] > .cat-tree-row button.cat-tree-node-btn').click();
    await expect(page.getByTestId('detail-code')).toHaveText('1.2.3');
    await page.getByTestId('cat-detail-pane').getByRole('button', { name: 'Thêm mục con' }).click();

    const addDialog = page.getByRole('dialog', { name: 'Thêm danh mục tài nguyên' });
    await expect(addDialog).toBeVisible();
    // D-5: standard leaves (e.g. 1.1.1.1, 2.2) are NOT offered in parent select; standard groups ARE offered
    await expect(addDialog.locator('#cat-form-parent option[value="1.1.1.1"]')).toHaveCount(0);
    await expect(addDialog.locator('#cat-form-parent option[value="2.2"]')).toHaveCount(0);
    await expect(addDialog.locator('#cat-form-parent option[value="1.2.3"]')).toHaveCount(1);
    await expect(addDialog.locator('#cat-form-code')).toHaveValue('1.2.3.3');
    await addDialog.locator('#cat-form-name').fill('Nghề dệt chiếu truyền thống');
    await addDialog.locator('#cat-form-examples').fill('chiếu cói, chiếu hoa');

    await captureEvidence(page, '05-add-dialog-1440.png', 'Add dialog 1440px', false);

    await addDialog.getByRole('button', { name: 'Tạo danh mục' }).click();
    await expect(addDialog).toHaveCount(0);
    await expect(page.getByTestId('cat-toast')).toContainText('Nghề dệt chiếu truyền thống');
    await expect(page.getByTestId('detail-code')).toHaveText('1.2.3.3');
    await expect(page.getByTestId('detail-origin')).toHaveText('Quản trị thêm');
    await expect(tree.locator('li[data-category-code="1.2.3.3"]')).toContainText('Quản trị thêm');

    // Also create a child under 1.2.3.3 (1.2.3.3.1) so we can test cycle rejection & assign a record to it!
    await page.getByTestId('cat-detail-pane').getByRole('button', { name: 'Thêm mục con' }).click();
    const addChildDialog = page.getByRole('dialog', { name: 'Thêm danh mục tài nguyên' });
    await expect(addChildDialog.locator('#cat-form-code')).toHaveValue('1.2.3.3.1');
    await addChildDialog.locator('#cat-form-name').fill('Chiếu cói dệt tay');
    await addChildDialog.getByRole('button', { name: 'Tạo danh mục' }).click();
    await expect(addChildDialog).toHaveCount(0);
    await expect(page.getByTestId('detail-code')).toHaveText('1.2.3.3.1');

    // Assign recForMovedNode to leaf 1.2.3.3.1 via API so moving 1.2.3.3 affects 1 record & tests branch filter after move!
    await setSurveyCategoriesViaApi(request, {
      id: recForMovedNode.id,
      revision: recForMovedNode.revision,
      primary: '1.2.3.3.1',
      secondary: [],
    });

    // Reload tree to pick up the fresh usage count on 1.2.3.3
    await page.reload();
    await expect(tree).toBeVisible({ timeout: 20_000 });

    // 5. Edit description of admin node 1.2.3.3
    await tree.locator('li[data-category-code="1.2.3.3"] > .cat-tree-row button.cat-tree-node-btn').click();
    await expect(page.getByTestId('detail-code')).toHaveText('1.2.3.3');
    await page.getByTestId('cat-detail-pane').getByRole('button', { name: 'Sửa', exact: true }).click();
    const editAdminDialog = page.getByRole('dialog', { name: 'Sửa danh mục tài nguyên' });
    await expect(editAdminDialog).toBeVisible();
    await editAdminDialog.locator('#cat-form-examples').fill('chiếu cói trắng, chiếu hoa dệt thủ công');
    await editAdminDialog.getByRole('button', { name: 'Lưu thay đổi' }).click();
    await expect(editAdminDialog).toHaveCount(0);
    await expect(page.getByTestId('detail-examples')).toHaveText('chiếu cói trắng, chiếu hoa dệt thủ công');

    // 6. Cycle attempt rejected with clear Vietnamese message (try moving 1.2.3.3 under its own child 1.2.3.3.1)
    await page.getByTestId('cat-detail-pane').getByRole('button', { name: 'Sửa', exact: true }).click();
    const moveDialog = page.getByRole('dialog', { name: 'Sửa danh mục tài nguyên' });
    // D-5: standard leaves excluded from move targets too
    await expect(moveDialog.locator('#cat-form-parent option[value="1.1.1.1"]')).toHaveCount(0);
    await expect(moveDialog.locator('#cat-form-parent option[value="2.2"]')).toHaveCount(0);
    await moveDialog.locator('#cat-form-parent').selectOption('1.2.3.3.1');
    await moveDialog.getByRole('button', { name: 'Lưu thay đổi' }).click();
    await expect(moveDialog.getByRole('alert')).toContainText(/con cháu|chính nó/);

    // 7. Move admin node 1.2.3.3 to group 2.3 with impact confirmation (1 record, 1 descendant, old -> new path)
    await moveDialog.locator('#cat-form-parent').selectOption('2.3');
    await moveDialog.getByRole('button', { name: 'Lưu thay đổi' }).click();
    const confirmMoveDialog = page.getByRole('dialog', { name: 'Xác nhận chuyển danh mục cha' });
    await expect(confirmMoveDialog).toBeVisible();
    const moveImpactBox = confirmMoveDialog.getByTestId('move-impact-summary');
    await expect(moveImpactBox).toBeVisible();
    await expect(moveImpactBox).toContainText('Đang gán cho 1 hồ sơ');
    await expect(moveImpactBox).toContainText('1 mục con cháu');
    await expect(moveImpactBox).toContainText('Nghề thủ công truyền thống');
    await expect(moveImpactBox).toContainText('Khí hậu, thủy văn, hệ sinh thái');
    await confirmMoveDialog.getByRole('button', { name: 'Xác nhận chuyển & lưu' }).click();
    await expect(confirmMoveDialog).toHaveCount(0);
    await expect(page.getByTestId('detail-full-path')).toContainText('Khí hậu, thủy văn, hệ sinh thái');

    // 8. History shows entries (created, updated, moved) with "Quản trị (khóa chung)" & before -> after labels
    const historySection = page.getByTestId('cat-history-section');
    await expect(historySection).toContainText('Quản trị (khóa chung)');
    await expect(historySection.locator('[data-event-action="moved"]')).toBeVisible();
    await expect(historySection.locator('[data-event-action="updated"]')).toBeVisible();
    await expect(historySection.locator('[data-event-action="created"]')).toBeVisible();
    await expect(historySection).toContainText('Danh mục cha');
    await expect(historySection).toContainText('Mô tả / ví dụ');

    await historySection.scrollIntoViewIfNeeded();
    await captureEvidence(page, '06-history-1440.png', 'History section 1440px', true);

    // 9. Deactivate leaf 2.2 (used by recAssigned) -> warning shows count -> confirm!
    await tree.locator('li[data-category-code="2.2"] > .cat-tree-row button.cat-tree-node-btn').click();
    await expect(page.getByTestId('detail-code')).toHaveText('2.2');
    await expect(page.getByTestId('detail-usage')).toContainText('1 hồ sơ');
    await page.getByTestId('cat-detail-pane').getByRole('button', { name: 'Ngừng sử dụng' }).click();

    const deactDialog = page.getByRole('dialog', { name: 'Xác nhận ngừng sử dụng danh mục' });
    await expect(deactDialog).toBeVisible();
    await expect(deactDialog.getByTestId('deactivate-impact-summary')).toContainText('Đang gán cho 1 hồ sơ');
    await captureEvidence(page, '07-deactivate-confirm-1440.png', 'Deactivate confirmation 1440px', false);

    await deactDialog.locator('#cat-status-note').fill('Tạm ẩn để kiểm thử');
    await deactDialog.getByRole('button', { name: 'Xác nhận ngừng sử dụng' }).click();
    await expect(deactDialog).toHaveCount(0);
    await expect(page.getByTestId('detail-status')).toHaveText('Ngừng sử dụng');
    await expect(tree.locator('li[data-category-code="2.2"]')).toContainText('Ngừng sử dụng');

    // Mobile responsive evidence at 390, 375, 320 on /admin/resource-categories (with >= 44px touch targets)
    for (const vp of [
      { label: '390', width: 390, height: 844 },
      { label: '375', width: 375, height: 812 },
      { label: '320', width: 320, height: 568 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await waitForFontsAndPaint(page);

      // Verify action buttons meet >= 44px touch target height on mobile
      const btnHeights = await page
        .locator('.cat-detail-actions > button')
        .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
      for (const h of btnHeights) {
        expect(h, `Mobile ${vp.label}px action button height must be >= 44px`).toBeGreaterThanOrEqual(44);
      }

      await captureEvidence(
        page,
        `08-tree-details-${vp.label}.png`,
        `Tree + details ${vp.label}px`,
        true,
      );
    }

    await page.setViewportSize({ width: 1440, height: 900 });

    // 10. Verify recAssigned keeps & displays 2.2 full path + "Ngừng sử dụng" badge; picker shows it checked with badge
    await page.goto(`/admin/surveys/${recAssigned.id}`);
    const categoryCard = page.locator('.survey-category-card');
    await expect(categoryCard).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('primary-category-path')).toHaveText(
      'Tài nguyên du lịch tự nhiên › Các yếu tố địa chất, địa mạo',
    );
    await expect(categoryCard).toContainText('Ngừng sử dụng');

    await categoryCard.getByRole('button', { name: 'Đổi danh mục' }).click();
    const assignedPicker = page.getByRole('dialog', { name: /danh mục tài nguyên/i });
    await expect(assignedPicker).toBeVisible();
    await expect(assignedPicker.locator('.survey-cat-dialog__summary')).toContainText('Ngừng sử dụng');
    const inactiveRowInPicker = assignedPicker.locator(
      '.survey-cat-tree__list--root [data-category-code="2.2"][data-category-leaf="true"]',
    );
    await expect(inactiveRowInPicker).toBeVisible();
    await expect(inactiveRowInPicker).toContainText('Ngừng sử dụng');
    await expect(inactiveRowInPicker.locator('input[type="radio"]')).toBeChecked();
    await inactiveRowInPicker.scrollIntoViewIfNeeded();

    await captureEvidence(
      page,
      '09-picker-inactive-assigned-1440.png',
      'Picker with inactive assigned category 1440px',
      false,
    );

    // Removing 2.2 (switching primary to 2.1) disables re-selecting 2.2!
    await assignedPicker
      .locator('.survey-cat-tree__list--root [data-category-code="2.1"] input[type="radio"]')
      .check();
    await expect(inactiveRowInPicker.locator('input[type="radio"]')).toBeDisabled();
    await expect(inactiveRowInPicker.locator('input[type="checkbox"]')).toBeDisabled();
    // Cancel without saving so recAssigned keeps 2.2
    await assignedPicker.getByRole('button', { name: 'Huỷ' }).click();
    await expect(assignedPicker).toHaveCount(0);

    // 11. On another record (recOther), picker does NOT offer deactivated leaf 2.2 (neither in suggestions nor in tree)
    await page.goto(`/admin/surveys/${recOther.id}`);
    await expect(page.locator('.survey-category-card')).toBeVisible({ timeout: 25_000 });
    await page.locator('.survey-category-card').getByRole('button', { name: 'Chọn danh mục' }).click();
    const otherPicker = page.getByRole('dialog', { name: /danh mục tài nguyên/i });
    await expect(otherPicker).toBeVisible();
    await expect(otherPicker.locator('[data-category-code="2.2"]')).toHaveCount(0);
    await otherPicker.getByRole('button', { name: 'Huỷ' }).click();

    // 12. Admin list filter: shows inactive 2.2 marked, filters recAssigned; AND branch filter 2.3 returns recForMovedNode after move!
    await page.goto('/admin/surveys');
    await page.getByRole('tab', { name: /Tất cả/ }).click();
    const catFilter = page.locator('#filter-category');
    await expect(catFilter.locator('option[value="2.2"]')).toContainText('Ngừng sử dụng');
    await catFilter.selectOption('2.2');
    await expect(page.locator('.survey-table tbody tr', { hasText: 'Cảnh quan kiểm thử danh mục 4.3 (đã gán)' })).toBeVisible();

    // Branch filter 2.3 now includes recForMovedNode (moved from 1.2.3 -> 2.3); 1.2.3 does NOT!
    await catFilter.selectOption('2.3');
    await expect(
      page.locator('.survey-table tbody tr', { hasText: 'Chiếu cói làng nghề kiểm thử chuyển nhánh 4.3' }),
    ).toBeVisible();
    await catFilter.selectOption('1.2.3');
    await expect(
      page.locator('.survey-table tbody tr', { hasText: 'Chiếu cói làng nghề kiểm thử chuyển nhánh 4.3' }),
    ).toHaveCount(0);

    // 13. Reactivate leaf 2.2 -> offered again in picker on recOther!
    await page.goto('/admin/resource-categories');
    await expect(tree).toBeVisible({ timeout: 20_000 });
    await tree.locator('li[data-category-code="2.2"] > .cat-tree-row button.cat-tree-node-btn').click();
    await page.getByTestId('cat-detail-pane').getByRole('button', { name: 'Dùng lại' }).click();
    const reactDialog = page.getByRole('dialog', { name: 'Xác nhận dùng lại danh mục' });
    await expect(reactDialog).toBeVisible();
    await reactDialog.getByRole('button', { name: 'Xác nhận dùng lại' }).click();
    await expect(reactDialog).toHaveCount(0);
    await expect(page.getByTestId('detail-status')).toHaveText('Đang hoạt động');

    await page.goto(`/admin/surveys/${recOther.id}`);
    await expect(page.locator('.survey-category-card')).toBeVisible({ timeout: 25_000 });
    await page.locator('.survey-category-card').getByRole('button', { name: 'Chọn danh mục' }).click();
    const otherPickerAfterReact = page.getByRole('dialog', { name: /danh mục tài nguyên/i });
    await expect(
      otherPickerAfterReact.locator('.survey-cat-tree__list--root [data-category-code="2.2"]'),
    ).toBeVisible();
    await otherPickerAfterReact.getByRole('button', { name: 'Huỷ' }).click();

    // 14. Deactivate parent group 1.1.2 -> its leaves NOT offered in picker; then reactivate to leave DB clean
    await page.goto('/admin/resource-categories');
    await expect(tree).toBeVisible({ timeout: 20_000 });
    await tree.locator('li[data-category-code="1.1.2"] > .cat-tree-row button.cat-tree-node-btn').click();
    await page.getByTestId('cat-detail-pane').getByRole('button', { name: 'Ngừng sử dụng' }).click();
    const deactGroupDialog = page.getByRole('dialog', { name: 'Xác nhận ngừng sử dụng danh mục' });
    await expect(deactGroupDialog.getByTestId('deactivate-impact-summary')).toContainText('Nhánh có 6 mục con');
    await deactGroupDialog.getByRole('button', { name: 'Xác nhận ngừng sử dụng' }).click();
    await expect(deactGroupDialog).toHaveCount(0);

    // Descendant leaf 1.1.2.1 still shows own status "Đang hoạt động" in details, with ancestor callout
    await tree.locator('li[data-category-code="1.1.2.1"] > .cat-tree-row button.cat-tree-node-btn').click();
    await expect(page.getByTestId('detail-status')).toHaveText('Đang hoạt động');
    await expect(page.locator('.cat-detail-callout')).toContainText('danh mục cha ở cấp trên đang ngừng sử dụng');

    // In picker on recOther, NONE of 1.1.2's leaves are offered!
    await page.goto(`/admin/surveys/${recOther.id}`);
    await expect(page.locator('.survey-category-card')).toBeVisible({ timeout: 25_000 });
    await page.locator('.survey-category-card').getByRole('button', { name: 'Chọn danh mục' }).click();
    const pickerWhileGroupOff = page.getByRole('dialog', { name: /danh mục tài nguyên/i });
    await expect(pickerWhileGroupOff.locator('[data-category-code="1.1.2.1"]')).toHaveCount(0);
    await expect(pickerWhileGroupOff.locator('[data-category-code="1.1.2.6"]')).toHaveCount(0);
    await pickerWhileGroupOff.getByRole('button', { name: 'Huỷ' }).click();

    // Restore group 1.1.2 active so other specs running after this one see the clean standard catalog
    await page.goto('/admin/resource-categories');
    await expect(tree).toBeVisible({ timeout: 20_000 });
    await tree.locator('li[data-category-code="1.1.2"] > .cat-tree-row button.cat-tree-node-btn').click();
    await page.getByTestId('cat-detail-pane').getByRole('button', { name: 'Dùng lại' }).click();
    const reactGroupDialog = page.getByRole('dialog', { name: 'Xác nhận dùng lại danh mục' });
    await reactGroupDialog.getByRole('button', { name: 'Xác nhận dùng lại' }).click();
    await expect(reactGroupDialog).toHaveCount(0);
    await expect(page.getByTestId('detail-status')).toHaveText('Đang hoạt động');
  });
});
