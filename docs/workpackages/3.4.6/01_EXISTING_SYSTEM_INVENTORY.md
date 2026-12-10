# WP 3.4.6 — 01 Kiểm kê hệ thống hiện có

Ngày: 2026-12-10. Nhánh `feature/wp-3-4-6-multimedia-resources` tạo từ `release/rc-2026-12-01` @ `e2f56d3`
(đúng mã đang chạy production từ 2026-12-01). Mọi đường dẫn dưới đây đã được kiểm tra trực tiếp trong cây mã này.

## 1. Nguồn chuẩn đã xác minh

| Nguồn | Vị trí | SHA-256 | Ghi chú |
|---|---|---|---|
| Báo cáo 3.4.6 | `D:\12. Dự án hệ thống du lịch\Nhiệm vụ\bao_cao_mau_moi\Bao_cao_Cong_viec_3.4.6_Quan_ly_Truc_quan_hoa_Tai_nguyen_da_phuong_tien.docx` (sửa 2026-12-08 11:04) | `1d188142…5c11ee` | Đọc toàn văn: chương 1–6, phụ lục A–G (76 bảng, 3 hình) |
| Workbook nguồn | `D:\…\Nhiệm vụ\8_12\Nội dung trình diễn web.xlsx` | `4cb3e0e7…bf428a` | 9 sheet; **không đưa vào repo** (repo GitHub công khai, quyền tư liệu chưa xác minh) |
| ORCA v3.5 | `ORCA_ENGINEERING_STANDARD_V3.5.md` (gốc repo, chưa track) | `6b0706f0…09814` | Trùng khớp bản trong `demo_he_thong_tong_hop_bao_cao_NNMT/docs/sources/` |

Một bản thứ hai `Bao_cao_chuyen_de_3_4_6_…docx` (8_12, 401 565 byte) tồn tại; bản dùng làm chuẩn là bản Human chỉ định theo tên.

## 2. Git và cộng tác

- Remote `origin` = `github.com/devhai-commit/map-tour`; `origin/main` = `9ebebf7` (không đổi kể từ 09/2026; người cộng tác commit trực tiếp lên `main`).
  Nhánh từ xa khác: `origin/feature/village-introduction` (đã merge vào main).
- Chưa có PR nào của các module 4.1–4.4/IAM được merge. Chuỗi PR cục bộ: `pr/module-4.1-lite → pr/module-4.3-lite → pr/module-4.4 →
  pr/module-4.2 → pr/iam → pr/security-deps → pr/portals`; `release/rc-2026-12-01` = `pr/portals` + 3 commit.
- Worktree `osprey` (Orca tạo): nhánh `osprey` @ `4a8f236`, sạch, là tổ tiên của `main` — không bị động tới.
- **Quyết định nền nhánh (ADR-01):** 3.4.6 phụ thuộc trực tiếp vào IAM (vai trò/quyền), 4.4 (`tourism_resources`) và 4.2 (hạ tầng nhập).
  Xây trên `origin/main` sẽ phải viết lại các phân hệ đó ⇒ nhánh 3.4.6 xếp chồng trên chuỗi PR hiện có; PR 3.4.6 chỉ mở sau khi chuỗi đó
  được merge (hoặc là PR stacked có ghi rõ base).

## 3. Kiến trúc thực tế

| Lớp | Thực tế | Đường dẫn |
|---|---|---|
| Frontend | React 18 + Vite + React Router; MapLibre + PMTiles; Photo Sphere Viewer (`@photo-sphere-viewer/core`) | `map-tour/src/App.tsx`, `src/components/PanoramaViewer.tsx`, `TourMap.tsx` |
| Backend | Express + `pg`; exceljs, jszip, multer, fast-xml-parser; jose (JWT Ed25519), argon2, otpauth | `map-tour/server/src/app.ts`, `routes/*` |
| CSDL | PostgreSQL 16; migration SQL đánh số + sổ `schema_migrations` (000–024) | `migrations/`, `init/` |
| Kiểm thử | Vitest (unit + integration với embedded-postgres), Playwright E2E | `server/src/**/*.test.ts`, `map-tour/e2e/` |
| Chạy local | `npm --prefix map-tour/server run dev:local` (embedded PG, `--ephemeral`/`--data-dir`) | `server/scripts/dev-local.ts` |
| Triển khai | Docker Compose project `current`, Nginx web root `/var/www/map-tour` | ngoài phạm vi (Gate 6 không được phép) |

## 4. Dữ liệu và chức năng đã có liên quan tới 3.4.6

| Khái niệm 3.4.6 | Đã có | Bằng chứng | Đánh giá |
|---|---|---|---|
| Village | `villages` (6 làng, có `slug`; Làng Chuông `09ee09b0-…`, slug `lang-chuong`) | `init/02_schema.sql`, `migrations/002` | Dùng lại nguyên trạng |
| HeritageResource | `tourism_resources` (4.4): `code` ổn định, `village_id`, `resource_group` (`kien_truc`…), trạng thái `draft/pending_review/verified/archived`, `revision`, `source_*`, `import_batch_id`, liên kết `linked_heritage_building_id` | `migrations/020_tourism_resources.sql` | Dùng lại làm danh tính tài nguyên; **không có** trạng thái `published` và không có snapshot công bố |
| Công trình (dữ liệu cũ) | `heritage_buildings` (+ technical details, bản vẽ mặt bằng/mặt cắt) — "đình làng chuông" `e92783f4-…` | `migrations/003`, `006` | Bản ghi Làng Chuông có mô tả mâu thuẫn ("Chùa được xây dựng theo hình Đinh…") ⇒ DR-06 |
| MediaAsset | `media` đa hình: `url, kind (anh/ban_ve/panorama/video/tai_lieu), attribution, caption, owner_entity_*` | `init/02_schema.sql` L28–45, `016`, `020` | Không có master/checksum/quyền/trạng thái/derivative ⇒ không đáp ứng; dùng chung cho site công khai nên **không đổi ngữ nghĩa** |
| MediaLink / WorkSection / Narrative / Provenance / PublicationRevision | Không có | — | Thiếu |
| GeoFeature | `tourism_resources.position_lat/lng`, `sites.position`, footprint KML | `020`, `015` | Không có nguồn/độ chính xác/quyền hiển thị ⇒ thiếu |
| ImportBatch | `resource_import_batches/rows` (4.2: một dòng = một tài nguyên, CSV/XLSX/JSON/XML) | `021`, `server/src/resourceImport/*` | Mô hình hàng-phẳng; không xử lý profile A:F/A:C, ô gộp, nhiều URL/ô, hyperlink ⇒ cần importer mới, tái dùng `parseXlsx` an toàn và giới hạn tải lên |
| Kiểm duyệt | 4.4: `draft → pending_review → verified`; 4.1: duyệt đóng góp | `routes/adminResources.ts`, `adminSurveys.ts` | Không có submit/approve/publish theo phiên bản bất biến |
| RBAC | IAM: hồ sơ `OWNER, SYSTEM_ADMIN, CONTENT_MODERATOR, DATA_EDITOR, DATA_AI_OPERATOR`; quyền `resource.V/C/U/A/P/E`, `media.V/C/U/A/P`; phạm vi làng | `server/src/iam/permissionCatalog.ts`, `authorize.ts`, `scopeResolvers.ts` | Đủ để ánh xạ vai trò 3.4.6 (07_WORKFLOW_AND_RBAC); `*.P` chỉ OWNER có ⇒ DR-01 |
| Audit | `iam_audit_events` + `recordAuditEvent/insertAuditEventStrict` (lọc khóa nhạy cảm) | `server/src/iam/audit.ts` | Dùng lại |
| Trang công khai | Trang làng, danh sách di sản, chi tiết địa danh `/lang/:slug/di-san/:landmarkId`, 360°, bản đồ | `src/pages/LandmarkDetailPage.tsx`, `HeritageListPage.tsx`, `PanoramaViewer.tsx` | Chưa có hồ sơ công trình theo hạng mục, gallery theo section, bản vẽ, nguồn/quyền |
| Tìm kiếm | Lọc theo danh mục tài nguyên (4.3), không có full-text | `routes/apiV1.ts` | Thiếu |
| Lưu tệp | `multer`; thư mục `UPLOADS_DIR` (công khai) và `RESOURCE_UPLOADS_DIR`, `SURVEY_UPLOADS_DIR` (riêng tư) | `server/src/env.ts`, `routes/surveyUploadMiddleware.ts` | Dùng lại cho master (riêng tư); không có thư viện xử lý ảnh ⇒ ADR-05 |

## 5. Ranh giới với người cộng tác

Người cộng tác làm trên trang giới thiệu làng, ảnh, migration seed (`main`). 3.4.6 **không sửa** các migration 000–024, các bảng seed,
`VillageIntroductionSections`, `HomePage`, styles toàn cục. Chỉ thêm: migration mới (025+), module server mới, route `/api/v1/…` mới,
trang mới, và một liên kết bổ sung từ trang chi tiết địa danh khi có hồ sơ đã công bố.
