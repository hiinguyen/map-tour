# WP 3.4.6 — 04 Mô hình miền, schema và sổ quyết định

## 1. Ánh xạ khái niệm → lưu trữ (dùng lại trước, thêm mới khi cần)

| Khái niệm (báo cáo) | Lưu trữ | Lý do |
|---|---|---|
| Village | `villages` (có sẵn) | Định danh làng chung toàn hệ thống |
| HeritageResource | `tourism_resources` (4.4, có sẵn) | Đã có mã ổn định, nhóm tài nguyên, làng, nguồn, danh mục; 3.4.6 không tạo danh tính thứ hai |
| ArchitecturalWork | **`heritage_works`** (mới, 1–1 với resource nhóm `kien_truc`) | Mở rộng chỉ khi tài nguyên là công trình (§4.2.1) |
| WorkSection / DetailPart | **`work_sections`** (cây) | §4.2.2, §4.1.7 — DetailPart là section con có `part_type` |
| Narrative | **`work_narratives`** | Văn bản gốc bất biến + văn bản đã kiểm chứng, theo ngôn ngữ |
| MediaAsset | **`media_assets`** + **`media_asset_versions`** | Bảng `media` cũ là đa hình, phục vụ site hiện tại, không có master/checksum/quyền; thêm bảng mới để không đổi ngữ nghĩa dữ liệu đang chạy (`legacy_media_id` để liên kết khi dùng lại tệp cũ) |
| MediaDerivative | **`media_derivatives`** | Tách master/derivative (§4.2.3, §4.2.8) |
| MediaLink | **`work_media_links`** | Asset↔section, vai trò, caption theo section, thứ tự, ô nguồn |
| GeoFeature | **`work_geo_features`** | Có nguồn, độ chính xác, xác minh, quyền hiển thị; không dùng `position_lat/lng` của 4.4 vì không có các thuộc tính này |
| Provenance | **`source_references`** (bất biến) | Sheet/ô/hàng/thứ tự URL/giá trị thô/nguồn hyperlink |
| ImportBatch | **`work_import_batches`** + **`work_import_items`** (staging) | Lô 4.2 là "một dòng = một tài nguyên", không biểu diễn được profile A/B |
| PublicationRevision | **`work_revisions`** + **`work_revision_events`** | Snapshot JSON bất biến khi gửi duyệt; công bố = trỏ `published_revision_id` |
| AuditEvent | `iam_audit_events` (có sẵn) qua `recordAuditEvent` | Một nguồn audit toàn hệ thống |
| Search | **`work_search_documents`** | Chỉ ghi khi publish (MM-SEARCH-01) |

## 2. Quyết định về trạng thái (giải quyết khác biệt giữa Phụ lục B và §4.3.4/§4.3.5)

Phụ lục B có một `status` (draft/approved/published) cho HeritageResource; §4.3.4/§4.3.5 tách nhiều trạng thái. Quyết định **D-STATE**:
ba trục độc lập, không gộp:

1. **Biên tập (revision.state):** `draft → submitted → in_review → approved → published`; nhánh `returned` (trả lại để sửa, mở lại thành
   bản nháp mới) và `rejected` (kết thúc); bản published cũ chuyển `superseded` khi bản mới được công bố.
2. **Khả dụng media (media_assets.availability):** `missing` (có nhu cầu nhưng chưa có tệp/URL: cờ `x`, tên tệp không link),
   `external_unverified` (chỉ có URL ngoài, chưa nhận master), `available` (có master, đã kiểm MIME/chữ ký/sha256), `broken`.
3. **Quyền (media_assets.rights_status):** `pending` (mặc định — T30 không cấp quyền mặc định), `granted`, `restricted`, `denied`.

`Unverified` (§4.3.5) của *nội dung* = narrative chưa có `verified_text`/revision chưa approved. `Published` chỉ là trạng thái revision.
`tourism_resources.status` (4.4) giữ nguyên ngữ nghĩa quản trị tài nguyên; 3.4.6 không ghi đè nó.

## 3. Schema (migration `025_heritage_work_media.sql`, chỉ thêm mới, idempotent)

Quy ước như các migration 016–024: `CREATE TABLE IF NOT EXISTS`, ràng buộc đặt tên, `COMMENT ON`, không sửa bảng cũ trừ khi ghi rõ.

**heritage_works**: `id uuid pk`, `resource_id uuid not null unique → tourism_resources(id) on delete restrict` (trigger: resource phải
`resource_group='kien_truc'`), `work_code text not null unique` (`^[A-Z]{1,6}-KT-[0-9]{3}$`, ví dụ `LC-KT-001`),
`published_revision_id uuid null → work_revisions`, `created_by uuid null → users`, `created_at`, `updated_at`.

**work_sections**: `id`, `work_id → heritage_works`, `parent_id null → work_sections` (trigger chống chu trình và chống khác work),
`section_code text` (mã ổn định trong work, `^[A-Z0-9_-]{1,40}$`, unique `(work_id, section_code)`), `section_type text` CHECK
(`general_intro, courtyard, building, roof, frame, porch, interior, detail, other`), `title text not null`, `sort_order int not null`,
`part_type text null`, `location_in_work text null`, `condition_note text null`, `survey_prompt text null` (cột C — không bao giờ công bố),
`source_ref_id null → source_references`, timestamps. Năm nhóm của mẫu ánh xạ mã `GT, KV, CT, KG, CTI` (Bảng 25).

**work_narratives**: `id`, `section_id → work_sections on delete cascade`, `language text not null default 'vi'`
(`^[a-z]{2}(-[A-Z]{2})?$`), `original_text text null` (bất biến sau khi tạo — trigger), `verified_text text null`, `citation text null`
(nguồn cho niên đại/xếp hạng), `audio_asset_id/video_asset_id null → media_assets`, `transcript text null`, `editor_note text null`,
unique `(section_id, language)`, timestamps.

**media_assets**: `id`, `asset_code text not null unique`
(`^[A-Z]{1,6}-[A-Z]{2,3}-[0-9]{3}-[A-Z]{2,3}-(IMG|DRW|PAN|AUD|VID|M3D)-[0-9]{4}$`), `village_id → villages`,
`media_type` CHECK (`IMAGE, DRAWING, PANORAMA_360, AUDIO, VIDEO, MODEL_3D`), `availability` CHECK (mục 2), `rights_status` CHECK (mục 2,
default `pending`), `rights_holder`, `license`, `creator`, `captured_at_text`, `title`, `alt_text`,
`external_ref text null` (URL/tên tệp nguyên văn), `external_kind` CHECK (`drive_url, url, filename`) null,
`external_key text null unique` (chuẩn hóa: `gdrive:<fileId>` — một tệp Drive ⇒ một asset), `current_version int not null default 0`,
`mime`, `byte_size bigint`, `sha256 char(64)` (`^[0-9a-f]{64}$`), `width`, `height`, `duration_ms`, `storage_key text null`
(đường dẫn tương đối trong kho riêng tư, sinh từ mã — không bao giờ từ tên người dùng), `legacy_media_id null → media`,
`created_by`, timestamps. CHECK: `availability='available'` ⇒ (`storage_key`,`sha256`,`mime` đều có); có `storage_key` ⇒ `availability IN ('available','broken')` (master lỗi fixity được đánh dấu `broken` mà không xóa dấu vết tệp).

**media_asset_versions** (bất biến — trigger chặn UPDATE/DELETE): `id`, `asset_id`, `version int` (unique theo asset), `storage_key`,
`sha256`, `mime`, `byte_size`, `width`, `height`, `duration_ms`, `reason`, `created_by uuid null` (không gắn FK tới `users`, giống
`iam_audit_events.actor_user_id`, để bản ghi bất biến giữ nguyên ID tác nhân khi xoá user), `created_at`.

**media_derivatives**: `id`, `asset_id`, `asset_version`, `variant` CHECK (`thumb, web, large`), `mime`, `width`, `height`, `byte_size`,
`sha256`, `storage_key`, unique `(asset_id, asset_version, variant)`.

**work_media_links**: `id`, `work_id`, `section_id → work_sections on delete cascade`, `asset_id → media_assets on delete restrict`,
`role` CHECK (`cover, gallery, detail, plan, section_drawing, panorama, narration_audio, narration_video, evidence`), `caption text null`
(≤ 300 ký tự), `sort_order int`, `source_ref_id null`, unique `(section_id, asset_id, role)`. Trigger: `role='panorama'` ⇒ asset
`PANORAMA_360`; `plan/section_drawing` ⇒ `DRAWING`; section phải thuộc đúng `work_id`.

**work_geo_features**: `id`, `work_id`, `section_id null`, `geometry jsonb` (GeoJSON `Point`/`Polygon`, kiểm tra kiểu + phạm vi WGS84),
`crs text default 'EPSG:4326'`, `source text not null`, `precision_m numeric null`, `verification` CHECK (`unverified, verified`)
default `unverified`, `display_permission` CHECK (`public, restricted, hidden`) default `hidden`, timestamps.

**source_references** (bất biến): `id`, `batch_id null → work_import_batches`, `source_file_name`, `source_sheet`, `source_cell text`
(`^[A-Z]{1,3}[0-9]{1,6}$`), `source_row int`, `source_column text`, `url_index int null` (1..n khi một ô nhiều URL),
`raw_value text`, `link_origin` CHECK (`cell_text, hyperlink`) null, `created_at`.

**work_import_batches**: `id`, `profile` CHECK (`A, B`), `village_id`, `resource_id null`, `work_id null`, `source_file_name`,
`source_sheet`, `sha256 char(64)`, `byte_size`, `storage_key` (bản gốc trong kho riêng tư), `status` CHECK
(`staged, committed, discarded, failed`), `quality_report jsonb`, `created_by`, `committed_by`, `committed_at`, `created_at`;
unique `(sha256, source_sheet, profile, village_id)` — nhập lại cùng tệp trả về lô cũ (T07).

**work_import_items**: `id`, `batch_id on delete cascade`, `item_kind` CHECK (`section, narrative, media_ref, survey_prompt, issue`),
`source_cell`, `source_row`, `group_label`, `subsection_label`, `url_index`, `parsed jsonb`, `mapping jsonb` (sửa được ở staging:
`section_code`, `role`, `skip`), `issues text[]`, `sort_order`.

**work_revisions**: `id`, `work_id`, `revision_no int` (unique theo work), `state` CHECK (mục 2 + `superseded`), `content jsonb null`
(snapshot tạo lúc submit), `content_sha256`, `created_by`, `submitted_by/at`, `review_started_by/at`, `decided_by/at`,
`decision_reason`, `published_by/at`. Trigger: `content`/`content_sha256` bất biến khi đã có; partial unique index: tối đa một revision
"mở" (`draft, submitted, in_review`) mỗi work; tối đa một `published`.

**work_revision_events** (bất biến): `id`, `revision_id`, `from_state`, `to_state`, `actor_user_id uuid null` (không gắn FK tới `users`,
giống `iam_audit_events.actor_user_id`, để nhật ký bất biến giữ nguyên ID tác nhân khi xoá user), `reason`, `created_at`.

**work_search_documents**: `work_id pk`, `village_id`, `revision_id`, `title`, `title_norm`, `body_norm`, `work_type`, `tsv tsvector`
(GIN), `updated_at` — chỉ ghi trong giao dịch publish; chuẩn hóa = NFD bỏ dấu + `đ→d` + lower (không phụ thuộc extension `unaccent`).

## 4. Snapshot công bố
Khi submit: server dựng `content` từ các bảng làm việc (work, sections theo cây + thứ tự, narratives có `verified_text`, links + thông
tin asset tối thiểu, geo đã verified + public), tính `content_sha256` trên JSON chuẩn hóa. Public API chỉ đọc snapshot của
`published_revision_id`; media công khai chỉ phục vụ asset có mặt trong snapshot đó **và** đang `rights_status='granted'`,
`availability='available'` (kiểm tra lại lúc phục vụ — thu hồi quyền có hiệu lực ngay).

## 5. Sổ quyết định (ADR) và yêu cầu quyết định (DR)

| ID | Nội dung | Trạng thái |
|---|---|---|
| ADR-01 | Nhánh xếp chồng trên `release/rc-2026-12-01` (cần IAM, 4.4, 4.2) | Đã quyết (Coordinator) |
| ADR-02 | Bảng media mới, không sửa ngữ nghĩa `media` cũ | Đã quyết |
| ADR-03 | Không tải tự động URL Drive/URL ngoài (quyền chưa xác minh, SSRF); chỉ lưu `external_ref`; master nhận qua tải lên có kiểm soát | Đã quyết |
| ADR-04 | Kho tệp = hệ thống tệp riêng tư hiện có (`RESOURCE_UPLOADS_DIR/works/...`), không thêm object storage | Đã quyết |
| ADR-05 | Thêm thư viện `sharp` (phiên bản cố định) để sinh derivative và đọc kích thước ảnh; audit `npm audit` | Đã quyết, ghi ở PR |
| ADR-06 | Tìm kiếm = PostgreSQL FTS trên bảng tài liệu chỉ chứa bản published | Đã quyết |
| ADR-07 | Vai trò 3.4.6 ánh xạ vào quyền IAM hiện có (07_WORKFLOW_AND_RBAC); không tạo hồ sơ quyền mới | Đã quyết; xem DR-01 |
| ADR-08 | Workbook thật không commit (repo công khai); fixture tổng hợp trong repo; pilot thật chạy local, lưu bằng chứng ngoài repo | Đã quyết |
| DR-01 | Ai được **công bố**? Hiện chỉ OWNER có `resource.P`. Có cấp `resource.P` cho hồ sơ khác (ví dụ CONTENT_MODERATOR) không? | **Chờ Human** — mặc định giữ OWNER |
| DR-02 | Sheet "Đình Làng" có phải cùng công trình Đình làng Chuông không (§4.1.8 cấm tự gộp)? | **Chờ Human/nhóm khảo sát** — mặc định nhập thành hồ sơ riêng |
| DR-03 | E19 chứa 3 URL, trong đó 2 URL trùng bản vẽ mặt bằng/mặt cắt ở sheet "Đình Làng" (hàng 18–19), trong khi F17/F18 nói bản vẽ chưa có URL | **Chờ nhóm khảo sát** — importer giữ nguyên 3 tham chiếu ở E19; biên tập viên có thể gán lại khi có xác nhận |
| DR-04 | Quyền khai thác ảnh Drive của workbook | **BLOCKED** — không công bố media thật |
| DR-05 | API công khai có trả `source_cell` không (Phụ lục C) | Mặc định: công khai trả nguồn tóm tắt (tên nguồn, tác giả, giấy phép), **không** trả ô/URL nội bộ; API quản trị trả đủ |
| DR-06 | `heritage_buildings` "đình làng chuông" có mô tả "Chùa được xây dựng theo hình Đinh…" — mâu thuẫn | Báo nhóm dữ liệu; 3.4.6 không sửa dữ liệu 003 |
| DR-07 | Người công bố có được trùng người duyệt? | Mặc định: được, nhưng người duyệt ≠ người gửi/người sửa cuối (T12) |
| DR-08 | Trang hồ sơ 3.4.6 thay thế hay bổ sung trang chi tiết địa danh hiện có? | Mặc định: bổ sung trang mới + liên kết từ trang hiện có khi có bản công bố |
| DR-09 | Phụ lục C đặt API danh sách tại `/api/v1/villages/{id}/resources`, nhưng route này đang BLOCKED (catalog 4.2) chờ phê duyệt quy tắc công bố tài nguyên. Có mở nó cho hồ sơ 3.4.6 đã công bố không? | **Chờ Human** — mặc định giữ BLOCKED, 3.4.6 dùng `/api/v1/villages/{id}/heritage-works` |
| DR-10 | Pilot local (AT-346-020): sheet "Đình Làng" (Profile B) và sheet "Kiến trúc công trình" (Profile A) mô tả cùng một đình làng Chuông (26/27 liên kết dùng lại cùng tệp Drive). Nhập cả hai sẽ tạo hai hồ sơ công trình. Nguồn nào là chính? | **Chờ Human** — mặc định chỉ nhập Profile A cho đình; sheet "Đình Làng" chỉ đối chiếu, không commit |
