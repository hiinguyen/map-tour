import {
  API_BASE,
  authenticatePage,
  createSubmittedSurveyViaApi,
  createValidPngBuffer,
  expect,
  readAdminKey,
  test,
} from './fixtures';

test.describe('4.1.1 Kiến trúc — trường phụ thuộc, nhạy cảm và validation số', () => {
  test('ẩn/hiện B12/B13, chuyển đổi B28/B29 theo thể loại, nhãn không công khai và lỗi năm 3000', async ({
    page,
    request,
  }) => {
    const created = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      title: 'Đình cổ khảo sát kiến trúc 4.1.1',
      restrictedAnswers: {
        do_tuoi_nguoi_cap_thong_tin: 58,
      },
    });

    // Verify restricted data is stored separately in restrictedAnswers and never inside answers
    const adminRecRes = await request.get(`${API_BASE}/admin/surveys/${created.id}`, {
      headers: { 'x-admin-key': readAdminKey() },
    });
    expect(adminRecRes.status()).toBe(200);
    const adminRecBody = (await adminRecRes.json()) as {
      answers: Record<string, unknown>;
      restrictedAnswers: Record<string, unknown>;
    };
    expect(adminRecBody.restrictedAnswers.do_tuoi_nguoi_cap_thong_tin).toBe(58);
    expect(adminRecBody.answers.do_tuoi_nguoi_cap_thong_tin).toBeUndefined();

    await authenticatePage(page);
    await page.goto(`/admin/surveys/${created.id}`);

    // Section 1: Informant fields carry the neutral admin restricted badge
    await expect(page.getByRole('heading', { name: 'Người cung cấp thông tin' })).toBeVisible();
    const restrictedBadges = page.locator('.survey-badge--restricted');
    await expect(restrictedBadges).toHaveCount(3);
    await expect(restrictedBadges.first()).toHaveText('Không công khai');

    // Section 2: Thông tin cơ bản — B12 & B13 hidden until co_xep_hang_di_tich = Có
    await page.getByRole('button', { name: /2\. Thông tin cơ bản/ }).click();
    await expect(page.locator('#survey-field-nam_xep_hang')).toHaveCount(0);
    await expect(page.locator('#survey-field-cap_do_xep_hang')).toHaveCount(0);

    await page.locator('#survey-field-co_xep_hang_di_tich').check();
    await expect(page.locator('#survey-field-nam_xep_hang')).toBeVisible();
    await expect(page.locator('#survey-field-cap_do_xep_hang')).toBeVisible();

    // Enter invalid year 3000 -> server returns 400 error displayed on the field
    await page.locator('#survey-field-nam_xep_hang').fill('3000');
    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('#survey-field-nam_xep_hang-error')).toBeVisible();

    // Fix year to 1995 and set thể loại công trình = Công cộng
    await page.locator('#survey-field-nam_xep_hang').fill('1995');
    await page.locator('#survey-field-the_loai_cong_trinh').check();
    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('.survey-save-status__ok')).toContainText('Đã lưu chỉnh sửa lúc');

    // Section 4: Vị trí, bối cảnh — B28 visible for công cộng, B29 hidden
    await page.getByRole('button', { name: /4\. Vị trí, bối cảnh/ }).click();
    await expect(page.locator('[data-field-key="chuc_nang_hang_muc_cong_cong"]')).toBeVisible();
    await expect(page.locator('[data-field-key="chuc_nang_hang_muc_nha_o"]')).toHaveCount(0);

    // Switch thể loại công trình to Nhà ở -> B29 visible, B28 hidden
    await page.getByRole('button', { name: /2\. Thông tin cơ bản/ }).click();
    await page.locator('#survey-field-the_loai_cong_trinh-nha_o').check();
    await page.getByRole('button', { name: /4\. Vị trí, bối cảnh/ }).click();
    await expect(page.locator('[data-field-key="chuc_nang_hang_muc_nha_o"]')).toBeVisible();
    await expect(page.locator('[data-field-key="chuc_nang_hang_muc_cong_cong"]')).toHaveCount(0);
  });

  test('hiển thị và cho phép gỡ tệp đính kèm của trường đang ẩn (B18 sau khi bỏ chọn Sắc phong)', async ({
    page,
    request,
  }) => {
    const created = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      title: 'Kiểm thử ảnh minh chứng trường đang ẩn (B18)',
    });

    await authenticatePage(page);
    await page.goto(`/admin/surveys/${created.id}`);

    // Section 3: Tick "Sắc phong" in B17 -> B18 image field appears -> upload PNG
    await page.getByRole('button', { name: /3\. Nguồn gốc/ }).click();
    await page.locator('#survey-field-giay_to_chung_minh_nguon_goc-sac_phong').check();
    await expect(page.locator('#survey-field-anh_chup_sac_phong')).toBeVisible();

    await page.locator('#survey-field-anh_chup_sac_phong').setInputFiles({
      name: 'sac-phong-an.png',
      mimeType: 'image/png',
      buffer: createValidPngBuffer(),
    });
    await expect(page.locator('[data-field-key="anh_chup_sac_phong"] img.survey-media__thumb')).toBeVisible();

    // Untick "Sắc phong" and save -> B18 is hidden, hidden-field media block appears with photo & "Gỡ"
    await page.locator('#survey-field-giay_to_chung_minh_nguon_goc-sac_phong').uncheck();
    await expect(page.locator('#survey-field-anh_chup_sac_phong')).toHaveCount(0);

    await page
      .locator('.survey-record-header')
      .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
      .click();
    await expect(page.locator('.survey-save-status__ok')).toContainText('Đã lưu chỉnh sửa lúc');

    const hiddenBlock = page.locator('.survey-hidden-media');
    await expect(hiddenBlock).toBeVisible();
    await expect(hiddenBlock).toContainText('Tệp đính kèm của trường đang ẩn');
    await expect(hiddenBlock).toContainText('Ảnh chụp sắc phong');
    await expect(hiddenBlock).toContainText('sac-phong-an.png');
    await expect(hiddenBlock.locator('img.survey-media__thumb')).toBeVisible();

    // Remove the hidden-field photo via "Gỡ" -> disappears and stays gone after reload
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('.survey-hidden-media').getByRole('button', { name: 'Gỡ', exact: true }).click();
    await expect(page.locator('.survey-hidden-media')).toHaveCount(0);

    await page.reload();
    await expect(page.locator('.survey-hidden-media')).toHaveCount(0);
  });
});
