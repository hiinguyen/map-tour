# Ma trận Vai trò – Quyền (thực thi)

Baseline: **SRS 2.2 Chương 8** (baseline [C], phê duyệt dùng làm baseline theo chỉ thị Human 2026-11-29).
KT 2.3 §12.1: RBAC + Scoped ABAC; §12.3: PEP 2 tầng. Nguồn sự thật trong mã: `map-tour/server/src/iam/permissionCatalog.ts`
(test `permissionCatalog.test.ts` đối chiếu từng ô dưới đây — sửa bảng này thì phải sửa test).

## 1. Bảng gốc SRS Ch.8 (nguyên văn)

Ký hiệu: V-View, C-Create, U-Update, A-Approve, P-Publish, E-Export; "own" = dữ liệu thuộc phạm vi người dùng/tenant; `*` = Open Issue.

| Đối tượng | Du khách | Người dân | Hộ KD | Lữ hành | Cơ quan QL | Admin |
|---|---|---|---|---|---|---|
| Hồ sơ cá nhân | VCU | VCU | VCU | VCU | VCU | VU |
| Làng | V | V | V | V | V | VCUA |
| Tài nguyên công khai | V | V | V | V | V | VCUAP |
| Đóng góp tài nguyên | C/V-own | C/V-own | C/V-own |  |  | VA |
| Media công khai | V | V | V | V | V | VCUAP |
| Gian hàng | V | V/C* | VCU-own | V | V | VCUA |
| Sản phẩm | V | C* | VCU-own | V | V | VCUA |
| Dịch vụ | V | C* | VCU-own | V | V | VCUA |
| Tour | V | V | V | VCUP-own | V | VCUA |
| Booking | C/V-own |  | V-provider | V-provider | V* | V |
| Payment | C/V-own |  | V-related | V-related |  | V |
| Review | CV | V | V-related | V-related | V* | VA |
| Dự báo/khuyến nghị | V* | V | V | V | V | V |
| Đánh giá tiềm năng |  |  |  |  | VE | V |
| Báo cáo giao dịch |  | V-own | V-own | V-own | VE* | VE |
| Dataset AI |  |  |  |  | V* | VCU |
| Model AI |  |  |  |  | V* | VCU |
| Cấu hình hệ thống |  |  |  |  |  | VCU |

## 2. Mã quyền

Dạng `<object>.<action>[@scope]`. Object ↔ dòng SRS:

| Object | Dòng SRS | Có chức năng trong Map-Tour? |
|---|---|---|
| `profile` | Hồ sơ cá nhân | **Có** (AT-IAM-01/03) |
| `village` | Làng | **Có** (làng, điểm, công trình — sửa qua `/api/admin/villages|sites|heritage-buildings`) |
| `resource` | Tài nguyên công khai | **Có** (4.4 + điểm/công trình/đối tượng chung) |
| `contribution` | Đóng góp tài nguyên | **Có** (4.1 phiếu đóng góp) |
| `media` | Media công khai | **Có** |
| `store`, `product`, `service`, `tour`, `booking`, `payment`, `review` | 7 dòng thương mại | **Chưa** — mã quyền được khai báo, **không có endpoint** (ARCHITECTURE GAP G-07) |
| `forecast`, `assessment`, `txn_report`, `dataset`, `ai_model` | 5 dòng AI/báo cáo | **Chưa** — khai báo, không endpoint |
| `config` | Cấu hình hệ thống | Một phần (xem/sửa chính sách profile) |
| `category` | (UC-ADM-05 danh mục dùng chung — không có dòng riêng trong Ch.8) `[DERIVED]` | **Có** (4.3) |
| `tenant` | (Gian hàng / đơn vị lữ hành — hồ sơ tenant) | **Có** (khung tenant, không có sản phẩm) |
| `iam_user`, `iam_role`, `iam_grant`, `iam_profile`, `audit` | FR-ADM-01/02/03/07 (quyền kỹ thuật, chỉ thị §4.1 cho phép) | **Có** |
| `api_catalog` | Danh mục API 4.2 | **Có** |

Phạm vi: `public` (không cần đăng nhập), `own`, `provider`, `related`, `tenant`, `village`, `global`. Chi tiết: `TENANT_SCOPE_POLICY.md`.

## 3. Vai trò nghiệp vụ → quyền đang thực thi

| Role | Quyền thực thi (Map-Tour hiện có) | Ô `*` / chưa có chức năng |
|---|---|---|
| Ẩn danh (chưa đăng nhập) | `village.V@public`, `resource.V@public`, `media.V@public`, `contribution.C` (luồng 4.1 không bắt buộc tài khoản — quyết định Module 4.1) | — |
| ROLE_TOURIST | + `profile.VCU@own`, `contribution.C`, `contribution.V@own` | booking/payment/review/forecast: chưa có |
| ROLE_RESIDENT | + `profile.VCU@own`, `contribution.C`, `contribution.V@own` | Gian hàng V/C*, Sản phẩm/Dịch vụ C*: **OPEN (OI-02/03)** — không cấp |
| ROLE_MERCHANT | + `profile.VCU@own`, `contribution.C`, `contribution.V@own`, `tenant.V@tenant`, `tenant.U@tenant` (chỉ owner/manager của tenant) | store/product/service VCU-own: khung tenant có, đối tượng chưa có |
| ROLE_TOUR_OPERATOR | + `profile.VCU@own`, `tenant.V@tenant`, `tenant.U@tenant` | tour VCUP-own: chưa có. Không có quyền đóng góp gắn tài khoản (ô trống) — vẫn đóng góp ẩn danh được như mọi khách |
| ROLE_GOV_OFFICER | + `profile.VCU@own`; dữ liệu công khai như mọi người | Booking V*, Review V*, Báo cáo VE*, Dataset/Model V*: **OPEN (OI-11)** — **không cấp**; không xem dữ liệu cá nhân |

## 4. Hồ sơ quản trị (ROLE_ADMIN) → quyền

Ràng buộc trần: hợp các quyền nghiệp vụ của mọi profile ⊆ cột **Admin** của Ch.8 ∪ quyền kỹ thuật IAM, trừ 2 ngoại lệ có ghi
quyết định (AD-02, AD-03).

| Quyền | OWNER | SYSTEM_ADMIN | CONTENT_MODERATOR | DATA_EDITOR | DATA_AI_OPERATOR |
|---|---|---|---|---|---|
| `village.V` / `.C` / `.U` / `.A` | V C U A | V | V | V C U | — |
| `resource.V` / `.C` / `.U` / `.A` / `.P` | V C U A P¹ | V | V A | V C U | — |
| `resource.E` (xuất Excel 4.2) — AD-03 | ✓ | — | — | ✓ | — |
| `media.V` / `.C` / `.U` / `.A` / `.P` | V C U A P¹ | V | V A | V C U | — |
| `contribution.V` / `.U` (AD-02) / `.A` | V U A | V | V A | V U | — |
| `category.V` / `.C` / `.U` | V C U | V C U | V | V | — |
| `iam_user.V` / `.U` (người không phải quản trị) | V U | V U | — | — | — |
| `iam_user.U` cho tài khoản quản trị | ✓ | — | — | — | — |
| `iam_role.V` / `.U` (gán/thu hồi role nghiệp vụ) | V U | V U | — | — | — |
| `iam_grant.V` / `.C` / `.U` (cấp/thu hồi quyền quản trị) | V C U | V | — | — | — |
| `iam_profile.V` / `.C` / `.U` (UC-ADM-02/03) | V C U | V | — | — | — |
| `tenant.V` / `.A` / `.U` (duyệt, đình chỉ, thành viên) | V A U | V A U | — | — | — |
| `audit.V` | ✓ | ✓ | — | — | — |
| `config.V` / `.C` / `.U` | V C U | V C U | — | — | — |
| `api_catalog.V` | ✓ | ✓ | ✓ | ✓ | — |
| `dataset.VCU`, `ai_model.VCU` | ✓ | — | — | — | ✓ (không có endpoint) |

¹ `P` (công bố) được khai báo nhưng **không có endpoint công bố** — 4.4 "Công bố" BLOCKED chờ quy tắc công bố; không tự động công bố.

**Khoá chung (chế độ chuyển tiếp, khi `AUTH_LEGACY_ADMIN_KEY=enabled`)** = hợp quyền DATA_EDITOR ∪ CONTENT_MODERATOR ∪
`category.C/U` @global — tức đúng năng lực khoá có hôm nay trên các route cũ; **không bao giờ** có `iam_*`, `tenant.*`,
`audit.V`, `config.*`. Khi `disabled` ⇒ khoá bị từ chối hoàn toàn.

## 5. Route hiện có → quyền yêu cầu (PEP tầng dịch vụ)

Mọi route `/api/admin/*` cũ yêu cầu principal đã xác thực + quyền dưới đây. Cột "Phạm vi làng" = grant phạm vi `village`
được phép dùng; nếu "—" thì cần grant `global`.

| Router | Route | Quyền | Phạm vi làng |
|---|---|---|---|
| admin | `PATCH /admin/villages/:id`, `DELETE /admin/villages/:id/cover-image` | `village.U` | ✓ (:id) |
| admin | `POST /admin/import/parse`, `/admin/import/commit` (Excel phiếu làng) | `village.C` + `resource.C` | — |
| adminSites | `GET /admin/villages/:villageId/sites` | `village.V` | ✓ |
| adminSites | `PATCH /admin/sites/:id`, boundary preview/delete, xoá ảnh | `village.U` | ✓ (làng của site) |
| adminHeritageBuildings | `GET /admin/villages/:villageId/heritage-buildings` | `village.V` | ✓ |
| adminHeritageBuildings | `PATCH /admin/heritage-buildings/:id` | `village.U` | ✓ (làng của công trình) |
| adminGeneric | `GET /admin/generic-entities`, `GET /admin/generic/:key` | `resource.V` | — |
| adminGeneric | `PATCH /admin/generic/:key/:id` | `resource.U` | — |
| adminGeneric | `PATCH/DELETE /admin/media/:id` | `media.U` | — |
| adminKml | `POST /admin/import/kml/parse|commit` | `village.U` | — |
| adminSurveys | `GET /admin/surveys`, `/:id`, `/forms`, `/:id/link-options`, media file | `contribution.V` | ✓ (lọc/kiểm làng của phiếu) |
| adminSurveys | `PUT /admin/surveys/:id`, `PUT …/categories`, `DELETE …/media/:mediaId` | `contribution.U` | ✓ |
| adminSurveys | `POST /admin/surveys/:id/review` (approve/return/reject) | `contribution.A` | ✓ |
| adminSurveys | `GET /admin/resource-categories`, `…/events`, `…/impact` | `category.V` | — |
| adminSurveys | `POST/PATCH /admin/resource-categories…`, deactivate/reactivate | `category.C` / `category.U` | — |
| adminResources | `GET /admin/resources`, `/:id`, `/:id/events`, `/duplicates`, `/unregistered`, media file | `resource.V` | ✓ (lọc ép buộc) |
| adminResources | `POST /admin/resources`, `/register` | `resource.C` | ✓ (làng của bản ghi) |
| adminResources | `PATCH /:id`, `PUT categories|cover`, `POST|DELETE surveys`, media upload/xoá | `resource.U` | ✓ |
| adminResources | `POST /:id/status` `submit` | `resource.U` | ✓ |
| adminResources | `POST /:id/status` `return|verify|archive|restore` | `resource.A` | ✓ |
| adminResourceImports | mẫu Excel (`GET /admin/resource-templates…`) | `resource.V` | ✓ |
| adminResourceImports | lô nhập (upload, xem, commit, cancel) | `resource.C` | — |
| adminResourceExports | `GET /admin/resource-exports.xlsx` | `resource.E` | ✓ (bộ lọc làng bị ép) |
| adminApiCatalog | `GET /admin/api-catalog.*`, `/admin/openapi.json` | `api_catalog.V` | ✓ |

Route đóng góp công khai `/api/public/surveys/*` và `/api/v1/*` công khai: **không đổi** (không cần đăng nhập).

## 6. Quyết định kiến trúc liên quan

- **AD-01** Business role MERCHANT/TOUR_OPERATOR được suy ra từ membership tenant đã duyệt, không lưu trực tiếp.
- **AD-02** `contribution.U` cho DATA_EDITOR/OWNER: Ch.8 ghi Admin "VA" cho Đóng góp, nhưng Module 4.1 đã nghiệm thu cho phép
  quản trị chỉnh nội dung phiếu trước khi duyệt. Giữ hành vi 4.1, tách quyền U khỏi A. **Cần Human xác nhận** (IAM-OI-06).
- **AD-03** `resource.E`: Ch.8 không ghi E cho Tài nguyên ở cột Admin; Module 4.2 (xuất Excel) đã được giao và nghiệm thu.
  Cấp cho DATA_EDITOR/OWNER, không cấp cho Cơ quan QL (OI-11). **Cần Human xác nhận** (IAM-OI-07).
