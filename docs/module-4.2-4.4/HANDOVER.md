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

## 5. Giao diện quản trị (AT-44-02, AT-42-03)

| Mục trên thanh quản trị | Đường dẫn | Chức năng |
|---|---|---|
| Quản lý tài nguyên | `/admin/resources` | Danh sách, tìm không dấu, lọc (làng, nhóm, nhánh danh mục, văn hoá/tự nhiên, trạng thái, nguồn), sắp xếp, phân trang, nút **Xuất Excel** theo bộ lọc hiện tại; tab "Dữ liệu có sẵn chưa đăng ký" để đăng ký từng mục hoặc nhiều mục |
| | `/admin/resources/new` | Tạo tài nguyên độc lập, cảnh báo trùng trực tiếp, chọn điểm trên bản đồ |
| | `/admin/resources/:id` | Trạng thái, thông tin chung (nhãn "Theo dữ liệu gốc"/"Đã chỉnh riêng"), vị trí, danh mục, thông tin chuyên ngành 4.1 (thu gọn theo nhóm), ảnh/minh chứng riêng tư, hồ sơ khảo sát liên kết, nguồn, cảnh báo trùng, lịch sử |
| Nhập tài nguyên | `/admin/resource-import` | 4 bước: nguồn + tệp → kiểm tra & xem trước từng dòng → xác nhận → kết quả; lịch sử lô nhập |
| Xuất tài nguyên | `/admin/resource-export` | Bộ lọc như trang danh sách, số dòng sẽ xuất, chọn nhóm để thêm cột chuyên ngành, **Xuất Excel** |
| Mẫu Excel | `/admin/resource-templates` | Mẫu chung, 6 mẫu nhóm, mẫu theo mục lá bất kỳ (tìm không dấu), mẫu thử N dòng |
| Danh mục API | `/admin/api-catalog` | Bảng API (lọc nhóm/mức sẵn sàng), tải `MAP_TOUR_API_CATALOG.xlsx` và `openapi.json` |

Các trang cũ (Nhập dữ liệu Excel phiếu làng, KML, Danh mục tài nguyên 4.3, …) giữ nguyên. Trên điện thoại thanh quản trị là một dải cuộn ngang.

## 6. Hướng dẫn sử dụng nhanh cho quản trị

1. **Đưa dữ liệu có sẵn vào quản lý:** Quản lý tài nguyên → "Dữ liệu có sẵn chưa đăng ký" → chọn làng/loại → "Đăng ký quản lý". Dữ liệu gốc (điểm bản đồ, công trình, …) **không bị sao chép hay sửa**; chỉnh sửa trên hồ sơ tài nguyên là bản ghi đè riêng, có nút "Dùng lại dữ liệu gốc".
2. **Phân loại & xác minh:** mở hồ sơ → "Chọn danh mục" (1 chính, ≤ 3 phụ, chỉ mục lá) → "Gửi kiểm tra" → "Xác minh". Sửa nội dung một hồ sơ đã xác minh sẽ đưa nó về "Chờ kiểm tra". "Lưu trữ" cần lý do và khôi phục được. Không có nút công bố.
3. **Nhập hàng loạt:** Mẫu Excel → tải mẫu phù hợp → điền từ dòng 3 (không sửa dòng 1) → Nhập tài nguyên → nhập tên nguồn + chọn tệp → "Kiểm tra dữ liệu" → xem lỗi theo cột; dòng nghi trùng chỉ được tạo khi tích "Vẫn tạo mới" → "Xác nhận nhập". Tài nguyên mới ở trạng thái "Chờ kiểm tra". Nhập lại cùng tệp sẽ báo "Đã nhập trước đó", không tạo trùng, không ghi đè.
4. **Xuất:** Xuất tài nguyên (hoặc nút Xuất Excel ở danh sách) → chọn bộ lọc → "Xuất Excel". Giờ trong tệp là giờ Việt Nam (UTC+7). Tối đa 5.000 dòng mỗi lần.
5. **Danh mục API:** tải Excel/OpenAPI cho đơn vị tích hợp; hướng dẫn chi tiết ở `docs/module-4.2-4.4/api/API_GUIDE.md`.

## 7. Chạy và kiểm tra trên máy local (không Docker, DB nhúng)

```bash
npm --prefix map-tour/server ci && npm --prefix map-tour ci
npm --prefix map-tour/server run dev:local          # PostgreSQL nhúng + API 127.0.0.1:8787 (khoá: map-tour/server/.local-pg/admin-key.txt)
npm --prefix map-tour run dev                       # http://localhost:5173 → /admin/resources, /admin/resource-import, …
npm --prefix map-tour/server test                   # unit + integration (DB tạm)
npm --prefix map-tour run e2e                       # Playwright, DB tạm
npm --prefix map-tour/server run acceptance         # nghiệm thu 4.1 trên DB tạm
npm --prefix map-tour/server run api:catalog        # sinh lại docs/module-4.2-4.4/api/*
```

Probe độc lập (chỉ chạy với `dev:local -- --ephemeral --port <p> --key-file <f>`, tự từ chối DB không phải ephemeral):
`docs/module-4.2-4.4/acceptance/resource_probe.mjs`, `import_probe.mjs`, `export_api_probe.mjs`
(`SERVER_DIR=$PWD/map-tour/server BASE=http://127.0.0.1:<p> KEY_FILE=<f> node …` — `SERVER_DIR` phải là **đường dẫn tuyệt đối**; mỗi probe chạy trên **một DB ephemeral mới** vì `resource_probe` cố ý vô hiệu hoá mục 2.3.3 và tạo dữ liệu làm sai kỳ vọng của hai probe còn lại); `xlsx_check.py` là trình đọc thứ hai (openpyxl).

Bản đồ nền đọc `/tiles/vietnam.pmtiles`; nếu máy local không có tệp này, bộ chọn điểm hiển thị thông báo dự phòng và vẫn chọn/nhập toạ độ được.

## 8. Kết quả kiểm thử cuối (2026-11-27, trên nhánh này)

| Bộ | Kết quả |
|---|---|
| `npm --prefix map-tour/server test` | 30 file, 281/281 |
| Typecheck server + frontend, build | sạch |
| `npm --prefix map-tour run e2e` | 29/29 |
| `npm --prefix map-tour/server run acceptance` (4.1) | 300/300 + 49/49 |
| Probe 4.3 / 4.4 / nhập / xuất + API | 53/53 · 77/77 · 66/66 · 73/73 |
| Hiệu năng (5.000 tài nguyên) | danh sách lọc theo nhánh 32 ms; xuất 5.000 dòng 0,48 s |
| `npm --prefix map-tour/server audit --omit=dev` | 0 critical, 0 high, 4 moderate (không đổi so với 4.1; không thêm dependency) |

Bằng chứng giao diện: `docs/ui/evidence/AT-44-02/`, `docs/ui/evidence/AT-42-03/` (6 cỡ màn hình, 2 video luồng nhập/xuất, thư mục `coordinator-qa/`).

## 9. Mức sẵn sàng chức năng

| Chức năng | Mức |
|---|---|
| Quản lý tài nguyên (đăng ký, tạo, sửa, vị trí, danh mục, thuộc tính 4.1, minh chứng, liên kết khảo sát, trùng, vòng đời, lịch sử) | LIVE (local) |
| Mẫu Excel (chung, 6 nhóm, mọi mục lá, mẫu thử) | LIVE |
| Nhập Excel/XML/JSON có xem trước, xác nhận, nhật ký | LIVE |
| Xuất Excel theo bộ lọc | LIVE |
| API công khai v1 (làng, điểm bản đồ, cây danh mục) | LIVE |
| Danh mục API Excel + OpenAPI + hướng dẫn | LIVE |
| Thuộc tính chuyên ngành cho tài nguyên tự nhiên | PARTIAL (chỉ trường chung — chờ khung chuyên môn) |
| API công khai cho tài nguyên 4.4 (`/api/v1/resources…`) | BLOCKED — chờ quy tắc công bố |
| Trạng thái/chức năng "Công bố" | BLOCKED — chờ quy tắc công bố |
| Partner API (khoá riêng theo đối tác) | BLOCKED — chờ chính sách chia sẻ |
| Nhập cập nhật/ghi đè tài nguyên có sẵn | BLOCKED — chờ chính sách đối chiếu |
| Kết nối tự động tới hệ thống du lịch/văn hoá cụ thể | PLANNED — chưa có đặc tả, URL, quyền truy cập |

## 10. Quyết định nghiệp vụ còn mở

1. Quy tắc công bố tài nguyên (điều kiện, ai duyệt, trường nào công khai).
2. Chính sách chia sẻ dữ liệu cho đối tác và cơ chế cấp khoá riêng.
3. Chính sách khi nhập trùng: cập nhật hồ sơ có sẵn hay chỉ tạo mới.
4. Khung thông tin chuyên ngành cho tài nguyên tự nhiên.
5. Tài khoản quản trị riêng (hiện chỉ ghi "Quản trị (khoá chung)").
6. Danh sách hệ thống nguồn bên ngoài cần kết nối và điều kiện truy cập.

## 11. Điều kiện trước khi đưa lên production

- Module 4.1 và 4.3 phải được merge trước; migration 020 và 021 chạy **sau** 016–019, theo đúng `scripts/migrate.sh`, có sao lưu và diễn tập hoàn tác trên bản sao dữ liệu.
- Gắn volume bền vững, **không public**, cho `SURVEY_UPLOADS_DIR` (4.1) và `RESOURCE_UPLOADS_DIR` (4.4); `compose.production.yml` hiện chưa có hai volume này.
- HTTPS + `trust proxy` (rate limit `/api/v1` và `/api/public/surveys` dựa trên IP); giới hạn tần suất hiện lưu trong bộ nhớ.
- Cân nhắc CORS `*` cho `/api/v1` (đang mở vì chỉ trả dữ liệu vốn công khai) và hạn mức 120 yêu cầu/phút/IP.
- Khoá quản trị dùng chung; không cấp cho hệ thống ngoài.
- Tệp bản đồ nền `vietnam.pmtiles` phải có trên máy chủ.
- 4 lỗ hổng mức moderate ở server và các lỗ hổng frontend có sẵn từ `main` (maplibre-gl, react-router) cần xử lý ở PR riêng.

## 12. Kế hoạch PR

Chỉ thực hiện **sau khi 4.1 và 4.3 đã merge vào `main`**, trên nhánh mới tạo từ `main` mới, không rebase hay sửa nhánh này:

1. `pr/module-4.4`: cherry-pick `798f681` (tài liệu thiết kế), `18b4289` (AT-44-01), `15e7c15` (AT-44-02) — bỏ các file `docs/orca_runtime/**`.
2. `pr/module-4.2` (từ `pr/module-4.4` sau khi 4.4 merge, vì migration 021 và dịch vụ nhập phụ thuộc 020): cherry-pick `3045f2e` (AT-42-01), `9166cd0` (AT-42-02), `9705766` (AT-42-03), `1220f08` (AT-42-04) — bỏ `docs/orca_runtime/**`.
3. Mỗi nhánh: chạy lại toàn bộ test, E2E, acceptance, probe, audit, quét secret; giữ ảnh tiêu biểu, có thể bỏ bớt ảnh toàn trang rất dài; push không force; mở PR cho anh Hải review.
