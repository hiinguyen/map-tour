# Bàn giao Module 4.2 & 4.4 — Nền tảng quản lý tài nguyên du lịch

Nhánh: `feature/module-4.2-4.4-resource-platform`.
Thiết kế tham chiếu: `docs/module-4.2-4.4/REQUIREMENTS_AND_DESIGN.md` (§0–§3.1, A-1..A-7, A-11).

## 1. Phạm vi backend Module 4.4 (AT-44-01)

- **Migration `migrations/020_tourism_resources.sql`** (chỉ mở rộng, chạy lại không lỗi):
  - Sequence `tourism_resource_code_seq` sinh mã ổn định `TN-000001`, `TN-000002`, …
  - Bảng `tourism_resources`: sổ đăng ký tài nguyên du lịch (liên kết tới tối đa 1 trong 5 thực thể biên tập có sẵn hoặc độc lập, các cột nội dung là ghi đè tuỳ chọn, kiểm tra toạ độ WGS84, partial UNIQUE `(source_name, external_ref)`, JSON object `attributes`, khoá lạc quan `revision`, trigger `set_updated_at()`).
  - Bảng `tourism_resource_category_assignments`: gán danh mục lá (FK ghép `(category_code, is_leaf)` tới `tourism_resource_categories`, tối đa 1 mục chính/tài nguyên ở mức CSDL).
  - Bảng `tourism_resource_survey_links`: liên kết thủ công tới `survey_records` (`ON DELETE RESTRICT`).
  - Bảng `tourism_resource_events`: nhật ký lịch sử thay đổi (12 hành động, `actor = 'admin'`, `request_id`, `before`/`after` JSON object).
  - Mở rộng `media.owner_entity_type` CHECK thêm `'tourism_resources'`, giữ nguyên toàn bộ 8 giá trị của migration 016.
- **Dịch vụ & API quản trị** (`map-tour/server/src/resources/*`, `map-tour/server/src/routes/adminResources.ts`, gắn trong `app.ts` với giới hạn JSON 1 MB, sau `requireAdminKey`, không có route DELETE tài nguyên).
- **Lưu trữ riêng tư ảnh & minh chứng tài nguyên (OPEN-03):** tệp tải lên cho tài nguyên 4.4 (`owner_entity_type = 'tourism_resources'`) lưu tại thư mục riêng ngoài `UPLOADS_DIR` (biến môi trường `RESOURCE_UPLOADS_DIR`), **không** phục vụ qua `/api/uploads`, mà chỉ trả qua endpoint có xác thực `GET /api/admin/resources/:id/media/:mediaId/file` (kiểm tra quyền sở hữu, magic bytes, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Content-Disposition: inline` cho ảnh và `attachment` cho PDF).

## 2. Triển khai & biến môi trường (Deployment)

| Biến môi trường | Mặc định | Ghi chú triển khai |
|---|---|---|
| `RESOURCE_UPLOADS_DIR` | `<server>/private-uploads/resources` | Thư mục lưu riêng tư ảnh/minh chứng của tài nguyên 4.4 (kèm thư mục tạm `.incoming`). **Bắt buộc nằm ngoài `UPLOADS_DIR`** — server sẽ từ chối khởi động nếu `RESOURCE_UPLOADS_DIR` trùng hoặc nằm trong `UPLOADS_DIR`. Khi triển khai Docker/production, gắn volume riêng bền vững (cùng mẫu với `SURVEY_UPLOADS_DIR`, ví dụ `resource_private_uploads:/app/private-uploads/resources`) và không bao giờ map qua nginx/static public. |

## Rollback 020

> **Cảnh báo:** Chỉ hoàn tác khi muốn gỡ hoàn toàn Module 4.4 (và đã hoàn tác các migration phụ thuộc sau 020 như 021 nếu có). Thao tác này sẽ **xoá toàn bộ sổ đăng ký tài nguyên du lịch**, phân loại tài nguyên 4.4, liên kết khảo sát, lịch sử sự kiện và các bản ghi `media` thuộc `owner_entity_type = 'tourism_resources'`, đồng thời khôi phục ràng buộc CHECK `media_owner_entity_type_check` về đúng trạng thái của migration 016.

```sql
BEGIN;
DROP TABLE IF EXISTS tourism_resource_events;
DROP TABLE IF EXISTS tourism_resource_survey_links;
DROP TABLE IF EXISTS tourism_resource_category_assignments;
DROP TRIGGER IF EXISTS trg_tourism_resources_updated_at ON tourism_resources;
DROP TABLE IF EXISTS tourism_resources;
DROP SEQUENCE IF EXISTS tourism_resource_code_seq;
DELETE FROM media WHERE owner_entity_type = 'tourism_resources';
ALTER TABLE media DROP CONSTRAINT IF EXISTS media_owner_entity_type_check;
ALTER TABLE media ADD CONSTRAINT media_owner_entity_type_check CHECK (
  owner_entity_type IN (
    'villages',
    'sites',
    'heritage_buildings',
    'history_stories',
    'decorative_art_items',
    'intangible_heritage_items',
    'craft_products',
    'survey_records'
  )
);
DELETE FROM schema_migrations WHERE filename = '020_tourism_resources.sql';
COMMIT;
```

## 3. Phạm vi backend Module 4.2 — Mẫu Excel & Nhập dữ liệu (AT-42-01)

- **Migration `migrations/021_resource_imports.sql`** (chỉ mở rộng, chạy lại không lỗi):
  - Bảng `resource_import_batches` (nhật ký lô nhập, checksum SHA-256, không lưu file gốc) và `resource_import_rows` (dữ liệu chuẩn hoá, lỗi/cảnh báo theo cột, trạng thái outcome).
  - Bổ sung khoá ngoại `tourism_resources.import_batch_id → resource_import_batches(id) ON DELETE SET NULL`.
- **Sinh mẫu Excel động (`TR-1`):** 5 sheet (`Hướng dẫn`, `Dữ liệu tài nguyên`, `Danh mục tham chiếu`, `Mô tả trường`, `Thông tin mẫu`), hỗ trợ mẫu chung, 6 mẫu nhóm, mẫu cho mọi mục lá chọn được (kể cả do quản trị thêm) và mẫu thử nhiều dòng có dữ liệu giả lập gắn tiền tố `[Mẫu]`.
- **Trình nhập an toàn (`.xlsx`, `.xml`, `.json`):** nhận diện theo magic bytes, kiểm tra zip bomb/macro/công thức/XXE/DTD/độ sâu/số key/ký tự điều khiển/URL HTTPS, đối chiếu trùng trong file và trong CSDL, xác nhận trong 1 transaction và không bao giờ ghi đè tài nguyên có sẵn.

## Rollback 021

> **Cảnh báo:** Chỉ hoàn tác khi muốn gỡ vùng đệm và nhật ký nhập tài nguyên của Module 4.2. Các tài nguyên đã tạo trong `tourism_resources` được giữ nguyên nhưng `import_batch_id` sẽ đặt về `NULL`.

```sql
BEGIN;
DROP INDEX IF EXISTS idx_tourism_resources_import_batch_id;
ALTER TABLE tourism_resources DROP CONSTRAINT IF EXISTS fk_tourism_resources_import_batch;
UPDATE tourism_resources SET import_batch_id = NULL WHERE import_batch_id IS NOT NULL;
DROP TABLE IF EXISTS resource_import_rows;
DROP TABLE IF EXISTS resource_import_batches;
DELETE FROM schema_migrations WHERE filename = '021_resource_imports.sql';
COMMIT;
```

## 4. Phạm vi backend Module 4.2 — Xuất Excel, Public API v1 & Danh mục API (AT-42-02)

- **Xuất Excel theo bộ lọc (`GET /api/admin/resource-exports.xlsx`):** dùng chung bộ dựng truy vấn với `GET /api/admin/resources`, ghi streaming 3 sheet (`Tài nguyên`, `Điều kiện xuất`, `Danh mục`), giữ mã dạng text, ngày dạng `Date`, toạ độ 6 chữ số thập phân, chống formula injection (`'`), giới hạn 5.000 dòng (`413 export_too_large`), không bao giờ xuất dữ liệu nhạy cảm hay trường hạn chế. Khi truyền `group=`, tự động bổ sung các cột thuộc tính chuyên ngành của nhóm đó.
- **Public API v1 (`/api/v1/*`):** chỉ đọc (`GET`), không yêu cầu khoá, bật CORS `*` không gửi credentials, giới hạn 120 yêu cầu/phút/IP, luôn trả `X-Request-Id` và cấu trúc lỗi chuẩn `{ error: { code, message, details? } }` không lộ stack trace. Cung cấp làng, điểm bản đồ (tương đồng `toTourSite()` + `villageSlug` + `updatedAt`) và cây danh mục chuẩn (không số liệu hồ sơ). Không mở route `/api/v1/resources` (BLOCKED chờ quy tắc công bố).
- **Danh mục API & Tài liệu tích hợp (`map-tour/server/src/apiCatalog/`):** sổ đăng ký nguồn sự thật duy nhất (`registry.ts`) sinh đồng bộ `MAP_TOUR_API_CATALOG.xlsx` (17 cột tiếng Việt + `Hướng dẫn` + `Thông tin`), `openapi.json` (OpenAPI 3.0.3 kèm `x-planned`) và `API_GUIDE.md` qua lệnh `npm --prefix map-tour/server run api:catalog` (lưu bản tĩnh tại `docs/module-4.2-4.4/api/`), đồng thời tải trực tiếp qua `GET /api/admin/api-catalog.xlsx` và `GET /api/admin/openapi.json`.
