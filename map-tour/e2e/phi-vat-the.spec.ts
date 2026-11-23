import { authenticatePage, createSubmittedSurveyViaApi, expect, test } from './fixtures';

test.describe('4.1.3 Di sản văn hóa phi vật thể — phân loại 2 cấp và giới hạn 100 từ', () => {
  test('lọc loại hình cấp 2 theo cấp 1 và báo lỗi vượt quá 100 từ khi lưu', async ({ page, request }) => {
    const created = await createSubmittedSurveyViaApi(request, {
      formKey: 'phi_vat_the',
      title: 'Khảo sát nghệ thuật trình diễn dân gian 4.1.3',
      answers: {
        loai_hinh_di_san_cap_1: { value: 'le_hoi_truyen_thong' },
      },
    });

    await authenticatePage(page);
    await page.goto(`/admin/surveys/${created.id}`);

    // Level 2 hidden when level 1 is Lễ hội truyền thống (has no level 2 options)
    await expect(page.locator('[data-field-key="loai_hinh_di_san_cap_2"]')).toHaveCount(0);

    // Select Nghệ thuật trình diễn dân gian -> level 2 shows Chèo / Múa rối nước
    await page.locator('#survey-field-loai_hinh_di_san_cap_1').selectOption('nghe_thuat_trinh_dien_dan_gian');
    const level2Field = page.locator('[data-field-key="loai_hinh_di_san_cap_2"]');
    await expect(level2Field).toBeVisible();
    await expect(level2Field).toContainText('Chèo');
    await expect(level2Field).toContainText('Múa rối nước');
    await expect(level2Field).not.toContainText('Tín ngưỡng thờ Mẫu');

    // Switch level 1 to Tín ngưỡng và tập quán xã hội -> level 2 updates accordingly
    await page.locator('#survey-field-loai_hinh_di_san_cap_1').selectOption('tin_nguong_va_tap_quan_xa_hoi');
    await expect(level2Field).toContainText('Tín ngưỡng thờ Mẫu');
    await expect(level2Field).not.toContainText('Chèo');

    // Section 2: Tính độc đáo — test 100-word counter & server rejection when > 100 words
    await page.getByRole('button', { name: /2\. Tính độc đáo/ }).click();
    const over100Words = Array.from({ length: 105 }, (_, i) => `chitietsan${i + 1}`).join(' ');
    await page.locator('#survey-field-mo_ta_chi_tiet_dac_trung').fill(over100Words);

    const fieldBox = page.locator('[data-field-key="mo_ta_chi_tiet_dac_trung"]');
    await expect(fieldBox.locator('.survey-counter--over')).toContainText('Số từ: 105 / 100');

    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('#survey-field-mo_ta_chi_tiet_dac_trung-error')).toBeVisible();
  });
});
