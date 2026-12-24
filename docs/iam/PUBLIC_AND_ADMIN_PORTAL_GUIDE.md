# Hai cổng đăng nhập: người dùng và khu vực quản lý

Map-Tour có **một hệ thống tài khoản duy nhất** (IAM: JWT Ed25519, refresh token xoay vòng trong cookie HttpOnly, CSRF, MFA TOTP,
khoá tài khoản, giới hạn tần suất, audit). Hai cổng đăng nhập chỉ là hai lối vào khác nhau, **không** có bảng tài khoản hay mật khẩu
riêng. Quyền luôn do backend quyết định theo phiên đăng nhập; đăng nhập qua cổng nào cũng **không** cộng thêm quyền.

## 1. Hai cổng

| | Cổng người dùng | Cổng quản lý |
|---|---|---|
| Đường dẫn | `/dang-nhap` | `/admin/login` |
| Dành cho | Du khách, Người dân, Hộ kinh doanh, Tổ chức lữ hành (và mọi tài khoản hợp lệ) | Cán bộ cơ quan quản lý, Owner, Quản trị hệ thống, Kiểm duyệt nội dung, Biên tập viên dữ liệu, Vận hành dữ liệu/AI |
| Sau đăng nhập | `/tai-khoan` (hoặc trang trước đó nếu an toàn và được phép) | `/admin` — bảng điều khiển theo quyền |
| Đăng ký | Liên kết "Đăng ký" chỉ hiện khi chính sách cho phép (mặc định **đóng** trên production) | Không có đăng ký |
| Quên mật khẩu | **Chưa có** (cần hạ tầng email) — không hiển thị | Không có; Owner/vận hành khôi phục bằng CLI |
| Khoá quản trị dùng chung | — | Chỉ hiện ô "Dùng khoá quản trị (chế độ chuyển tiếp)" khi khoá còn bật |

Một người vừa là Người dân vừa là Biên tập viên dùng **cùng email, cùng mật khẩu** ở cả hai cổng. Vào khu vực quản lý vẫn phải qua MFA.

## 2. Quy trình đăng nhập

1. Nhập email + mật khẩu (có nút **Hiện/Ẩn mật khẩu**). Sai thông tin ⇒ thông báo chung, không cho biết email có tồn tại hay không.
2. Tài khoản đã bật MFA ⇒ bước 2 "Mã xác thực (6 số)" hoặc **Dùng mã khôi phục**.
3. Tài khoản quản trị **chưa** bật MFA ⇒ chuyển tới **Tài khoản → Bảo mật** để thiết lập trước khi dùng chức năng quản trị.
4. Điều hướng:
   - Cổng người dùng ⇒ `/tai-khoan`; nếu có `?next=` hợp lệ (đường dẫn nội bộ, đã qua bộ lọc chống open-redirect, và tài khoản được phép mở) ⇒ trang đó.
   - Cổng quản lý ⇒ `/admin`; `?next=` chỉ được dùng nếu thuộc khu vực quản lý **và** tài khoản có quyền mở trang đó.
   - Tài khoản không có quyền quản lý đăng nhập ở `/admin/login` ⇒ ở lại trang với thông báo
     "Tài khoản này không có quyền truy cập khu vực quản lý." và liên kết về trang cá nhân / website.
5. Hết phiên (nhàn rỗi 30 phút / tuyệt đối 8 giờ với phiên quản trị) ⇒ đang ở `/admin…` thì về `/admin/login`, nơi khác về `/dang-nhap`, kèm thông báo.
6. Đăng xuất ⇒ thu hồi phiên ở server, xoá toàn bộ thông tin người dùng trong giao diện; token cũ không còn dùng được.

## 3. Truy cập trực tiếp bằng URL

| Ai | Mở `/admin/...` | API tương ứng |
|---|---|---|
| Chưa đăng nhập | chuyển tới `/admin/login?next=…` | 401 |
| Tài khoản thường | trang "Bạn không có quyền truy cập trang này." (không vòng lặp) | 403 |
| Quản trị chưa bật MFA | chuyển tới Tài khoản → Bảo mật | 403 `mfa_enrollment_required` |
| Có quyền khác (ví dụ Kiểm duyệt mở Người dùng) | trang không đủ quyền | 403 |
| Cán bộ QL ngoài địa bàn | danh sách chỉ có địa bàn được phân công | 404 / 403 `out_of_scope` |

Giao diện chỉ là lớp trình bày; mọi quyết định cho phép/từ chối nằm ở backend (RBAC + phạm vi làng/tenant, `ROLE_PERMISSION_MATRIX.md`).

## 4. Bảng điều khiển và menu theo quyền (`/admin`)

Menu và các thẻ trên bảng điều khiển được tính từ **danh sách quyền do server trả về** cho phiên hiện tại (không theo tên vai trò):

| Nhóm | Mục | Quyền cần |
|---|---|---|
| Kiểm duyệt | Hồ sơ người dân gửi `/admin/surveys` | `contribution.V` (hiệu đính `contribution.U`, duyệt `contribution.A`) |
| Dữ liệu & tài nguyên | Quản lý tài nguyên `/admin/resources`; Làng; Điểm tham quan; Công trình di sản; Dữ liệu khác | `resource.V`, `village.U`, `village.V`, `resource.V`@global |
| Danh mục | Danh mục tài nguyên; Danh mục API | `category.V`@global, `api_catalog.V` |
| Nhập–xuất | Nhập Excel; Nhập KML/KMZ; Nhập tài nguyên; Xuất tài nguyên; Mẫu Excel | `village.C`@global, `village.U`@global, `resource.C`@global, `resource.E`, `resource.V` |
| Tài khoản & phân quyền | Người dùng và phân quyền; Tổ chức & đối tác; Vai trò & hồ sơ quyền | `iam_user.V`, `tenant.V`, `iam_role.V`/`iam_profile.V` (@global) |
| Nhật ký | Nhật ký quản trị | `audit.V`@global |
| Quản lý địa bàn | Tổ chức thuộc phạm vi quản lý `/quan-ly/to-chuc` | ROLE_GOV_OFFICER có ≥ 1 làng được phân công |

Kết quả theo hồ sơ quyền chuẩn:
- **Owner:** tất cả các mục trên (trừ Quản lý địa bàn nếu không phải cán bộ QL).
- **Quản trị hệ thống:** tài khoản (không phải quản trị viên khác), tổ chức, vai trò (xem), danh mục, nhật ký, xem dữ liệu. Không cấp được quyền quản trị/Owner.
- **Kiểm duyệt nội dung:** hồ sơ người dân gửi (xem, hiệu đính trước duyệt, duyệt/trả lại/từ chối), xác minh tài nguyên. Không quản lý tài khoản.
- **Biên tập viên dữ liệu:** tài nguyên, làng/điểm/công trình, nhập/xuất (có thể giới hạn theo làng). Không duyệt, không cấp quyền.
- **Cán bộ cơ quan quản lý:** địa bàn được phân công và danh sách tổ chức đã duyệt trong địa bàn (không có thông tin liên hệ). Chưa phân công ⇒ thông báo "Bạn chưa được phân công phạm vi quản lý."
- **Vận hành dữ liệu/AI:** "Chưa có chức năng nào được triển khai cho hồ sơ quyền của bạn." (dataset/model chưa có).

## 5. Khu vực cá nhân (`/tai-khoan`)
Hồ sơ, Bảo mật (MFA), Đổi mật khẩu, Phiên đăng nhập, Đóng góp của tôi (chỉ phiếu của chính mình), Tổ chức của tôi (khi có), Phạm vi
quản lý (cán bộ QL). Menu tài khoản trên website hiện "Khu vực quản lý" chỉ khi tài khoản có quyền quản lý.

## 6. Chức năng chưa triển khai (không có nút/menu giả)
Quên mật khẩu qua email, xác minh email; booking, thanh toán, gian hàng/sản phẩm/dịch vụ, tour (Hộ kinh doanh / Lữ hành mới có hồ sơ tổ
chức); báo cáo – thống kê – dự báo cho cơ quan quản lý; dataset/mô hình AI; công bố tài nguyên.

## 7. Thử nghiệm local

```bash
npm --prefix map-tour/server run dev:local -- --ephemeral --port 8797 --key-file /tmp/k.txt --owner-file /tmp/owner.json
cd map-tour && VITE_API_PROXY_TARGET=http://127.0.0.1:8797 npx vite --port 5174
```
- Mở `http://localhost:5174/admin/login`, đăng nhập Owner bằng email/mật khẩu trong `/tmp/owner.json`; mã 6 số: thêm `totpSecret` vào ứng
  dụng xác thực. Tạo thêm tài khoản bằng `/dang-ky`, rồi Owner cấp hồ sơ quyền ở **Người dùng và phân quyền**.
- Kiểm thử tự động: `npm --prefix map-tour run e2e -- e2e/portals.spec.ts`.
