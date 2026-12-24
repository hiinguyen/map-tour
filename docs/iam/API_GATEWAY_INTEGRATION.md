# Tích hợp API Gateway — ranh giới tin cậy và ngữ cảnh danh tính

Căn cứ: KT §4.1 (Gateway là Layer 2 duy nhất), §4.2 (định tuyến `/api/v1/auth/`, `/api/v1/users/` → Quản lý người dùng; xác minh JWT bằng
public key IAM; tiêm `X-User-Id`, `X-Tenant-Id`, `X-User-Roles`, `X-Correlation-Id`; rate limit), §12.3 (PEP 2 tầng), ADR-02.

## 1. Trạng thái thực tế — KHÔNG có API Gateway độc lập

Map-Tour hiện là **một tiến trình Express**. Không có Kong/Envoy/NGINX-gateway/Spring Cloud Gateway, không có mạng nội bộ dịch vụ, không có mTLS.
Phân hệ Quản lý người dùng được xây như **một mô-đun có ranh giới rõ** (`server/src/iam/`) trong cùng tiến trình, và các middleware sau
đóng vai trò **tương đương chức năng** của Gateway — **không** phải Gateway:

| Năng lực Gateway (KT §4.2) | Hiện thực local | Trạng thái |
|---|---|---|
| Định tuyến `/api/v1/auth/`, `/api/v1/users/` | Router Express gắn **trước** router public `/api/v1` | LIVE (cùng tiến trình) |
| Xác minh JWT bằng public key | `middleware/authenticate.ts` (jose, Ed25519) | LIVE |
| Tiêm `X-User-Id/X-Tenant-Id/X-User-Roles` | Không tiêm header; ngữ cảnh đã xác minh gắn vào `req.principal` (đối tượng trong bộ nhớ, client không chạm được) | Tương đương — ARCHITECTURE GAP G-01 |
| `X-Correlation-Id` | `middleware/gatewayContext.ts`: nhận UUID hợp lệ từ client hoặc sinh mới; trả ở header phản hồi; ghi vào audit và `request_id` | LIVE |
| Xoá header danh tính giả từ Internet | `gatewayContext.ts` xoá `x-user-id`, `x-tenant-id`, `x-user-roles` (mọi biến thể hoa/thường) ở **đầu** chuỗi middleware | LIVE |
| Rate limit (Redis token bucket) | bộ nhớ trong tiến trình | PARTIAL — G-02 |
| PEP thô ở biên | `authenticate` + `requirePermission` ngay trong route | Gộp với PEP tinh — G-01 |
| TLS 1.3 tại biên | do reverse proxy khi triển khai (chưa cấu hình ở repo) | BLOCKED trước production — G-03 |
| Circuit breaker | không | GAP G-04 (không cần khi 1 tiến trình) |

## 2. Hợp đồng ngữ cảnh danh tính (để tách dịch vụ sau này)

Khi có Gateway độc lập, Gateway **phải**:
1. Xoá mọi `X-User-Id`, `X-Tenant-Id`, `X-User-Roles` nhận từ client.
2. Xác minh JWT (`EdDSA`, `iss`, `aud`, `typ=at+jwt`, `exp`) bằng JWKS `GET /api/v1/auth/jwks.json`.
3. Đặt `X-User-Id = sub`, `X-User-Roles = roles` (CSV), `X-Correlation-Id` (UUID); `X-Tenant-Id` **chỉ** khi route có tenant và
   Gateway đã kiểm membership — nếu không, dịch vụ nghiệp vụ tự kiểm (như hiện tại).
4. Chỉ chuyển tiếp trên kênh tin cậy (mTLS / mạng riêng).

Dịch vụ nghiệp vụ chỉ được tin các header này khi request đến từ kênh tin cậy đã xác thực. **Bản hiện tại không có chế độ tin header**
(không có biến môi trường nào bật nó) — mọi request đều xác minh JWT trực tiếp. Bật chế độ tin header là việc của pha tách dịch vụ, cần
thiết kế mTLS/chữ ký Gateway trước (G-01).

## 3. Thứ tự middleware trong `app.ts`

```
gatewayContext          (xoá header giả, correlation id)            ← mọi request
/api/v1/auth, /api/v1/users, /api/v1/tenants, /api/v1/roles,
/api/v1/admin-profiles, /api/v1/audit-events   (CORS = CORS_ORIGIN, credentials)
/api/v1 public          (CORS *, GET-only — giữ nguyên)
cors(CORS_ORIGIN), json parsers
/api/health, /api/uploads, public routers, /api/public/surveys        (không đổi)
authenticate (Bearer | khoá chung) + audit thao tác đặc quyền          ← cho /api/admin/*
10 router /api/admin/* với requirePermission theo bảng ROLE_PERMISSION_MATRIX §5
```

## 4. Kiểm thử bắt buộc

- Client gửi `X-User-Id`/`X-User-Roles: ROLE_ADMIN`/`X-Tenant-Id` không có token ⇒ 401 ở route bảo vệ; với token du khách ⇒ vẫn chỉ quyền du khách.
- `X-Correlation-Id` hợp lệ được giữ; giá trị độc hại (dài, ký tự điều khiển) bị thay bằng UUID mới.
- JWKS chỉ chứa khoá công khai (không có `d`).
