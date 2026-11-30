# Hướng dẫn sử dụng — Tài khoản, Người dùng và Phân quyền

Dành cho người dùng cuối và người quản trị Map-Tour. Ảnh minh hoạ: `docs/ui/evidence/AT-IAM-04/` và `docs/ui/evidence/AT-IAM-08/` (6 cỡ màn hình).

## 1. Người dùng

| Việc | Cách làm |
|---|---|
| Đăng ký | Góc trên phải → **Đăng nhập** → **Đăng ký ngay**. Chọn **Du khách** hoặc **Người dân địa phương** (chọn làng của mình). Mật khẩu từ 10 ký tự, không dùng mật khẩu phổ biến. Sau khi gửi, hệ thống luôn hiện cùng một thông báo "Đã ghi nhận yêu cầu đăng ký…" (vì lý do bảo mật, không cho biết email đã có tài khoản hay chưa) → bấm **Đăng nhập**. Nếu trang báo "Đăng ký tài khoản đang tạm đóng", liên hệ quản trị. Hệ thống **chưa gửi email** xác nhận. |
| Đăng nhập | **Đăng nhập** (`/dang-nhap`) → email + mật khẩu (nút **Hiện mật khẩu** để kiểm tra lại). Nhập sai nhiều lần liên tiếp, tài khoản tạm khoá 15 phút (tăng dần). |
| Tài khoản của tôi | Menu tên người dùng → **Tài khoản**: Hồ sơ (họ tên, điện thoại), **Bảo mật** (xác thực hai lớp), Đổi mật khẩu (đăng xuất các thiết bị khác), Phiên đăng nhập (đăng xuất từng thiết bị hoặc tất cả), Đóng góp của tôi, Tổ chức của tôi. |
| Quên mật khẩu | Chưa có tự phục vụ qua email. Liên hệ quản trị; người vận hành máy chủ đặt lại bằng `iam:reset-password`. |
| Cơ quan quản lý | **Tài khoản → Phạm vi quản lý** hiện các làng được phân công và liên kết **Tổ chức thuộc phạm vi quản lý** (`/quan-ly/to-chuc`): danh sách hộ kinh doanh / đơn vị lữ hành đã duyệt trong địa bàn, chỉ đọc, không có thông tin liên hệ. Chưa được phân công ⇒ chỉ xem dữ liệu công khai. |
| Đăng ký hộ kinh doanh / đơn vị lữ hành | **Tài khoản → Tổ chức của tôi → Đăng ký**. Hồ sơ ở trạng thái **Chờ duyệt** cho đến khi quản trị duyệt; chỉ khi được duyệt mới có tư cách hộ kinh doanh / lữ hành. |
| Đóng góp thông tin di sản | Không bắt buộc đăng nhập (giữ như Module 4.1). Nếu đang đăng nhập, phiếu được gắn với tài khoản và hiện ở **Đóng góp của tôi**. |
| Xem tài nguyên công khai | Không cần tài khoản. |

## 2. Quản trị viên

Đăng nhập tại **cổng quản lý** `/admin/login` (hoặc từ website: menu tên người dùng → **Khu vực quản lý**) → **bảng điều khiển** `/admin`
chỉ hiện các chức năng tài khoản được phép. Thanh quản trị chỉ hiện các mục mà tài khoản
có quyền; backend luôn kiểm tra lại quyền và phạm vi.

### Xác thực hai lớp (bắt buộc với mọi tài khoản quản trị)
1. Lần đầu đăng nhập sau khi được cấp quyền: hệ thống chuyển tới **Tài khoản → Bảo mật** và yêu cầu bật xác thực hai lớp trước khi dùng chức năng quản trị.
2. Nhập lại mật khẩu → quét mã QR bằng ứng dụng xác thực (Google Authenticator, Microsoft Authenticator…) hoặc nhập khoá thủ công → nhập mã 6 số.
3. Lưu **10 mã khôi phục** (chỉ hiện một lần, mỗi mã dùng một lần) ở nơi an toàn, ngoài máy tính.
4. Từ đó mỗi lần đăng nhập: mật khẩu → mã 6 số (hoặc **Dùng mã khôi phục**).
5. Phiên quản trị tự hết hạn sau **30 phút không thao tác** hoặc **8 giờ** kể từ khi đăng nhập — đăng nhập lại.
6. Được cấp thêm quyền ⇒ đăng xuất và đăng nhập lại (có mã 6 số) để quyền mới có hiệu lực. Bị thu hồi quyền ⇒ mất ngay.
7. Mất điện thoại: Owner vào chi tiết người dùng → **Đặt lại xác thực hai lớp** (ghi lý do). Owner cuối cùng mất thiết bị: người vận hành máy chủ chạy `iam:reset-mfa`.

| Hồ sơ quyền | Dùng để |
|---|---|
| **Chủ sở hữu hệ thống (Owner)** | Toàn quyền; là người duy nhất cấp/thu hồi quyền quản trị, tạo/sửa hồ sơ quyền tuỳ chỉnh. Không thể thu hồi/khoá Owner cuối cùng. |
| **Quản trị hệ thống** | Quản lý tài khoản người dùng (không phải quản trị viên), vai trò nghiệp vụ, duyệt tổ chức, danh mục dùng chung, xem nhật ký. |
| **Kiểm duyệt nội dung** | Xem, **hiệu đính trước khi duyệt** và **duyệt / trả lại / từ chối** hồ sơ người dân gửi; xác minh / trả lại / lưu trữ tài nguyên. Không chỉnh sửa tài nguyên. |
| **Biên tập viên dữ liệu** | Tạo/sửa làng, điểm, công trình, tài nguyên, ảnh; nhập/xuất Excel. Xem hồ sơ người dân gửi nhưng **không** sửa, **không** duyệt, **không** công bố. Có thể được giới hạn theo làng. |
| **Vận hành dữ liệu/AI** | Dự phòng cho dataset/mô hình (chưa có chức năng). |

### Các thao tác chính

1. **Người dùng và phân quyền** (`/admin/users`): tìm (có dấu hoặc không dấu), lọc trạng thái/vai trò/hồ sơ quyền.
2. Mở một người dùng:
   - **Khoá / Mở khoá / Vô hiệu hoá / Kích hoạt lại** (phải ghi lý do). Khoá hoặc vô hiệu hoá sẽ đăng xuất người đó ngay.
   - **Vai trò nghiệp vụ**: gán/thu hồi Du khách, Người dân địa phương (kèm làng), Cơ quan quản lý. Với Cơ quan quản lý: chọn
     **Phạm vi quản lý** (một hay nhiều làng) và **bắt buộc ghi lý do**; bỏ chọn hết = chỉ xem dữ liệu công khai.
     Hộ kinh doanh / Lữ hành không gán tay — có được khi tổ chức của họ được duyệt.
   - **Quyền quản trị** (chỉ Owner): chọn hồ sơ quyền + phạm vi **Toàn hệ thống** hoặc **Theo làng** (chọn làng). Có hiệu lực ngay.
   - **Thu hồi tất cả phiên**.
3. **Tổ chức & đối tác** (`/admin/tenants`): duyệt / từ chối / đình chỉ / kích hoạt lại hồ sơ hộ kinh doanh, đơn vị lữ hành; xem thành viên.
4. **Vai trò & hồ sơ quyền** (`/admin/roles`): xem 5 vai trò nghiệp vụ và quyền của từng hồ sơ; Owner tạo/sửa/lưu trữ hồ sơ tuỳ chỉnh
   (hệ thống cảnh báo và chặn quyền nguy hiểm; hồ sơ đang được dùng không lưu trữ được).
5. **Nhật ký quản trị** (`/admin/audit`): lọc theo người thực hiện, hành động, đối tượng, kết quả, khoảng ngày; "Xem chi tiết" để thấy
   trước/sau thay đổi và mã truy vết. Nhật ký chỉ đọc, không sửa/xoá được.

### Phạm vi theo làng
Người được cấp quyền **Theo làng** chỉ thấy và sửa tài nguyên, hồ sơ người dân gửi, làng/điểm/công trình của các làng đó; xuất Excel
tự lọc theo các làng đó. Các chức năng toàn hệ thống (nhập lô, KML, danh mục, dữ liệu khác) cần quyền **Toàn hệ thống**.

### Khoá quản trị dùng chung (chế độ chuyển tiếp)
Trong giai đoạn chuyển đổi, trang quản trị còn ô **"Dùng khoá quản trị (chế độ chuyển tiếp)"**. Khoá này chỉ làm được các việc cũ
(nhập, sửa, duyệt dữ liệu), **không** quản lý được tài khoản/quyền, và mọi thao tác ghi nhật ký là "Khoá quản trị dùng chung".
Khi tắt (`AUTH_LEGACY_ADMIN_KEY=disabled`) ô này biến mất. Xem `LEGACY_ADMIN_KEY_MIGRATION_PLAN.md`.

## 3. Người vận hành (kỹ thuật)

- Tạo Owner đầu tiên trên một môi trường mới: `npm --prefix map-tour/server run iam:bootstrap-owner -- --email <email> --full-name "<tên>"`
  (mật khẩu nhập ẩn hoặc qua `IAM_BOOTSTRAP_PASSWORD`). Từ chối nếu đã có Owner; từ chối trên production nếu không có cờ xác nhận.
  **Chưa chạy trên production.** Quy trình production: `RELEASE_AND_ROLLBACK_PLAN.md` §4.
- Khôi phục (chỉ trên máy chủ): `iam:reset-mfa -- --email <email>`, `iam:reset-password -- --email <email>` (production cần
  `--i-understand-this-is-production`; thu hồi mọi phiên; ghi audit).
- Local: `npm --prefix map-tour/server run dev:local -- --ephemeral --owner-file /tmp/owner.json` tạo Owner tạm (`owner@map-tour.local`)
  đã bật TOTP; tệp JSON chứa email, mật khẩu tạm và `totpSecret` (chỉ dùng local, xoá khi xong).
- Biến môi trường: `IAM_HANDOVER.md` §Environment Variables.
