# Module 4.2 và 4.4: yêu cầu, kiến trúc, đặc tả

Nhánh `feature/module-4.2-4.4-resource-platform`, tạo từ `feature/module-4.3-catalog-management` `05c81d6`, đã chứa Module 4.1 và 4.3. Ngày lập: 2026-11-27.

- **Module 4.4:** quản lý **từng tài nguyên du lịch cụ thể**.
- **Module 4.2:** nhập và xuất dữ liệu (Excel, XML, JSON), mẫu Excel, API cho hệ thống khác và danh mục API.

Ký hiệu trong tài liệu:

- **REQ**: yêu cầu đã được Human phê duyệt trong chỉ thị ngày 2026-11-27.
- **ASM**: giả định kỹ thuật của kiến trúc sư. Có thể đổi mà không cần quyết định nghiệp vụ.
- **BLOCKED**: chờ quyết định nghiệp vụ.

---

## 0. G0: rà soát hệ thống hiện có

### 0.1 Tài nguyên cụ thể hiện đang nằm ở đâu

| Bảng | Nội dung | Số dòng nạp sẵn | API hiện có |
|---|---|---|---|
| `villages` | Hồ sơ làng | 6 | Công khai: `GET /api/villages`, `/api/villages/:slug`. Quản trị: `PATCH /api/admin/villages/:id` |
| `sites` | Điểm hoặc vùng trên bản đồ (`category` dạng chữ tự do, `position_lat/lng`, `boundary`) | Khoảng 23 | Công khai: `GET /api/villages/:slug/sites`. Quản trị: sửa, ranh giới, ảnh |
| `heritage_buildings` (+ `technical_details`) | Công trình di sản | 21 | Quản trị: danh sách theo làng, sửa |
| `decorative_art_items` | Đề tài mỹ thuật, hiện vật (thuộc công trình) | Khoảng 240 | Quản trị: generic |
| `intangible_heritage_items` | Di sản phi vật thể | 20 | Quản trị: generic |
| `craft_products` (+ `craft_products_internal`, **nhạy cảm**) | Sản phẩm nghề | 10 | Quản trị: generic |
| `history_stories` | Lịch sử, sự kiện, phong tục | 16 | Quản trị: generic |
| `media` | Ảnh, bản vẽ (polymorphic `owner_entity_type`) | Khoảng 800 | Quản trị: sửa, xoá |
| `survey_records` (4.1) | Hồ sơ khảo sát hoặc đóng góp; đã có cột `linked_site_id`, `linked_heritage_building_id`, `linked_intangible_heritage_item_id`, `linked_craft_product_id` | – | `/api/admin/surveys…`, `/api/public/surveys…` |
| `tourism_resource_categories` (4.3) | Cây danh mục 49 nút chuẩn cùng các nút do quản trị thêm | 49 | `/api/admin/resource-categories…` |

Các luồng nhập đã có:

- `POST /api/admin/import/parse|commit`: nhập **phiếu khảo sát làng** (Excel theo mẫu sheet 1–7). Lưu ý: bước commit tin vào payload do client gửi lên.
- `POST /api/admin/import/kml/*`: nhập ranh giới KML.

Hai luồng này **giữ nguyên**. Module 4.2 không thay thế chúng.

### 0.2 Phân biệt 5 loại dữ liệu (yêu cầu A2)

| Loại | Lưu ở | Ghi chú |
|---|---|---|
| 1. Tài nguyên du lịch chính thức | `tourism_resources` (mới, 4.4). Hoặc là dòng **liên kết** tới một thực thể có sẵn, hoặc là dòng **độc lập** do quản trị tạo hay nhập từ file | Có vòng đời riêng (§2.4) |
| 2. Hồ sơ khảo sát 4.1 | `survey_records` | Liên kết thủ công với tài nguyên qua `tourism_resource_survey_links`; **không tự chuyển thành tài nguyên** |
| 3. Đóng góp chưa kiểm duyệt | `survey_records` có `source='public'` và trạng thái khác `approved` | Không thể liên kết; chỉ hồ sơ `approved` mới liên kết được |
| 4. Dữ liệu nhập từ hệ thống ngoài | `resource_import_batches` / `resource_import_rows` (vùng đệm). Sau khi xác nhận mới thành `tourism_resources` với `source_type='import'` và trạng thái `pending_review` | Luôn truy được nguồn gốc |
| 5. Danh mục phân loại 4.3 | `tourism_resource_categories` | Gán qua `tourism_resource_category_assignments` (chỉ mục lá) |

### 0.3 Gap analysis

| Hạng mục | Đã có | Thiếu |
|---|---|---|
| Tài nguyên cụ thể | Các bảng thực thể, nhưng không có lớp quản lý thống nhất, trạng thái, danh mục, nguồn hay lịch sử | Lớp đăng ký `tourism_resources` + UI |
| Danh mục | Cây 4.3 và quy tắc "chỉ chọn được mục lá" | Bảng gán danh mục cho tài nguyên |
| Import | Phiếu làng và KML (định dạng riêng) | Mẫu Excel tài nguyên; XML và JSON; vùng đệm có xem trước; chống trùng; nhật ký |
| Export | Không có | Toàn bộ |
| API cho hệ thống ngoài | Chỉ các endpoint công khai không có version, phục vụ trang web | `/api/v1` có phân trang, lọc, mã lỗi |
| Danh mục API | Không có | Sổ đăng ký route, file Excel, OpenAPI, tài liệu |
| Tìm kiếm không dấu | Đã có hàm bỏ dấu phía client và trong survey | Dùng lại phía server |

---

## 1. Yêu cầu

### 1.1 Module 4.4 (REQ, chỉ thị phần A)

| ID | Yêu cầu |
|---|---|
| R44-01 | Danh sách tài nguyên; tìm không dấu; lọc theo làng, nhóm (6 nhóm), loại (danh mục hoặc nhánh), văn hoá/tự nhiên, trạng thái |
| R44-02 | Xem chi tiết; tạo mới; sửa thông tin chung, vị trí và mô tả |
| R44-03 | Tái sử dụng thực thể có sẵn: "Đăng ký quản lý" một `site` / công trình / mỹ thuật / phi vật thể / sản phẩm **mà không sao chép dữ liệu**. Một thực thể chỉ đăng ký được một lần |
| R44-04 | Danh mục: 1 mục chính và tối đa 3 mục phụ; chỉ mục lá đang chọn được (quy tắc 4.3) |
| R44-05 | Liên kết hoặc gỡ liên kết hồ sơ khảo sát **đã duyệt**; không tự chuyển đóng góp thành tài nguyên |
| R44-06 | Ảnh và minh chứng: tải lên (JPG, PNG, WEBP, PDF), chọn ảnh đại diện; xem (chỉ đọc) ảnh của thực thể gốc |
| R44-07 | Nguồn dữ liệu: loại nguồn, tên nguồn, mã tham chiếu ngoài, lô nhập |
| R44-08 | Cảnh báo trùng: tên chuẩn hoá trùng trong cùng làng, hoặc vị trí cách nhau dưới 30 m |
| R44-09 | Vòng đời: `draft` → `pending_review` → `verified`; `archived` (lưu trữ hoặc ngừng sử dụng) và khôi phục. **Không xoá vĩnh viễn** |
| R44-10 | Lịch sử thay đổi (`tourism_resource_events`) |
| R44-11 | Bản đồ: xem và sửa điểm (lat/lng WGS84, đúng hệ đang dùng); không sửa `sites` hay ranh giới |
| R44-12 | Không có trạng thái "Đã công bố". Duyệt (`verified`) **không** đồng nghĩa công bố (OPEN-03, **BLOCKED**) |

### 1.2 Module 4.2 (REQ, chỉ thị phần B, C, D)

| ID | Yêu cầu |
|---|---|
| R42-01 | Tải mẫu Excel: mẫu chung; 6 mẫu theo nhóm; mẫu theo **mọi mục lá đang chọn được** (chuẩn hoặc do quản trị thêm), sinh động từ metadata. Mục cha không có mẫu |
| R42-02 | Workbook gồm 5 sheet: Hướng dẫn, Dữ liệu tài nguyên, Danh mục tham chiếu, Mô tả trường, Thông tin mẫu. Có dropdown; không macro; ánh xạ cột ổn định |
| R42-03 | Nhập `.xlsx`, `.xml`, `.json`; nhận diện định dạng theo nội dung (magic bytes), không theo đuôi file |
| R42-04 | Kiểm tra: định dạng, sheet, cột bắt buộc, kiểu, mã trùng, danh mục (sai, ngừng dùng, mục cha), làng, toạ độ, độ dài, ký tự điều khiển, công thức, URL |
| R42-05 | Xem trước và kết quả **theo dòng/cột/trường**: `new`, `duplicate_suspect`, `already_imported`, `error`, `needs_review`, sau đó `imported` hoặc `skipped` |
| R42-06 | Xác nhận nhập: chỉ các dòng hợp lệ; dòng nghi trùng chỉ nhập khi quản trị chọn từng dòng "Vẫn tạo mới"; **không cập nhật hay ghi đè tài nguyên có sẵn** (BLOCKED: chính sách đối chiếu) |
| R42-07 | Một lần xác nhận chạy trong một transaction (tất cả hoặc không gì cả); nhật ký lô nhập (checksum, tên file, định dạng, thời điểm, kết quả) |
| R42-08 | An toàn: giới hạn kích thước và số dòng; zip bomb; XXE/DTD; JSON sâu hoặc lớn; công thức; macro; URL ngoài (không tải về) |
| R42-09 | Xuất `.xlsx` thực theo bộ lọc (làng, nhóm, danh mục, nhánh, trạng thái, khoảng ngày cập nhật, từ khoá = bộ lọc hiện tại); có sheet thông tin xuất và danh mục; mã giữ dạng chữ; chống formula injection; giới hạn 5.000 dòng |
| R42-10 | Không xuất dữ liệu nhạy cảm (doanh thu nội bộ, liên hệ người gửi, trường `restricted`) |
| R42-11 | API `/api/v1` dạng JSON chỉ đọc, phân trang, lọc, sắp xếp, mã lỗi, giới hạn tần suất, CORS, không lộ stack trace |
| R42-12 | `MAP_TOUR_API_CATALOG.xlsx` (17 cột) + `openapi.json` + hướng dẫn tích hợp. Sinh từ một sổ đăng ký và được **kiểm tra bằng máy** khớp với route thật. Tải được từ khu quản trị |
| R42-13 | Hệ thống ngoài cụ thể (URL, đặc tả, credentials) chưa có, nên adapter là **PLANNED**; chỉ có cơ chế file tổng quát |

### 1.3 Quyết định của kiến trúc sư (ASM, có thể xem lại)

| ID | Quyết định |
|---|---|
| A-1 | **Lớp đăng ký liên kết, không sao chép.** Dòng `tourism_resources` liên kết tới đúng **một** thực thể có sẵn, hoặc không liên kết tới thực thể nào. Với dòng liên kết, các cột nội dung (`name`, mô tả, toạ độ) là **ghi đè tuỳ chọn**: `NULL` nghĩa là "lấy từ thực thể gốc" và được ghép bằng `COALESCE` khi đọc. Sửa trên trang 4.4 **không bao giờ ghi vào bảng thực thể gốc**, cũng không ghi vào `sites` hay ranh giới |
| A-2 | Không backfill bằng migration. Trang 4.4 có tab "Dữ liệu có sẵn chưa đăng ký" để quản trị chủ động đăng ký (từng mục hoặc nhiều mục) |
| A-3 | 6 nhóm (`resource_group`): `kien_truc`, `my_thuat`, `phi_vat_the`, `canh_quan`, `san_pham` (khớp 5 form 4.1) và `tu_nhien`. Văn hoá hay tự nhiên suy ra từ danh mục chính (nhánh `1` hoặc `2`). Nếu chưa có danh mục thì suy từ nhóm: `tu_nhien` là tự nhiên, còn lại là văn hoá |
| A-4 | Thông tin chuyên ngành lưu ở `attributes jsonb`, khoá theo **field key của form 4.1** cùng nhóm (`attributes_form_version` ghi phiên bản form). Chỉ nhận các trường kiểu `text`, `textarea`, `integer`, `decimal`, `year`, `boolean`, `single`, `multi`. **Loại** `restricted`, ảnh hoặc tệp, `geo_*`. Validate bằng định nghĩa form 4.1. Nhóm `tu_nhien` **không có** thuộc tính chuyên ngành: chưa có khung khảo sát (BLOCKED, chờ chuyên gia), và hệ thống không tự đặt tiêu chí |
| A-5 | Mã ổn định `code` = `TN-` + 6 chữ số (sequence), không đổi; dùng `id` uuid cho API |
| A-6 | Trùng: `name_key` = tên bỏ dấu, chữ thường, gộp khoảng trắng. Cảnh báo khi cùng `village_id` và `name_key`, hoặc khoảng cách nhỏ hơn 30 m. Trùng tuyệt đối: (`source_name`, `external_ref`) UNIQUE |
| A-7 | Người thao tác: `actor='admin'`, nhãn "Quản trị (khoá chung)" và `request_id`, giống 4.3. Không gán danh tính cá nhân |
| A-8 | **API công khai v1 chỉ trả những gì đã công khai hôm nay**: làng, điểm bản đồ (`sites`) với **đúng các trường** trang bản đồ đang hiển thị, và cây danh mục (tài liệu chuẩn). API `/api/v1/resources` công khai cho tài nguyên 4.4 là **BLOCKED (OPEN-03)**. Có trong OpenAPI và catalog với trạng thái BLOCKED, **không có route** |
| A-9 | Partner API (khoá riêng cho từng đối tác, phạm vi dữ liệu nội bộ) là **BLOCKED**: chưa có chính sách chia sẻ. Không dùng `x-admin-key` cho đối tác |
| A-10 | CORS cho `/api/v1`: `GET` từ mọi origin, không gửi credentials (dữ liệu vốn công khai). Rate limit 120 request/phút/IP |
| A-11 | Hệ toạ độ: WGS84 thập phân (lat −90..90, lng −180..180). Cảnh báo `needs_review` (không phải lỗi) khi nằm ngoài khung đồng bằng sông Hồng, tức lat 19.8..21.8 và lng 105.0..107.2 |

---

## 2. Thiết kế dữ liệu

### 2.1 Migration `020_tourism_resources.sql` (4.4, chỉ mở rộng, chạy lại không lỗi)

```
tourism_resources
  id uuid PK, code text UNIQUE NOT NULL DEFAULT ('TN-' || lpad(nextval('tourism_resource_code_seq')::text, 6, '0'))
  village_id uuid NOT NULL → villages ON DELETE RESTRICT
  resource_group text NOT NULL CHECK (6 giá trị A-3)
  name text NULL, name_key text NULL          -- name bắt buộc nếu không liên kết (CHECK)
  short_description text NULL (≤ 500), description text NULL (≤ 20 000)
  address_text text NULL (≤ 500)
  position_lat/lng double precision NULL      -- cùng NULL hoặc cùng có; CHECK phạm vi
  linked_site_id / linked_heritage_building_id / linked_decorative_art_item_id /
  linked_intangible_heritage_item_id / linked_craft_product_id   uuid NULL → ON DELETE SET NULL, mỗi cột UNIQUE
  CHECK num_nonnulls(5 cột linked_*) <= 1
  status text NOT NULL DEFAULT 'draft' CHECK IN ('draft','pending_review','verified','archived')
  archived_from_status text NULL, archive_reason text NULL
  source_type text NOT NULL CHECK IN ('manual','linked_entity','import')
  source_name text NULL (≤ 200), source_note text NULL, external_ref text NULL (≤ 200)
  UNIQUE (source_name, external_ref) — partial WHERE external_ref IS NOT NULL
  import_batch_id uuid NULL                    -- FK thêm ở 021
  attributes jsonb NOT NULL DEFAULT '{}' CHECK jsonb_typeof = 'object'
  attributes_form_version text NULL
  cover_media_id uuid NULL → media ON DELETE SET NULL
  revision int NOT NULL DEFAULT 1, created_at, updated_at (+ trigger set_updated_at)
  index (village_id), (status), (resource_group), (name_key), (updated_at)

tourism_resource_category_assignments
  resource_id → tourism_resources ON DELETE CASCADE, category_code, is_leaf bool DEFAULT true CHECK (is_leaf)
  FK (category_code, is_leaf) → tourism_resource_categories (code, is_leaf)   -- cùng mẫu với 018
  is_primary bool, PK (resource_id, category_code); UNIQUE (resource_id) WHERE is_primary

tourism_resource_survey_links
  resource_id → tourism_resources CASCADE, survey_record_id → survey_records RESTRICT, created_at, PK (resource_id, survey_record_id)

tourism_resource_events
  id, resource_id, action CHECK IN ('created','registered','updated','status_changed','archived','restored',
       'categorized','survey_linked','survey_unlinked','media_added','media_removed','imported'),
  actor CHECK ('admin'), request_id, before jsonb, after jsonb, note, created_at; index (resource_id, created_at DESC)

media.owner_entity_type CHECK: thêm 'tourism_resources' (giữ toàn bộ giá trị cũ)
```

Hoàn tác: phải đặt trong `HANDOVER.md` và có test. Hoàn tác xoá 4 bảng mới, sequence, media `tourism_resources` và trả lại CHECK của media.

### 2.2 Migration `021_resource_imports.sql` (4.2)

```
resource_import_batches
  id uuid PK, format CHECK IN ('xlsx','xml','json'), file_name text (đã làm sạch, ≤ 255), file_sha256 char(64), file_size int
  template_kind text NULL ('general'|'group'|'category'|'none'), template_group text NULL, template_category_code text NULL,
  template_version text NULL
  source_name text NOT NULL (≤ 200)         -- quản trị nhập khi tải file: "Sở VHTTDL …", "Hệ thống X"
  status CHECK IN ('previewed','committed','cancelled','expired')
  row_count int, counts jsonb (theo outcome), actor 'admin', request_id, created_at, committed_at NULL
resource_import_rows
  batch_id → CASCADE, row_no int (số dòng thật trong file, hoặc chỉ số phần tử XML/JSON tính từ 1), external_ref text NULL,
  normalized jsonb (dữ liệu đã chuẩn hoá để ghi), errors jsonb (mảng {column, field, code, message}),
  warnings jsonb, outcome CHECK IN ('new','duplicate_suspect','already_imported','error','needs_review','imported','skipped'),
  duplicate_of uuid[] NULL, resource_id uuid NULL → tourism_resources, PK (batch_id, row_no)
tourism_resources.import_batch_id FK → resource_import_batches ON DELETE SET NULL
```

**Không lưu file gốc.** Chỉ lưu checksum và dữ liệu đã chuẩn hoá. Lô `previewed` quá 24 giờ thì bị từ chối xác nhận (`batch_expired`).

### 2.3 Đọc giá trị hiệu lực (A-1)

Service dùng một SQL `LEFT JOIN` 5 bảng thực thể:

- **Tên:** `COALESCE(r.name, site.name, hb.name, dai.subject_name, ihi.name, cp.name)`.
- **Toạ độ:**
  1. toạ độ riêng của `r`;
  2. nếu không có, toạ độ của site liên kết;
  3. với công trình, site có `heritage_building_id = hb.id`;
  4. với mỹ thuật, đi qua công trình rồi tới site.
- **Mô tả ngắn:** `COALESCE(r.short_description, site.short_description, …)`.

DTO trả cả giá trị hiệu lực lẫn `overrides` (trường nào đang ghi đè), để UI hiện "Theo dữ liệu gốc" hoặc "Đã chỉnh riêng" và có nút "Dùng lại dữ liệu gốc".

### 2.4 Vòng đời

```
draft ──submit──▶ pending_review ──verify──▶ verified
  ▲                    │ return                │
  └────────────────────┘                       │
 any (≠archived) ──archive(reason bắt buộc)──▶ archived ──restore──▶ (archived_from_status)
```

- Sửa nội dung một tài nguyên `verified` sẽ đưa nó về `pending_review` (ghi sự kiện).
- **Không có `published`.** OPEN-03 BLOCKED.
- Khi xác minh, bắt buộc có danh mục chính, làng và tên hiệu lực.
- Import tạo dòng ở trạng thái `pending_review`.

### 2.5 Concurrency

Mọi thao tác ghi đều nhận `revision`. Nếu lệch thì trả `409 revision_conflict`. Chạy trong một transaction, `SELECT … FOR UPDATE`.

---

## 3. API

### 3.1 Quản trị 4.4 (`x-admin-key`, JSON 1 MB)

| Method | Path | Ghi chú |
|---|---|---|
| GET | `/api/admin/resources` | `q`, `village`, `group`, `category` (nhánh, đệ quy), `nature=culture\|nature`, `status`, `linked=true\|false`, `updatedFrom`, `updatedTo`, `sort=name\|updated_at\|code`, `order`, `page`, `pageSize ≤ 100`. Trả `{items, total, page, pageSize}` |
| GET | `/api/admin/resources/:id` | Chi tiết: giá trị hiệu lực, overrides, entity gốc tóm tắt, danh mục, khảo sát liên kết, media (riêng và của thực thể gốc, chỉ đọc), nguồn, cảnh báo trùng |
| POST | `/api/admin/resources` | Tạo mới độc lập |
| POST | `/api/admin/resources/register` | `{entityType, entityId, resourceGroup?}`. Đăng ký thực thể có sẵn; `409 entity_already_registered` |
| GET | `/api/admin/resources/unregistered` | Thực thể có sẵn chưa đăng ký, lọc theo `village` / `entityType` |
| PATCH | `/api/admin/resources/:id` | Sửa trường chung, attributes, vị trí; `clear: ['name', …]` để dùng lại dữ liệu gốc |
| POST | `/api/admin/resources/:id/status` | `{action: submit\|return\|verify\|archive\|restore, reason?, revision}` |
| PUT | `/api/admin/resources/:id/categories` | `{primary, secondary[], revision}` |
| POST / DELETE | `/api/admin/resources/:id/surveys[/:surveyId]` | Chỉ hồ sơ `approved` cùng làng |
| POST / DELETE | `/api/admin/resources/:id/media[/:mediaId]`, `PUT …/cover` | Multipart, tối đa 10 MB; JPG/PNG/WEBP/PDF; kiểm tra magic bytes |
| GET | `/api/admin/resources/:id/events` | Lịch sử |
| GET | `/api/admin/resources/duplicates?name=&village=&lat=&lng=&excludeId=` | Kiểm tra trùng trước khi tạo |

### 3.2 Quản trị 4.2

| Method | Path | Ghi chú |
|---|---|---|
| GET | `/api/admin/resource-templates` | Danh sách mẫu khả dụng: chung, 6 nhóm, các mục lá chọn được |
| GET | `/api/admin/resource-templates/general.xlsx`, `/group/:group.xlsx`, `/category/:code.xlsx` | Sinh động; mục cha hoặc mục ngừng dùng trả `409 category_not_selectable` |
| GET | `/api/admin/resource-templates/sample.xlsx?rows=N` | Mẫu có N dòng **dữ liệu giả lập** (lấy làng thật trong DB, tên có tiền tố "[Mẫu]") để thử nhập |
| POST | `/api/admin/resource-imports` | Multipart `file` + `sourceName`. Phân tích, kiểm tra, lưu lô `previewed`. Trả lô + các dòng |
| GET | `/api/admin/resource-imports`, `/:id` | Danh sách và chi tiết lô (nhật ký) |
| POST | `/api/admin/resource-imports/:id/commit` | `{acceptDuplicates: [rowNo…]}`. Một transaction; trả số liệu |
| POST | `/api/admin/resource-imports/:id/cancel` | |
| GET | `/api/admin/resource-exports.xlsx?<bộ lọc như 3.1>` | Tải file |
| GET | `/api/admin/api-catalog.xlsx`, `/api/admin/openapi.json` | Danh mục API |

### 3.3 Công khai v1 (không cần khoá, chỉ GET; A-8, A-10)

| Path | Trả |
|---|---|
| `GET /api/v1` | Meta: phiên bản, danh sách tài nguyên API, liên kết tới tài liệu |
| `GET /api/v1/villages` | `{items:[{id, slug, name, adminLocation, …chỉ các trường mà /api/villages đang trả}], total, page, pageSize}` |
| `GET /api/v1/villages/:slug` | Một làng |
| `GET /api/v1/villages/:slug/sites`, `GET /api/v1/sites?village=&category=&q=&page=&pageSize=&updatedSince=` | Điểm bản đồ: **đúng payload** `toTourSite()` (`lib/siteMapper.ts`) mà `/api/villages/:slug/sites` đang trả, cùng `villageSlug` và `updatedAt` cho đồng bộ tăng dần |
| `GET /api/v1/sites/:id` | Một điểm |
| `GET /api/v1/resource-categories`, `GET /api/v1/resource-categories/tree` | Cây danh mục: code, tên, cha, cấp, ví dụ, `isLeaf`, `isActive` (không có số liệu hồ sơ) |
| `GET /api/v1/resources…` | **BLOCKED (OPEN-03)**. Không có route; trả 404 như route lạ |

Lỗi có dạng chung:

```
{ "error": { "code": "invalid_parameter", "message": "…", "details": {...} } }
```

Ngoài ra: header `X-Request-Id`; 404 `not_found`; 429 `rate_limited`; 500 `internal_error` (không có stack trace).

Phân trang `page ≥ 1`, `pageSize` từ 1 đến 100, mặc định 20. Sắp xếp theo whitelist.

---

## 4. Đặc tả mẫu Excel

Mọi mẫu do `exceljs` sinh động. **Phiên bản cấu trúc `TR-1`.**

| Sheet | Nội dung |
|---|---|
| `Hướng dẫn` | Tiêu đề, mục đích, 6 bước, quy tắc (cột bắt buộc màu đậm, không đổi dòng khoá, tối đa 2.000 dòng, toạ độ WGS84, ngày ISO), danh sách lỗi thường gặp |
| `Dữ liệu tài nguyên` | **Dòng 1 là khoá máy** (ví dụ `name`, `village_slug`, `attr.ten_cong_trinh`), in nghiêng xám và bảo vệ. **Dòng 2 là nhãn tiếng Việt**. Dữ liệu bắt đầu từ dòng 3. Freeze 2 dòng, autofilter, độ rộng cột theo nội dung. Có data validation dạng list cho làng, nhóm, danh mục, trạng thái và các trường `single`/`boolean` |
| `Danh mục tham chiếu` | Làng (slug, tên); nhóm; danh mục lá đang chọn được (code, đường dẫn tên). Đây là nguồn của dropdown |
| `Mô tả trường` | Khoá, nhãn, kiểu, bắt buộc, giới hạn, giá trị hợp lệ, ví dụ, **nguồn 4.1** (`4.1.x` cùng field key) |
| `Thông tin mẫu` | `template_version=TR-1`, `template_kind`, `group`, `category_code`, thời điểm sinh, số danh mục. **Server không tin các giá trị này**: mọi dòng đều được kiểm tra lại từ đầu |

**Cột chung (cột bắt buộc ghi \*):**

- `external_ref`
- `name`\*
- `village_slug`\* (nhận cả tên làng nếu khớp duy nhất)
- `resource_group`\* (cố định trong mẫu nhóm hoặc mẫu danh mục)
- `primary_category`\* (cố định trong mẫu danh mục)
- `secondary_categories` (cách nhau bằng `;`)
- `short_description`, `description`, `address_text`
- `latitude`, `longitude`
- `source_note`
- `evidence_note` (mô tả minh chứng bằng chữ)
- `evidence_urls`: chỉ lưu dạng chữ, **không tải về**; chỉ chấp nhận `https://`

**Cột chuyên ngành** `attr.<key>`: lấy từ form 4.1 tương ứng theo A-4.

- `single`: nhận value hoặc nhãn.
- `multi`: nhiều giá trị cách nhau bằng `;`.
- `boolean`: Có/Không.

Mẫu theo danh mục suy ra nhóm như sau:

1. Danh mục thuộc nhánh `2` và không thuộc gợi ý `canh_quan` thì nhóm là `tu_nhien`.
2. Nếu không, lấy form đầu tiên mà danh sách gợi ý 4.1 có chứa mã đó, xét theo thứ tự `kien_truc, my_thuat, canh_quan, san_pham, phi_vat_the`.
3. Mục do quản trị thêm thì xét theo nhánh tổ tiên: `1.1.1.5` là `canh_quan`; `1.1.1` là `kien_truc`; `1.1.2` là `my_thuat`; `1.2` là `phi_vat_the`; `2` là `tu_nhien`.
4. Truy vấn có thể ghi đè bằng `?group=`.

**Nhập lại XML/JSON** dùng cùng khoá máy.

JSON:

```
{ "templateVersion": "TR-1", "resources": [ { "name": …, "village_slug": …, "attributes": { … } } ] }
```

Cũng chấp nhận một mảng ở gốc.

XML:

```
<resources version="TR-1"><resource><name>…</name><attributes><ten_cong_trinh>…</ten_cong_trinh></attributes></resource></resources>
```

---

## 5. Kiểm tra và an toàn khi nhập (R42-08)

| Mối đe doạ | Biện pháp |
|---|---|
| File lớn | multer giới hạn **10 MB**; 413 `file_too_large` |
| Quá nhiều dòng | Tối đa **2.000** dòng hoặc phần tử; 400 `too_many_rows` |
| Zip bomb (`.xlsx`) | Mở bằng `jszip` **trước** `exceljs`. Tối đa 200 entry; tổng dung lượng giải nén tối đa 50 MB (đọc `_data.uncompressedSize`), tỷ lệ nén tối đa 100:1; có `vbaProject.bin` thì từ chối (`macro_not_allowed`) |
| Định dạng giả | Nhận diện theo nội dung: `PK\x03\x04` là xlsx; ký tự đầu không phải khoảng trắng là `<` thì là xml; `{` hoặc `[` là json. Không khớp thì `unsupported_format` |
| XXE / billion laughs | Từ chối mọi `<!DOCTYPE` / `<!ENTITY` **trước** khi parse; `fast-xml-parser` với `processEntities:false`, không đánh giá tham chiếu; độ sâu tối đa 10 |
| JSON sâu hoặc lớn | Kiểm tra độ sâu tối đa 10 sau `JSON.parse` (input đã bị giới hạn 10 MB); tổng số key tối đa 200.000 |
| Công thức | Ô có `formula` hoặc `sharedFormula` là lỗi `formula_not_allowed`. Giá trị chữ bắt đầu bằng `= + - @ \t \r` chỉ cảnh báo khi nhập; khi **xuất** thì thêm `'` đứng trước |
| Văn bản bất thường | Loại ký tự điều khiển (trừ `\n`, `\t`); chuẩn hoá NFC; giới hạn độ dài từng trường; có ký tự null thì báo lỗi |
| URL ngoài | Chỉ lưu chữ, chỉ `https://`, tối đa 5 URL, mỗi URL tối đa 500 ký tự; **không fetch** (không có rủi ro SSRF) |
| Sai sheet hoặc thiếu cột | `sheet_missing` / `column_missing` kèm tên cột. Nếu thiếu dòng khoá thì ánh xạ theo nhãn tiếng Việt (ổn định theo key) |
| Danh mục | Không tồn tại; là mục cha; ngừng dùng (kể cả do tổ tiên ngừng) dẫn tới lỗi theo dòng |
| Làng | Không khớp slug hoặc tên, hoặc khớp nhiều làng, là lỗi |
| Toạ độ | Thiếu một trong hai; ngoài phạm vi là lỗi. Ngoài khung đồng bằng sông Hồng chuyển sang `needs_review` |
| Trùng trong file | Hai dòng cùng `external_ref` hoặc cùng (`village`, `name_key`): dòng sau là `error` (`duplicate_in_file`) |
| Ghi một phần | Commit nằm trong một transaction; chạy lại toàn bộ kiểm tra danh mục và trùng **ngay lúc commit**. Nếu có thay đổi thì dòng chuyển trạng thái và báo lại, không ghi mù |

---

## 6. Xuất Excel (R42-09, R42-10)

Ba sheet:

- **`Tài nguyên`**:
  - tiêu đề nằm ở dòng 1 (merge);
  - header ở dòng 3, có autofilter, freeze;
  - mã và `external_ref` ghi dạng text;
  - ngày dạng `dd/mm/yyyy hh:mm` và là kiểu date thật;
  - toạ độ có 6 chữ số thập phân.
- **`Điều kiện xuất`**: thời điểm xuất, bộ lọc, số dòng, ghi chú không chứa dữ liệu nhạy cảm.
- **`Danh mục`**: các mã được dùng.

Cột:

- Mã, Tên, Nhóm, Văn hoá/Tự nhiên, Làng
- Danh mục chính (mã và tên), Danh mục phụ
- Mô tả ngắn, Mô tả, Địa chỉ, Vĩ độ, Kinh độ
- Trạng thái
- Nguồn (loại, tên), Mã tham chiếu ngoài
- Liên kết dữ liệu gốc (loại)
- Số hồ sơ khảo sát liên kết, Số ảnh/minh chứng
- Cập nhật lúc
- Thuộc tính chuyên ngành: dùng mẫu nhóm hoặc chọn `?group=` thì thêm cột `attr.*`

Quy tắc:

- **Không bao giờ** có `craft_products_internal`, thông tin người gửi hay trường `restricted`.
- Tối đa 5.000 dòng. Vượt quá thì trả `413 export_too_large` và gợi ý thu hẹp bộ lọc.
- Ghi bằng streaming workbook writer.

Vòng khép kín:

```
template → điền → import → commit → export
```

Đối chiếu từng giá trị trong test.

---

## 7. Danh mục API (R42-12)

- `map-tour/server/src/apiCatalog/registry.ts` là **một nguồn sự thật** gồm các mục `{id, group, name, purpose, method, path, audience, auth, params, returns, statusCodes, paging, exampleRequest, exampleResponse, readiness: LIVE|PARTIAL|PLANNED|BLOCKED, notes}` cho mọi route liên quan tới 4.1, 4.2, 4.3 và 4.4 cùng các route công khai làng và điểm.
- **Test bắt buộc:**
  - mọi mục `LIVE` hoặc `PARTIAL` đều khớp một route Express thật (đọc router stack của `createApp()`);
  - mọi route Express dưới `/api/v1`, `/api/admin/resource*`, `/api/admin/surveys`, `/api/public/surveys` đều có mục trong registry;
  - mục `PLANNED` hoặc `BLOCKED` **không** có route.
- `openapi.json` (OpenAPI 3.0.3) **sinh từ registry** cho các mục LIVE/PARTIAL, kèm `x-readiness`. Test kiểm cấu trúc và schema `$ref`.
- Bản tĩnh: `docs/module-4.2-4.4/api/MAP_TOUR_API_CATALOG.xlsx`, `openapi.json`, `API_GUIDE.md` (sinh bằng script `npm --prefix map-tour/server run api:catalog`). Test xác nhận bản tĩnh khớp bản sinh.
- Bản sinh không chứa khoá thật. Ví dụ dùng `<ADMIN_KEY>` và dữ liệu giả lập.

---

## 8. UI (quản trị)

Nav thêm 5 mục và giữ nguyên các mục cũ. Trang "Nhập phiếu khảo sát làng" và trang "Danh mục tài nguyên" của 4.3 không đổi.

| Mục | Đường dẫn | Màn hình chính |
|---|---|---|
| Quản lý tài nguyên | `/admin/resources`, `/admin/resources/new`, `/admin/resources/:id` | Bảng + bộ lọc + tìm; tab "Dữ liệu có sẵn chưa đăng ký"; chi tiết dạng các khối: Thông tin chung (với nhãn theo gốc / chỉnh riêng), Vị trí (MapLibre, kéo điểm), Danh mục (dùng lại picker 4.1), Thuộc tính chuyên ngành (render từ form 4.1), Ảnh và minh chứng, Hồ sơ khảo sát liên kết, Nguồn, Cảnh báo trùng, Lịch sử, Trạng thái |
| Nhập tài nguyên | `/admin/resource-import` | 1) Nguồn dữ liệu và tải file; 2) Xem trước: số liệu theo trạng thái, bảng dòng (lọc theo trạng thái) với lỗi theo cột; chọn "Vẫn tạo mới" cho dòng nghi trùng; 3) Xác nhận; 4) Kết quả và liên kết tới các tài nguyên mới; lịch sử lô nhập |
| Xuất tài nguyên | `/admin/resource-export` | Bộ lọc giống trang danh sách, xem số dòng sẽ xuất, nút **Xuất Excel**. Trang danh sách cũng có nút "Xuất Excel" theo bộ lọc hiện tại |
| Mẫu Excel | `/admin/resource-templates` | Mẫu chung, 6 nhóm, chọn danh mục lá (tìm không dấu), mẫu thử nhiều dòng |
| Danh mục API | `/admin/api-catalog` | Bảng API (lọc theo nhóm và mức sẵn sàng), tải `MAP_TOUR_API_CATALOG.xlsx` và `openapi.json` |

Không hiện mã task, tên migration, OPEN-ID hay thông tin debug. QA ở 6 cỡ màn hình: 1440, 1280, 768, 390, 375, 320.

---

## 9. RTM (yêu cầu, task, kiểm thử)

| Yêu cầu | Task | Kiểm thử |
|---|---|---|
| R44-01..12 | AT-44-01 (backend), AT-44-02 (UI) | `migrations020.int.test.ts`, `adminResources.int.test.ts`, `e2e/resources.spec.ts`, probe |
| R42-01..02 | AT-42-01 | `resourceTemplates.int.test.ts` (mở lại bằng exceljs: 5 sheet, validation, khoá, mọi leaf chọn được) |
| R42-03..08 | AT-42-01 | `resourceImport.int.test.ts`, `importSecurity.test.ts` (zip bomb, XXE, sâu, công thức, macro, giả định dạng) |
| R42-09..10 | AT-42-02 | `resourceExport.int.test.ts` + round-trip |
| R42-11..13 | AT-42-02 | `apiV1.int.test.ts`, `apiCatalog.test.ts` (khớp route), OpenAPI |
| UI 4.2 | AT-42-03 | `e2e/resource-import-export.spec.ts` (tải mẫu, điền, nhập, xác nhận, xuất, đọc file) |

---

## 10. Kế hoạch kiểm thử

- **Ở mỗi task:** `npm --prefix map-tour/server test`, typecheck hai phía, build, E2E, `acceptance` (không hồi quy 4.1), probe 4.3.
- **Probe độc lập của điều phối viên:** `docs/module-4.2-4.4/acceptance/*.mjs`, chỉ chạy trên DB ephemeral.
- **Hiệu năng:** sinh 5.000 tài nguyên trong DB test, rồi kiểm tra:
  - danh sách có lọc theo nhánh: dưới 500 ms;
  - xuất 5.000 dòng: dưới 15 s;
  - import 2.000 dòng: dưới 30 s.

---

## 11. Các điểm BLOCKED hoặc OPEN

| ID | Nội dung | Ảnh hưởng |
|---|---|---|
| OPEN-03 | Quy tắc công bố | Không có trạng thái `published`; `/api/v1/resources` là BLOCKED |
| OPEN-02 | Tài khoản quản trị riêng | Người thao tác chỉ là "Quản trị (khoá chung)" |
| OPEN-42-A | Chính sách cập nhật hoặc ghi đè tài nguyên có sẵn khi nhập | Nhập chỉ **tạo mới**; dòng trùng bị bỏ qua hoặc tạo mới có xác nhận |
| OPEN-42-B | Partner API và chính sách chia sẻ dữ liệu nội bộ | BLOCKED |
| OPEN-42-C | Đặc tả hệ thống nguồn cụ thể (URL, schema, quyền) | Adapter: PLANNED |
| OPEN-44-A | Khung thông tin chuyên ngành cho tài nguyên tự nhiên | Nhóm `tu_nhien` chỉ có trường chung |
| OPEN-44-B | Chính sách lưu trữ hoặc xoá dữ liệu thật | Chỉ có lưu trữ; không xoá vĩnh viễn |
