Cập nhật nghiệm thu 2026-11-29 @ `09bcdef` — bằng chứng: `SECURITY_TEST_REPORT.md`.

# Ma trận tuân thủ SRS 2.2 & Kiến trúc 2.3 — IAM

`SRS Requirement → Use Case → Architecture Component → API → Database → UI → Test → Status`

Trạng thái: **PLANNED** (chưa làm) · **LIVE** (chạy thật trên local, có test) · **PARTIAL** · **GAP** (kiến trúc mục tiêu chưa có) ·
**OPEN** (chờ quyết định nghiệp vụ). Cập nhật ở mỗi lần nghiệm thu AT.

## 1. Mã bắt buộc

| Mã (mức) | Nội dung gốc | UC | Thành phần KT | API | CSDL | UI | Test | Trạng thái |
|---|---|---|---|---|---|---|---|---|
| FR-DK-00 (B) | Đăng ký và đăng nhập tài khoản du khách | UC-DK-01, UC-DK-02 | Quản lý người dùng (KT §3.4 #12); JWT (KT RTM "cấp JWT token") | `POST /api/v1/auth/register|login|refresh|logout` | users, user_roles, auth_sessions | `/dang-ky`, `/dang-nhap` | auth.int, e2e iam | LIVE |
| FR-ND-00 (B) | Đăng ký tài khoản và thiết lập hồ sơ người dân địa phương | UC-ND-01 | Quản lý người dùng; "gắn với làng nghề" (KT RTM) | `register {accountType:resident, villageSlug}`, `PATCH /users/me` | user_roles.village_id | `/dang-ky`, `/tai-khoan` | auth.int | LIVE (làng tự khai — IAM-OI-03) |
| FR-ADM-01 (B) | Quản lý tài khoản người dùng | UC-ADM-01 | Quản lý người dùng | `GET /api/v1/users`, `/:id`, `POST /:id/status` | users, iam_audit_events | `/admin/users` | users.int, governance_probe, e2e iam | LIVE |
| FR-ADM-02 (C) | Quản lý vai trò | UC-ADM-02 | RBAC (KT §12.1) | `GET /api/v1/roles`, `/api/v1/admin-profiles…` | admin_profiles | `/admin/roles` | grants.int, governance_probe | LIVE |
| FR-ADM-03 (C) | Quản lý quyền và phạm vi dữ liệu | UC-ADM-03 | Scoped ABAC (KT §12.1–12.3) | `/api/v1/users/:id/admin-grants`, `/roles`, `/admin-profiles/:code/permissions` | admin_grants, admin_profile_permissions, user_roles | `/admin/users/:id` | authorize.test, grants.int, scope.int | LIVE |
| FR-ADM-07 (C) | Theo dõi nhật ký hoạt động quan trọng | UC-ADM-07 | Audit (KT §13.2 — Immutable Audit Log; KT RTM "REST / Elasticsearch") | `GET /api/v1/audit-events` | iam_audit_events (append-only) | `/admin/audit` | adminAudit.int, auditQuery.int | LIVE (PostgreSQL append-only; Elasticsearch = GAP G-05) |
| UC-DK-01 | Đăng ký: trùng/không hợp lệ → từ chối; "dữ liệu lỗi không được ghi nhận" | — | | register | | | auth.int, p4 | LIVE — **khác baseline theo CR-IAM-01** (trùng email ⇒ 202 chung, tài khoản cũ không đổi) |
| UC-DK-02 | Đăng nhập: "xác thực → xác định vai trò/quyền → tạo phiên"; sai/khoá → từ chối | — | | login | auth_sessions | | | LIVE |
| UC-ND-01 | "Đăng ký → kiểm tra → tạo tài khoản/hồ sơ → phân vai trò"; "Tạo đúng vai trò và quyền" | — | | register | | | | LIVE |
| UC-ADM-01 | "Tìm → xem → cập nhật/khoá/mở → lưu audit" | — | | users | | | | LIVE |
| UC-ADM-02 | "Role đang được dùng → không xoá gây mất quyền; archive" | — | | admin-profiles | | | | LIVE |
| UC-ADM-03 | "Cấu hình nguy hiểm → cảnh báo theo chính sách"; "Quyền có hiệu lực nhất quán" | — | | admin-profiles, grants | | | | LIVE |
| BR-USER-01 (A) | Hệ thống duy trì 5 nhóm người dùng nghiệp vụ chính | | | | CHECK role_code | | permissionCatalog.test | LIVE |
| BR-USER-02 (A) | Người dân/hộ GĐ cung cấp; du khách sử dụng; lữ hành vai trò kép | | tenant merchant/tour_operator | tenants | tenants | | tenants.int | LIVE |
| BR-USER-03 (C) | Quyền truy cập phụ thuộc vai trò và phạm vi dữ liệu | | PEP KT §12.3 | mọi route bảo vệ | | | authorize.test, routeMatrix.int, route_matrix_probe | LIVE |
| BR-USER-04 (C) | Chỉ thay đổi dữ liệu thuộc phạm vi được phân quyền | | | | | | scope.int | LIVE |
| AC-USR-01 | Xác định đúng vai trò/quyền sau đăng nhập | | | `/users/me` | | | | LIVE |
| AC-USR-02 | Người không có quyền không truy cập chức năng/dữ liệu được bảo vệ | | | | | UI-12 | routeMatrix.int, route_matrix_probe | LIVE |
| AC-USR-03 | Scope/ownership áp dụng cho own/provider/organization | | | | | | scope.int, tenants.int | PARTIAL (own/tenant/village LIVE; provider/related: GAP G-07) |
| NFR-SEC-01 (A/C) | Xác thực trước khi truy cập chức năng được bảo vệ | | KT §13.1; + MFA TOTP cho quản trị (AD-IAM-05) | | user_mfa_factors, auth_mfa_challenges | `/tai-khoan/bao-mat` | mfa.int, adminSession.int, p4 | LIVE |
| NFR-SEC-02 (A/C) | Phân quyền theo vai trò và phạm vi dữ liệu | | | | | | | LIVE |
| NFR-SEC-03 (C) | Thông tin bí mật xác thực không lưu dạng rõ | | KT §13.1 Argon2id | | password_hash, refresh_token_hash | | passwords.test | LIVE |
| NFR-SEC-04 (C) | Dữ liệu truyền qua mạng ở môi trường triển khai được bảo vệ | | KT §13.1 TLS 1.3 | | | | — | GAP G-03 (cookie Secure sẵn sàng; TLS do triển khai) |
| NFR-SEC-05 (A) | Riêng tư dữ liệu du khách và người dân | | KT §13.1 | | | | privacy.int | LIVE |
| NFR-SEC-06 (C) | Audit thao tác quản trị và thay đổi quan trọng | | KT §13.2 | | iam_audit_events | | adminAudit.int | LIVE |
| NFR-PRV-01 (A/C) | Dữ liệu cá nhân chỉ dùng/hiển thị theo quyền/phạm vi | | | | | | privacy.int | LIVE |

## 2. Mã liên quan (scope, tenant, tài khoản)

| Mã | Nội dung gốc (rút gọn) | Ánh xạ | Trạng thái |
|---|---|---|---|
| FR-HKD-01 (A), UC-HKD-01 | Đăng ký tham gia sàn kinh doanh; "trạng thái xét duyệt nếu áp dụng" | `POST /api/v1/tenants {kind:merchant}` → pending → duyệt | LIVE |
| UC-HKD-02, BR-MKT-01 | Gian hàng gắn chủ sở hữu | tenant.owner membership; đối tượng Store | khung tenant LIVE; Store GAP G-07 |
| FR-HKD-12 (B), BR-MKT-04, AC-MKT-02 | Thành viên gian hàng multi-tenant; tách dữ liệu tenant | `/api/v1/tenants/:id/members` | LIVE |
| FR-LH-01 (A), FR-LH-02 (B), UC-LH-01 | Đăng ký/hồ sơ đơn vị lữ hành; "duyệt nếu áp dụng" | `POST /api/v1/tenants {kind:tour_operator}` | LIVE |
| FR-ND-03 (C) | Theo dõi trạng thái nội dung đã đóng góp | `GET /api/v1/users/me/contributions` | LIVE |
| FR-QL-09 (B), OI-11 | Theo dõi theo phạm vi quản lý | `/api/v1/gov/tenants` theo địa bàn phân công (AD-IAM-04); tổ chức đã duyệt, không dữ liệu liên hệ | PARTIAL — chưa có "hoạt động chuỗi cung cấp" (G-07) |
| FR-ADM-04 (C), UC-ADM-04, BR-RES-03 | Kiểm duyệt nội dung | `contribution.A`, `resource.A` (CONTENT_MODERATOR) | LIVE |
| FR-ADM-05 (C), UC-ADM-05 | Danh mục dùng chung | `category.*` (4.3) | LIVE |
| FR-ADM-06 (B/C), UC-ADM-06 | Cấu hình hệ thống, "thay đổi được truy vết" | `config.*` = chính sách profile | PARTIAL |
| UI-12 (C) | UI và backend nhất quán về quyền | menu/nút theo `/users/me.permissions`; backend quyết định | LIVE |
| AC-SEC-01 | Dữ liệu riêng tư chỉ theo quyền | §6 TENANT_SCOPE_POLICY | LIVE |
| DQ-10 | Thay đổi quan trọng lưu thời gian & chủ thể | iam_audit_events + correlation id ↔ request_id 4.3/4.4 | LIVE |
| CT-03 (B), ADR-02 | Microservices + API Gateway | mô-đun IAM trong Express | GAP G-01 |

## 3. Kiến trúc mục tiêu chưa triển khai (ARCHITECTURE GAP)

| Mã | Thành phần KT | Hiện thực | Lý do |
|---|---|---|---|
| G-01 | API Gateway độc lập, PEP biên, tiêm header nội bộ, mTLS (KT §4, §12.3, §13.1, ADR-02) | middleware Express tương đương; không tin header | chỉ thị §5.4 |
| G-02 | Rate limit Redis token bucket (KT §4.2.3) | bộ nhớ trong tiến trình | chỉ thị §5.4 không tự cài Redis |
| G-03 | TLS 1.3 biên (NFR-SEC-04) | cookie Secure, HSTS chờ proxy | cấu hình triển khai |
| G-04 | Circuit breaker | không | 1 tiến trình |
| G-05 | Immutable audit tập trung, Kafka, Elasticsearch/OpenSearch (KT §13.2, RTM FR-ADM-07) | bảng PostgreSQL append-only bằng trigger | chỉ thị §7 |
| G-06 | Quản lý khoá bí mật (KT §13.1 "công cụ quản trị khoá") | tệp PEM 0600 qua biến môi trường | chưa có vault |
| G-07 | Đối tượng thương mại Store/Product/Service/Tour/Booking/Payment/Review, Report, Dataset/Model | mã quyền khai báo, không endpoint | ngoài phạm vi Map-Tour hiện tại |
| G-08 | Notification Service (email kích hoạt tài khoản — KT §3.4) | không xác minh email | chưa có hạ tầng gửi thư |
| G-09 | OpenTelemetry trace_id | `X-Correlation-Id` | — |
| G-10 | Mobile apps (KT §9.2) | Web responsive | — |

## 4. Vấn đề mở / đã đóng

Điểm khác baseline: `CHANGE_REQUESTS_AND_DECISIONS.md` (CR-IAM-01..03, AD-IAM-04..06).

| Mã | Vấn đề | Cách xử lý tạm |
|---|---|---|
| OI-01, OI-10 | Ai kiểm duyệt / xác thực dữ liệu di sản | profile CONTENT_MODERATOR do Owner cấp; người cụ thể do Human chỉ định |
| OI-02, OI-03 | Điều kiện duyệt gian hàng / sản phẩm | tenant `pending` → duyệt thủ công `tenant.A`; không duyệt sản phẩm (chưa có) |
| OI-11 | Phạm vi dữ liệu cơ quan quản lý | **ĐÃ ĐÓNG 2026-11-30 — AD-IAM-04**: địa bàn làng phân công tường minh; chưa phân công = công khai |
| IAM-OI-01 | Xác minh email/điện thoại khi đăng ký (G-08) | chưa xác minh; cờ `email_verified=false` |
| IAM-OI-02 | Đăng ký trùng email | **ĐÃ ĐÓNG — CR-IAM-01**: 202 chung, không báo trùng; đăng ký mặc định đóng trên production |
| IAM-OI-03 | Xác minh tư cách người dân địa phương | `self_declared` |
| IAM-OI-04 | Thời hạn phiên, MFA cho quản trị | **ĐÃ ĐÓNG — AD-IAM-05**: TOTP bắt buộc cho quản trị; phiên quản trị 30 phút / 8 giờ; access 10 phút |
| IAM-OI-05 | Owner production | **ĐÃ ĐÓNG (quy trình) — AD-IAM-06**: chủ dự án tự chạy CLI; chưa tạo; `RELEASE_AND_ROLLBACK_PLAN.md` §4 |
| IAM-OI-06 | AD-02 hiệu đính đóng góp | **ĐÃ ĐÓNG — CR-IAM-02**: chỉ CONTENT_MODERATOR/OWNER; DATA_EDITOR không |
| IAM-OI-07 | AD-03 xuất Excel tài nguyên | **ĐÃ ĐÓNG — CR-IAM-03**: OWNER/DATA_EDITOR, phạm vi làng, không dữ liệu hạn chế |
| IAM-OI-08 | Lưu trữ / xoá tài khoản (quyền được quên) | chỉ `deactivated`, không xoá vật lý |
