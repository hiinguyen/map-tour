# Kế hoạch chuyển đổi khoá quản trị dùng chung → JWT + RBAC

## 1. Khảo sát

`ADMIN_IMPORT_KEY` (header `x-admin-key`) bảo vệ **10 router / ~70 route** dưới `/api/admin/*` (danh sách ở
`ROLE_PERMISSION_MATRIX.md` §5). Frontend lưu khoá trong `sessionStorage['map-tour-admin-key']` và gửi từ 6 tệp
`src/lib/{adminApi,resourceApi,resourceDataApi,resourceCategoryApi,surveyApi,surveyClient}.ts`; cổng nhập khoá:
`components/AdminKeyGate.tsx`, `components/resources/ResourceAdminGate.tsx`. Khoá so sánh bằng `!==` (không hằng thời gian),
không có danh tính, mọi thao tác ghi `actor = 'admin'`.

## 2. Chế độ `AUTH_LEGACY_ADMIN_KEY`

| Giá trị | Hành vi |
|---|---|
| `enabled` (mặc định **chỉ khi** `ADMIN_IMPORT_KEY` có giá trị và biến này không đặt) | Khoá đúng ⇒ principal `legacy_key` với tập quyền cố định (= năng lực khoá hôm nay trên route cũ, **không** IAM/tenant/audit/config), phạm vi global. So sánh hằng thời gian. Mỗi thao tác ghi audit `actor_kind = legacy_key`. Phản hồi có header `Deprecation: true`. |
| `disabled` | Mọi request có `x-admin-key` ⇒ **401** `legacy_key_disabled`, kể cả khoá đúng. Chỉ Bearer JWT. |

Quy tắc chung (cả hai chế độ):
- Có `Authorization: Bearer` ⇒ **chỉ** xét Bearer; `x-admin-key` bị bỏ qua (không thể cộng quyền; Bearer sai ⇒ 401 dù khoá đúng).
- Khoá chung **không bao giờ** truy cập `/api/v1/users|tenants|roles|admin-profiles|audit-events` (⇒ không thể dùng khoá để tạo/nâng
  quyền tài khoản, không thể trở thành Owner).
- Thiếu `ADMIN_IMPORT_KEY` ⇒ như `disabled`.

### Lưu ý sau khi có MFA (AD-IAM-05, 2026-11-30)
Khoá chung **không đi qua MFA** (không có danh tính). Vì vậy khi khoá còn `enabled`, MFA của tài khoản quản trị chưa bảo vệ được các
route cũ — đây là rủi ro **HIGH** trong `SECURITY_TEST_REPORT.md` §6. Điều kiện tắt khoá: mọi người dùng khoá chung đã có tài khoản
quản trị riêng **đã bật MFA**. Hồ sơ DATA_EDITOR mất `contribution.U` (CR-IAM-02) nhưng khoá chung vẫn giữ năng lực 4.1 cho tới khi tắt.

## 3. Lộ trình

| Bước | Môi trường | Hành động | Ai |
|---|---|---|---|
| 1 | local (nhánh này) | `enabled` để 29 E2E cũ chạy; E2E IAM chạy song song bằng đăng nhập; test tích hợp chứng minh `disabled` chặn hoàn toàn | ORCA |
| 2 | staging (chưa có) | chạy migration 022, tạo Owner bằng `npm run iam:bootstrap-owner`, tạo tài khoản quản trị thật, gán profile | Human |
| 3 | production — **không thuộc task này** | như bước 2 + thông báo người quản trị; giữ `enabled` tối đa 1 chu kỳ phát hành | Human |
| 4 | production | đặt `AUTH_LEGACY_ADMIN_KEY=disabled`, xoá `ADMIN_IMPORT_KEY` khỏi env, **đổi** giá trị khoá cũ (Human tự làm trên VPS) | Human |
| 5 | mã nguồn | gỡ nhánh khoá chung khỏi `authenticate.ts`, `AdminKeyGate` và header `x-admin-key` ở frontend | PR sau |

Task này **không** đổi credentials trên VPS, **không** chạy migration production, **không** tạo Owner production.

## 4. Test chứng minh (AT-IAM-02, `legacyKey.int.test.ts`)

1. `disabled` + khoá đúng ⇒ 401 trên **mọi** route trong bảng §5 (vòng lặp toàn bảng).
2. `enabled` + khoá đúng ⇒ 401/403 trên mọi route IAM.
3. Bearer du khách + khoá đúng ⇒ 403 trên route quản trị (Bearer thắng, không cộng quyền).
4. Bearer giả + khoá đúng ⇒ 401.
5. Khoá sai/thiếu ⇒ 401; không tiết lộ chế độ.
