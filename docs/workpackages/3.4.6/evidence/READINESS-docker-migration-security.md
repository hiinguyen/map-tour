# WP 3.4.6 — Bằng chứng readiness: Docker, migration 025, Node 22, bảo mật

- **Người chạy:** Coordinator (Claude), ngày 2026-12-15.
- **Mã:** `d43620f`, lấy bằng `git archive` (sạch, không có tệp chưa track).
- **Máy:** Docker Desktop **local** (WSL2), không phải VPS.
- **Tài nguyên tạo ra:** chỉ những thứ có tiền tố `wp346-`: container `--rm`, network nội bộ subnet `10.234.46.0/24`, không publish cổng.
- **Dọn dẹp:** tất cả đã xoá sau khi chạy. Không prune, không đụng container hay network khác trên máy.
- **Không có bước nào chạm production, VPS, remote Git hay dữ liệu thật.**

## 1. Build image

| Image | Dockerfile | Kết quả |
|---|---|---|
| `maptour-wp346/api:d43620f` | `map-tour/server/Dockerfile.production` (`node:22-alpine`) | Build OK trong 66 s. Image 345 MB: `node_modules` 77,6 MB, `dist` 2,2 MB. Có `@img/sharp-linuxmusl-x64` và `sharp-libvips-linuxmusl-x64` |
| `maptour-wp346/web-build:d43620f` | `map-tour/Dockerfile.frontend` (chỉ stage build) | Build OK (`vite build` 7,8 s; `WorkProfilePage` 30,8 kB, gzip 9,2 kB) |

Ghi chú (có từ trước, không do 3.4.6):
- Image API chạy bằng user `root`, vì Dockerfile không khai báo `USER`.
- `dist` của web nặng 755 MB do `public/` chứa ảnh.
- `npm ci` báo một số gói phụ thuộc gián tiếp đã cũ (`glob@7`, `inflight`, `rimraf@2`, `uuid@8`).

## 2. Chạy thử image API (runtime health)

Container API nối với PostgreSQL 16.16 đã áp migration 025, `NODE_ENV=production`:

| Kiểm tra | Kết quả |
|---|---|
| `GET /api/health` | `{"status":"ok"}` |
| `GET /api/v1/villages/cu-da/heritage-works` | `{"items":[],"nextCursor":null}` (chưa có hồ sơ công bố) |
| Route BLOCKED `/api/v1/villages/cu-da/resources` | 404 (giữ nguyên, DR-09) |
| Media ký khi thiếu `HERITAGE_MEDIA_SIGNING_KEY` | 503 (đóng an toàn) |
| `sharp` trong container (musl) | tạo và đọc lại WebP 40×20 OK, libvips 8.18.8 |
| Node trong image | v22.24.0 |

## 3. Diễn tập migration 025 trên PostgreSQL 16.16 (cùng major với production)

Script: `docs/workpackages/3.4.6/deploy/rehearse-migration-025.sh`. Rollback: `docs/workpackages/3.4.6/deploy/025_rollback.sql`.

Trình tự:
1. Khởi tạo bằng `init/` (như compose).
2. Áp 001–024 kèm sổ ghi `schema_migrations`, giống trạng thái production: ledger 24 dòng, cộng 000.
3. Thêm dữ liệu đại diện: 1 user, 2 tài nguyên du lịch (`kien_truc`, `my_thuat`).
4. Lấy dấu trước 025: số dòng và md5 nội dung của 33 bảng cũ, schema-only dump, `pg_dump -Fc`.

| Bước | Kết quả |
|---|---|
| Upgrade 025 | OK, 601 ms; 14/14 bảng; ledger 25 dòng |
| Dữ liệu cũ sau 025 | **Không đổi**: md5 nội dung 33 bảng giống hệt |
| Schema cũ sau 025 | **Không mất dòng nào** của schema trước 025 |
| Áp lại 025 lần hai | OK (idempotent) |
| Ràng buộc: `work_code` sai định dạng | bị từ chối (`chk_heritage_works_work_code`) |
| Ràng buộc: hồ sơ gắn tài nguyên không phải `kien_truc` | bị từ chối (trigger) |
| Ràng buộc: hồ sơ hợp lệ gắn tài nguyên `kien_truc` | được chấp nhận (đối chứng dương) |
| Ràng buộc: hai hồ sơ cho cùng một tài nguyên | bị từ chối (unique `resource_id`) |
| Ràng buộc: `availability` không hợp lệ | bị từ chối (check constraint) |
| `TRUNCATE source_references` | bị từ chối |
| `pg_dump -Fc` sau 025 → `pg_restore` vào DB mới | OK; cùng 48 bảng, ledger 25, 39/39 trigger |
| Rollback bằng `025_rollback.sql` | OK; **schema giống hệt** trước 025; **dữ liệu giống hệt**; ledger 24 |
| Upgrade lại sau rollback | OK |
| Khôi phục bản sao lưu trước 025 vào DB mới | OK; không có bảng 025; ledger 24 |

Ghi chú:
- Hai dòng `\restrict`/`\unrestrict` mà `pg_dump` 16 sinh ngẫu nhiên mỗi lần được loại khỏi phép so sánh schema.
- Phép thử `TRUNCATE` bị chặn bởi FK. Trigger append-only được kiểm riêng trong `migrations025.int.test.ts`.
- **Khôi phục bằng `pg_dump`/`pg_restore` (phần T28 còn thiếu): đã đạt** trên PostgreSQL 16.

## 4. Test server trên Node 22 (cùng phiên bản CI và production)

`node:22-bookworm`, user 1000, toàn bộ repo tại `d43620f`, `npm ci` từ lockfile:

| Kiểm tra | Kết quả |
|---|---|
| `npm ci` | OK |
| `npm run typecheck` | sạch |
| `npm test` | **66/66 tệp qua** |

Lưu ý cho CI: test server cần cả `init/`, `migrations/`, `docs/` và `map-tour/src` trong checkout. Checkout đầy đủ của GitHub Actions đáp ứng được. `initdb` của PostgreSQL nhúng không chạy được bằng root; runner GitHub chạy bằng user `runner` nên không vướng.

## 5. Rà soát bảo mật còn thiếu

| Hạng mục | Hiện trạng | Đề xuất |
|---|---|---|
| Rate limit cho API quản trị | API công khai v1, đăng nhập và khảo sát công khai có rate limit. API quản trị (`/api/admin/*` và `/api/v1/{imports,media-assets,works,revisions}`) **không có** | Thêm limiter theo user và IP cho các route ghi (upload, import, chuyển trạng thái). Tái dùng `middleware/rateLimit.ts`; cần task riêng |
| Kiểm tra upload | Kiểm MIME + chữ ký tệp + đuôi; giới hạn ảnh/bản vẽ/panorama 40 MB, audio 200 MB, video 500 MB, 3D 100 MB, xlsx 10 MB; giải mã ảnh bằng `sharp`; tên lưu sinh từ mã, chống path traversal | Đạt yêu cầu ở tầng ứng dụng |
| Giới hạn body ở nginx | nginx mặc định `client_max_body_size 1m` sẽ chặn upload lớn | Đặt giá trị riêng cho các route upload khi deploy |
| Quét mã độc | Đã có hook `MalwareScanner` trong service media, nhưng **route chưa truyền scanner nào vào**, nên hiện không có quét | Khi có ClamAV (`clamd` cục bộ, không mở ra ngoài), gắn scanner vào route upload; tệp chờ quét ở trạng thái chưa `available`. Cần quyết định hạ tầng, không tự cài |
| Phạm vi nginx trên production | Quy tắc phase 1 chỉ chặn truy cập ngoài vào `/api/admin` và API IAM. **API quản trị 3.4.6 nằm dưới `/api/v1/...` nên không được che**; hiện chỉ dựa vào phiên IAM, mà IAM trên production đang tắt | Trước khi deploy 3.4.6: thêm quy tắc nginx cho các tiền tố quản trị 3.4.6, hoặc bật IAM đầy đủ. Bắt buộc |
| User trong container | API chạy bằng `root` | Thêm `USER node` vào `Dockerfile.production`; cần kiểm quyền ghi thư mục uploads. Có từ trước, nên làm task riêng |
| Khoá ký media | Thiếu khoá thì trả 503 (đã kiểm) | Tạo khoá ngẫu nhiên riêng cho production; không đưa vào Git |
| Phát hiện phụ (có sẵn trên `main`, ngoài phạm vi 3.4.6) | Repo chứa `init/03_roles.sql` có mật khẩu viết thẳng, một bản dump SQL `lang_uoc_le_*.sql.gz` và các tệp Excel của làng | Đã thuộc danh sách hardening trước đây (đổi mật khẩu DB ở Gate 3). Cần chủ repo quyết định có giữ các tệp dữ liệu này trong repo công khai hay không |

## 6. Đánh giá `npm audit` (chỉ phụ thuộc production; tất cả có từ trước 3.4.6)

| Gói | Mức | Ảnh hưởng tới Map-Tour | Đề xuất |
|---|---|---|---|
| `react-router` 6 (frontend), qua `react-router-dom` | high | Advisory gồm open redirect khi `<Link>`/`useNavigate` nhận đường dẫn có `\`, và lỗi SSR hydration (không áp dụng vì app không dùng SSR). Các chuyển hướng sau đăng nhập đã đi qua `safeRedirect` (có test) | Nâng lên v7 là thay đổi lớn; cần task riêng có kiểm E2E |
| `unzipper` (Zip Slip), qua `exceljs` (server) | high | **Không với tới được:** mọi chỗ đọc xlsx (`parseXlsx.ts`, `heritageWorks/import/shared.ts`, `routes/admin.ts`) dùng `workbook.xlsx.load(buffer)` (JSZip, trong bộ nhớ). `unzipper` chỉ có trong `WorkbookReader` dạng stream, không được dùng, và không giải nén ra đĩa | Theo dõi bản `exceljs` mới; không chặn |
| `glob`, `uuid`, `archiver*`, `rimraf`, `zip-stream` (qua `exceljs`) | moderate | Chỉ dùng khi ghi xlsx; không nhận đường dẫn từ người dùng | Theo dõi |
