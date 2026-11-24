# Bàn giao Module 4.1 — gửi anh Nguyễn Ngọc Hải

**Công việc 4.1 – Mô-đun cho phép người dùng cung cấp thông tin về di sản văn hoá vật thể, phi vật thể, cảnh quan và sản phẩm làng nghề.**
Nhánh: `feature/hoang-next-feature` (base `main` @ `9ebebf7`). Trạng thái: hoàn thành và nghiệm thu **trên môi trường local**; chưa push, chưa
merge, chưa chạy migration trên DB thật. Tài liệu này đủ để review **không cần** credentials, file Excel gốc hay dữ liệu thật.

## 1. Mục đích

Số hoá 5 khung khảo sát Excel của nhóm chuyên môn (4.1.1 kiến trúc – khía cạnh Nara, 4.1.2 mỹ thuật, 4.1.3 phi vật thể, 4.1.4 tổ hợp
cảnh quan, 4.1.5 sản phẩm làng nghề) thành biểu mẫu nhập liệu trong Map-Tour.

**Từ CR-01 (2026-11-21, `CHANGE_REQUEST_CR-01.md`) và các quyết định 2026-11-23 (AT-41-20, AT-41-22): người dân/khách tự nhập** trên trang công khai của từng làng
(`/lang/:slug/dong-gop`), không cần tài khoản và không dùng mã tiếp tục (mã ghi tạm chỉ lưu ẩn trong phiên tab hiện tại để lưu tạm/tải ảnh/gửi). **Quản trị chỉ duyệt và chỉnh sửa**: sửa hồ sơ đang chờ duyệt, Duyệt hoặc Từ chối (tạm tắt **Trả lại để bổ sung** đối với hồ sơ công khai `source='public'` vì người gửi không còn đường quay lại sau khi kết thúc phiên; hồ sơ `source='admin'` giữ nguyên). Hồ sơ đã duyệt **không tự công bố** và **không ghi đè** dữ liệu đã biên tập đang hiển thị trên site.

## 2. Đọc theo thứ tự này (≈ 1 giờ)

1. `docs/module-4.1/ACCEPTANCE_REVIEW.md` — kết luận, ma trận nghiệm thu, phát hiện bảo mật.
2. `docs/module-4.1/ARCHITECTURE.md` — hợp đồng dữ liệu/API (nguồn sự thật thiết kế).
3. `docs/module-4.1/CHANGE_REQUEST_CR-01.md` — thay đổi luồng: người dân nhập, quản trị duyệt.
4. `migrations/016_survey_records.sql`, `migrations/017_survey_contributions.sql` — hai thay đổi DB.
5. `map-tour/server/src/routes/publicSurveys.ts` (**đường ghi công khai** — review kỹ), `middleware/rateLimit.ts`,
   `survey/contributionService.ts`; `routes/adminSurveys.ts`, `survey/surveyService.ts`, `validateSurvey.ts`.
6. `map-tour/server/src/app.ts` — **thay đổi dùng chung** (xem §9).
7. Một form mẫu: `map-tour/server/src/survey/forms/myThuat.ts` (nhỏ) rồi `kienTruc.ts` (lớn).
8. `docs/module-4.1/SOURCE_FIELD_MAPPING.md` — đối chiếu ô Excel → trường (sinh tự động).
9. `docs/module-4.1/DECISION_OPTIONS.md` — các quyết định nghiệp vụ đang chờ.

## 3. Chức năng đã xây

- **Trang người dân** `/lang/:slug/dong-gop`: chọn chủ đề (5 tấm sơn mài), khai người gửi + đồng ý → vào thẳng trình điền từng bước có thanh
  tiến độ, lưu tạm trong phiên hiện tại (mã ghi ẩn lưu trong `sessionStorage` theo tab, không hiển thị/sao chép, tự xoá sau khi gửi thành
  công), tải minh chứng, xem lại & gửi, màn hình cảm ơn. Đã gỡ hoàn toàn chức năng "Tiếp tục bằng mã" (AT-41-20); không khôi phục sau khi
  đóng trình duyệt. Các bản nháp người dân bỏ dở trước khi gửi vẫn giữ trạng thái `draft` trong `survey_records` (dọn nháp cũ là tác vụ riêng,
  chưa thực hiện). Chống lạm dụng: giới hạn tần suất theo IP, trường bẫy, tối đa 40 tệp/hồ sơ.
  Theo CR-02 (Q3-B), 4 trường phân loại chuyên môn (`kien_truc.the_loai_cong_trinh`, `my_thuat.loai_hinh`, `my_thuat.loai_hinh_chi_tiet`,
  `phi_vat_the.loai_hinh_di_san_cap_1`) **không bắt buộc khi người dân gửi** và có lựa chọn `"Không rõ"` (`khong_ro`); quản trị viên bắt
  buộc chọn giá trị xác định (khác rỗng và khác `"Không rõ"`) trước khi duyệt (`requiredOnApprove`, mã lỗi `required_on_approve`).
- **Trang quản trị** `/admin/surveys`: không còn tạo hồ sơ; danh sách theo trạng thái (mặc định Chờ duyệt), xem người gửi (không công
  khai), sửa hồ sơ chờ duyệt, gắn liên kết dữ liệu có sẵn, Duyệt / Từ chối (bắt buộc lý do), lịch sử thao tác, xem bản gốc người gửi.
  Theo quyết định 2026-11-23 (AT-41-22), thao tác **Trả lại để bổ sung** bị tạm tắt đối với hồ sơ người dân gửi (`source='public'`;
  API trả `409` với `code: 'return_disabled_public'`, giao diện ẩn nút và hiển thị ghi chú ngắn); hồ sơ `source='admin'` giữ nguyên hành vi cũ
  (DTO quản trị trả trường `returnAllowed = (source !== 'public')`). Các hồ sơ công khai đã ở trạng thái `returned` trước đó được giữ nguyên
  không tự đổi trạng thái và vẫn xem được ở chế độ chỉ đọc kèm lịch sử.
- Biểu mẫu theo mục cho 5 nhóm (258 trường, 393 lựa chọn): văn bản, số có đơn vị, năm, có/không, chọn một/nhiều (kèm "Khác – ghi rõ"),
  lựa chọn cha–con, trường phụ thuộc, bản đồ 1 hoặc nhiều điểm, ảnh/PDF minh chứng.
- Lưu nháp (Ctrl/Cmd+S), cảnh báo rời trang khi chưa lưu, chống ghi đè đồng thời (revision → 409, giữ nội dung đang sửa).
- Lỗi theo từng trường, tổng hợp lỗi có liên kết nhảy tới trường.
- Xem lại & gửi (xác nhận: khoá chỉnh sửa, không công bố), xem chỉ đọc sau khi gửi.
- Liên kết hồ sơ với công trình / điểm / di sản phi vật thể / sản phẩm **cùng làng** (chỉ tham chiếu).
- Dữ liệu nhạy cảm (người cung cấp thông tin, chủ sở hữu, doanh thu, tăng trưởng, tỷ lệ tiêu thụ) lưu tách `restricted_answers`, hiển thị
  một dòng ghi chú ngắn trên trang người dân với các mục toàn bộ không công khai và nhãn trung tính "Không công khai" phía quản trị.

### Chuẩn hoá văn bản hiển thị & tách ghi chú nội bộ (AT-41-23)

Mọi định nghĩa biểu mẫu tách riêng văn bản hiển thị (`displayName`, nhãn trường/lựa chọn/mục, `help` ngắn gọn cho người dân) khỏi ghi chú
truy vết thiết kế (`internalNote` — lưu mã `OPEN-*`, tham chiếu ô/cột/hàng Excel, giả định mặc định, lưu ý lưu trữ; xuất vào bảng
`SOURCE_FIELD_MAPPING.md`). Hàm kiểm định `checkFormDefinition` chặn mọi văn bản hiển thị khớp biểu thức kỹ thuật
`/OPEN-\d|\bCR-\d|\bAT-\d|\bGate\b|(?<![\p{L}\p{N}])ô [A-Z]{1,2}\d|\bcột [A-Z]{1,2}(?![\p{L}\p{N}])|\bhàng \d|[Ee]xcel|[Gg]iả định|[Mm]ặc định an toàn|[Mm]igration|[Ss]chema|[Rr]estricted|[a-z]+_[a-z_]+/u`
(cùng kiểm tra không chứa mã `4.1.x` trong `displayName`), trong khi cho phép nội dung kỹ thuật nằm trong `internalNote`. Bộ tuần tự hoá
dùng chung (`serializeFormsForApi`) loại bỏ hoàn toàn `internalNote`, `source`, `helpSource`, `derivation`, `nonFieldCells`, tên/hash file
nguồn và `title` nội bộ khỏi payload `/api/public/surveys/forms` và `/api/admin/surveys/forms`. Phía giao diện, trang đóng góp công khai gỡ
bỏ nhãn khoá từng trường và chỉ hiển thị một câu ngắn dưới tiêu đề các mục có toàn bộ trường không công khai; trang quản trị dùng nhãn trung
tính `"Không công khai"` cùng tên nhóm hiển thị gọn (không kèm `4.1.x`).

## 4. Tái sử dụng kiến trúc cũ

| Có sẵn | Dùng lại thế nào |
|---|---|
| `requireAdminKey` + `AdminKeyGate` + `getAdminKey()` | Toàn bộ API/trang 4.1 sau cùng một khoá quản trị — không thêm cơ chế xác thực mới |
| Mẫu "định nghĩa trường từ server" của `genericAdmin` | Mở rộng thành định nghĩa form khai báo (`survey/forms/*`) + validator phía server |
| Bảng `media` đa hình | Thêm `owner_entity_type='survey_records'`, `kind='tai_lieu'` |
| MapLibre + PMTiles (`createBasemapStyle`) | Trường chọn vị trí dùng đúng nền bản đồ hiện có |
| Khuôn trang admin, design tokens, `AdminNav` | Trang mới cùng giao diện; thêm mục "Hồ sơ khảo sát 4.1" |
| `multer` (mẫu upload cũ) | Upload minh chứng, nhưng vào **thư mục riêng tư** thay vì `/api/uploads` công khai |
| Vitest | Thêm project integration chạy trên PostgreSQL nhúng thật |

Không viết lại chức năng cũ nào. File cũ bị sửa: `server/src/index.ts` (tách `createApp`), `server/src/app.ts`, `server/src/env.ts`,
`src/App.tsx` (2 route), `src/components/AdminNav.tsx` (1 link), `src/index.css` (1 import), `.gitignore` ×2, `package.json` ×2.

## 5. Database

- **`migrations/016_survey_records.sql`** (chỉ mở rộng, chạy lại được): nới 2 CHECK của `media`; tạo `survey_records`
  (form_key, form_version, village_id RESTRICT, title, status draft|submitted, answers, restricted_answers, 4 liên kết SET NULL, revision,
  submitted_at, timestamps, trigger `updated_at`).
- **Trước khi áp lên DB có dữ liệu**: backup → `bash scripts/migrate.sh --status` → bảo đảm sổ ghi đã baseline đúng (nếu không, script sẽ
  chạy lại 001–015 — cảnh báo đã nêu ở Gate 0.6) → `--dry-run` chỉ còn `016_survey_records.sql` → áp.
- **Hoàn tác** (chỉ khi chưa có hồ sơ 4.1 thật):
  ```sql
  BEGIN;
  DELETE FROM media WHERE owner_entity_type = 'survey_records';
  DROP TABLE IF EXISTS survey_records;
  ALTER TABLE media DROP CONSTRAINT IF EXISTS media_owner_entity_type_check;
  ALTER TABLE media ADD CONSTRAINT media_owner_entity_type_check CHECK (owner_entity_type IN (
    'villages','sites','heritage_buildings','history_stories','decorative_art_items','intangible_heritage_items','craft_products'));
  ALTER TABLE media DROP CONSTRAINT IF EXISTS media_kind_check;
  ALTER TABLE media ADD CONSTRAINT media_kind_check CHECK (kind IN ('anh','ban_ve','panorama','video'));
  DELETE FROM schema_migrations WHERE filename = '016_survey_records.sql';
  COMMIT;
  ```
- **`migrations/017_survey_contributions.sql`** (CR-01, chỉ mở rộng, chạy lại được): thêm vào `survey_records` các cột `source`
  (admin|public, mặc định admin), `contributor_name`, `contributor_contact`, `consent_at`, `access_token_hash` (unique — giữ nguyên làm mã
  ghi theo phiên ở tầng API sau khi bỏ "Tiếp tục bằng mã", không chạy migration xoá cột), `review_note`,
  `reviewed_at`; mở CHECK `status` thành draft|submitted|returned|approved|rejected và đổi bất biến thành `(status='draft') = (submitted_at IS NULL)`;
  tạo bảng `survey_record_events` (nhật ký + bản chụp lúc gửi). Áp **sau** 016, cùng quy trình backup/`--dry-run`.
- **Hoàn tác 017** (chỉ khi chưa có hồ sơ người dân thật — mất toàn bộ hồ sơ công khai và nhật ký):
  ```sql
  BEGIN;
  DROP TABLE IF EXISTS survey_record_events;
  DELETE FROM media WHERE owner_entity_type = 'survey_records'
    AND owner_entity_id IN (SELECT id FROM survey_records WHERE source = 'public' OR status NOT IN ('draft','submitted'));
  DELETE FROM survey_records WHERE source = 'public' OR status NOT IN ('draft','submitted');
  ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_status;
  ALTER TABLE survey_records ADD CONSTRAINT chk_survey_records_status CHECK (status IN ('draft','submitted'));
  ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_submitted_at;
  ALTER TABLE survey_records ADD CONSTRAINT chk_survey_records_submitted_at CHECK ((status = 'submitted') = (submitted_at IS NOT NULL));
  ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_reviewed_at,
    DROP CONSTRAINT IF EXISTS chk_survey_records_review_note_required, DROP CONSTRAINT IF EXISTS chk_survey_records_review_note,
    DROP CONSTRAINT IF EXISTS chk_survey_records_public_access_token, DROP CONSTRAINT IF EXISTS chk_survey_records_access_token_hash,
    DROP CONSTRAINT IF EXISTS chk_survey_records_public_contributor, DROP CONSTRAINT IF EXISTS chk_survey_records_contributor_contact,
    DROP CONSTRAINT IF EXISTS chk_survey_records_contributor_name, DROP CONSTRAINT IF EXISTS chk_survey_records_source;
  ALTER TABLE survey_records DROP COLUMN IF EXISTS source, DROP COLUMN IF EXISTS contributor_name, DROP COLUMN IF EXISTS contributor_contact,
    DROP COLUMN IF EXISTS consent_at, DROP COLUMN IF EXISTS access_token_hash, DROP COLUMN IF EXISTS review_note, DROP COLUMN IF EXISTS reviewed_at;
  DELETE FROM schema_migrations WHERE filename = '017_survey_contributions.sql';
  COMMIT;
  ```
  (File minh chứng trên đĩa của các hồ sơ bị xoá cần dọn thủ công trong `SURVEY_UPLOADS_DIR`.)
- **`migrations/018_tourism_resource_categories.sql`** (CR-02, chỉ mở rộng, chạy lại được): tạo bảng cây danh mục tài nguyên du lịch
  `tourism_resource_categories` (49 nút, 36 mục lá — 31 văn hóa, 5 tự nhiên), bảng `survey_record_categories` gắn hồ sơ với 1 mục chính
  (`primary`) và tối đa 3 mục phụ (`secondary`, kiểm soát ở tầng dịch vụ; khoá ngoại ghép ép chỉ chọn mục lá ở mức CSDL), và mở rộng
  `chk_survey_record_events_action` thêm sự kiện `categorized`. Không đụng bảng `sites`. Áp **sau** 017, cùng quy trình backup/`--dry-run`.
- **Hoàn tác 018** (chỉ khi muốn gỡ hoàn toàn tính năng danh mục CR-02 — **mất toàn bộ phân loại và lịch sử sự kiện `categorized`**):
  ```sql
  BEGIN;
  DROP TABLE IF EXISTS survey_record_categories;
  DELETE FROM survey_record_events WHERE action = 'categorized';
  ALTER TABLE survey_record_events DROP CONSTRAINT IF EXISTS chk_survey_record_events_action;
  ALTER TABLE survey_record_events ADD CONSTRAINT chk_survey_record_events_action CHECK (
    action IN (
      'created',
      'saved',
      'submitted',
      'admin_edited',
      'returned',
      'approved',
      'rejected',
      'media_added',
      'media_removed'
    )
  );
  DROP TABLE IF EXISTS tourism_resource_categories;
  DELETE FROM schema_migrations WHERE filename = '018_tourism_resource_categories.sql';
  COMMIT;
  ```
- Biến môi trường mới (tuỳ chọn): `SURVEY_UPLOADS_DIR` (mặc định `map-tour/server/private-uploads/surveys`, gitignore). Server từ chối khởi
  động nếu thư mục này nằm trong `UPLOADS_DIR` công khai. Production cần volume bền vững + backup riêng.

## 6. API

**Công khai** — `/api/public/surveys`, xác thực từng hồ sơ bằng header `x-survey-token` (chỉ dùng nội bộ trong phiên tab hiện tại, không bao giờ qua query), `Cache-Control: no-store`,
sai/thiếu mã → 404 chung, đường lạ (gồm cả `POST /resume` đã gỡ ở AT-41-20) → 404 (không rơi xuống router quản trị), giới hạn tần suất theo IP (429 + `Retry-After`):

| Method | Path | Ghi chú |
|---|---|---|
| GET | `/forms` | 5 định nghĩa form |
| POST | `/` | `{formKey, villageId, title, contributorName, contributorContact?, consent: true, website: ''}` → 201 `{record, token}` (mã ghi ẩn chỉ dùng trong phiên tab; server lưu SHA-256 ở cột `access_token_hash`). 10/giờ/IP |
| GET / PUT | `/:id` | đọc / lưu tạm khi `draft` hoặc `returned` (bỏ qua `links`) |
| POST | `/:id/submit` | `{revision}` → 422 thiếu bắt buộc / 200 `submitted` |
| POST / GET / DELETE | `/:id/media…` | như bản quản trị; kiểm mã **trước** khi nhận file; tối đa 40 tệp/hồ sơ |

**Quản trị** — `/api/admin/surveys` & `/api/admin/resource-categories`, header `x-admin-key`:

| Method | Path | Ghi chú |
|---|---|---|
| GET | `/api/admin/resource-categories` | cây danh mục tài nguyên du lịch (49 nút, 36 mục lá) + gợi ý theo `formKey` |
| GET | `/forms` | 5 định nghĩa form |
| GET | `?formKey=&villageId=&status=&source=&category=` | tóm tắt (kèm `primaryCategory`); chờ duyệt lên đầu; `category` khớp nút hoặc con cháu |
| GET | `/:id` | đầy đủ + người gửi + `returnAllowed` + `categories` + `suggestedCategoryCodes` + `events` + `submittedSnapshot` |
| PUT | `/:id` | sửa **chỉ khi `submitted`** (409 với trạng thái khác); ghi `admin_edited` |
| PUT | `/:id/categories` | `{revision, primary, secondary}` — mọi trạng thái trừ `draft`; ghi sự kiện `categorized` (tóm tắt trong `note`, snapshot `{primary, secondary}` ẩn khỏi `events[]`) |
| POST | `/:id/review` | `{revision, decision: approve\|return\|reject, note}` — `approve` bắt buộc đã có danh mục chính (422 `category_required`); `return`/`reject` bắt buộc `note` (400 `note_required`); `return` trên hồ sơ `source='public'` bị chặn với **409 `return_disabled_public`** (AT-41-22, kiểm sau khoá hàng & kiểm trạng thái/revision; hồ sơ `source='admin'` giữ nguyên; hồ sơ `returned` cũ không tự đổi trạng thái) |
| GET | `/:id/link-options` | đối tượng cùng làng |
| POST / GET / DELETE | `/:id/media…` | chỉ khi `submitted` |

Không còn `POST /api/admin/surveys` (tạo) và `/submit` phía quản trị.

## 7. Màn hình & luồng

Người dân: `/lang/:slug/dong-gop` → chọn chủ đề → "Về người gửi" → nhập từng bước (có thể "Lưu tạm" trong phiên) → xem lại → gửi → "Cảm ơn bạn! Thông tin đã được gửi tới Ban quản lý.".
URL cũ `/lang/:slug/dong-gop/tiep-tuc` tự chuyển hướng về `/lang/:slug/dong-gop` (không đọc `#fragment`). Quản trị: `/admin/surveys` (Chờ duyệt) → `/admin/surveys/:id`
→ sửa nếu cần → gắn danh mục tài nguyên → Duyệt / Trả lại / Từ chối. Bằng chứng CR-01/AT-41-20: `docs/ui/evidence/AT-41-15/`, `docs/ui/evidence/AT-41-16/`.
Ảnh minh hoạ: `docs/ui/evidence/AT-41-11/` (27 ảnh ở 1440/1280/390, video `my-thuat-main-flow.webm`, `conflict-flow.webm`),
`docs/ui/evidence/AT-41-12/` (mỗi nhóm: mở lại nháp + đã gửi).

## 8. Kiểm thử

| Lệnh | Kết quả gần nhất |
|---|---|
| `npm --prefix map-tour/server test` | 18 file / **212 test PASS** (76 test cũ không đổi; integration chạy trên PostgreSQL nhúng tạm, gồm migration 017–018, API công khai, duyệt, danh mục) |
| `npm --prefix map-tour/server run typecheck` · `npm --prefix map-tour run typecheck` · `npm --prefix map-tour run build` | sạch |
| `npm --prefix map-tour run e2e` | **25/25 PASS** (Playwright 1.63, Chromium; tự khởi động DB nhúng + API + Vite; 5 nhóm tạo qua trang người dân, phân loại + duyệt ở trang quản trị; `typography.spec.ts` kiểm font/dấu tiếng Việt trên 6 viewport) |
| `npm --prefix map-tour/server run acceptance` (chạy `claude_acceptance.mjs` + `category_probe.mjs` trên DB nhúng tạm ở cổng trống; tuyệt đối không chạy trực tiếp vào `dev:local` persistent) | **300/300** + **49/49** (CR-01/CR-02: nhập qua API công khai, quản trị sửa, gán danh mục, duyệt; `/resume` → 404; cả hai script tự từ chối thoát mã 2 nếu `/api/health` không báo `dataset: 'ephemeral'`), 258/258 trường lưu–đọc lại đúng |

Không cần Docker. Lần chạy đầu `embedded-postgres` dùng binary trong `node_modules`. Chạy e2e **không** ghi đè bằng chứng đã commit; muốn
tạo lại bằng chứng: `E2E_WRITE_EVIDENCE=1 npm --prefix map-tour run e2e`.

### Font tiêu đề (AT-41-21)

`--font-display` = **Noto Serif Display** (Google Fonts, `index.html`). Playfair Display trước đây vẽ dấu thanh của chữ có dấu kép
(ề, ể, ấ, ổ) lệch hẳn lên phía trên bên phải nên trông như dấu tách rời; văn bản nguồn đều là NFC, không có font dự phòng xen vào.
Ảnh trước/sau: `docs/ui/evidence/AT-41-21/` (`root-cause/`, `before/`, `after/`).

## 9. Rủi ro cần review trước khi tích hợp `main`

1. **S-1 — tài liệu điều phối nội bộ** (nhật ký giao việc/review của từng Atomic Task) chứa thông tin hạ tầng triển khai và đường dẫn máy
   cá nhân ⇒ **không có trong nhánh PR**; chỉ lưu ở nhánh làm việc nội bộ (xem ACCEPTANCE_REVIEW §6).
2. **Thay đổi dùng chung trong `app.ts`**: JSON hỏng/quá lớn nay trả 400/413 thay vì 500 cho **mọi** route; route khảo sát nhận tới 1 MB.
3. **`index.ts` → `createApp()`**: tách thuần, cùng thứ tự middleware — kiểm tra Dockerfile/`npm start` vẫn chạy `dist/index.js`.
4. **Phụ thuộc**: `pg` 8.22.0 → 8.23.1 (kéo theo bởi `embedded-postgres`, dev-only nhưng lockfile chung).
5. **Migration 016 + quy trình `migrate.sh`** trên DB thật (§5).
6. **Khoá quản trị chung** cho người duyệt → không truy vết *quản trị viên nào* duyệt/sửa (OPEN-02); không có giới hạn thử khoá.
6a. **Đường ghi công khai (CR-01 / AT-41-20)**: không tài khoản; chống spam chỉ bằng giới hạn tần suất trong bộ nhớ (mất khi khởi động lại, không chia
    sẻ giữa nhiều tiến trình) + trường bẫy. Sau reverse proxy phải cấu hình `trust proxy`, nếu không mọi người dùng chung một IP (proxy) và
    giới hạn 10 hồ sơ/giờ áp cho cả làng. Cần HTTPS trước khi mở công khai (mã ghi theo phiên và thông tin liên hệ đi trên đường truyền).
6b. **Phiên đóng góp tạm thời & bản nháp bỏ dở (AT-41-20)**: mã ghi chỉ lưu ẩn trong `sessionStorage` của tab hiện tại và tự xoá khi gửi
    thành công; khoá `localStorage['map-tour.contributions']` cũ tự xoá khi tải ứng dụng. Nếu người dân đóng tab trước khi gửi, không thể mở
    lại và bản ghi `draft` tương ứng vẫn nằm trong `survey_records` (dọn định kỳ các bản `draft` bỏ dở là tác vụ riêng, chưa làm ở giai đoạn này).
7. **Dung lượng minh chứng** không có hạn mức tổng (tối đa ~2,1 GB/hồ sơ 4.1.4).
8. **Docker build**: stage build `npm ci` nay cài thêm `embedded-postgres` (binary vài chục MB, dev-only) — bị `npm prune --omit=dev` loại trước khi
   sang image chạy; `dist/test/*.js` (harness) có trong image nhưng không được import khi chạy. Đã kiểm `tsc` build sạch, `CMD node dist/index.js` không đổi.
9. Binary bằng chứng trong repo: ~18 MB ảnh/video (`docs/ui/evidence/`) — cân nhắc giữ hay chuyển ra ngoài.

## 10. Quyết định đang mở

OPEN-01 **đã quyết theo CR-01** (người dân tự gửi), OPEN-02 (tài khoản/vai trò — tạm: không tài khoản), OPEN-03 (duyệt **đã có**; công bố
vẫn chờ), OPEN-04 (xoá), OPEN-05 (trường bắt buộc), OPEN-06 (tính
điểm), OPEN-07 (tuổi/giới tính), OPEN-08 (cấp xếp hạng B13), OPEN-09 (câu chữ X4), OPEN-10 (production), OPEN-11 (phiên bản form),
OPEN-12 (mã đối tượng 4.1.2), OPEN-13 (dữ liệu cá nhân chưa đánh dấu nhạy cảm), OPEN-14 (cảnh báo lệch số liệu gốc/mức). Phân tích 2
phương án A/B: `DECISION_OPTIONS.md`.

## 11. Chạy local

```bash
cd map-tour/server && npm ci && cd .. && npm ci
npm --prefix map-tour/server run dev:local     # PostgreSQL nhúng (.local-pg/) + API 127.0.0.1:8787; khoá ở .local-pg/admin-key.txt
npm --prefix map-tour run dev                  # người dân: http://localhost:5173/ → chọn làng → "Đóng góp thông tin"
                                               # quản trị: http://localhost:5173/admin/surveys → dán khoá vào ô "Khóa quản trị"
```
Bản đồ nền cần `map-tour/public/tiles/vietnam.pmtiles` (không có trong git — dùng bản của nhóm). Xoá `map-tour/server/.local-pg/` để làm mới.

## Ghi chú về ảnh minh chứng trong nhánh PR

Nhánh PR chỉ giữ bộ ảnh tiêu biểu, xem `docs/ui/evidence/README.md`. Những thư mục ảnh được nhắc ở trên mà không có trong PR đều tái tạo được bằng `E2E_WRITE_EVIDENCE=1 npm --prefix map-tour run e2e`.
