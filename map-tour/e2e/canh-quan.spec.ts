import { authenticatePage, createSubmittedSurveyViaApi, expect, test } from './fixtures';

test.describe('4.1.4 Tổ hợp cảnh quan — nhiều vị trí địa điểm', () => {
  test('bật Có đình, thêm 2 vị trí, lưu chỉnh sửa và tải lại vẫn giữ nguyên 2 điểm', async ({
    page,
    request,
  }) => {
    const created = await createSubmittedSurveyViaApi(request, {
      formKey: 'canh_quan',
      title: 'Tổ hợp cảnh quan đình làng 4.1.4',
    });

    await authenticatePage(page);
    await page.goto(`/admin/surveys/${created.id}`);

    // Section 2: Công trình tín ngưỡng
    await page.getByRole('button', { name: /2\. Công trình tín ngưỡng/ }).click();
    await expect(page.locator('[data-field-key="dia_diem_dinh"]')).toHaveCount(0);

    // Toggle Đình = Có -> geo_points field appears
    await page.locator('#survey-field-co_dinh').check();
    const geoField = page.locator('[data-field-key="dia_diem_dinh"]');
    await expect(geoField).toBeVisible();

    // Add 2 manual points and fill coordinates + labels
    const addBtn = geoField.getByRole('button', { name: '+ Thêm điểm thủ công' });
    await addBtn.click();
    await addBtn.click();
    await expect(geoField).toContainText('Đã chọn 2/50 điểm');

    await page.locator('#survey-field-dia_diem_dinh-lat-0').fill('20.825111');
    await page.locator('#survey-field-dia_diem_dinh-lng-0').fill('105.810111');
    await page.locator('#survey-field-dia_diem_dinh-label-0').fill('Đình làng khu Bắc');

    await page.locator('#survey-field-dia_diem_dinh-lat-1').fill('20.826222');
    await page.locator('#survey-field-dia_diem_dinh-lng-1').fill('105.811222');
    await page.locator('#survey-field-dia_diem_dinh-label-1').fill('Cổng đình khu Nam');

    // Save edit and reload
    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('.survey-save-status__ok')).toContainText('Đã lưu chỉnh sửa lúc');

    await page.reload();
    await page.getByRole('button', { name: /2\. Công trình tín ngưỡng/ }).click();

    await expect(page.locator('#survey-field-co_dinh')).toBeChecked();
    await expect(page.locator('[data-field-key="dia_diem_dinh"]')).toContainText('Đã chọn 2/50 điểm');
    await expect(page.locator('#survey-field-dia_diem_dinh-lat-0')).toHaveValue('20.825111');
    await expect(page.locator('#survey-field-dia_diem_dinh-lng-0')).toHaveValue('105.810111');
    await expect(page.locator('#survey-field-dia_diem_dinh-label-0')).toHaveValue('Đình làng khu Bắc');
    await expect(page.locator('#survey-field-dia_diem_dinh-lat-1')).toHaveValue('20.826222');
    await expect(page.locator('#survey-field-dia_diem_dinh-lng-1')).toHaveValue('105.811222');
    await expect(page.locator('#survey-field-dia_diem_dinh-label-1')).toHaveValue('Cổng đình khu Nam');
  });
});
