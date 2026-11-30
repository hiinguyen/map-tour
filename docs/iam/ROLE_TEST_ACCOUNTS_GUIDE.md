# Hướng dẫn kiểm thử bằng tài khoản theo vai trò (môi trường local)

Bộ 10 tài khoản kiểm thử chỉ tồn tại trong **CSDL demo cô lập trên máy local** (có marker `map-tour-local-test`). Không có trên production,
không dùng lại cho tài khoản thật. **Tài liệu này không chứa mật khẩu, khoá MFA hay mã khôi phục.**

## A. Danh sách tài khoản

| ID | Tên hiển thị | Email đăng nhập | Vai trò / hồ sơ quyền | Cổng đăng nhập | MFA | Phạm vi dữ liệu |
|---|---|---|---|---|---|---|
| T01 | [Kiểm thử] Du khách | `demo.tourist@maptour.test` | ROLE_TOURIST | `/dang-nhap` | Không | Của chính mình |
| T02 | [Kiểm thử] Người dân | `demo.resident@maptour.test` | ROLE_RESIDENT (làng mẫu) | `/dang-nhap` | Không | Của chính mình |
| T03 | [Kiểm thử] Hộ kinh doanh | `demo.merchant@maptour.test` | ROLE_MERCHANT (suy ra từ tổ chức đã duyệt) | `/dang-nhap` | Không | Tổ chức "[Kiểm thử] Hộ kinh doanh" |
| T04 | [Kiểm thử] Lữ hành | `demo.tour@maptour.test` | ROLE_TOUR_OPERATOR (suy ra từ tổ chức đã duyệt) | `/dang-nhap` | Không | Tổ chức "[Kiểm thử] Đơn vị lữ hành" |
| T05 | [Kiểm thử] Cán bộ quản lý | `demo.officer@maptour.test` | ROLE_GOV_OFFICER | `/admin/login` | Không bắt buộc | Đúng **1 làng mẫu** |
| T06 | [Kiểm thử] Chủ hệ thống | `demo.owner@maptour.test` | Hồ sơ OWNER (toàn hệ thống) | `/admin/login` | **Bắt buộc** | Toàn hệ thống |
| T07 | [Kiểm thử] Quản trị hệ thống | `demo.admin@maptour.test` | SYSTEM_ADMIN | `/admin/login` | **Bắt buộc** | Toàn hệ thống (không quản trị viên khác) |
| T08 | [Kiểm thử] Kiểm duyệt | `demo.reviewer@maptour.test` | CONTENT_MODERATOR | `/admin/login` | **Bắt buộc** | Toàn hệ thống |
| T09 | [Kiểm thử] Biên tập | `demo.editor@maptour.test` | DATA_EDITOR | `/admin/login` | **Bắt buộc** | Toàn hệ thống |
| T10 | [Kiểm thử] Vận hành dữ liệu/AI | `demo.ai@maptour.test` | DATA_AI_OPERATOR | `/admin/login` | **Bắt buộc** | — (chưa có chức năng) |

Làng mẫu = làng đầu tiên theo thứ tự đường dẫn (slug) trong CSDL demo — hiện là **Làng Cự Đà**. Hai tổ chức thử nghiệm (T03, T04) cũng thuộc làng này.

Ghi chú: mọi tài khoản được tạo đúng theo luồng thật — đăng ký (vai trò gốc Du khách) rồi được Owner cấp quyền / duyệt tổ chức — nên tài
khoản quản trị cũng hiển thị thêm chip "Du khách". Ảnh đại diện hiện ký tự "[" vì tên bắt đầu bằng "[Kiểm thử]" (dấu hiệu dữ liệu thử).

## B. Cách dùng

1. Khởi động bản demo (Coordinator hoặc anh chạy lệnh ở mục F). Mở `http://127.0.0.1:5173` (dùng đúng địa chỉ này để không bị đăng xuất khi tải lại trang).
2. Mở tệp thông tin đăng nhập **ngoài repo** (mục F) để lấy mật khẩu. Tệp chỉ chủ máy đọc được (quyền 0600).
3. Tài khoản T06–T10: lần đầu, thêm **Khoá TOTP** của tài khoản (trong tệp) vào Google Authenticator / Microsoft Authenticator
   ("Nhập khoá thủ công", loại *Theo thời gian*). Hoặc lấy mã hiện tại:
   `npm --prefix map-tour/server run demo:totp -- --credentials-file <tệp> --email <email>`.
4. Chọn cổng: T01–T04 dùng `/dang-nhap`; T05–T10 dùng `/admin/login`.
5. Đăng nhập → (T06–T10) nhập mã 6 số → kiểm tra theo mục C.
6. **Đăng xuất** trước khi sang tài khoản tiếp theo; kiểm tra tên/menu của người trước không còn.

## C. Kết quả mong đợi theo vai trò

| ID | Sau đăng nhập | Menu / chức năng được phép | Phải bị chặn |
|---|---|---|---|
| T01 | `/tai-khoan` | Hồ sơ, Bảo mật, Đổi mật khẩu, Phiên đăng nhập, Đóng góp của tôi; xem website công khai; gửi đóng góp | Không có "Khu vực quản lý"; mở `/admin/...` ⇒ "Bạn không có quyền truy cập trang này"; ở `/admin/login` ⇒ "Tài khoản này không có quyền truy cập khu vực quản lý" |
| T02 | `/tai-khoan` | Như T01; vai trò "Người dân địa phương" + làng | Như T01 |
| T03 | `/tai-khoan` | Như T01 + **Tổ chức của tôi** (xem/sửa hồ sơ tổ chức, thành viên) | Không có gian hàng/sản phẩm/đặt chỗ (chưa triển khai); không xem tổ chức khác; không có quản trị |
| T04 | `/tai-khoan` | Như T03 với đơn vị lữ hành | Không có tour/booking (chưa triển khai); không có quản trị |
| T05 | `/admin` | "Phạm vi quản lý địa bàn" (Làng Cự Đà) + **Tổ chức thuộc phạm vi quản lý** (chỉ tổ chức đã duyệt của làng đó, không có liên hệ) | Mọi trang `/admin/...` khác ⇒ không đủ quyền; lọc làng khác ⇒ bị từ chối; không sửa được tài nguyên |
| T06 | `/admin` (sau MFA) | Tất cả mục quản trị: hồ sơ người dân gửi, tài nguyên, làng/điểm/công trình, danh mục, nhập–xuất, người dùng & phân quyền, tổ chức, vai trò, nhật ký | Không thu hồi/khoá được Owner cuối cùng |
| T07 | `/admin` (sau MFA) | Người dùng & phân quyền (không phải quản trị viên khác), tổ chức & đối tác, vai trò (xem), danh mục, nhật ký, xem dữ liệu | Không cấp quyền quản trị/OWNER; không khoá Owner; không duyệt hồ sơ; không xuất Excel |
| T08 | `/admin` (sau MFA) | Hồ sơ người dân gửi: xem, hiệu đính trước duyệt, duyệt/trả lại/từ chối; xem tài nguyên, xác minh tài nguyên | Người dùng & phân quyền ⇒ không đủ quyền; không xuất Excel; không nhập dữ liệu |
| T09 | `/admin` (sau MFA) | Tài nguyên (tạo/sửa), làng/điểm/công trình, nhập Excel/KML/tài nguyên, xuất tài nguyên, mẫu Excel; xem hồ sơ người dân gửi | Không sửa/duyệt hồ sơ người dân gửi; không cấp quyền; không vào người dùng & phân quyền |
| T10 | `/admin` (sau MFA) | Thông báo "Chưa có chức năng nào được triển khai cho hồ sơ quyền của bạn." | Mọi trang quản trị ⇒ không đủ quyền |

## D. Danh sách nghiệm thu (anh đánh dấu)

| ID | Hạng mục | PASS | FAIL | Chưa kiểm tra | Ghi chú |
|---|---|---|---|---|---|
| T01 | Đăng nhập `/dang-nhap`, thấy trang cá nhân đúng tên | ☐ | ☐ | ☐ | |
| T01 | Mở `/admin/resources` ⇒ không đủ quyền, không vòng lặp | ☐ | ☐ | ☐ | |
| T02 | Đăng nhập, thấy vai trò Người dân + làng | ☐ | ☐ | ☐ | |
| T02 | Gửi một đóng góp, thấy trong "Đóng góp của tôi" | ☐ | ☐ | ☐ | |
| T03 | Thấy "Tổ chức của tôi" với hộ kinh doanh thử nghiệm | ☐ | ☐ | ☐ | |
| T04 | Thấy "Tổ chức của tôi" với đơn vị lữ hành thử nghiệm | ☐ | ☐ | ☐ | |
| T05 | `/admin` chỉ có mục địa bàn, đúng 1 làng | ☐ | ☐ | ☐ | |
| T05 | Danh sách tổ chức chỉ thuộc làng được phân công | ☐ | ☐ | ☐ | |
| T06 | Đăng nhập + MFA, thấy đầy đủ bảng điều khiển | ☐ | ☐ | ☐ | |
| T06 | Nhật ký quản trị có các thao tác tạo bộ tài khoản | ☐ | ☐ | ☐ | |
| T07 | Không thấy nút cấp quyền quản trị; quản lý được tài khoản thường | ☐ | ☐ | ☐ | |
| T08 | Hiệu đính và duyệt được hồ sơ; mở Người dùng ⇒ không đủ quyền | ☐ | ☐ | ☐ | |
| T09 | Xuất Excel được; không có nút Duyệt hồ sơ | ☐ | ☐ | ☐ | |
| T10 | Bảng điều khiển báo chưa có chức năng | ☐ | ☐ | ☐ | |
| Chung | Đổi tài khoản không còn tên/menu người trước | ☐ | ☐ | ☐ | |
| Chung | Nhập sai mã MFA ⇒ báo lỗi chung, không vào được | ☐ | ☐ | ☐ | |

Lưu ý khi thử nhiều lần liên tiếp: hệ thống giới hạn 20 lần đăng nhập / 5 phút và 10 lần nhập mã MFA / 5 phút trên mỗi IP; sai 5 lần
liên tiếp sẽ khoá tạm tài khoản 15 phút; mỗi mã 6 số chỉ dùng được một lần. Nếu bị chặn, đợi vài phút (hoặc khởi động lại bản demo).

## E. Khác biệt so với mô tả vai trò trong SRS (chức năng chưa triển khai)

- Hộ kinh doanh: gian hàng, sản phẩm, dịch vụ, báo cáo giao dịch — **chưa có**; chỉ có hồ sơ tổ chức và thành viên.
- Tổ chức lữ hành: tour, booking, thanh toán — **chưa có**.
- Cán bộ quản lý: dự báo, đánh giá tiềm năng, báo cáo thống kê — **chưa có**; chỉ có danh sách tổ chức theo địa bàn.
- Vận hành dữ liệu/AI: dataset, mô hình — **chưa có**.
- Quên mật khẩu qua email — **chưa có**.

## F. Khởi động lại bản demo & thông tin đăng nhập

```bash
# CSDL demo cô lập (ngoài repo), marker map-tour-local-test; tạo/giữ bộ tài khoản (chạy lại không đổi mật khẩu)
npm --prefix map-tour/server run dev:local -- --data-dir ~/.local/share/map-tour-demo/db \
  --seed-role-accounts ~/.local/share/map-tour-demo/credentials.json
cd map-tour && npx vite --port 5173 --host 127.0.0.1   # http://127.0.0.1:5173
```
Thông tin đăng nhập: `~/.local/share/map-tour-demo/credentials.json` (quyền 0600, **không** nằm trong Git). Xoá cả thư mục
`~/.local/share/map-tour-demo/` là xoá toàn bộ dữ liệu demo — không ảnh hưởng dữ liệu nào khác.
