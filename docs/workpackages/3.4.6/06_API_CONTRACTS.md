# WP 3.4.6 — 06 Hợp đồng API

Quy ước theo API hiện có: tiền tố `/api/v1`, JSON, lỗi `{ "error": { "code", "message", "details"? } }` (giống `routes/apiV1.ts` và
IAM), UUID cho id, phân trang `?limit=1..100&cursor=<opaque>` trả `{ items, nextCursor }`. Các đường dẫn trong Phụ lục C được giữ
nguyên tên; tất cả là **thêm mới**, không đổi route cũ.

## 1. Công khai (không cần đăng nhập; chỉ bản PUBLISHED; ETag + `Cache-Control: public, max-age=60`; `If-None-Match` ⇒ 304)

| Method | Path | Trả về |
|---|---|---|
| GET | `/api/v1/villages/{villageIdOrSlug}/heritage-works?type=&limit=&cursor=` (Phụ lục C dùng `…/resources`, nhưng đường dẫn đó đang **BLOCKED** trong danh mục 4.2 chờ quyết định công bố tài nguyên — xem DR-09) | Thẻ tài nguyên đã công bố: `{ resourceId, workId, workCode, title, shortDescription, workType, cover: MediaView?, villageSlug }` |
| GET | `/api/v1/heritage-resources/{resourceId}` | `{ resourceId, workId, title, village{ id, slug, name }, summary, facts[], provenanceSummary[], revision{ no, publishedAt }, links }` |
| GET | `/api/v1/works/{workId}/sections` | Cây `{ id, code, type, title, order, partType?, narrative{ text, language, citation?, audio?: MediaView, video?: MediaView, transcript? }?, children[] }` |
| GET | `/api/v1/works/{workId}/media?section=&role=` | `{ items: [{ linkId, sectionId, role, caption, order, media: MediaView }] }` |
| GET | `/api/v1/works/{workId}/map` | GeoJSON FeatureCollection chỉ gồm geo verified + public; rỗng nếu không có (không tạo marker giả) |
| GET | `/api/v1/heritage-search?q=&village=&type=&limit=&cursor=` | Kết quả từ `work_search_documents` (chỉ published) |
| GET | `/api/v1/media/{assetId}/{variant}` | Ảnh derivative (`thumb|web|large`) nếu asset nằm trong một snapshot đang công bố và `granted`+`available`; ngược lại 404 |

`MediaView = { id, code, type, title, altText, width, height, variants{ thumb, web, large }: url, creator?, rightsHolder?, license? }`
— không có `storage_key`, `sha256`, `external_ref`, `source_cell` (DR-05). Work/resource chưa công bố, không tồn tại, hoặc id sai định
dạng đều trả **404 `not_found` giống hệt nhau**.

## 2. Quản trị (phiên IAM bắt buộc, CSRF theo cơ chế hiện có, quyền ở 07)

| Method | Path | Quyền | Mô tả |
|---|---|---|---|
| POST | `/api/v1/imports` (multipart: `file`, `profile=A|B`, `sheet`, `villageId`, `resourceId?`) | `resource.C` | Tạo lô staging; trả `{ batch, reused: bool }` |
| GET | `/api/v1/imports/{id}` | `resource.V` | Lô + items + báo cáo chất lượng |
| PATCH | `/api/v1/imports/{id}/items/{itemId}` | `resource.U` | Sửa `mapping` (section_code, role, skip) khi `staged` |
| POST | `/api/v1/imports/{id}/commit` | `resource.C` | Ghi vào work (tạo nếu chưa có) — idempotent |
| POST | `/api/v1/imports/{id}/discard` | `resource.C` | Hủy lô staged |
| GET | `/api/v1/works?village=&state=` / `GET /api/v1/works/{id}/admin` | `resource.V` | Danh sách/chi tiết quản trị (gồm nguồn, ô, trạng thái) |
| PATCH | `/api/v1/works/{id}/draft` | `resource.U` | Sửa section/narrative/link/geo của nháp mở |
| POST | `/api/v1/works/{id}/revisions` | `resource.U` | Mở nháp mới (từ snapshot published hoặc returned) |
| POST | `/api/v1/revisions/{id}/submit` · `withdraw` · `start-review` · `approve` · `return` · `reject` · `publish` | theo 07 | Chuyển trạng thái |
| POST | `/api/v1/works/{id}/unpublish` | `resource.P` | Gỡ công bố |
| GET | `/api/v1/works/{id}/quality` | `resource.V` | Chỉ số chất lượng (MM-WORKFLOW-08) |
| GET | `/api/v1/works/{id}/provenance-export?format=csv|json` | `resource.V` | Xuất ánh xạ nguồn (T27) |
| POST | `/api/v1/media-assets/{id}/versions` (multipart `file`) | `media.U` | Tải/thay master ⇒ phiên bản mới, derivative mới, giữ mã |
| PATCH | `/api/v1/media-assets/{id}` | `media.U` (metadata), `media.A` (rights_status) | Metadata/quyền |
| GET | `/api/v1/media-assets/{id}/signed-url?variant=master|large|web|thumb` | `media.V` | URL ký ≤ 300 s |
| GET | `/api/v1/media-assets/{id}/fixity` | `media.V` | Tính lại sha256 so với bản ghi |

Mã lỗi riêng: `revision_locked` (409), `invalid_transition` (409), `self_review_forbidden` (403), `reason_required` (422),
`publication_blocked` (422, `details.violations[]`), `unsupported_media` (415), `file_signature_mismatch` (422), `file_too_large` (413),
`signed_url_expired` (403).
