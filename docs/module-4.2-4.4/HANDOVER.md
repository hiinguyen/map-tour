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
