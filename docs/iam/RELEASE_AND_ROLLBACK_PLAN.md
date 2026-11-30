# Kế hoạch phát hành, triển khai và rollback IAM (CHƯA THỰC HIỆN — cần Human GO/NO-GO)

Tài liệu này **chỉ là kế hoạch**. Trong nhiệm vụ hiện tại không push, merge, deploy, không chạy migration production, không tạo
Owner production, không đổi/xoá credentials, không tắt khoá chung production, không động vào dữ liệu người dùng thật.
Mọi bước dưới đây do Human (chủ dự án) thực hiện hoặc phê duyệt từng bước.

## 1. Điều kiện tiên quyết (GO chỉ khi tất cả ✓)

| # | Điều kiện | Chủ thể |
|---|---|---|
| P1 | 4.1 → 4.3 → 4.4 → 4.2 đã merge vào `main` và chạy ổn định | Human / reviewer |
| P2 | PR IAM được review độc lập, CI xanh (server test, E2E, probe, audit) | Reviewer |
| P3 | HTTPS/TLS trên reverse proxy; `TRUST_PROXY` đặt đúng số hop; `CORS_ORIGIN` = tên miền thật | Human (VPS) |
| P4 | Khoá ký JWT Ed25519 production + khoá mã hoá MFA (32 byte) tạo trên máy chủ, file 0600 ngoài repo; ghi nơi lưu dự phòng an toàn | Human |
| P5 | `AUTH_REGISTRATION_OPEN=false` (mặc định production) cho tới khi có xác minh email | Human |
| P6 | Bản sao lưu CSDL đầy đủ ngay trước migration + **đã diễn tập khôi phục** trên bản sao | Human |
| P7 | Nâng cấp `maplibre-gl` (cảnh báo critical có từ trước IAM) bằng PR riêng của module bản đồ, hoặc Human ghi nhận chấp nhận rủi ro | Human |

## 2. Thứ tự triển khai

1. Bảo trì ngắn: dừng ghi (hoặc chọn giờ thấp điểm). Sao lưu: `pg_dump -Fc` + kiểm tra `pg_restore --list`.
2. Triển khai mã IAM, **giữ** `AUTH_LEGACY_ADMIN_KEY=enabled` (chế độ chuyển tiếp — quản trị hiện tại vẫn làm việc bằng khoá chung).
3. Chạy migration theo `scripts/migrate.sh`: `022_identity_access.sql` → `023_iam_policy_closure.sql` → `024_iam_mfa_sessions.sql`
   (sau 016–021). Kiểm tra `schema_migrations`.
4. Kiểm tra sức khoẻ: `/api/health`, `/api/v1/auth/config` (registrationOpen=false), trang công khai, đóng góp ẩn danh 4.1.
5. Khởi tạo Owner (§4). Owner đăng nhập, bật MFA, lưu mã khôi phục ngoại tuyến.
6. Owner tạo tài khoản quản trị thật và cấp hồ sơ quyền (đúng người, đúng phạm vi làng). Mỗi người bật MFA ở lần đăng nhập đầu.
7. Theo dõi 1–2 tuần: nhật ký `/admin/audit` lọc "Khoá quản trị dùng chung" — khi không còn ai dùng khoá chung:
8. Human đặt `AUTH_LEGACY_ADMIN_KEY=disabled`, khởi động lại, sau đó đổi/xoá `ADMIN_IMPORT_KEY` (`LEGACY_ADMIN_KEY_MIGRATION_PLAN.md` §3).

## 3. Rollback

| Tình huống | Hành động |
|---|---|
| Lỗi trước bước 5 (chưa có dữ liệu IAM thật) | Triển khai lại bản trước; chạy rollback 024 → 023 → 022 (SQL ở đầu từng file migration và `IAM_HANDOVER.md` §8) — chỉ xoá bảng/cột IAM, không đụng dữ liệu 001–021 |
| Lỗi sau khi đã có tài khoản thật | **Không** chạy rollback SQL (mất tài khoản/audit). Bật lại `AUTH_LEGACY_ADMIN_KEY=enabled`, triển khai bản sửa; hoặc khôi phục bản sao lưu bước 1 nếu Human quyết định chấp nhận mất dữ liệu phát sinh |
| Lộ khoá ký JWT | Tạo khoá mới, thay file, khởi động lại (mọi access token cũ mất hiệu lực sau ≤10 phút); thu hồi tất cả phiên bằng SQL có kiểm soát hoặc API "thu hồi tất cả phiên" từng người |
| Lộ khoá mã hoá MFA | Thay khoá ⇒ mọi secret TOTP không giải mã được ⇒ quản trị phải đặt lại MFA (Owner dùng `iam:reset-mfa` trên máy chủ, rồi bật lại) |

Thứ tự rollback SQL bắt buộc: **024 → 023 → 022** (022 xoá `user_roles`, nên 023 phải gỡ trước).

## 4. Owner production (IAM-OI-05 / AD-IAM-06)

- Thực hiện bởi chủ dự án, trên máy chủ, **không qua HTTP**:
  `npm --prefix map-tour/server run iam:bootstrap-owner -- --email <email-thật> --full-name "<họ tên>" --i-understand-this-is-production`
  (mật khẩu nhập ẩn; không lưu trong lịch sử shell; không gửi qua chat). Lệnh từ chối nếu đã có Owner.
- Không có endpoint công khai nào tạo/cấp Owner (đã kiểm thử: đăng ký, grant API, profile API khi chưa có Owner).
- **Owner cuối cùng** không thể bị thu hồi/khoá/tự khoá qua API. Khuyến nghị có **2 Owner** (người thứ hai do Owner đầu cấp) để tránh
  mất quyền khi một người mất thiết bị.
- **Khôi phục** (mất thiết bị MFA / quên mật khẩu, chỉ khi có quyền truy cập máy chủ):
  `npm --prefix map-tour/server run iam:reset-mfa -- --email <email> --i-understand-this-is-production` và/hoặc
  `iam:reset-password` — cả hai thu hồi mọi phiên và ghi audit `system`. Sau đó người dùng đăng nhập và bật lại MFA.
- Bàn giao Owner: Owner cũ cấp OWNER cho người mới → người mới bật MFA → Owner mới thu hồi grant của Owner cũ.

## 5. Kiểm tra sau triển khai (smoke)

Đăng nhập Owner + MFA; truy cập trang quản trị; tài khoản quản trị không MFA bị chặn; khoá chung vẫn làm việc cũ nhưng không vào được
IAM; đóng góp ẩn danh 4.1; xuất Excel bởi biên tập viên theo làng; nhật ký audit có đủ sự kiện; `429` sau 20 lần đăng nhập sai từ một IP
(xác nhận `TRUST_PROXY` đúng — nếu sai, mọi người dùng chung một IP và bị chặn cùng lúc).
