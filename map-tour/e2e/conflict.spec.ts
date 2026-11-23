import os from 'node:os';
import path from 'node:path';
import {
  authenticatePage,
  createSubmittedSurveyViaApi,
  ensureEvidenceDir,
  expect,
  test,
} from './fixtures';

test.describe('Xung đột phiên bản khi chỉnh sửa đồng thời (409 revision_conflict)', () => {
  test('lưu ở tab A rồi lưu ở tab B sẽ báo xung đột và giữ nguyên nội dung đang sửa ở tab B', async ({
    browser,
    request,
  }) => {
    const evidenceDir = ensureEvidenceDir();
    const created = await createSubmittedSurveyViaApi(request, {
      formKey: 'kien_truc',
      title: 'Hồ sơ kiểm thử xung đột phiên bản',
    });

    const contextA = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'vi-VN',
    });
    const contextB = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'vi-VN',
      recordVideo: {
        dir: path.join(os.tmpdir(), 'map-tour-e2e-video-conflict'),
        size: { width: 1280, height: 800 },
      },
    });

    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const videoB = pageB.video();

    try {
      await authenticatePage(pageA);
      await authenticatePage(pageB);

      await Promise.all([
        pageA.goto(`/admin/surveys/${created.id}`),
        pageB.goto(`/admin/surveys/${created.id}`),
      ]);

      await expect(pageA.locator('#survey-title')).toHaveValue('Hồ sơ kiểm thử xung đột phiên bản');
      await expect(pageB.locator('#survey-title')).toHaveValue('Hồ sơ kiểm thử xung đột phiên bản');

      // Tab A edits and saves first -> bumps revision
      await pageA.locator('#survey-title').fill('Tiêu đề đã lưu từ tab A');
      await pageA
        .locator('.survey-record-header')
        .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
        .click();
      await expect(pageA.locator('.survey-save-status__ok')).toContainText('Đã lưu chỉnh sửa lúc');

      // Tab B still holds stale revision, edits title, and tries to save -> 409 conflict banner
      const editedTitleB = 'Chỉnh sửa cục bộ chưa mất ở tab B';
      await pageB.locator('#survey-title').fill(editedTitleB);
      await pageB
        .locator('.survey-record-header')
        .getByRole('button', { name: 'Lưu chỉnh sửa', exact: true })
        .click();

      const conflictBanner = pageB.locator('.survey-banner--warning');
      await expect(conflictBanner).toBeVisible();
      await expect(conflictBanner).toContainText('Hồ sơ đã được thay đổi ở nơi khác — tải lại để tiếp tục');
      await expect(conflictBanner.getByRole('button', { name: 'Tải lại hồ sơ' })).toBeVisible();

      // Tab B's unsaved edits remain intact on the page
      await expect(pageB.locator('#survey-title')).toHaveValue(editedTitleB);
      await pageB.waitForTimeout(400);
    } finally {
      await contextA.close();
      await contextB.close();
      if (videoB) {
        await videoB.saveAs(path.join(evidenceDir, 'conflict-flow.webm'));
      }
    }
  });
});
