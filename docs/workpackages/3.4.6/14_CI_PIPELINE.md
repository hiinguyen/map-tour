# WP 3.4.6 — 14 Tài liệu đường ống CI (GitHub Actions)

Tài liệu mô tả workflow GitHub Actions tại [`.github/workflows/ci.yml`](../../../.github/workflows/ci.yml), nhằm tái lập trên runner GitHub đúng bộ kiểm tra cục bộ trước khi mở và hợp nhất Pull Request (bao gồm chuỗi Draft PR của WP 3.4.6).

## 1. Tổng quan cấu hình

- **Tệp workflow:** `.github/workflows/ci.yml`
- **Sự kiện kích hoạt (`on`):**
  - `pull_request` trên **mọi nhánh đích** (hỗ trợ cả stacked PR giữa các nhánh `pr/*`, `release/**`, `main`).
  - `push` vào `main` và `release/**`.
  - `workflow_dispatch` để chạy thủ công khi cần.
- **Quyền hạn (`permissions`):** chỉ đọc mã nguồn (`contents: read`), **không sử dụng bất kỳ secret nào**.
- **Đồng thời (`concurrency`):** gom nhóm theo từng `ref` (`${{ github.workflow }}-${{ github.ref }}`) và bật `cancel-in-progress: true` để hủy lần chạy cũ khi có commit mới đẩy lên cùng PR/nhánh.
- **Môi trường runner:** `ubuntu-24.04`, **Node.js 22** (cài qua `actions/setup-node@v4`, khớp với image production `node:22-alpine`; máy dev cục bộ có thể dùng Node 24). Cache `npm` áp dụng trên cả hai lockfile `map-tour/package-lock.json` và `map-tour/server/package-lock.json`.
- **Phiên bản action được cố định theo major version:** `actions/checkout@v4`, `actions/setup-node@v4`, `actions/upload-artifact@v4`.

## 2. Chi tiết từng job kiểm tra

| Job | Phụ thuộc | Timeout | Nội dung kiểm tra | Tính chất |
|---|---|---|---|---|
| `web` | — | 10 phút | Trong `map-tour/`: `npm ci`, `npm run typecheck` (`tsc -b`), `npm run build` (`tsc -b && vite build`). | Bắt buộc xanh |
| `server` | — | 15 phút | Trong `map-tour/server/`: `npm ci`, `npm run typecheck`, `npm test` (Vitest unit + integration dùng `embedded-postgres`, không cần DB ngoài), `npm run build`. | Bắt buộc xanh |
| `e2e` | `web`, `server` | 25 phút | `npm ci` ở cả `map-tour/` và `map-tour/server/`, cài Chromium (`npx playwright install --with-deps chromium`), chạy `npx playwright test` (Playwright tự khởi chạy API tạm `--ephemeral` trên cổng `8787` và Vite trên `5173`). Nếu lỗi, tải lên artifact `map-tour/playwright-report` và `map-tour/test-results` (lưu 7 ngày). | Bắt buộc xanh |
| `security` | — | 10 phút | Chạy `npm audit --omit=dev --audit-level=high` trong cả `map-tour/` và `map-tour/server/` với `continue-on-error: true`, ghi đầy đủ báo cáo vào `$GITHUB_STEP_SUMMARY`. | Chỉ báo cáo (report-only) |
| `migrations` | — | 5 phút | Script bash tĩnh kiểm tra các tệp `migrations/*.sql` tuân thủ định dạng `NNN_*.sql`, đánh số **duy nhất** và **liên tiếp** bắt đầu từ `000` (không trùng số, không nhảy cóc). | Bắt buộc xanh |

Mỗi job đều kết thúc bằng bước ghi tóm tắt những lệnh đã thực thi vào `$GITHUB_STEP_SUMMARY` (và không bước nào khai báo đã chạy lint).

## 3. Những hạng mục KHÔNG được CI kiểm tra

Workflow CI chỉ phủ các kiểm tra tự động cấp ứng dụng chạy được trên runner chuẩn. Các hạng mục sau **không** nằm trong phạm vi của `.github/workflows/ci.yml` và phải kiểm tra riêng ở khâu phát hành/vận hành:

1. **Lint mã nguồn (ESLint / Stylelint / Prettier):** Kho mã hiện không có cấu hình ESLint hay linter nào; CI không cài thêm và không chạy lint.
2. **Build và chạy thử Docker image:** CI không chạy `docker build`, không kiểm thử `docker-compose.yml` hay `compose.production.yml`, và không kiểm tra cấu hình nginx/reverse proxy.
3. **Hiệu năng trên thiết bị thực:** Không đo tốc độ dựng giao diện, bộ nhớ, tương tác bản đồ/panorama trên điện thoại, máy tính bảng thực hoặc mạng di động băng thông thấp; cũng không chạy benchmark tải cao dài hạn.
4. **Áp migration trên máy chủ PostgreSQL 16 thật:** Job `migrations` chỉ kiểm tra tĩnh tính duy nhất và liên tiếp của số thứ tự tệp; job `server` và `e2e` chạy trên `embedded-postgres` (PostgreSQL 18 nhúng) chứ không nâng cấp trực tiếp từ bản sao lưu PostgreSQL 16 của staging/production.
5. **Quét mã độc tệp tải lên (Malware scan):** Không tích hợp trình quét virus/malware (ví dụ ClamAV) cho các tệp media hoặc bảng tính nhập vào.

## 4. Cách đọc kết quả CI trên GitHub

### 4.1. Trạng thái tổng quan của PR
- **Đạt yêu cầu merge (khi bật branch protection):** cả 4 job bắt buộc `web`, `server`, `e2e`, `migrations` phải xanh (`success`).
- **Job `e2e` bị bỏ qua (`skipped`):** xảy ra khi `web` hoặc `server` thất bại vì `e2e` khai báo `needs: [web, server]`. Cần xử lý lỗi ở `web`/`server` trước.
- **Job `security` có dấu cảnh báo ở bước `npm audit` nhưng job vẫn xanh:** đây là hành vi dự kiến vì bước audit đặt `continue-on-error: true`. Hiện tại nhánh nền có cảnh báo phụ thuộc tồn đọng trong chuỗi `exceljs`/`unzipper` (đã ghi nhận trước đó). Người review mở mục **Summary** của lần chạy để đối chiếu xem PR có phát sinh cảnh báo `high`/`critical` **mới** hay không.

### 4.2. Đọc bảng tóm tắt (`$GITHUB_STEP_SUMMARY`)
Mở tab **Actions → chọn lần chạy CI → Summary**:
- Mỗi job in một dòng xác nhận trạng thái và đúng danh sách lệnh đã chạy.
- Job `security` in nguyên văn kết quả `npm audit --omit=dev --audit-level=high` cùng mã thoát (`Exit code`) cho cả `map-tour` và `map-tour/server`.

### 4.3. Điều tra khi job `e2e` thất bại
1. Mở log bước **Run Playwright E2E suite** để xem tên spec, thông báo assertion và log khởi động `webServer` (`8787`/`5173`).
2. Vào phần **Artifacts** ở cuối trang Summary, tải gói **`playwright-e2e-artifacts`** (tồn tại trong **7 ngày**).
3. Giải nén để xem ảnh chụp lỗi (`screenshot: only-on-failure`), video (`video: on`) và trace (`trace: retain-on-failure`) nằm trong `map-tour/test-results/` (và báo cáo HTML trong `map-tour/playwright-report/` nếu bật reporter HTML). Có thể mở trace cục bộ bằng:
   ```bash
   cd map-tour && npx playwright show-trace <duong-dan-trace.zip>
   ```

### 4.4. Tái lập kiểm tra cục bộ
Chạy lần lượt các lệnh tương đương CI tại thư mục gốc repo:

```bash
# 1. Web
(cd map-tour && npm ci && npm run typecheck && npm run build)

# 2. Server
(cd map-tour/server && npm ci && npm run typecheck && npm test && npm run build)

# 3. E2E (đảm bảo đã cài Chromium: cd map-tour && npx playwright install chromium)
(cd map-tour && npx playwright test)

# 4. Security (report-only)
(cd map-tour && npm audit --omit=dev --audit-level=high || true)
(cd map-tour/server && npm audit --omit=dev --audit-level=high || true)
```

> **Lưu ý về phiên bản Node:** Môi trường dev cục bộ có thể đang dùng Node 24, trong khi CI và production dùng **Node 22**. Trước khi phát hành, cần xác nhận kết quả xanh trên Node 22 (qua GitHub Actions hoặc container Node 22 do Coordinator chạy đối chiếu).
