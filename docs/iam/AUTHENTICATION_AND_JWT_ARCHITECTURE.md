# Kiến trúc Xác thực & JWT

Căn cứ: KT §4.2.2 (JWT Bearer, xác minh chữ ký bằng **public key của dịch vụ IAM**, truyền ngữ cảnh), KT §13.1 (Argon2id/BCrypt + salt;
TLS 1.3), NFR-SEC-01/03/04, UC-DK-02 ("xác thực → xác định vai trò/quyền → tạo phiên"). Thông số cụ thể (thời hạn, thuật toán, cookie)
**không có trong SRS/KT** ⇒ `[IAM-PROPOSAL]`, có thể điều chỉnh qua biến môi trường.

## 1. Thành phần (trong tiến trình Express hiện tại)

```
map-tour/server/src/iam/
  passwords.ts        Argon2id (thư viện `argon2`), chính sách mật khẩu
  keys.ts             nạp/sinh cặp khoá Ed25519, JWKS
  tokens.ts           ký/xác minh access token (thư viện `jose`)
  sessions.ts         auth_sessions: tạo, xoay vòng refresh, phát hiện dùng lại, thu hồi
  identityService.ts  đăng ký, đăng nhập, hồ sơ, đổi mật khẩu
  principal.ts        nạp principal (user + roles + grants + memberships) từ CSDL mỗi request
  audit.ts            ghi iam_audit_events (append-only)
  permissionCatalog.ts, authorize.ts   (AT-IAM-02)
  routes/auth.ts, routes/users.ts, routes/tenants.ts, routes/adminProfiles.ts, routes/audit.ts
middleware/gatewayContext.ts  xoá header danh tính giả, correlation id
middleware/authenticate.ts    Bearer JWT | khoá chung (chuyển tiếp)
```

## 2. Mật khẩu

- Argon2id, `memoryCost 19456 KiB, timeCost 2, parallelism 1` (mức tối thiểu OWASP), salt ngẫu nhiên do thư viện sinh.
- Chính sách: 10–128 ký tự; không trùng email; không nằm trong danh sách mật khẩu phổ biến nhúng sẵn; chuẩn hoá NFKC.
- Không bao giờ log/trả mật khẩu hoặc băm. Đổi mật khẩu cần mật khẩu cũ và **thu hồi mọi phiên khác**.
- Email không tồn tại ⇒ vẫn chạy `argon2.verify` với băm giả (chống dò tài khoản theo thời gian).

## 3. Access token (JWT)

| Trường | Giá trị |
|---|---|
| Header | `alg: EdDSA` (Ed25519), `typ: at+jwt`, `kid` |
| `iss` | `AUTH_JWT_ISSUER` (mặc định `map-tour-iam`) |
| `aud` | `AUTH_JWT_AUDIENCE` (mặc định `map-tour-api`) |
| `sub` | user id (UUID) |
| `sid` | session id (để thu hồi) |
| `roles` | danh sách ROLE_* tại thời điểm cấp (chỉ để hiển thị/định tuyến) |
| `iat`, `nbf`, `exp`, `jti` | thời hạn `AUTH_ACCESS_TTL_SECONDS` (mặc định **600 s**) |

Xác minh: `jose.jwtVerify(token, publicKey, { algorithms: ['EdDSA'], issuer, audience, typ: 'at+jwt', clockTolerance: 30 })`.
Sau khi chữ ký hợp lệ, backend **vẫn** đọc CSDL: session `active` & chưa hết hạn, user `active`, grant/role/membership hiện tại.
⇒ khoá tài khoản, thu hồi phiên, thu hồi quyền **có hiệu lực ngay ở request tiếp theo** (không chờ `exp`). Quyền thực thi lấy từ CSDL,
không lấy từ claim `roles`.

Khoá: `AUTH_JWT_PRIVATE_KEY_FILE` (PKCS#8 PEM, quyền 0600, **không commit**). Thiếu khoá ⇒ endpoint auth trả 503 và Bearer không dùng được
(giống cách thiếu `ADMIN_IMPORT_KEY` hiện nay). `dev:local` tự sinh khoá tạm vào thư mục dữ liệu local (đã git-ignore).
Khoá công khai công bố tại `GET /api/v1/auth/jwks.json` cho API Gateway tương lai (KT §4.2.2).

## 4. Refresh token & phiên

- Opaque 256 bit ngẫu nhiên; CSDL chỉ lưu SHA-256. Cookie `mt_refresh`: `HttpOnly; SameSite=Strict; Path=/api/v1/auth; Secure`
  (`AUTH_COOKIE_SECURE=false` chỉ cho local http).
- Thời hạn phiên thường: nhàn rỗi `AUTH_REFRESH_IDLE_SECONDS` (mặc định 7 ngày), tuyệt đối `AUTH_REFRESH_ABSOLUTE_SECONDS` (30 ngày).
- **Phiên quản trị** (`auth_sessions.privileged`, AD-IAM-05): nhàn rỗi `AUTH_ADMIN_IDLE_SECONDS` = **1800 s (30 phút)**, tính từ
  `last_activity_at` — chỉ request API có xác thực mới cập nhật (ghi tối đa 1 lần/phút), **`/auth/refresh` không gia hạn**; tuyệt đối
  `AUTH_ADMIN_ABSOLUTE_SECONDS` = **28800 s (8 giờ)** từ lúc tạo phiên. Kiểm tra ở **server** trên mọi request và khi refresh; hết hạn ⇒
  `401 session_expired`, phiên bị thu hồi (`idle_timeout`/`absolute_timeout`) + audit `auth.session_expired`. Access token vẫn 10 phút.
- Mỗi lần refresh **xoay vòng** token; dùng lại token cũ ⇒ thu hồi **toàn bộ họ phiên** (`family_id`) + audit `auth.refresh_reuse`.
- Access token chỉ giữ trong **bộ nhớ** của SPA (không localStorage/sessionStorage); tải lại trang ⇒ gọi `/auth/refresh`.
- Đăng xuất: thu hồi session hiện tại, xoá cookie. "Đăng xuất mọi nơi": thu hồi mọi session của user.

## 4b. Xác thực hai lớp (MFA) — AD-IAM-05

- **Phạm vi bắt buộc:** mọi user có ≥ 1 admin grant đang hiệu lực (OWNER, SYSTEM_ADMIN, CONTENT_MODERATOR, DATA_EDITOR,
  DATA_AI_OPERATOR, hồ sơ tuỳ chỉnh). Tính từ CSDL mỗi request, không từ token.
- **Phương thức:** TOTP RFC 6238 (SHA-1, 6 số, 30 s, cửa sổ ±1 bước), thư viện `otpauth@9.5.2`. Từ chối phát lại: bước thời gian đã dùng
  (`last_used_step`) không dùng lại được. Không có mã cố định / mã mặc định.
- **Lưu secret:** AES-256-GCM (IV ngẫu nhiên 12 byte, AAD gắn user id), khoá 32 byte trong tệp `AUTH_MFA_ENCRYPTION_KEY_FILE` (0600,
  ngoài repo), `key_id` để xoay khoá sau này. Thiếu/sai khoá ⇒ **fail closed** (`503 mfa_not_configured`, không ai có quyền quản trị).
  Secret chỉ trả **một lần** khi thiết lập; không có trong audit, log, API khác.
- **Đăng nhập:** mật khẩu đúng + có TOTP ⇒ `200 {mfaRequired, challengeToken, expiresIn:300}`, chưa có phiên/cookie; `POST /auth/mfa/verify`
  với mã TOTP hoặc mã khôi phục ⇒ tạo phiên `privileged` + `mfa_verified_at`. Challenge lưu SHA-256, dùng 1 lần, tối đa 5 lần thử, rate
  limit theo IP; lần sai cộng vào bộ đếm khoá tài khoản.
- **Chưa bật MFA:** đăng nhập được nhưng **không có quyền quản trị** (`403 mfa_enrollment_required`) cho tới khi thiết lập
  (`/users/me/mfa/totp/setup` cần mật khẩu hiện tại → `/confirm` với mã) — xác nhận xong thì phiên hiện tại được nâng cấp, các phiên khác bị thu hồi.
- **Mã khôi phục:** 10 mã × 60 bit, lưu SHA-256, hiện một lần, dùng một lần; tạo lại cần mã TOTP.
- **Đổi quyền:** grant mới cấp giữa phiên **không** có hiệu lực cho tới khi đăng nhập lại có MFA; thu hồi grant / khoá / thu hồi phiên có hiệu lực ngay.
- **Khôi phục:** Owner đặt lại MFA cho quản trị khác (`POST /users/:id/mfa/reset`, cần lý do, không tự đặt lại cho mình, thu hồi mọi
  phiên của người đó). Owner cuối cùng mất thiết bị ⇒ người vận hành trên máy chủ chạy `iam:reset-mfa` / `iam:reset-password`
  (cờ xác nhận production, audit `system`). Không tự tắt MFA khi đang có quyền quản trị.
- **Chưa có:** WebAuthn/passkey, MFA cho người dùng thường, quên mật khẩu tự phục vụ qua email (cần hạ tầng email — IAM-OI-01).

## 5. CSRF

- API nghiệp vụ dùng `Authorization: Bearer` ⇒ trình duyệt không tự gửi ⇒ không có CSRF.
- Endpoint dùng cookie (`/auth/refresh`, `/auth/logout`): yêu cầu header `X-CSRF-Token` khớp cookie `mt_csrf` (không HttpOnly, SameSite=Strict)
  **và** `Origin` (nếu có) thuộc `CORS_ORIGIN`. Thiếu/sai ⇒ 403.
- CORS cho `/api/v1/auth|users|tenants|admin-profiles|roles|audit-events`: chỉ `CORS_ORIGIN`, `credentials: true`; không dùng `*` của public API v1.

## 6. Chống brute-force / credential stuffing

- Theo IP: `POST /auth/login` 20 lần / 5 phút; `/auth/register` 10 lần / giờ; `/auth/mfa/verify` 10 lần / 5 phút.
  Bộ nhớ trong tiến trình ⇒ **giới hạn đã kiểm thử** (`rateLimit.int.test.ts`): mất khi khởi động lại; không chia sẻ giữa nhiều tiến trình
  (mỗi bản sao đếm riêng — khoá theo tài khoản trong PostgreSQL thì dùng chung). Sau reverse proxy phải đặt `TRUST_PROXY` (số hop hoặc
  `loopback`); không đặt ⇒ `X-Forwarded-For` bị bỏ qua (không lách được) nhưng mọi người dùng chung IP của proxy. Mục tiêu: Redis (G-02).
- Theo tài khoản: 5 lần sai liên tiếp ⇒ khoá tạm `locked_until = now + 15 phút` (tăng gấp đôi tới 24 giờ); đăng nhập đúng ⇒ reset.
- Phản hồi luôn chung: `401 {"error":{"code":"invalid_credentials"}}` cho sai mật khẩu / không tồn tại / khoá tạm; tài khoản bị quản trị
  khoá ⇒ `403 account_locked` **chỉ khi mật khẩu đúng** (không tiết lộ cho kẻ đoán).
- Audit `auth.login_failed` (email chuẩn hoá, IP, lý do nội bộ), `auth.login` cho mọi đăng nhập thành công; `auth.admin_login` khi user có grant quản trị.

## 7. Hợp đồng API (tóm tắt — đầy đủ trong OpenAPI)

| Method | Path | Mô tả | Xác thực |
|---|---|---|---|
| GET | `/api/v1/auth/config` | `{ registrationOpen, mfaRequiredForAdmins, legacyAdminKeyEnabled, accessTtlSeconds }` | không |
| GET | `/api/v1/auth/jwks.json` | khoá công khai | không |
| POST | `/api/v1/auth/register` | du khách / người dân — luôn `202` chung, không token (CR-IAM-01); mặc định đóng khi `NODE_ENV=production` | không (rate limit) |
| POST | `/api/v1/auth/login` | trả `{accessToken, expiresIn, user}` + cookie, hoặc `{mfaRequired, challengeToken}` | không (rate limit) |
| POST | `/api/v1/auth/mfa/verify` | bước 2 (TOTP / mã khôi phục) | challenge (rate limit) |
| GET/POST | `/api/v1/users/me/mfa`, `…/totp/setup`, `…/totp/confirm`, `…/recovery-codes`, `…/disable` | quản lý MFA của tôi | Bearer |
| POST | `/api/v1/users/:id/mfa/reset` | Owner đặt lại MFA người khác | Bearer + `iam_user.U_admin` |
| POST | `/api/v1/auth/refresh` | xoay vòng | cookie + CSRF |
| POST | `/api/v1/auth/logout` | thu hồi phiên hiện tại | cookie + CSRF (Bearer tuỳ chọn) |
| GET/PATCH | `/api/v1/users/me` | hồ sơ của tôi (`profile.V/U@own`) | Bearer |
| POST | `/api/v1/users/me/password` | đổi mật khẩu | Bearer |
| GET | `/api/v1/users/me/sessions`; POST `/api/v1/users/me/sessions/:id/revoke`; POST `/api/v1/users/me/sessions/revoke-all` | phiên của tôi | Bearer |
| GET | `/api/v1/users/me/contributions` | đóng góp của tôi (4.1, chỉ tiêu đề/trạng thái) | Bearer |

Lỗi chuẩn giống `/api/v1`: `{ "error": { "code", "message", "details?" } }`, luôn có `X-Correlation-Id`, không lộ stack trace.

## 8. Hai cổng đăng nhập (2026-11-30)

- `/dang-nhap` (người dùng) và `/admin/login` (cán bộ quản lý, quản trị) gọi **cùng** `POST /api/v1/auth/login` và `/auth/mfa/verify`;
  không có backend xác thực thứ hai, không có tài khoản/mật khẩu riêng theo cổng. Không đổi API contract.
- Quyền khu vực quản lý tính ở frontend (`src/lib/portalAccess.ts`) **chỉ** để hiển thị, từ `permissions`/`roles`/`jurisdiction` do
  `/auth/me` trả về cho phiên hiện tại; backend vẫn quyết định mọi truy cập. Tài khoản quản trị chưa MFA không được coi là có quyền quản lý.
- Điều hướng sau đăng nhập qua `sanitizeNextPath` (chặn `//`, `\`, mã hoá, `javascript:`, `/dang-nhap`, `/dang-ky`, `/admin/login`) rồi
  kiểm tra tài khoản có được mở đích đó; nếu không ⇒ `/tai-khoan` (cổng người dùng) hoặc `/admin` (cổng quản lý).
- Hết phiên: đang ở `/admin…` ⇒ `/admin/login`, nơi khác ⇒ `/dang-nhap`. Đăng xuất xoá toàn bộ trạng thái người dùng phía client.
- Chi tiết: `PUBLIC_AND_ADMIN_PORTAL_GUIDE.md`.
