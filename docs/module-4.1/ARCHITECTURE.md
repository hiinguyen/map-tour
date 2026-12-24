# Module 4.1 — Architecture & Contracts (4.1-G1)

Lead Architect: Claude Coordinator. Mọi Atomic Task 4.1 phải tuân theo các hợp đồng dưới đây;
thay đổi hợp đồng chỉ do Claude quyết định.

## 1. Nguyên tắc

1. **Schema-driven form**: định nghĩa form 4.1.1–4.1.5 nằm ở server (`map-tour/server/src/survey/forms/`),
   là nguồn sự thật duy nhất cho nhãn, kiểu, lựa chọn, phụ thuộc, giới hạn và truy vết nguồn.
   Client tải định nghĩa qua API và render động (cùng ý tưởng `genericAdmin`).
2. **Server là trọng tài validation**. Client chỉ hỗ trợ trải nghiệm (HTML constraints, hiện lỗi server).
3. **Hồ sơ khảo sát tách khỏi dữ liệu đã biên tập**. Bảng mới `survey_records`; chỉ *liên kết*
   tới `heritage_buildings`/`sites`/`intangible_heritage_items`/`craft_products`, không ghi vào.
4. **Mở rộng, không viết lại**: tái dùng `requireAdminKey`, `media`, MapLibre basemap, khuôn trang admin.

## 2. Dữ liệu — migration `migrations/016_survey_records.sql`

Chỉ mở rộng (expand-only), idempotent, trong 1 transaction:

- `media`: nới CHECK `owner_entity_type` thêm `'survey_records'`; nới CHECK `kind` thêm `'tai_lieu'`.
  Tên constraint thực tế phải được xác minh trên DB nhúng (tên tự sinh từ `init/02_schema.sql`:
  `media_owner_entity_type_check`, `media_kind_check`). Dùng `DROP CONSTRAINT IF EXISTS` + `ADD CONSTRAINT`.
- Bảng `survey_records`:

| Cột | Kiểu | Ràng buộc |
|---|---|---|
| `id` | uuid PK | `gen_random_uuid()` |
| `form_key` | text NOT NULL | CHECK IN (`kien_truc`,`my_thuat`,`phi_vat_the`,`canh_quan`,`san_pham`) |
| `form_version` | text NOT NULL | phiên bản định nghĩa form khi tạo |
| `village_id` | uuid NOT NULL | FK `villages` **ON DELETE RESTRICT** (không mất hồ sơ khi xoá làng — OPEN-04) |
| `title` | text NOT NULL | CHECK `char_length(btrim(title)) BETWEEN 1 AND 200` |
| `status` | text NOT NULL DEFAULT `'draft'` | CHECK IN (`draft`,`submitted`) |
| `answers` | jsonb NOT NULL DEFAULT `'{}'` | CHECK `jsonb_typeof = 'object'` |
| `restricted_answers` | jsonb NOT NULL DEFAULT `'{}'` | CHECK `jsonb_typeof = 'object'` |
| `linked_heritage_building_id` | uuid NULL | FK ON DELETE SET NULL |
| `linked_site_id` | uuid NULL | FK ON DELETE SET NULL |
| `linked_intangible_heritage_item_id` | uuid NULL | FK ON DELETE SET NULL |
| `linked_craft_product_id` | uuid NULL | FK ON DELETE SET NULL |
| `revision` | integer NOT NULL DEFAULT 1 | CHECK > 0 |
| `submitted_at` | timestamptz NULL | CHECK `(status = 'submitted') = (submitted_at IS NOT NULL)` |
| `created_at`, `updated_at` | timestamptz | trigger `set_updated_at()` sẵn có |

Index: `(village_id)`, `(form_key, status)`. Không sửa/xoá hàng nào của bảng cũ.

## 3. Định nghĩa form (server, TypeScript)

```ts
type FormKey = 'kien_truc' | 'my_thuat' | 'phi_vat_the' | 'canh_quan' | 'san_pham';
type FieldType = 'text' | 'textarea' | 'integer' | 'decimal' | 'year' | 'boolean'
  | 'single' | 'multi' | 'geo_point' | 'geo_points' | 'images' | 'documents';

interface SourceRef { cells: string[] }                  // ô trong sheet của form, vd ['B15']
interface OptionDef { value: string; label: string; source: SourceRef;
  allowsDetail?: boolean;   // "Khác", "ghi rõ", "(Mô tả)" → cho nhập văn bản kèm
  parent?: string;          // quan hệ cha-con (4.1.2 E→F, 4.1.3 A→B)
  help?: string }           // mô tả mức (vd 4.1.5 K4..K6)
interface VisibleWhen { field: string; equals?: string | boolean; anyOf?: string[] }
interface FieldDef { key: string; label: string; type: FieldType; source: SourceRef;
  help?: string; helpSource?: SourceRef; aspect?: string;    // 4.1.1: khía cạnh Nara (cột A)
  options?: OptionDef[]; optionsFrom?: string;               // optionsFrom = key trường cha
  unit?: string; min?: number; max?: number; maxLength?: number; maxWords?: number; maxItems?: number;
  restricted?: boolean; requiredOnSubmit?: boolean; visibleWhen?: VisibleWhen;
  derivation?: 'SOURCE' | 'DERIVED' | 'ASSUMPTION' }          // cách suy ra kiểu/lựa chọn
interface SectionDef { key: string; title: string; fields: FieldDef[] }
interface NonFieldCell { cells: string[]; reason: string }   // tiêu đề, header, ví dụ…
interface FormDef { key: FormKey; code: '4.1.1'|'4.1.2'|'4.1.3'|'4.1.4'|'4.1.5'; version: string;
  title: string; sourceFile: string; sourceSheet: string; sourceSha256: string;
  sections: SectionDef[]; nonFieldCells: NonFieldCell[] }
```

### Hình dạng giá trị câu trả lời (JSON)

| type | giá trị | quy tắc |
|---|---|---|
| text | string | trim; `maxLength` mặc định 500 |
| textarea | string | `maxLength` mặc định 5000; `maxWords` nếu có |
| integer | number nguyên | `min`/`max` |
| decimal | number hữu hạn | `min`/`max` (mặc định min 0) |
| year | number nguyên | 1000 ≤ y ≤ năm hiện tại |
| boolean | boolean | — |
| single | `{ value: string, detail?: string }` | value ∈ options; detail chỉ khi option `allowsDetail`, ≤ 500 |
| multi | `{ values: string[], detail?: string }` | không trùng, ⊆ options; detail chỉ khi có option `allowsDetail` được chọn |
| geo_point | `{ lat: number, lng: number }` | -90..90 / -180..180, hữu hạn |
| geo_points | `Array<{ lat, lng, label?: string }>` | `maxItems` mặc định 50; label ≤ 200 |
| images / documents | `string[]` (media id) | **server quản lý**: client gửi lên bị bỏ qua; chỉ thay đổi qua API upload/gỡ |

- `optionsFrom`/`parent`: giá trị con phải có `parent` = giá trị đang chọn của trường cha.
- Khoá không thuộc form → lỗi `unknown_field`. Trường `restricted` phải nằm trong `restrictedAnswers`
  (và ngược lại) → nếu sai chỗ: lỗi `wrong_bucket`.
- **Trường bị ẩn** (`visibleWhen` không thoả) → server **xoá giá trị** khi lưu (trừ trường media:
  media của trường ẩn được giữ nhưng không bắt buộc; ghi chú trong UI).
- Chế độ `draft`: chỉ kiểm tra kiểu/giới hạn. Chế độ `submit`: thêm `requiredOnSubmit` (trường đang hiện).
- Lỗi: `{ field: string, code: string, message: string (tiếng Việt) }`. Mã: `unknown_field`, `wrong_bucket`,
  `invalid_type`, `invalid_option`, `invalid_parent`, `too_long`, `too_many_words`, `out_of_range`,
  `too_many_items`, `duplicate`, `detail_not_allowed`, `required`.

### Trường bắt buộc khi gửi (OPEN-05 — mặc định tối thiểu)

- Mọi form: `title`, `villageId` (ở cấp hồ sơ).
- 4.1.1: tên công trình (B5), thể loại công trình (B6).
- 4.1.2: loại địa điểm (D6/D7–D9), vị trí bản đồ (D6), loại hình (E6), loại hình chi tiết (F6).
- 4.1.3: loại hình di sản cấp 1 (cột A).
- 4.1.4, 4.1.5: không có trường bắt buộc thêm.

## 4. Quy tắc ánh xạ theo nhóm (cho người cài đặt định nghĩa)

Chung: lựa chọn dạng chuỗi "A/ B/ C" trong một ô → tách thành nhiều option cùng `source` ô đó.
Option chứa "Khác", "ghi rõ", "(Mô tả)" → `allowsDetail`. Hàng "Ghi chép, mô tả" → trường `textarea`
ghi chú; yêu cầu "Ảnh chụp…" → `images`; "scan văn bản"/"báo cáo"/"tài liệu" → `documents`.
Mỗi ô trong `source-inventory.json` phải xuất hiện trong ≥1 `source`/`helpSource`/option `source`
hoặc trong `nonFieldCells` (có lý do). Test coverage bắt buộc.

**4.1.1 `kien_truc`** — Mục theo chủ đề khảo sát, mỗi trường mang `aspect` = cột A (hàng 16/18/32/84
thiếu cột A → kế thừa hàng trên). Mục: (1) Người cung cấp thông tin B2–B4 — **restricted**;
(2) Thông tin cơ bản B5–B16; (3) Nguồn gốc & giá trị tinh thần B17–B21; (4) Vị trí, bối cảnh B22–B34;
(5) Tính nguyên bản B36–B38; (6) Hình thức: mặt ngoài, mái, sân, hiên, tam cấp, ngưỡng cửa B40–B64;
(7) Nền, mặt bằng, kết cấu B65–B77; (8) Chân tảng, trang trí, hiện vật B78–B85;
(9) Tu bổ, sửa chữa B86–B95; (10) Công năng & đời sống cộng đồng B96–B106.
- `multi`: B17, B20, B26, B30, B45, B51, B55, B64, B65, B73, B83, B84, B96, B99. Còn lại có lựa chọn → `single`.
- Câu hỏi Có/Không (có hoặc không có ô lựa chọn) → `boolean`: B11, B19, B21, B31, B33, B36, B54, B56, B62, B74, B85, B93, B101.
- Phụ thuộc: B12,B13 khi B11=true; B18 khi B17 có `sac_phong`; B20 khi B19=true; B28 khi B6=`cong_cong`;
  B29 khi B6=`nha_o`; B57,B58 khi B56=true; B63,B64 khi B62=true; B97 khi B15 ∈ {`dinh`,`chua`}.
- Số: B9,B10 decimal m²; B43,B49,B70 integer; B44,B76 decimal m; B60,B61,B63,B77 decimal cm (ASSUMPTION đơn vị,
  thống nhất cột `column_*_cm` sẵn có); B12,B86 year; B2 integer 0–120 (restricted, OPEN-07); B3 text (restricted).
- B8 `geo_point`; B14 text **restricted** (thông tin chủ sở hữu); B13 single DERIVED (OPEN-08).
- Ảnh (`images`, maxItems 10): B18, B22, B24, B40, B41, B42, B47, B57, B67, B68, B69, B71, B75, B81, B91, B95, B98.
- Văn bản: B5, B7, B53, B59, B79, B87, B90 text; B34, B82, B88, B89 textarea.

**4.1.2 `my_thuat`** — Ảnh C6 `images` maxItems **4**; loại địa điểm D7–D9 `single` + vị trí `geo_point` (D6);
loại hình E `single` (E7,E10,E13,E16,E21,E25) + loại hình chi tiết F `single` với `optionsFrom` (F7–F27, cha theo ô gộp
E7:E9, E10:E12, E13:E15, E16:E20, E21:E24, E25:E27); G7 (4 mức nổi tiếng), H7 (Cổ/Mới), K7, L7 `single`;
I7 "Thế kỷ …" `integer` 1–21; J7 `decimal` 0–100 (%). E5 = tiêu đề bảng (non-field).

**4.1.3 `phi_vat_the`** — Mục: Loại hình di sản; Tính độc đáo (C3); Tiềm năng khai thác du lịch (U3); Tính bền vững (AH3).
Loại hình cấp 1 `single` (A7,A8,A9,A15,A19,A20,A23) + cấp 2 `single` `optionsFrom` (B9–B14 cha A9; B15–B18 cha A15;
B20–B22 cha A20), hiện khi cấp 1 có con; "Khác" `allowsDetail`. Mỗi câu hỏi hàng 4 → 1 trường lựa chọn
(`multi` cho C4; `single` cho F4,K4,N4,Q4,U4,X4,AL4; Y4 tách 2 `single`: Y5/Z5 và AA5–AD5; AE4 `single`) + ghi chú
`textarea` theo hàng 6 + `images` khi hàng 6 yêu cầu ảnh (F6,Q6,U6,AE6,AJ6) + `documents` cho AH6.
J4/J5/J6: `textarea` maxWords 100 (J5 = `helpSource`, ví dụ) + `integer` "số chi tiết đặc trưng".
X4: lựa chọn tách từ chính câu hỏi (dưới 500/500/1000/hơn 1000 người). V5 `allowsDetail` (ghi rõ khâu).
AH5: `boolean` có văn bản chính sách + `textarea` mức ảnh hưởng; AI5/AH4: `multi` hình thức truyền dạy DERIVED
(lớp truyền dạy, trường học, hộ gia đình, khác) + `integer` số hình thức. AJ5, AK5 `textarea`.
Không có thang điểm (OPEN-06).

**4.1.4 `canh_quan`** — Mục theo cột A. Không gian làng: C3 `single` 6 thời kỳ; B4–B7 `boolean`; C8 `single` 3 mức;
C9 `single` 4 mức; C10 `single` 2 mức (mức biểu trưng `allowsDetail`). Mỗi công trình tín ngưỡng (Đình/Chùa/Đền/Miếu):
`boolean` có/không (C) → hiện `geo_points` (D), `single` xếp hạng 3 cấp (E), `images` (F). Công trình cộng đồng
(Cổng làng, Cổng xóm, Chợ, Cầu đá, Bến thuyền): `boolean` → `geo_points`, `images`. Nhà cổ: `geo_points`, `images`.
Giao thông B21: `single` (C21 xương cá / C22 răng lược) + `boolean` C23 đường mới cắt qua. B24: `boolean` C24 → `geo_points` D24.
Cây B25: `boolean` cổ thụ (C25), `boolean` cây di sản (C26), `geo_points` (D25), `single` hoạt động (E25), `images` (F25).
Giếng B27, Hồ/ao B28: `geo_points` (C), `single` hoạt động (E), `images` (F). Tổ hợp B29–B37: mỗi tổ hợp `geo_points` + `images`.

**4.1.5 `san_pham`** — Mỗi tiêu chí có số liệu → cặp **raw** + **level** (cả hai tuỳ chọn, không tự suy level từ raw):
doanh thu B (raw `decimal` VNĐ + level B4–B8 + `documents` minh chứng C3/C4) — **restricted**; tăng trưởng D (raw % + level) —
**restricted**; tỷ lệ tiêu thụ ngoài địa phương E (raw % + level) — **restricted**; lao động F (raw integer + level);
tuổi nghề G (raw integer năm + level G4–G7) + minh chứng H (`multi` loại tư liệu H4–H6 + `documents`); gắn kết di sản I `single` + ghi chú;
câu chuyện J `single` (K4–K6 = `help` của option) + `textarea` câu chuyện; trải nghiệm L `single` (M4–M6 = help; L6 `allowsDetail`
"ghi rõ lý do" theo M6); lượt khách N (raw integer + level); mức tham gia O `single` (P4–P6 = help); hài lòng Q (raw % + level;
"tối đa 7 điểm" ghi chú OPEN-06); chứng nhận R `single` + `documents`; S, T, U `boolean`; nguyên liệu địa phương V (raw % + level);
W, X `textarea` (nguồn không có mức). C5–C7 "Như trên" → non-field (lặp minh chứng).

## 5. API (tất cả sau `requireAdminKey`, JSON tiếng Việt cho thông báo lỗi)

| Method & path | Mô tả | Mã lỗi |
|---|---|---|
| `GET /api/admin/surveys/forms` | Danh sách `FormDef` đầy đủ | 401/503 |
| `GET /api/admin/surveys?formKey=&villageId=&status=` | Tóm tắt: `id, formKey, formCode, title, villageId, villageName, status, revision, createdAt, updatedAt, submittedAt` — **không** có answers | 400 tham số sai |
| `POST /api/admin/surveys` `{formKey, villageId, title}` | Tạo nháp → 201 `SurveyRecord` | 400, 404 làng |
| `GET /api/admin/surveys/:id` | `SurveyRecord` đầy đủ: answers, restrictedAnswers, links, media[] | 404 (id sai định dạng cũng 404) |
| `PUT /api/admin/surveys/:id` `{revision, title, villageId, links, answers, restrictedAnswers}` | Lưu nháp (thay thế toàn bộ, media giữ nguyên) → 200 | 400 `{errors}`, 404, 409 `revision_conflict`, 409 `not_draft` |
| `POST /api/admin/surveys/:id/submit` `{revision}` | Kiểm tra chế độ submit; đạt → `submitted` | 422 `{errors}`, 409 |
| `GET /api/admin/surveys/:id/link-options` | Đối tượng cùng làng để liên kết: buildings, sites, intangibleItems, craftProducts `{id,name}` | 404 |
| `POST /api/admin/surveys/:id/media?field=<key>` multipart `file` | Upload vào trường media; chỉ khi nháp | 400 trường/định dạng, 409, 413, 422 quá số lượng |
| `GET /api/admin/surveys/:id/media/:mediaId/file` | Trả file (Content-Type đúng, `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`) | 404 |
| `DELETE /api/admin/surveys/:id/media/:mediaId` | Gỡ file khỏi trường + xoá hàng media + xoá file; chỉ khi nháp | 404, 409 |

`links`: `{ heritageBuildingId, siteId, intangibleHeritageItemId, craftProductId }` (null được) — server kiểm tra
đối tượng tồn tại **và cùng `village_id`**. Đổi `villageId` mà link không còn cùng làng → 400.
Mỗi thao tác ghi tăng `revision` (atomic `UPDATE … WHERE id=$1 AND revision=$2 AND status='draft'`).

## 6. Lưu trữ file minh chứng

- Thư mục riêng `SURVEY_UPLOADS_DIR` (mặc định `map-tour/server/private-uploads/surveys`, **gitignore**), **không** nằm dưới
  `UPLOADS_DIR` (vốn được phục vụ công khai qua `/api/uploads`).
- Ảnh: `image/jpeg|png|webp` ≤ 10 MB. Tài liệu: `application/pdf` + các loại ảnh ≤ 20 MB.
- Kiểm tra magic bytes (JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`, WEBP `RIFF....WEBP`, PDF `%PDF-`) — sai → xoá file, 400.
- Tên file `<uuid><ext>`; `media.caption` = tên gốc đã làm sạch (≤ 200 ký tự, bỏ đường dẫn);
  `media.url` = `/api/admin/surveys/<id>/media/<mediaId>/file`; `owner_entity_type='survey_records'`;
  `kind` = `anh` hoặc `tai_lieu`. Media id được thêm vào `answers`/`restrictedAnswers` của trường trong cùng transaction.

## 7. Frontend

- `src/lib/surveyTypes.ts`, `src/lib/surveyApi.ts` (dùng `getAdminKey()`, header `x-admin-key`).
- Trang: `/admin/surveys` (danh sách + bộ lọc + tạo mới), `/admin/surveys/:id` (chỉnh sửa theo mục, "Lưu nháp",
  "Xem lại & gửi", chế độ chỉ đọc khi đã gửi). Bọc `AdminKeyGate`, thêm link `AdminNav` "Hồ sơ khảo sát 4.1".
- Components `src/components/survey/`: `SurveyFieldInput` (theo `type`), `GeoPointPicker` (MapLibre + `createBasemapStyle`,
  click đặt/kéo marker, nhập tay lat/lng), `MediaFieldInput` (upload, danh sách, gỡ; ảnh tải bằng `fetch` có header → object URL).
- Trạng thái: loading, empty, lỗi tải, lỗi lưu (giữ nguyên dữ liệu đang nhập), 409 xung đột (thông báo tải lại), lỗi theo trường.

## 8. Kiểm thử & runtime local

- Unit (vitest, hàm thuần): validator, định nghĩa form, coverage nguồn.
- Integration (vitest + `embedded-postgres`, DB tạm mỗi lần chạy): áp `init/01..04` + `migrations/000..016` theo thứ tự,
  chạy API thật bằng `createApp()` trên cổng ngẫu nhiên. `npm --prefix map-tour/server test` chạy cả unit + integration.
- Dev local: script khởi động DB nhúng bền vững trong `map-tour/server/.local-pg/` (gitignore) + API + Vite; khoá admin dev
  sinh ngẫu nhiên in ra console, không commit.
- E2E (Playwright 1.63, Chromium cache sẵn): luồng tạo → nhập → lưu → tải lại → gửi; lỗi validation; 3 viewport; video.
