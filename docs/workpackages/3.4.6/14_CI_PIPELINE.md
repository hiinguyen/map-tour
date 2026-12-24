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
| `migration-pg16` | — | 10 phút | Chạy [`.github/scripts/migration-rehearsal.sh`](../../../.github/scripts/migration-rehearsal.sh) trên service `postgres:16-alpine` thật: nạp `init/*.sql`, sổ `000`, áp `001..024`, chèn dữ liệu đại diện (1 user, 1 tài nguyên `kien_truc` + 1 `my_thuat`), chụp MD5 dữ liệu & schema trước 025, áp `025` (xác nhận 14 bảng mới, sổ = 25, không đổi MD5 cũ, không mất dòng schema cũ), áp lại `025` (idempotent), 5 probe ràng buộc trong giao dịch rollback, `pg_dump -Fc` → `pg_restore` sang CSDL mới (khớp danh sách bảng và sổ), rollback bằng `docs/workpackages/3.4.6/deploy/025_rollback.sql` (schema + MD5 khớp hoàn toàn trước 025, sổ = 24), và áp lại `025`. | Bắt buộc xanh |
| `docker` | — | 20 phút | `docker build` hai image `map-tour/server/Dockerfile.production` (`map-tour-api:ci`) và `map-tour/Dockerfile.frontend` (`map-tour-frontend:ci`) không push/không đăng nhập registry; nạp toàn bộ `init` + `migrations` lên `postgres:16-alpine` bằng `REHEARSAL_MODE=apply-only`; chạy container API với `--network host`, `NODE_ENV=production` và không đặt `HERITAGE_MEDIA_SIGNING_KEY`; xác nhận `GET /api/health` trả `{"status":"ok"}` và `GET /api/v1/media-files/invalid-token` trả `503` (fail-closed); in kích thước hai image vào `$GITHUB_STEP_SUMMARY`. | Bắt buộc xanh |

Mỗi job đều kết thúc bằng bước ghi tóm tắt những lệnh đã thực thi vào `$GITHUB_STEP_SUMMARY` (và không bước nào khai báo đã chạy lint).

## 3. Những hạng mục KHÔNG được CI kiểm tra

Workflow CI đã bao phủ biên dịch, test unit/integration, E2E Chromium, diễn tập nâng cấp/rollback migration 025 trên `postgres:16-alpine`, và build/smoke-test hai Docker image. Tuy nhiên các hạng mục sau **không** nằm trong phạm vi của `.github/workflows/ci.yml` và phải kiểm tra riêng ở khâu phát hành/vận hành:

1. **Lint mã nguồn (ESLint / Stylelint / Prettier):** Kho mã hiện không có cấu hình ESLint hay linter nào; CI không cài thêm và không chạy lint.
2. **Triển khai toàn bộ stack `compose.production.yml` và đẩy image lên registry:** Job `docker` chỉ build cục bộ trên runner và smoke-test container API trực tiếp; CI không push image, không kiểm thử cấu hình nginx/reverse proxy, TLS, OSRM, volume lưu trữ media hay biến môi trường IAM production.
3. **Hiệu năng trên thiết bị thực:** Không đo tốc độ dựng giao diện, bộ nhớ, tương tác bản đồ/panorama trên điện thoại, máy tính bảng thực hoặc mạng di động băng thông thấp; cũng không chạy benchmark tải cao dài hạn.
4. **Áp migration trên bản sao lưu dữ liệu production/staging thật:** Job `migration-pg16` diễn tập trên một container `postgres:16-alpine` khởi tạo sạch kèm dữ liệu mẫu và bản ghi đại diện; trước khi nâng cấp production vẫn cần diễn tập trên bản `pg_dump` dữ liệu thật của máy chủ PostgreSQL 16 production.
5. **Quét mã độc tệp tải lên (Malware scan):** Không tích hợp trình quét virus/malware (ví dụ ClamAV) cho các tệp media hoặc bảng tính nhập vào.

## 4. Cách đọc kết quả CI trên GitHub

### 4.1. Trạng thái tổng quan của PR
- **Đạt yêu cầu merge (khi bật branch protection):** tất cả 6 job bắt buộc `web`, `server`, `e2e`, `migrations`, `migration-pg16`, `docker` phải xanh (`success`).
- **Job `e2e` bị bỏ qua (`skipped`):** xảy ra khi `web` hoặc `server` thất bại vì `e2e` khai báo `needs: [web, server]`. Cần xử lý lỗi ở `web`/`server` trước.
- **Job `security` có dấu cảnh báo ở bước `npm audit` nhưng job vẫn xanh:** đây là hành vi dự kiến vì bước audit đặt `continue-on-error: true`. Hiện tại nhánh nền có cảnh báo phụ thuộc tồn đọng trong chuỗi `exceljs`/`unzipper` (và `react-router-dom@6` ở frontend). Người review mở mục **Summary** của lần chạy để đối chiếu xem PR có phát sinh cảnh báo `high`/`critical` **mới** hay không.

### 4.2. Đọc bảng tóm tắt (`$GITHUB_STEP_SUMMARY`)
Mở tab **Actions → chọn lần chạy CI → Summary**:
- Mỗi job in một dòng xác nhận trạng thái và đúng danh sách lệnh đã chạy.
- Job `security` in nguyên văn kết quả `npm audit --omit=dev --audit-level=high` cùng mã thoát (`Exit code`) cho cả `map-tour` và `map-tour/server`.
- Job `docker` in thêm bảng kích thước (`IMAGE` / `SIZE`) của `map-tour-api:ci` và `map-tour-frontend:ci` để theo dõi phình image ngoài ý muốn.
- Job `migration-pg16` in bảng tóm tắt `PASS`/`FAIL` cho từng bước diễn tập trong log job (khởi tạo, 001..024, snapshot, nâng cấp 025, 5 probe ràng buộc, dump/restore, rollback và áp lại 025).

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

# 5. Diễn tập migration 025 trên một container postgres:16-alpine cục bộ (thay <ctr>/<user>/<db>)
PSQL="docker exec -i <ctr> psql -U <user> -d <db>" \
PG_DUMP="docker exec -i <ctr> pg_dump -U <user> -d <db>" \
PG_RESTORE="docker exec -i <ctr> pg_restore -U <user>" \
CREATEDB="docker exec -i <ctr> createdb -U <user>" \
bash .github/scripts/migration-rehearsal.sh

# 6. Chỉ nạp init + toàn bộ migration (chế độ apply-only dùng cho smoke test container API)
REHEARSAL_MODE=apply-only \
PSQL="docker exec -i <ctr> psql -U <user> -d <db>" \
bash .github/scripts/migration-rehearsal.sh
```

> **Lưu ý về phiên bản Node:** Môi trường dev cục bộ có thể đang dùng Node 24, trong khi CI và production dùng **Node 22**. Trước khi phát hành, cần xác nhận kết quả xanh trên Node 22 (qua GitHub Actions hoặc container Node 22 do Coordinator chạy đối chiếu).
