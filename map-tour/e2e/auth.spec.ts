import { expect, test } from './fixtures';

test.describe('Xác thực khóa quản trị (AdminKeyGate)', () => {
  test('chưa nhập khóa thì hiện màn hình khóa; nhập sai khóa thì API trả 401 và không hiện dữ liệu', async ({
    page,
    adminKey,
  }) => {
    await page.goto('/admin/surveys');

    // Without admin key, AdminKeyGate blocks access and shows the key form
    await expect(page.getByRole('heading', { name: 'Hồ sơ người dân gửi' })).toBeVisible();
    await expect(page.getByLabel('Khóa quản trị')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tiếp tục' })).toBeDisabled();
    await expect(page.getByRole('heading', { name: 'Danh sách hồ sơ' })).toHaveCount(0);

    // Enter a wrong key and verify 401 error banners with no survey rows rendered
    const failedResponses: number[] = [];
    page.on('response', (res) => {
      if (res.url().includes('/api/admin/surveys')) {
        failedResponses.push(res.status());
      }
    });

    await page.getByLabel('Khóa quản trị').fill('wrong-invalid-key-for-e2e');
    await page.getByRole('button', { name: 'Tiếp tục' }).click();

    await expect(page.locator('.survey-banner--error').first()).toBeVisible();
    await expect(page.locator('.survey-table tbody tr')).toHaveCount(0);
    expect(failedResponses).toContain(401);

    // Clear sessionStorage, reload, and unlock with the real key from the key file
    await page.evaluate(() => window.sessionStorage.clear());
    await page.reload();
    await page.getByLabel('Khóa quản trị').fill(adminKey);
    await page.getByRole('button', { name: 'Tiếp tục' }).click();

    await expect(page.getByRole('heading', { name: 'Hồ sơ người dân gửi' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Danh sách hồ sơ' })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Chờ duyệt/ })).toHaveAttribute('aria-selected', 'true');
    // CR-01 FR-4: admin has no create UI
    await expect(page.getByRole('heading', { name: 'Tạo hồ sơ mới' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Tạo hồ sơ mới' })).toHaveCount(0);
  });
});
