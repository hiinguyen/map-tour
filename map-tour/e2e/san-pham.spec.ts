import {
  authenticatePage,
  createSubmittedSurveyViaApi,
  createValidPdfBuffer,
  expect,
  test,
} from './fixtures';

test.describe('4.1.5 Sản phẩm làng nghề — số liệu gốc tách mức phân loại, nhạy cảm và minh chứng PDF', () => {
  test('lưu độc lập doanh thu gốc và mức phân loại, hiện nhãn nội bộ, tải lên PDF minh chứng', async ({
    page,
    request,
  }) => {
    const created = await createSubmittedSurveyViaApi(request, {
      formKey: 'san_pham',
      title: 'Giò chả truyền thống — khảo sát sản phẩm 4.1.5',
    });

    await authenticatePage(page);
    await page.goto(`/admin/surveys/${created.id}`);

    // Revenue raw, level, and evidence fields carry the neutral admin restricted badge
    const rawField = page.locator('[data-field-key="doanh_thu_nam_goc"]');
    const levelField = page.locator('[data-field-key="muc_doanh_thu_nam"]');
    const docField = page.locator('[data-field-key="minh_chung_doanh_thu"]');
    await expect(rawField.locator('.survey-badge--restricted')).toHaveText('Không công khai');
    await expect(levelField.locator('.survey-badge--restricted')).toHaveText('Không công khai');
    await expect(docField.locator('.survey-badge--restricted')).toHaveText('Không công khai');

    // Fill raw revenue and independently choose a separate level
    await page.locator('#survey-field-doanh_thu_nam_goc').fill('1500000000');
    await page.locator('#survey-field-muc_doanh_thu_nam-tu_2_den_5_ty').check();

    // Upload minimal valid PDF to revenue evidence field
    const pdfBuffer = createValidPdfBuffer('Bao cao doanh thu 2026');
    await page.locator('#survey-field-minh_chung_doanh_thu').setInputFiles({
      name: 'bao-cao-doanh-thu-2026.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBuffer,
    });
    await expect(docField).toContainText('bao-cao-doanh-thu-2026.pdf');
    await expect(docField.locator('.survey-media__doc-badge')).toHaveText('PDF');

    // Save edit, reload, and verify both raw + level + PDF persisted
    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('.survey-save-status__ok')).toContainText('Đã lưu chỉnh sửa lúc');

    await page.reload();
    await expect(page.locator('#survey-field-doanh_thu_nam_goc')).toHaveValue('1500000000');
    await expect(page.locator('#survey-field-muc_doanh_thu_nam-tu_2_den_5_ty')).toBeChecked();
    await expect(page.locator('[data-field-key="minh_chung_doanh_thu"]')).toContainText('bao-cao-doanh-thu-2026.pdf');
  });
});
