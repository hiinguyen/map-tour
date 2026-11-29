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
- Thời hạn: nhàn rỗi `AUTH_REFRESH_IDLE_SECONDS` (mặc định 7 ngày), tuyệt đối `AUTH_REFRESH_ABSOLUTE_SECONDS` (30 ngày).
- Mỗi lần refresh **xoay vòng** token; dùng lại token cũ ⇒ thu hồi **toàn bộ họ phiên** (`family_id`) + audit `auth.refresh_reuse`.
- Access token chỉ giữ trong **bộ nhớ** của SPA (không localStorage/sessionStorage); tải lại trang ⇒ gọi `/auth/refresh`.
- Đăng xuất: thu hồi session hiện tại, xoá cookie. "Đăng xuất mọi nơi": thu hồi mọi session của user.

## 5. CSRF

- API nghiệp vụ dùng `Authorization: Bearer` ⇒ trình duyệt không tự gửi ⇒ không có CSRF.
- Endpoint dùng cookie (`/auth/refresh`, `/auth/logout`): yêu cầu header `X-CSRF-Token` khớp cookie `mt_csrf` (không HttpOnly, SameSite=Strict)
  **và** `Origin` (nếu có) thuộc `CORS_ORIGIN`. Thiếu/sai ⇒ 403.
- CORS cho `/api/v1/auth|users|tenants|admin-profiles|roles|audit-events`: chỉ `CORS_ORIGIN`, `credentials: true`; không dùng `*` của public API v1.

## 6. Chống brute-force / credential stuffing

- Theo IP: `POST /auth/login` 20 lần / 5 phút; `/auth/register` 10 lần / giờ (bộ nhớ trong tiến trình — giới hạn: không chia sẻ giữa nhiều bản sao).
- Theo tài khoản: 5 lần sai liên tiếp ⇒ khoá tạm `locked_until = now + 15 phút` (tăng gấp đôi tới 24 giờ); đăng nhập đúng ⇒ reset.
- Phản hồi luôn chung: `401 {"error":{"code":"invalid_credentials"}}` cho sai mật khẩu / không tồn tại / khoá tạm; tài khoản bị quản trị
  khoá ⇒ `403 account_locked` **chỉ khi mật khẩu đúng** (không tiết lộ cho kẻ đoán).
- Audit `auth.login_failed` (email chuẩn hoá, IP, lý do nội bộ), `auth.login` cho mọi đăng nhập thành công; `auth.admin_login` khi user có grant quản trị.

## 7. Hợp đồng API (tóm tắt — đầy đủ trong OpenAPI)

| Method | Path | Mô tả | Xác thực |
|---|---|---|---|
| GET | `/api/v1/auth/config` | `{ registrationOpen, legacyAdminKeyEnabled, accessTtlSeconds }` | không |
| GET | `/api/v1/auth/jwks.json` | khoá công khai | không |
| POST | `/api/v1/auth/register` | du khách / người dân | không (rate limit) |
| POST | `/api/v1/auth/login` | trả `{accessToken, expiresIn, user}` + cookie | không (rate limit) |
| POST | `/api/v1/auth/refresh` | xoay vòng | cookie + CSRF |
| POST | `/api/v1/auth/logout` | thu hồi phiên hiện tại | cookie + CSRF (Bearer tuỳ chọn) |
| GET/PATCH | `/api/v1/users/me` | hồ sơ của tôi (`profile.V/U@own`) | Bearer |
| POST | `/api/v1/users/me/password` | đổi mật khẩu | Bearer |
| GET | `/api/v1/users/me/sessions`; POST `/api/v1/users/me/sessions/:id/revoke`; POST `/api/v1/users/me/sessions/revoke-all` | phiên của tôi | Bearer |
| GET | `/api/v1/users/me/contributions` | đóng góp của tôi (4.1, chỉ tiêu đề/trạng thái) | Bearer |

Lỗi chuẩn giống `/api/v1`: `{ "error": { "code", "message", "details?" } }`, luôn có `X-Correlation-Id`, không lộ stack trace.
