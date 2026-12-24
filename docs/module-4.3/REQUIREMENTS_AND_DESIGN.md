# Module 4.3 — Quản lý danh mục tài nguyên du lịch: yêu cầu và thiết kế (G0–G1)

Ngày lập: 2026-11-24. Nhánh: `feature/module-4.3-catalog-management`, tạo từ `pr/module-4.1-lite` `8bb1f07`.

## 1. Hiện trạng (G0)

| Hạng mục | Đã có từ CR-02 (Module 4.1) |
|---|---|
| Bảng `tourism_resource_categories` (migration 018) | Gồm `code` (khoá chính, dạng `1.1.1.5`), `parent_code`, `level` (1–4, bằng số đoạn của mã), `name`, `examples`, `sort_order`, `is_leaf`. Nạp sẵn 49 nút (36 mục lá) bằng `ON CONFLICT DO UPDATE`. |
| Gán danh mục | Bảng `survey_record_categories`, khoá ngoại ghép `(category_code, category_is_leaf=true)` → **chỉ gán được mục lá**. Mỗi hồ sơ có 1 mục chính (chỉ mục duy nhất bán phần) và tối đa 3 mục phụ (giới hạn ở tầng service). |
| API | `GET /api/admin/resource-categories` (cây và gợi ý); `PUT /api/admin/surveys/:id/categories`; danh sách hồ sơ có `?category=` (lọc bằng **tiền tố mã**: `code = X OR code LIKE 'X.%'`). |
| Lịch sử | Bảng `survey_record_events` có hành động `categorized` (lịch sử gán của hồ sơ). **Chưa có** lịch sử thay đổi của bản thân danh mục. |
| Quyền | Middleware `requireAdminKey` dùng một khoá `x-admin-key` chung; không biết người thao tác là ai. |
| Giao diện | Khung chọn danh mục `ResourceCategoryPickerDialog` (tìm không dấu, gợi ý, cây). Chưa có màn quản lý danh mục. |
| Nguồn chuyên môn | `model 4.1/Tài nguyên du lịch của làng truyền thống vùng đồng bằng sông Hồng.docx` (ngoài git). Cây 49 nút đã được đối chiếu với tài liệu này ở CR-02 (49/49). Module 4.3 **không** đổi nội dung chuyên môn của 49 nút. |

**Còn thiếu:** trạng thái hoạt động, cờ "được phép chọn", nguồn gốc (chuẩn hay quản trị thêm), thêm/sửa/ngừng dùng, lịch sử thay đổi danh mục, số hồ sơ tham chiếu, màn quản trị.

**Rủi ro kỹ thuật phát hiện ở G0:**

- (R1) Mã danh mục mã hoá luôn đường dẫn, và bộ lọc nhánh dựa vào tiền tố mã. Nếu cho đổi cha mà vẫn giữ mã thì bộ lọc sẽ sai.
- (R2) Khoá ngoại ghép trên `is_leaf`: thêm con vào một mục lá đang có hồ sơ gán sẽ phá ràng buộc.
- (R3) Nếu seed 018 chạy lại (`ON CONFLICT DO UPDATE`), nó sẽ ghi đè các chỉnh sửa trên nút chuẩn. Sổ `schema_migrations` hiện ngăn việc chạy lại, nên rủi ro thấp; có ghi trong tài liệu bàn giao.

## 2. Yêu cầu (baseline)

| ID | Yêu cầu |
|---|---|
| R-01 | Xem toàn bộ danh mục dạng cây; mở và đóng nhánh; xem cha và con, mô tả, thứ tự. |
| R-02 | Tìm theo tên và mô tả, không phân biệt dấu (gõ "dinh" ra "đình"). |
| R-03 | Phân biệt **mục nhóm** (có con) với **mục được phép chọn** (mục lá, đang hoạt động, được phép chọn). |
| R-04 | Hiển thị trạng thái hoạt động hoặc ngừng dùng, và nguồn gốc (chuẩn hoặc quản trị thêm). |
| R-05 | Hiển thị số hồ sơ đang gán (gồm cả mục chính và mục phụ) cho từng mục, cộng dồn theo nhánh. |
| R-06 | Thêm danh mục với: tên, mã ổn định, cha, mô tả, thứ tự, trạng thái hoạt động, cho phép chọn. Kiểm tra ở server: tên và mã hợp lệ, mã không trùng, cha tồn tại, cấp không quá 6. |
| R-07 | Sửa các thuộc tính được phép (§4.2). Mã không bao giờ đổi. |
| R-08 | Đổi cha (chỉ mục do quản trị thêm): không được tạo chu trình; xem trước tác động trước khi lưu. |
| R-09 | Ngừng dùng và dùng lại (soft-disable). Mục đã ngừng dùng không chọn được cho lần gán mới; hồ sơ cũ giữ nguyên và vẫn hiển thị đầy đủ. |
| R-10 | Không xoá vĩnh viễn trong giai đoạn này. |
| R-11 | Lịch sử thay đổi gồm: hành động, thời điểm, giá trị trước và sau, mục bị tác động, mã phiên thao tác (request id) nếu có. Người thao tác ghi là "Quản trị (khoá chung)", không ghi tên cá nhân. |
| R-12 | Tích hợp Module 4.1: khung chọn chỉ cho chọn mục còn chọn được; gợi ý bỏ qua mục đã ngừng dùng; bộ lọc nhánh đúng sau khi đổi cha; quy tắc duyệt cần mục chính vẫn giữ; hồ sơ đã duyệt vẫn hiển thị danh mục cũ. |
| R-13 | Mọi quy tắc nằm ở **server**; API quản trị yêu cầu `x-admin-key`. |
| R-14 | Giao diện tiếng Việt, đúng phong cách Module 4.1, chạy tốt từ 320 px tới 1440 px; không hiện mã kỹ thuật. |

## 3. Use cases

| UC | Mô tả |
|---|---|
| UC-1 | Quản trị mở "Danh mục tài nguyên du lịch", tìm "den", mở nhánh, xem chi tiết và số hồ sơ đang gán. |
| UC-2 | Quản trị thêm mục "Nghề dệt chiếu" dưới 1.2.3 (mục nhóm). Mã gợi ý là `1.2.3.3`, quản trị được sửa nhưng không được trùng. |
| UC-3 | Quản trị sửa tên hoặc mô tả của mục do quản trị thêm; sửa mô tả hoặc thứ tự của mục chuẩn. |
| UC-4 | Quản trị chuyển một mục do quản trị thêm sang nhánh khác. Hệ thống báo trước: số hồ sơ bị ảnh hưởng bộ lọc, nhánh cũ và nhánh mới. |
| UC-5 | Quản trị ngừng dùng một mục đang có 3 hồ sơ. Hệ thống cảnh báo; hồ sơ vẫn giữ mục cũ; khung chọn không còn mục này cho lần gán mới. |
| UC-6 | Quản trị dùng lại mục đó. |
| UC-7 | Quản trị xem lịch sử thay đổi của một mục. |

## 4. Thiết kế

### 4.1. Dữ liệu — migration `019_resource_category_management.sql` (chỉ mở rộng, chạy lại an toàn)

Thêm cột vào `tourism_resource_categories`:

| Cột | Ý nghĩa |
|---|---|
| `is_active boolean NOT NULL DEFAULT true` | Ngừng dùng là mềm, không xoá |
| `is_selectable boolean NOT NULL DEFAULT true` | Quản trị cho phép hay không cho phép chọn; chỉ có nghĩa với mục lá |
| `origin text NOT NULL DEFAULT 'admin' CHECK (origin IN ('standard','admin'))` | Migration đặt `'standard'` cho 49 nút có sẵn |
| `revision int NOT NULL DEFAULT 1` | Khoá lạc quan (optimistic concurrency) |
| `created_at`, `updated_at timestamptz NOT NULL DEFAULT now()` | Thời điểm tạo và sửa |

Thay ràng buộc cấp `level = số đoạn của mã` bằng `level BETWEEN 1 AND 6`. Giữ `(level = 1) = (parent_code IS NULL)`. Với 49 nút chuẩn, cấp vẫn bằng số đoạn; quy tắc này được kiểm thử.

- **Mã là định danh ổn định, không đổi sau khi tạo.** Mã vẫn theo định dạng `^[1-9](\.[1-9][0-9]?)*$`. Khi tạo, mã gợi ý là `mã cha + '.' + số kế tiếp`. Sau khi đổi cha, mã **không** còn phản ánh vị trí; vì vậy:
- **Bộ lọc nhánh và số hồ sơ cộng dồn chuyển sang duyệt cây theo `parent_code`** (đệ quy), không dựa vào tiền tố mã nữa. Đây là cách xử lý R1. Kết quả với 49 nút chuẩn giống hệt cách cũ (có kiểm thử).
- **`is_leaf` được duy trì ở service:** thêm con vào X thì X thành mục nhóm. Nếu X đang có hồ sơ gán, server **từ chối** (409, kèm số hồ sơ). Đây là cách xử lý R2. Chuyển con cuối cùng ra khỏi P thì P thành mục lá (chỉ có thể xảy ra với nhóm do quản trị thêm).
- Bảng mới `tourism_resource_category_events`: `id uuid`, `category_code` (khoá ngoại), `action` (`created | updated | moved | deactivated | reactivated`), `actor` (`'admin'`), `request_id text` (có thể trống), `before jsonb`, `after jsonb`, `note text`, `created_at`. Chỉ thêm, không sửa.
- **Không** tạo bảng danh mục song song. **Không** sửa migration 001–018.

### 4.2. Quy tắc sửa

| Thuộc tính | Mục chuẩn (49 nút) | Mục quản trị thêm |
|---|---|---|
| Mã | Khoá | Khoá sau khi tạo |
| Tên | **Khoá** (theo tài liệu chuyên môn) | Sửa được |
| Mô tả hoặc ví dụ (`examples`) | Sửa được | Sửa được |
| Thứ tự | Sửa được | Sửa được |
| Cha | **Khoá** | Sửa được (kiểm chu trình, xem trước tác động) |
| Hoạt động | Ngừng dùng hoặc dùng lại được | Ngừng dùng hoặc dùng lại được |
| Cho phép chọn | Sửa được (chỉ mục lá) | Sửa được (chỉ mục lá) |
| Thêm mục con / làm đích chuyển (D-5) | **Khoá đối với mục lá chuẩn** (`409 standard_leaf_locked`, kể cả khi chưa có hồ sơ gán); **mục nhóm chuẩn** vẫn được thêm con | Được phép (nếu là mục lá đang có hồ sơ gán → `409 parent_in_use`) |

**Mục chọn được cho lần gán mới** khi đồng thời: là mục lá, `is_active`, `is_selectable`, và **mọi tổ tiên đều đang hoạt động**. Ngừng dùng một nhóm sẽ ẩn cả nhánh khỏi lần gán mới, nhưng không ghi gì xuống các con.

**Lần gán mới** (`PUT /surveys/:id/categories`): mã nào **chưa** có trên hồ sơ thì phải chọn được (nếu không, trả 400 `category_not_selectable`). Mã **đã có** trên hồ sơ được giữ nguyên dù đã ngừng dùng. Hồ sơ đã duyệt giữ mục chính cũ.

### 4.3. API (đều yêu cầu `x-admin-key`)

| Method | Path | Ghi chú |
|---|---|---|
| GET | `/api/admin/resource-categories` | Giữ tương thích. Mỗi nút thêm `isActive`, `isSelectable`, `selectable` (giá trị hiệu lực), `origin`, `usageCount`, `branchUsageCount`, `revision`. Gợi ý bỏ qua mục không chọn được. |
| POST | `/api/admin/resource-categories` | `{code?, parentCode, name, examples?, sortOrder?, isActive?, isSelectable?}` → 201. Lỗi: 400 dữ liệu sai, 409 mã trùng, 409 cha đang có hồ sơ gán. |
| PATCH | `/api/admin/resource-categories/:code` | `{revision, name?, examples?, sortOrder?, parentCode?, isSelectable?}` → 200. Lỗi: 409 `revision_conflict`, 409 `cycle`, 403 hoặc 409 khi sửa thuộc tính bị khoá. |
| POST | `/api/admin/resource-categories/:code/deactivate`, `/reactivate` | `{revision}` → 200, trả kèm số hồ sơ bị ảnh hưởng. |
| GET | `/api/admin/resource-categories/:code/impact?parentCode=` | Xem trước tác động của việc đổi cha hoặc ngừng dùng: số hồ sơ, số nút con cháu, nhánh cũ và mới. |
| GET | `/api/admin/resource-categories/:code/events` | Lịch sử thay đổi. |

Không có endpoint xoá.

### 4.4. Giao diện

Trang `/admin/resource-categories`, có mục "Danh mục tài nguyên" trên thanh điều hướng quản trị.

- **Bên trái:** ô tìm kiếm không dấu; bộ lọc (Tất cả / Đang dùng / Ngừng dùng / Quản trị thêm); cây danh mục có số hồ sơ và nhãn trạng thái.
- **Bên phải:** chi tiết mục đang chọn (đường dẫn đầy đủ, mã, nguồn gốc, loại nhóm hoặc chọn được, mô tả, thứ tự, số hồ sơ, con), các nút "Thêm mục con", "Sửa", "Ngừng sử dụng" hoặc "Dùng lại", và lịch sử.
- **Hộp thoại** thêm và sửa có kiểm tra dữ liệu. Hộp thoại xác nhận hiện tác động: "Đang gán cho N hồ sơ…".
- **Di động:** một cột, cây ở trên, chi tiết ở dưới hoặc mở dạng sheet.
- **Khung chọn danh mục của Module 4.1:** ẩn mục không chọn được; mục đã ngừng dùng mà hồ sơ đang giữ hiện kèm nhãn "Ngừng sử dụng".

## 5. RTM

| Yêu cầu | Thiết kế | Atomic Task | Kiểm thử |
|---|---|---|---|
| R-01 – R-05 | §4.3 GET, §4.4 | AT-43-01, AT-43-02 | int-test cây và số đếm; E2E xem, tìm |
| R-06 | POST | AT-43-01, AT-43-02 | int-test kiểm tra dữ liệu và trùng mã; E2E thêm |
| R-07, R-08 | PATCH, impact, §4.2 | AT-43-01, AT-43-02 | int-test khoá và chu trình; E2E sửa, chuyển kèm cảnh báo |
| R-09, R-10 | deactivate/reactivate; không có DELETE | AT-43-01, AT-43-02 | int-test lần gán mới bị từ chối, hồ sơ cũ giữ nguyên; E2E |
| R-11 | Bảng events, GET events | AT-43-01, AT-43-02 | int-test trước/sau; E2E lịch sử |
| R-12 | §4.1 lọc đệ quy, §4.2 gán mới | AT-43-01, AT-43-02 | hồi quy 4.1: probe, acceptance, E2E admin-categories |
| R-13 | `requireAdminKey`, quy tắc ở service | AT-43-01 | int-test 401 trên mọi route |
| R-14 | §4.4 | AT-43-02 | E2E ở 5 cỡ màn hình, kiểm nội dung |

## 6. Rủi ro và quyết định chờ Human

| ID | Nội dung | Mặc định tạm áp dụng |
|---|---|---|
| D-1 | Có cho sửa **tên** của 49 nút chuẩn không? | Khoá (theo tài liệu chuyên môn) |
| D-2 | Có cho **đổi cha** của nút chuẩn không? | Khoá |
| D-3 | Xoá vĩnh viễn mục do quản trị thêm khi chưa có hồ sơ nào | Không làm ở giai đoạn này |
| D-4 | Danh tính người sửa | Ghi "Quản trị (khoá chung)" và request id; chờ OPEN-02 (tài khoản) |
| D-5 | Có cho biến mục lá chuẩn (36 nút lá trong 49 nút chuẩn) thành mục nhóm bằng cách thêm con hoặc chuyển nút khác vào dưới nó không? | **Đã quyết (2026-11-24 — Human):** **Không cho phép**, kể cả khi mục lá chuẩn chưa có hồ sơ gán (`409 standard_leaf_locked`, ưu tiên trước `parent_in_use`). Các mục **nhóm chuẩn** vẫn được thêm danh mục con do quản trị tạo. |
| R3 | Seed 018 chạy lại sẽ ghi đè chỉnh sửa trên nút chuẩn | Sổ migration ngăn chạy lại; ghi trong tài liệu bàn giao |
