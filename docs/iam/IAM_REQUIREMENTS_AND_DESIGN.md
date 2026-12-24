# IAM — Yêu cầu & Thiết kế chi tiết (G0 + G1)

Nhánh: `feature/iam-user-management` (tách từ `feature/module-4.2-4.4-resource-platform` @ `3684513`).
Người lập: Claude — ORCA v3.5 Coordinator / Architect / Requirements Guardian. Ngày: 2026-11-29.

**Nguồn chính (đã đọc toàn văn):**
- `Bao_cao_Cong_viec_2.2_SRS_Du_lich_thong_minh_FINAL.docx` (SHA-256 bắt đầu `bbad8ec27d232243`) — gọi tắt **SRS**.
- `Bao_cao_Cong_viec_2.3_Kien_truc_tong_the_Du_lich_thong_minh.docx` (SHA-256 bắt đầu `b8c52002cb6f3da1`) — gọi tắt **KT**.
Cả hai nằm ở `docs/` của checkout chính, **chưa được commit** vào Git (giữ nguyên, không sửa).

**Nhãn nguồn:** SRS `[A]` `[B]` `[C]` (SRS §2.1); KT `[SOURCE-CONFIRMED]` `[DERIVED]` `[TECHNICAL-PROPOSAL]` `[OPEN]` (KT bảng quy ước).
Tài liệu này thêm nhãn **`[HUMAN-DIRECTIVE]`** cho quyết định của người chủ trì (prompt 2026-11-29) và **`[IAM-PROPOSAL]`**
cho lựa chọn kỹ thuật của Coordinator chưa có trong SRS/KT.

---

## 0. Đối chiếu số chương với chỉ thị

| Chỉ thị nêu | Thực tế trong SRS | Ghi chú |
|---|---|---|
| Ch.3 mô hình nghiệp vụ, 5 nhóm | §3.1 ACT-01..05, §3.2 tác nhân kỹ thuật [B/C] | khớp |
| Ch.4 FR | §4.1–4.7 | khớp |
| Ch.5 Use Case | §5.1–5.7 | khớp |
| **Ch.7 Business Rules** | **Ch.6** "Danh mục quy tắc nghiệp vụ" | Ch.7 là Yêu cầu dữ liệu. Dùng Ch.6. |
| Ch.8 Ma trận phân quyền | Ch.8 | khớp — **SRS ghi rõ là baseline [C] "cần được duyệt trước khi lập trình"**; chỉ thị Human 2026-11-29 chỉ định dùng làm baseline ⇒ coi là phê duyệt `[HUMAN-DIRECTIVE]`. |
| Ch.11 NFR | Ch.11 | khớp |
| Ch.12 Open Issues | §12.3 OI-01..18 | khớp |
| Ch.15 AC | Ch.15 | khớp |
| Ch.16 RTM | Ch.16 | khớp |
| KT Ch.12 Identity & RBAC | KT §12.1–12.3 (§12.2 chỉ có tiêu đề trong văn bản; bảng/hình không trích được) | dùng SRS Ch.8 làm nội dung ma trận như KT §12 tuyên bố "bám sát 100% Ch.8". |

Toàn bộ mã bắt buộc truy vết (FR-DK-00, FR-ND-00, FR-ADM-01/02/03/07, UC-DK-01/02, UC-ND-01, UC-ADM-01/02/03,
BR-USER-01..04, AC-USR-01..03, NFR-SEC-01..06, NFR-PRV-01) **đều tồn tại** với nội dung như trích ở
`SRS_ARCHITECTURE_COMPLIANCE_MATRIX.md`. Không có mã nào phải đặt lại.

## 1. G0 — Hiện trạng Map-Tour (đã xác minh trong mã)

| Hạng mục | Hiện trạng | Bằng chứng |
|---|---|---|
| Tài khoản người dùng | **Không có** bảng/khái niệm user | `migrations/` 001–021 |
| Xác thực quản trị | 1 khoá chung `ADMIN_IMPORT_KEY` qua header `x-admin-key`, so sánh chuỗi thường | `server/src/middleware/adminAuth.ts` |
| Phạm vi khoá chung | 10 router gắn `router.use(requireAdminKey)` tại `/api`: admin, adminSites, adminHeritageBuildings, adminGeneric, adminKml, adminSurveys (4.1 + 4.3), adminResources (4.4), adminResourceImports, adminResourceExports (4.2), adminApiCatalog | `server/src/routes/*.ts` |
| Ghi nhận người thao tác | chuỗi cố định `'admin'` / `'contributor'`; nhãn UI "Quản trị (khoá chung)" | `survey/surveyService.ts`, `resources/*`, `survey/resourceCategoryAdmin.ts` |
| Có sẵn `request_id` | bảng sự kiện 4.3/4.4 có cột `request_id` | migration 019/020 |
| Frontend | khoá lưu `sessionStorage['map-tour-admin-key']`, cổng `AdminKeyGate`, `ResourceAdminGate` | `src/lib/adminApi.ts` |
| Đóng góp công khai 4.1 | `/api/public/surveys` không cần tài khoản; không có "Tiếp tục bằng mã" | `routes/publicSurveys.ts` |
| Public API | `/api/v1/*` chỉ GET, CORS `*`, 405 cho method khác | `routes/apiV1.ts` |
| Rate limit | bộ nhớ trong tiến trình | `middleware/rateLimit.ts` |
| Hạ tầng | 1 tiến trình Express + PostgreSQL; không Gateway, Kafka, Redis, Elasticsearch | `compose.production.yml` |
| Marketplace (gian hàng, sản phẩm, dịch vụ, tour, booking, payment, review, báo cáo, dataset, model AI) | **Chưa có** | — |

## 2. Mô hình định danh (5 khái niệm tách biệt — chỉ thị §3.3)

```
User Identity ──< Business Role (ROLE_TOURIST | ROLE_RESIDENT | ROLE_GOV_OFFICER)          [bảng user_roles]
      │
      ├──< Tenant Membership ──> Tenant (merchant | tour_operator)                          [tenant_memberships, tenants]
      │        └─ suy ra ROLE_MERCHANT / ROLE_TOUR_OPERATOR khi membership & tenant đều active
      │
      └──< Administrative Grant (admin profile + data scope)                                  [admin_grants, admin_profiles]
               └─ suy ra ROLE_ADMIN khi có ≥1 grant active
```

- **User Identity** `users`: 1 người = 1 tài khoản; email duy nhất (không phân biệt hoa thường); trạng thái `active | locked | deactivated`.
- **Business Role**: đúng 5 nhóm SRS §3.1 (BR-USER-01) + ROLE_ADMIN của KT §4.2. Không có role nghiệp vụ mới.
  - ROLE_TOURIST: tự đăng ký (UC-DK-01).
  - ROLE_RESIDENT: tự đăng ký kèm làng (UC-ND-01, KT RTM "gắn với làng nghề cụ thể"); `verification = self_declared` cho tới khi có quy trình xác minh (OPEN IAM-OI-03).
  - ROLE_MERCHANT / ROLE_TOUR_OPERATOR: **không tự cấp**; chỉ có khi là thành viên active của tenant đã được duyệt (UC-HKD-01 "trạng thái xét duyệt", UC-LH-01 "duyệt nếu áp dụng") — chỉ thị §6.1.
  - ROLE_GOV_OFFICER: chỉ quản trị cấp; phạm vi theo OI-11 (**OPEN**).
- **Administrative Permission**: không gắn với business role (chỉ thị §3.3 "không tự động biến vai trò nghiệp vụ thành quyền quản trị").
- **Tenant Membership**: 1 user có thể thuộc nhiều tenant; quyền chỉ trong tenant đó (BR-MKT-04, AC-MKT-02).
- **Data Scope**: `own | provider | related | tenant | village:<ids> | global` — chi tiết ở `TENANT_SCOPE_POLICY.md`.

## 3. Vai trò quản trị (SRS §3.2 + chỉ thị §3.1–3.2)

ROLE_ADMIN (KT) được chi tiết hoá bằng **hồ sơ quyền quản trị (admin profile)** — không phải role nghiệp vụ mới:

| Profile | Tác nhân SRS | Quyền chính | Ghi chú |
|---|---|---|---|
| `OWNER` | — `[HUMAN-DIRECTIVE]` | mọi quyền của Admin + quản lý tài khoản quản trị, cấp/thu hồi grant, sửa chính sách profile, khoá/thu hồi | hệ thống, không sửa/xoá được; không được mất Owner cuối cùng |
| `SYSTEM_ADMIN` | System Administrator (UC-ADM-01/02/03/05/06/07) | tài khoản người dùng không phải quản trị, business role, tenant, danh mục dùng chung, cấu hình, nhật ký | không cấp được admin grant |
| `CONTENT_MODERATOR` | Content Administrator (UC-ADM-04) | xem + **duyệt (A)** đóng góp 4.1, xác minh/trả lại/lưu trữ tài nguyên 4.4 | không tạo/sửa dữ liệu |
| `DATA_EDITOR` | Data Administrator (cán bộ nhập liệu) | tạo/sửa làng-điểm-công trình-tài nguyên-media, nhập/xuất | **không A, không P** (chỉ thị §3.1) |
| `DATA_AI_OPERATOR` | Data/AI Operator (UC-ADM-09/10) | dataset/model VCU | **dự phòng** — chưa có chức năng dataset/model (ARCHITECTURE GAP) |

Owner có thể tạo profile tuỳ biến (UC-ADM-02) và chỉnh quyền của profile không phải hệ thống (UC-ADM-03), **trong giới hạn
cột Admin của SRS Ch.8** — không vượt được. Profile đang được dùng chỉ được lưu trữ, không xoá (UC-ADM-02 ngoại lệ).

## 4. Luồng chức năng

| Luồng | Endpoint | UC |
|---|---|---|
| Đăng ký du khách | `POST /api/v1/auth/register` `{accountType:"tourist"}` | UC-DK-01 |
| Đăng ký người dân | `POST /api/v1/auth/register` `{accountType:"resident", villageSlug}` | UC-ND-01 |
| Đăng nhập | `POST /api/v1/auth/login` | UC-DK-02 |
| Làm mới phiên | `POST /api/v1/auth/refresh` (cookie + CSRF) | — |
| Đăng xuất | `POST /api/v1/auth/logout` | — |
| Hồ sơ / đổi mật khẩu / phiên của tôi | `/api/v1/users/me…` | FR-DK-00, FR-ND-00 |
| Đăng ký hộ kinh doanh / đơn vị lữ hành | `POST /api/v1/tenants` (tạo tenant `pending`) | UC-HKD-01, UC-LH-01 |
| Quản trị người dùng | `/api/v1/users…` | UC-ADM-01 |
| Quản lý vai trò / profile | `/api/v1/roles`, `/api/v1/admin-profiles…` | UC-ADM-02 |
| Quản lý quyền & phạm vi | `/api/v1/users/:id/admin-grants…`, `/api/v1/admin-profiles/:code/permissions` | UC-ADM-03 |
| Duyệt tenant, thành viên tenant | `/api/v1/tenants/:id/decision`, `/api/v1/tenants/:id/members…` | UC-HKD-01, FR-HKD-12 |
| Nhật ký | `GET /api/v1/audit-events` | UC-ADM-07 |

Hợp đồng chi tiết: `AUTHENTICATION_AND_JWT_ARCHITECTURE.md` §5 và OpenAPI sinh từ `apiCatalog/registry.ts`.

## 5. Thiết kế CSDL — migration `022_identity_access.sql` (chỉ mở rộng)

- `users(id uuid PK, email text, email_normalized text UNIQUE, full_name, phone NULL, password_hash, status CHECK(active|locked|deactivated),
  status_reason, failed_login_count, locked_until, password_changed_at, last_login_at, created_at, updated_at, revision)`.
- `user_roles(user_id, role_code CHECK(ROLE_TOURIST|ROLE_RESIDENT|ROLE_GOV_OFFICER), village_id NULL (resident), verification,
  status CHECK(active|revoked), granted_by NULL, granted_at, revoked_at, revoked_by)` — partial UNIQUE (user_id, role_code) WHERE active.
- `admin_profiles(code PK, name, description, is_system, status active|archived, revision)` + `admin_profile_permissions(profile_code, permission)`.
- `admin_grants(id, user_id, profile_code, scope_type CHECK(global|village), scope_village_ids uuid[] , status active|revoked,
  granted_by, granted_at, revoked_by, revoked_at, reason)`.
- `tenants(id, kind CHECK(merchant|tour_operator), name, village_id NULL, contact, status CHECK(pending|active|rejected|suspended),
  decision_note, decided_by, decided_at, created_by, created_at, updated_at, revision)`.
- `tenant_memberships(tenant_id, user_id, member_role CHECK(owner|manager|collaborator), status CHECK(pending|active|revoked), …)`.
- `auth_sessions(id uuid PK, user_id, refresh_token_hash UNIQUE, family_id, status active|revoked|rotated, created_at, last_used_at,
  idle_expires_at, absolute_expires_at, revoked_at, revoked_reason, revoked_by, ip, user_agent)`.
- `iam_audit_events(id bigserial, occurred_at timestamptz default now(), actor_user_id NULL, actor_kind CHECK(user|legacy_key|anonymous|system),
  actor_label, action, target_type, target_id, outcome CHECK(success|denied|failed), http_method, route, status_code,
  correlation_id, ip, before jsonb, after jsonb, detail jsonb)` + trigger **chặn UPDATE/DELETE/TRUNCATE** (append-only).
- Cột mới `survey_records.contributor_user_id NULL REFERENCES users ON DELETE SET NULL` (đóng góp của người đã đăng nhập; V-own).
- Không đổi kiểu/ràng buộc cột cũ; không xoá dữ liệu. Rollback viết ở `IAM_HANDOVER.md`.

## 6. Mô hình đe doạ (STRIDE rút gọn)

| Mối đe doạ | Biện pháp | Test |
|---|---|---|
| Giả mạo danh tính: JWT giả, đổi `alg`, `alg:none`, khoá khác | `jose.jwtVerify` với khoá công khai Ed25519 cố định, `algorithms:['EdDSA']`, kiểm iss/aud/typ/exp/nbf | SEC-JWT-* |
| Giả mạo header `X-User-Id/X-Tenant-Id/X-User-Roles` | gateway-context xoá mọi header này từ client trước mọi router | SEC-HDR-* |
| Brute-force / credential stuffing | giới hạn theo IP + theo tài khoản, khoá tạm thời, phản hồi chung, so sánh băm giả cho email không tồn tại | SEC-BF-* |
| Đánh cắp refresh token | cookie `HttpOnly; SameSite=Strict; Path=/api/v1/auth`, băm SHA-256 trong CSDL, xoay vòng, phát hiện dùng lại ⇒ thu hồi cả họ | SEC-RT-* |
| CSRF | API dùng Bearer (không cookie); endpoint dùng cookie yêu cầu double-submit `X-CSRF-Token` + kiểm Origin | SEC-CSRF-* |
| Leo thang đặc quyền | chỉ OWNER cấp grant; không ai tự cấp; profile tuỳ biến không vượt cột Admin; người đăng ký không tự lấy MERCHANT/ADMIN | SEC-PRIV-* |
| Mất Owner | chặn khoá/vô hiệu/thu hồi Owner active cuối cùng; chặn tự khoá | SEC-OWN-* |
| IDOR / chéo tenant | quyền kiểm tại backend theo tham số đường dẫn + membership; tenant id từ client không bao giờ là căn cứ | SEC-IDOR-*, SEC-TEN-* |
| Khoá chung bypass | `AUTH_LEGACY_ADMIN_KEY=disabled` ⇒ mọi `x-admin-key` bị 401; khi bật, khoá **không** chạm được IAM; Bearer luôn ưu tiên | SEC-LEG-* |
| Lộ dữ liệu cá nhân | DTO tách: công khai / tự xem / quản trị có quyền `iam.user.V`; moderator không thấy email/điện thoại | SEC-PRV-* |
| Sửa nhật ký | trigger append-only; không có API sửa/xoá | SEC-AUD-* |
| Thu hồi chậm | mỗi request xác thực đọc session + user + grant từ CSDL ⇒ khoá/thu hồi có hiệu lực ngay, không chờ hết hạn JWT | SEC-REV-* |

## 7. Atomic Tasks

| AT | Gate | Nội dung | Lớp |
|---|---|---|---|
| AT-IAM-01 | G2 | migration 022, mật khẩu Argon2id, khoá & JWT, auth API, phiên, gateway-context, chống brute-force, audit append-only, CLI bootstrap Owner, dev-local | ENGINEERING_CRITICAL |
| AT-IAM-02 | G2/G3/G5 | danh mục quyền, PEP (`authenticate` + `requirePermission` + scope resolver), thay `requireAdminKey` ở 10 router, phạm vi làng cho 4.1/4.4/xuất, audit thao tác đặc quyền, chế độ khoá chung | ENGINEERING_CRITICAL |
| AT-IAM-03 | G2/G3/G5 | API quản trị người dùng, vai trò, profile, grant, tenant + thành viên, nhật ký; đóng góp của tôi (4.1); cập nhật API Catalog | ENGINEERING_CRITICAL |
| AT-IAM-04 | G4 | Giao diện: đăng nhập, đăng ký, tài khoản, quản trị người dùng/tenant/profile/nhật ký, điều hướng theo vai trò, Bearer cho mọi trang admin, E2E + ảnh 6 cỡ màn hình | ENGINEERING_CRITICAL |
| — | G6/G7 | Coordinator tự viết probe bảo mật độc lập + chạy hồi quy | Claude |

Dependency mới (phải có lý do, chỉ thị §5.2 "không tự tạo thuật toán"): `jose` (JWS/JWT chuẩn), `argon2` (Argon2id, binding thư viện tham chiếu).
