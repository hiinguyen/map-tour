# Báo cáo kiểm thử bảo mật IAM (G6) và hồi quy (G7)

Ngày: 2026-11-29 · Nhánh `feature/iam-user-management` @ `09bcdef` · Môi trường: local, PostgreSQL nhúng tạm thời (ephemeral) — **không** dùng
dữ liệu thật, không production.

## 1. Ba lớp bằng chứng

| Lớp | Ai viết | Chạy bằng | Kết quả |
|---|---|---|---|
| Unit + integration (vitest, DB tạm) | Antigravity (AT-IAM-01..05), Claude review | `npm --prefix map-tour/server test` | 46 file, **339/339** |
| E2E Playwright (trình duyệt thật) | Antigravity, Claude chụp bằng chứng | `npm --prefix map-tour run e2e` | **31/31** (29 cũ không sửa + 2 IAM) |
| Probe độc lập của Coordinator | **Claude** (độc lập với worker) | `bash docs/iam/acceptance/run_security_probes.sh` | **483/483** |

Probe độc lập dựng 2 server tạm: `:8797` (khoá chung bật — chế độ chuyển tiếp) và `:8798` (`AUTH_LEGACY_ADMIN_KEY=disabled`),
**liệt kê route trực tiếp từ stack Express** (không dựa vào danh sách của worker) — 70 route `/api/admin/*`.

## 2. Ma trận kiểm thử theo yêu cầu G6

| # | Hạng mục | Bằng chứng | Kết quả |
|---|---|---|---|
| 1 | Đăng nhập đúng / sai / email không tồn tại (phản hồi chung, so sánh băm giả) | auth.int; auth_jwt_probe | PASS |
| 2 | JWT giả mạo: đổi `alg` sang HS256 dùng khoá công khai làm secret, `alg:none`, sửa payload, khoá khác, sai iss/aud/typ | tokens.test (9); auth_jwt_probe | PASS |
| 3 | JWT hết hạn; phiên bị thu hồi khi token còn hạn ⇒ 401 ngay | tokens.test; auth.int | PASS |
| 4 | Quyền không hợp lệ: ẩn danh ⇒ 401, du khách ⇒ 403 trên **mọi** 70 route quản trị | routeMatrix.int (11 principal × bảng §5); route_matrix_probe (420) | PASS |
| 5 | IDOR: người ngoài nhận 404 ở mọi endpoint tenant khác; du khách không đọc được người dùng khác | tenants.int; governance_probe | PASS |
| 6 | Chéo tenant: header `x-tenant-id` giả không có tác dụng; thành viên tenant bị đình chỉ mất quyền | tenants.int; governance_probe | PASS |
| 7 | Chéo provider / related | — | **N/A** — chưa có booking/payment (GAP G-07); khung `@tenant` đã kiểm |
| 8 | Leo thang đặc quyền: SYSTEM_ADMIN không cấp được grant (kể cả OWNER cho chính mình), không sửa/khoá quản trị viên khác, không tạo profile; profile chứa quyền nguy hiểm bị chặn; người đăng ký không tự lấy MERCHANT/ADMIN | grants.int; governance_probe; auth.int | PASS |
| 9 | Bảo vệ Owner: không thu hồi/khoá Owner cuối cùng, không tự khoá, không tự cấp quyền; profile hệ thống bất biến | grants.int; governance_probe | PASS |
| 10 | Khoá / vô hiệu hoá tài khoản: phiên đang mở bị đá ngay ở request kế tiếp; refresh thất bại | auth.int; users.int; e2e iam; governance_probe | PASS |
| 11 | Đăng xuất / thu hồi: logout, thu hồi một phiên, thu hồi tất cả; đổi mật khẩu thu hồi phiên khác; dùng lại refresh token ⇒ thu hồi cả họ phiên | auth.int | PASS |
| 12 | Bypass khoá chung: `disabled` + khoá đúng ⇒ 401 trên 70/70 route; `enabled` ⇒ không chạm được bất kỳ endpoint IAM nào; Bearer luôn thắng (Bearer du khách + khoá đúng ⇒ 403) | legacyKey.int; route_matrix_probe; governance_probe | PASS |
| 13 | Xuất dữ liệu trái phép: thiếu `resource.E` ⇒ 403; biên tập theo làng chỉ xuất làng của mình | routeMatrix.int; scope.int | PASS |
| 14 | Duyệt trái phép: DATA_EDITOR không duyệt/xác minh; CONTENT_MODERATOR không sửa; moderator ngoài phạm vi ⇒ 404 | scope.int; e2e iam | PASS |
| 15 | Riêng tư: DTO theo người xem; moderator/editor không nhận email/điện thoại; audit không chứa mật khẩu/băm/token; JWKS không có khoá bí mật; access token không nằm trong localStorage/sessionStorage | privacy.int; e2e iam; auth_jwt_probe | PASS |
| 16 | Giả mạo header danh tính `X-User-Id`/`X-User-Roles`/`X-Tenant-Id` | auth.int; route_matrix_probe (70 route); e2e iam | PASS |
| 17 | Brute-force: khoá tạm sau 5 lần; 12 lần sai **song song** đếm đủ 12 (đã sửa lỗi race F2) | auth.int; auth_jwt_probe | PASS |
| 17b | Giới hạn theo IP cho `/auth/login` (20 / 5 phút) | quan sát thủ công của Coordinator: lần thứ 20 trong 20 request song song trả **429**; **chưa có test tự động** | PARTIAL (thiếu test) |
| 18 | CSRF: refresh/logout thiếu hoặc sai `X-CSRF-Token`, sai Origin ⇒ 403 | auth.int | PASS |
| 19 | Audit append-only: UPDATE/DELETE/TRUNCATE bị trigger từ chối; người thực hiện là danh tính đã xác minh (đăng nhập sai ghi "ẩn danh" — đã sửa F1) | migrations022.int; adminAudit.int; auditQuery.int | PASS |
| 20 | Đóng góp gắn tài khoản chỉ từ token hợp lệ; token giả ⇒ vẫn ẩn danh 201; không ghi đè | publicSurveys.int (AT-IAM-05) | PASS |

## 3. Lỗi phát hiện trong quá trình review và đã khắc phục

| Mã | Mức | Mô tả | Khắc phục |
|---|---|---|---|
| AT-IAM-01 F1 | Trung bình | Đăng nhập sai ghi người thực hiện = chủ tài khoản (nạn nhân) | ghi `anonymous`, tài khoản là đối tượng |
| AT-IAM-01 F2 | Cao | Bộ đếm sai mật khẩu đọc-rồi-ghi ⇒ tấn công song song vượt ngưỡng khoá | `UPDATE … + 1 RETURNING` nguyên tử + test 12 song song |
| AT-IAM-02 (phụ) | Thấp | Rò kết nối PostgreSQL trong `lib/importCommit.ts` (có từ trước) | đưa vào `try/finally` |
| AT-IAM-04 U1–U3 | Thấp (UI) | thanh danh tính bị cắt trên điện thoại; bảng mất cột; nhật ký hiện mã kỹ thuật | thẻ xếp chồng ≤768 px, nhãn tiếng Việt |
| G8 gap | Trung bình | `contributor_user_id` không bao giờ được ghi ⇒ "Đóng góp của tôi" rỗng | AT-IAM-05 |

## 4. Hồi quy các module đã nghiệm thu (G7)

| Bộ | Kết quả |
|---|---|
| Nghiệm thu 4.1 (`npm run acceptance`) | 300/300 + 49/49 |
| Probe 4.2 nhập | 66/66 |
| Probe 4.2 xuất + API v1 + catalog | 84/84 (tăng từ 73 do catalog có thêm 37 endpoint IAM) |
| Probe 4.4 | 77/77 |
| Probe 4.3 (`probe43`, công cụ của Coordinator) | 50/53 — **3 kiểm tra lỗi thời**: kỳ vọng tạo được mục con dưới mục lá chuẩn, trái với quy tắc **D-5** đã nghiệm thu (`05c81d6`, AT-43-03). Cùng 3 kết quả trên nhánh trước IAM ⇒ không phải hồi quy. Hành vi D-5 được E2E `admin-categories` / `resource-categories` và test tích hợp 4.3 bao phủ. |
| `npm audit --omit=dev` (server) | 0 critical, 0 high, 4 moderate (qs, uuid — có từ trước); 2 dependency mới `jose`, `argon2` không thêm lỗ hổng |
| Typecheck server + frontend, build | sạch |

## 5. Giới hạn bảo đảm thực tế (không tuyên bố quá mức)

- **Không có API Gateway độc lập, mTLS, Redis, Kafka, Elasticsearch** — xem `API_GATEWAY_INTEGRATION.md`, GAP G-01..G-06.
- Rate limit trong bộ nhớ tiến trình — không chia sẻ giữa nhiều bản sao; sau reverse proxy phải cấu hình `trust proxy` đúng, nếu không mọi
  người dùng chung một IP.
- Audit append-only bằng trigger: chặn ứng dụng và người dùng CSDL thông thường; **chủ sở hữu CSDL / superuser vẫn có thể gỡ trigger**.
  Không phải immutable log tập trung (G-05).
- Khoá ký JWT là tệp PEM qua biến môi trường, chưa có vault/xoay vòng khoá tự động (G-06).
- Chưa có MFA cho quản trị, chưa xác minh email (IAM-OI-01, IAM-OI-04).
- HTTPS/TLS chưa được cấu hình trong repo — cookie `Secure` đã bật mặc định, **bắt buộc** HTTPS trước khi triển khai.
- Không kiểm thử tải/hiệu năng xác thực (OI-15/16 chưa có ngưỡng).
