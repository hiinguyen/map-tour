# Change Request & Architecture Decision — IAM (sau baseline SRS 2.2 / Kiến trúc 2.3)

Nguyên tắc: **không sửa mã yêu cầu gốc** trong SRS 2.2 (bản DOCX gốc giữ nguyên). Mọi điểm khác baseline được ghi ở đây và
tham chiếu từ `SRS_ARCHITECTURE_COMPLIANCE_MATRIX.md`. Căn cứ phê duyệt: chỉ thị Human "IAM FINAL POLICY CLOSURE" ngày 2026-11-30.

## 1. Bảng tổng hợp

| Mã | Liên quan baseline | Thay đổi | Loại | Trạng thái | Triển khai |
|---|---|---|---|---|---|
| CR-IAM-01 | UC-DK-01 "Trùng thông tin định danh → từ chối và yêu cầu sửa"; IAM-OI-02 | Không báo trùng email ở đăng ký công khai; phản hồi 202 chung | Change Request (bảo mật > UC) | **ĐÃ PHÊ DUYỆT** | AT-IAM-06 |
| CR-IAM-02 | Ch.8 dòng "Đóng góp tài nguyên", cột Admin "VA"; IAM-OI-06 / AD-02 | Thêm `contribution.U` (hiệu đính trước duyệt) chỉ cho Kiểm duyệt nội dung và Owner; Biên tập viên dữ liệu **không** được sửa | Change Request (bổ sung U ngoài Ch.8) | **ĐÃ PHÊ DUYỆT** | AT-IAM-06, migration 023 |
| CR-IAM-03 | Ch.8 dòng "Tài nguyên công khai", cột Admin "VCUAP" (không có E); IAM-OI-07 / AD-03 | Thêm `resource.E` (xuất Excel Module 4.2) cho Owner và Biên tập viên dữ liệu, có phạm vi làng, không xuất trường hạn chế/dữ liệu cá nhân | Change Request (bổ sung E sau baseline) | **ĐÃ PHÊ DUYỆT** | 4.2 + AT-IAM-02/06 |
| AD-IAM-04 | Ch.8 cột "Cơ quan QL"; FR-QL-09 (B); OI-11 | Phạm vi Cơ quan QL = danh sách làng được phân công tường minh; chưa phân công = chỉ dữ liệu công khai | Architecture Decision (đóng OI-11) | **ĐÃ PHÊ DUYỆT** | AT-IAM-06, migration 023 |
| AD-IAM-05 | SRS NFR bảo mật; IAM-OI-04 | MFA TOTP bắt buộc cho mọi tài khoản có quyền quản trị; phiên quản trị idle 30 phút / tuyệt đối 8 giờ | Architecture Decision (bổ sung) | **ĐÃ PHÊ DUYỆT** | AT-IAM-07, migration 024 |
| AD-IAM-06 | IAM-OI-05 | Owner production do chủ dự án tự khởi tạo bằng CLI; khôi phục bằng CLI trên máy chủ | Architecture Decision (quy trình) | **ĐÃ PHÊ DUYỆT** | `bootstrap-owner`, `iam:reset-mfa`, `iam:reset-password` |

## 2. Chi tiết

### CR-IAM-01 — Chống dò email khi đăng ký (UC-DK-01)
- **Baseline:** UC-DK-01 luồng ngoại lệ "Trùng thông tin định danh → từ chối và yêu cầu sửa".
- **Lý do:** báo "email đã tồn tại" cho phép người ngoài dò tài khoản nào đang có trên hệ thống (OWASP ASVS V2/V3 – account enumeration).
- **Hành vi mới:** `POST /api/v1/auth/register` hợp lệ luôn trả **202** cùng một thông điệp, không token, không cookie, cùng thời gian
  xử lý (Argon2id chạy ở cả hai nhánh). Email đã tồn tại ⇒ tài khoản cũ **không bị thay đổi**; ghi audit nội bộ `auth.register_duplicate`.
  Dữ liệu sai định dạng vẫn bị từ chối 400 như UC (không phụ thuộc việc tồn tại).
- **Phần UC còn giữ:** "dữ liệu lỗi không được ghi nhận" — giữ nguyên. Phần "yêu cầu sửa" khi trùng: người dùng thật được hướng dẫn
  đăng nhập; nếu quên mật khẩu, khôi phục qua quản trị (chưa có tự phục vụ — xem §3).
- **Rủi ro còn lại:** khi chưa có xác minh email, kẻ tấn công vẫn có thể suy luận bằng cách đăng ký rồi thử đăng nhập với mật khẩu của
  chính họ (đăng nhập được ⇒ email trước đó chưa có). Biện pháp: giới hạn theo IP; **đăng ký công khai mặc định ĐÓNG khi
  `NODE_ENV=production`** cho đến khi có xác minh email (G-08) và chống lạm dụng. Không giả lập "đã gửi email".

### CR-IAM-02 — Hiệu đính phiếu đóng góp (AD-02)
- **Baseline:** Ch.8 cột Admin của "Đóng góp tài nguyên" = **VA** (xem, duyệt).
- **Thay đổi:** thêm U cho **CONTENT_MODERATOR** và **OWNER** (hiệu đính nội dung phiếu trước khi duyệt — hành vi Module 4.1 đã nghiệm thu).
  **DATA_EDITOR mất `contribution.U`** (migration 023). Khoá chung chuyển tiếp giữ năng lực 4.1 cho tới khi bị tắt.
- **Thực thi:** backend `requirePermission('contribution.U')` trên 4 route sửa phiếu + phạm vi làng; trạng thái được sửa theo quy tắc 4.1
  (không đổi); mọi lần sửa ghi `iam_audit_events` với danh tính đã xác minh. Không dựa vào việc ẩn nút.

### CR-IAM-03 — Xuất Excel tài nguyên (AD-03)
- **Baseline:** Ch.8 cột Admin của "Tài nguyên công khai" = VCUAP, không có E; Module 4.2 (xuất Excel) được giao sau baseline.
- **Thay đổi:** `resource.E` cho OWNER, DATA_EDITOR (và tài khoản được Owner cấp hồ sơ tuỳ chỉnh có quyền này). Không cấp cho
  SYSTEM_ADMIN, CONTENT_MODERATOR, Cơ quan QL. Phạm vi làng ép buộc ở backend. Workbook **không** chứa thuộc tính `restricted`,
  thông tin liên hệ người đóng góp, dữ liệu bảng `users` (test quét toàn bộ ô).

### AD-IAM-04 — Phạm vi Cơ quan quản lý (đóng OI-11)
- Phạm vi = `user_roles.scope_village_ids` (danh sách làng tường minh). **Không có giá trị "toàn hệ thống" hay "toàn vùng ĐBSH".**
- Chỉ quản trị có `iam_role.U` mới phân công; bắt buộc lý do; audit trước/sau. Nhiều địa bàn ⇒ liệt kê từng làng (phân công được xác minh).
- Chưa phân công ⇒ chỉ dữ liệu công khai. Có phân công ⇒ `tenant.V@village`: xem danh sách tổ chức (hộ KD / lữ hành) **đã duyệt** trong
  địa bàn (FR-QL-09), **không** có thông tin liên hệ hay danh tính thành viên. Quyền `assessment.V`, `txn_report.V`, `forecast.V` @village
  chỉ được khai báo (chưa có chức năng, không cấp).
- Ngoài phạm vi ⇒ 404 (chi tiết) / 403 `out_of_scope` (bộ lọc). Gỡ phân công có hiệu lực ở request kế tiếp.

### AD-IAM-05 — MFA và thời hạn phiên quản trị
Xem `AUTHENTICATION_AND_JWT_ARCHITECTURE.md` §MFA. Tóm tắt: TOTP (RFC 6238, thư viện `otpauth`), secret mã hoá AES-256-GCM bằng khoá
ngoài repo, 10 mã khôi phục một lần, chống phát lại bước thời gian, Owner đặt lại MFA cho quản trị khác, CLI khôi phục cho Owner cuối
cùng. Access token 10 phút (giữ nguyên); phiên quản trị idle 30 phút (theo hoạt động thật, refresh không gia hạn) và tuyệt đối 8 giờ.

### AD-IAM-06 — Owner production
Không có API nào tạo/cấp Owner khi hệ thống chưa có Owner (đăng ký chỉ tạo Du khách/Người dân; cấp grant cần `iam_grant.C` chỉ Owner có).
Owner production do chủ dự án tự chạy `iam:bootstrap-owner` trên máy chủ (cần cờ xác nhận production; từ chối nếu đã có Owner); lần đăng nhập
đầu bắt buộc bật MFA. Quy trình chi tiết: `RELEASE_AND_ROLLBACK_PLAN.md` §4.

## 3. Quyết định còn mở (chưa đóng trong đợt này)

| Mã | Nội dung | Ghi chú |
|---|---|---|
| IAM-OI-01 / G-08 | Xác minh email/điện thoại, quên mật khẩu tự phục vụ | Cần hạ tầng gửi email thật — điều kiện mở đăng ký công khai production |
| IAM-OI-03 | Xác minh tư cách người dân địa phương | vẫn `self_declared` |
| IAM-OI-08 | Xoá/ẩn danh tài khoản (quyền được quên) | chỉ vô hiệu hoá |
| OI-01/02/03/10 | Người kiểm duyệt cụ thể; điều kiện duyệt gian hàng/sản phẩm | Human chỉ định người; quy trình thương mại chưa có (G-07) |
| G-01..G-10 | Kiến trúc mục tiêu 2.3 chưa triển khai (Gateway độc lập, Redis, TLS, audit tập trung, vault…) | `SRS_ARCHITECTURE_COMPLIANCE_MATRIX.md` §3 |
