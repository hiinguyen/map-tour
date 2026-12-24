# Bàn giao Module 4.3 — Quản lý danh mục tài nguyên du lịch

Nhánh: `feature/module-4.3-catalog-management`.
Thiết kế tham chiếu: `docs/module-4.3/REQUIREMENTS_AND_DESIGN.md` (§1–§4.3, G1 đã phê duyệt D-1/D-2).

## 1. Phạm vi backend (AT-43-01)

- **Migration `migrations/019_resource_category_management.sql`** (chỉ mở rộng, chạy lại an toàn):
  - Thêm cột vào `tourism_resource_categories`: `is_active` (`true`), `is_selectable` (`true`), `origin` (`'standard'` cho 49 nút chuẩn có sẵn từ 018; mặc định `'admin'` cho nút mới), `revision` (`1`, `> 0`), `created_at`, `updated_at` kèm trigger `trg_tourism_resource_categories_updated_at` gọi `set_updated_at()`.
  - Thay ràng buộc cấp `chk_tourism_resource_categories_level` từ `level BETWEEN 1 AND 4 AND level = số đoạn mã` sang `level BETWEEN 1 AND 6` (giữ nguyên `(level = 1) = (parent_code IS NULL)` và regex mã `^[1-9](\.[1-9][0-9]?)*$`).
  - Tạo bảng `tourism_resource_category_events` (chỉ thêm; FK tới `tourism_resource_categories(code)`, `action IN ('created','updated','moved','deactivated','reactivated')`, `actor = 'admin'`, `request_id`, `before`/`after` là JSON object, `note`, `created_at`).
  - Không sửa các migration 001–018.
- **Dịch vụ & tích hợp Module 4.1**:
  - `map-tour/server/src/survey/resourceCategories.ts`: mở rộng DTO danh mục với `isActive`, `isSelectable`, `selectable` (hiệu lực: `isLeaf && isActive && isSelectable && mọi tổ tiên isActive`), `origin`, `usageCount`, `branchUsageCount` (đệ quy theo `parent_code`, đếm hồ sơ phân biệt), `revision`, `createdAt`, `updatedAt`; lọc gợi ý theo mục chọn được hiệu lực.
  - `map-tour/server/src/survey/resourceCategoryAdmin.ts`: toàn bộ quy tắc tạo, sửa, đổi cha, ngừng dùng / dùng lại, xem trước tác động (`/impact`), xem lịch sử (`/events`). Mọi thao tác ghi chạy trong một giao dịch duy nhất với khoá `FOR UPDATE`, tăng `revision` và ghi 1 dòng vào `tourism_resource_category_events` (`request_id` lấy từ header `x-request-id` hoặc UUID tự sinh).
  - `map-tour/server/src/survey/surveyService.ts`:
    - Bộ lọc nhánh `GET /api/admin/surveys?category=` chuyển sang CTE đệ quy theo `parent_code` (cho kết quả giống hệt logic tiền tố cũ trên 49 nút chuẩn, và hoạt động đúng sau khi đổi cha).
    - `PUT /api/admin/surveys/:id/categories`: mọi mã **chưa** có trên hồ sơ phải có `selectable = true` (nếu không trả `400` với `code: 'category_not_selectable'`); mã đã có trên hồ sơ được giữ nguyên dù đã ngừng dùng hoặc tổ tiên ngừng dùng; quy tắc duyệt giữ nguyên.
- **API quản trị** (`map-tour/server/src/routes/adminSurveys.ts`, đều sau `requireAdminKey`, **không có route DELETE**):
  - `GET /api/admin/resource-categories` → `200` (`{ categories, suggestions }`)
  - `POST /api/admin/resource-categories` → `201` / `400` / `409` (`code_already_exists`, `standard_leaf_locked`, `parent_in_use`)
  - `PATCH /api/admin/resource-categories/:code` → `200` / `400` / `404` / `409` (`revision_conflict`, `field_locked`, `cycle`, `standard_leaf_locked`, `parent_in_use`)
  - `POST /api/admin/resource-categories/:code/deactivate` → `200` / `400` / `404` / `409` (`revision_conflict`)
  - `POST /api/admin/resource-categories/:code/reactivate` → `200` / `400` / `404` / `409` (`revision_conflict`)
  - `GET /api/admin/resource-categories/:code/impact?parentCode=` → `200` / `400` / `404`
  - `GET /api/admin/resource-categories/:code/events` → `200` / `404`
- **Quy tắc D-5 (AT-43-03):** không cho phép biến mục lá thuộc 49 danh mục chuẩn (`origin = 'standard'` và `is_leaf = true`) thành mục nhóm khi tạo mục con hoặc chuyển mục khác vào dưới nó (trả `409 standard_leaf_locked`, ưu tiên trước `parent_in_use`, kể cả khi mục lá chuẩn chưa có hồ sơ gán). Mục nhóm chuẩn và mọi mục do quản trị thêm vẫn cho phép thêm mục con (mục lá quản trị đang có hồ sơ gán trả `409 parent_in_use`).

## 2. Lưu ý vận hành & rủi ro (R3)

- **Cảnh báo R3 (chạy lại migration 018):** `migrations/018_tourism_resource_categories.sql` dùng `INSERT ... ON CONFLICT (code) DO UPDATE`. Sổ `schema_migrations` ngăn việc chạy lại 018 trong quy trình `scripts/migrate.sh`; **không chạy lại thủ công 018** trên cơ sở dữ liệu đã có chỉnh sửa mô tả/thứ tự của các nút chuẩn, vì sẽ ghi đè `examples`/`sort_order`/`is_leaf` của 49 nút chuẩn về bản gốc.
- Áp dụng 019 trên môi trường có dữ liệu: sao lưu → `bash scripts/migrate.sh --status` → `--dry-run` (bảo đảm chỉ còn `019_resource_category_management.sql`) → áp dụng.

## 3. SQL hoàn tác migration 019 (Rollback)

> **Cảnh báo:** Chỉ hoàn tác khi muốn gỡ hoàn toàn Module 4.3. Thao tác này sẽ **xoá toàn bộ lịch sử thay đổi danh mục** (`tourism_resource_category_events`), **xoá các danh mục do quản trị thêm** (`origin = 'admin'`) và mọi bản ghi gán hồ sơ trỏ vào các danh mục đó trong `survey_record_categories`.

```sql
BEGIN;
DROP TABLE IF EXISTS tourism_resource_category_events;
DROP TRIGGER IF EXISTS trg_tourism_resource_categories_updated_at ON tourism_resource_categories;
DELETE FROM survey_record_categories
 WHERE category_code IN (SELECT code FROM tourism_resource_categories WHERE origin = 'admin');
DELETE FROM tourism_resource_categories WHERE origin = 'admin';
UPDATE tourism_resource_categories c
   SET is_leaf = NOT EXISTS (
     SELECT 1 FROM tourism_resource_categories ch WHERE ch.parent_code = c.code
   );
ALTER TABLE tourism_resource_categories DROP CONSTRAINT IF EXISTS chk_tourism_resource_categories_revision;
ALTER TABLE tourism_resource_categories DROP CONSTRAINT IF EXISTS chk_tourism_resource_categories_origin;
ALTER TABLE tourism_resource_categories DROP CONSTRAINT IF EXISTS chk_tourism_resource_categories_level;
ALTER TABLE tourism_resource_categories ADD CONSTRAINT chk_tourism_resource_categories_level CHECK (
  level BETWEEN 1 AND 4
  AND level = array_length(string_to_array(code, '.'), 1)
);
ALTER TABLE tourism_resource_categories
  DROP COLUMN IF EXISTS updated_at,
  DROP COLUMN IF EXISTS created_at,
  DROP COLUMN IF EXISTS revision,
  DROP COLUMN IF EXISTS origin,
  DROP COLUMN IF EXISTS is_selectable,
  DROP COLUMN IF EXISTS is_active;
DELETE FROM schema_migrations WHERE filename = '019_resource_category_management.sql';
COMMIT;
```

## 4. Kiểm thử (AT-43-01)

| Lệnh | Kết quả |
|---|---|
| `npm --prefix map-tour/server run typecheck` | PASS (0 lỗi) |
| `npm --prefix map-tour run typecheck` | PASS (0 lỗi) |
| `npm --prefix map-tour run build` | PASS (Vite build sạch) |
| `npm --prefix map-tour/server test` | **20 file / 238 test PASS** (gồm `migrations019.int.test.ts` 4 test và `adminResourceCategories.int.test.ts` 5 test; toàn bộ test Module 4.1 xanh) |
| `npm --prefix map-tour/server run acceptance` | **300/300 PASS** (`claude_acceptance.mjs`) + **49/49 PASS** (`category_probe.mjs`, không sửa script) |
| `npm --prefix map-tour run e2e` | **26/26 PASS** (Playwright) |

Chi tiết bộ test mới:
- `migrations019.int.test.ts`: cột mới, 49 nút `origin = 'standard'`, mặc định `'admin'`, trigger `updated_at`, ràng buộc `level BETWEEN 1 AND 6`, bảng sự kiện, chạy lại idempotent, hoàn tác + áp lại.
- `adminResourceCategories.int.test.ts`: 401 mọi route, không có DELETE (404), đối chiếu lọc nhánh đệ quy = lọc tiền tố cũ trên cả 49 nút chuẩn, tạo/gợi ý mã/validation/`parent_in_use`/giới hạn cấp 6, sửa/khoá trường chuẩn/xung đột revision/chu trình/chuyển nhánh + cập nhật cấp & cờ lá, xem trước tác động, lịch sử `before`/`after` + `x-request-id`, và kịch bản ngừng dùng mục cha ẩn toàn bộ nhánh con cháu mà không sửa `is_active` của con cháu (bổ sung G1).

## 5. Hướng dẫn sử dụng giao diện quản trị (AT-43-02)

### Truy cập
- Mở trang `/admin/resource-categories` hoặc chọn mục **Danh mục tài nguyên** trên thanh điều hướng quản trị (yêu cầu khoá quản trị `x-admin-key`).

### Bố cục & thao tác chính
1. **Tìm kiếm và lọc cây danh mục (cột trái):**
   - Nhập từ khoá không phân biệt dấu (ví dụ gõ `"den"` tìm thấy `"đền"` trong tên hoặc mô tả/ví dụ); hệ thống tự mở rộng các nhánh cha để giữ ngữ cảnh.
   - Bộ lọc nhanh: **Tất cả**, **Đang dùng**, **Ngừng sử dụng**, **Quản trị thêm**.
   - Nút **Mở tất cả** / **Thu gọn** để điều hướng nhanh. Mỗi mục hiển thị nhãn loại (**Nhóm** hoặc **Chọn được**), trạng thái (**Ngừng sử dụng** / **Nhánh ngừng dùng**), nguồn gốc (**Quản trị thêm**) và số hồ sơ đang gán (mục nhóm hiển thị tổng số hồ sơ phân biệt trong toàn nhánh).
2. **Xem chi tiết & lịch sử (cột phải):**
   - Hiển thị đường dẫn đầy đủ, mã định danh, nguồn gốc (**Danh mục chuẩn** / **Quản trị thêm**), loại, mô tả/ví dụ, thứ tự, trạng thái, số hồ sơ đang gán, danh sách mục con trực tiếp và **Lịch sử thay đổi** (ghi rõ người thao tác `Quản trị (khóa chung)`, thời điểm, hành động và giá trị trước → sau bằng nhãn tiếng Việt).
3. **Thêm danh mục mới:**
   - Nhấn **+ Thêm danh mục** hoặc **Thêm mục con** ở mục đang chọn. Mã được tự gợi ý theo cha (quản trị được chỉnh sửa nếu không trùng), thứ tự mặc định xếp cuối nhánh, hỗ trợ tối đa 6 cấp.
   - **Mục lá chuẩn (D-5):** không thể thêm danh mục con hoặc làm đích chuyển (nút **Thêm mục con** bị khoá kèm ghi chú *"Mục chuẩn có thể chọn — không thêm mục con"*, không xuất hiện trong danh sách chọn cha). Chỉ **mục nhóm chuẩn** và **mục do quản trị thêm** được phép có mục con.
   - Nếu mục cha do quản trị thêm hiện là mục lá đã có hồ sơ gán, hệ thống từ chối chuyển thành mục nhóm và báo rõ số hồ sơ đang sử dụng.
4. **Sửa & chuyển nhánh:**
   - **Danh mục chuẩn (49 nút):** khoá **Tên** và **Danh mục cha** (*Theo tài liệu chuyên môn — không sửa*); cho phép sửa mô tả/ví dụ, thứ tự hiển thị và cờ **Cho phép chọn** (với mục lá). **Mã danh mục** luôn cố định sau khi tạo.
   - **Danh mục do quản trị thêm:** sửa được tên, mô tả, thứ tự, cờ cho phép chọn (nếu là mục lá) và chuyển danh mục cha. Trước khi chuyển cha, hệ thống kiểm tra vòng lặp/giới hạn 6 cấp/trạng thái sử dụng của cha đích và hiển thị hộp thoại xác nhận tác động (số hồ sơ ảnh hưởng, số mục con cháu, nhánh cũ → nhánh mới).
5. **Ngừng sử dụng & dùng lại (không xoá vĩnh viễn):**
   - Nhấn **Ngừng sử dụng** → xem cảnh báo tác động (số hồ sơ và số mục con cháu) → xác nhận.
   - Mục đã ngừng dùng (hoặc nằm dưới mục nhóm đang ngừng dùng) không xuất hiện cho lần gán mới trong khung chọn danh mục và mục gợi ý; các hồ sơ đã gán trước đó vẫn giữ nguyên và hiển thị đầy đủ đường dẫn kèm nhãn **Ngừng sử dụng** (có thể gỡ bỏ nhưng không chọn lại được khi còn ngừng dùng).
   - Bộ lọc danh mục ở trang danh sách hồ sơ (`/admin/surveys`) vẫn hiển thị mục đã ngừng dùng (có đánh dấu) để tra cứu hồ sơ cũ, và bộ lọc nhánh tự động cập nhật theo vị trí mới sau khi chuyển nhánh.
   - Nhấn **Dùng lại** để khôi phục quyền chọn mới cho danh mục hoặc toàn nhánh.
6. **Xung đột chỉnh sửa đồng thời:**
   - Khi có người khác vừa cập nhật cùng danh mục, hộp thoại báo xung đột kèm nút **Tải lại dữ liệu** để đồng bộ phiên bản mới nhất.

