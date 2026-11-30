# Chính sách Tenant & Phạm vi dữ liệu (Scoped ABAC)

Căn cứ: SRS Ch.8 (`own`, `provider`, `related`, `*`), BR-USER-03/04, BR-MKT-01/04, FR-HKD-12, AC-USR-03, AC-MKT-02,
KT §11.1 (tenant, provider_id dưới tenant), KT §12.1 (scope modifiers), KT §12.3 (PEP so sánh X-User-Id/X-Tenant-Id với trường sở hữu).

## 1. Nguyên tắc

1. **Quyết định tại backend.** Mỗi kiểm tra = `có quyền (object.action)` **và** `đối tượng nằm trong phạm vi` (SRS Ch.8 câu cuối, KT §12.3).
2. **Không tin client.** Tenant/village/user id do client gửi chỉ là *yêu cầu*; backend tra membership/grant/chủ sở hữu trong CSDL.
   Header `X-User-Id`, `X-Tenant-Id`, `X-User-Roles` từ Internet bị xoá trước mọi router (`API_GATEWAY_INTEGRATION.md`).
3. **Mặc định từ chối.** Endpoint chưa khai báo bộ phân giải phạm vi ⇒ chỉ grant `global` dùng được.
4. **Không lộ sự tồn tại.** Đối tượng ngoài phạm vi trả **404** (đọc) hoặc **403** (thao tác trên tập hợp) — không trả dữ liệu.
5. Quyền `*` trong Ch.8 **không** được suy diễn thành quyền toàn hệ thống (chỉ thị §4.3).

## 2. Các phạm vi

| Phạm vi | Nghĩa | Kiểm tra | Áp dụng hiện nay |
|---|---|---|---|
| `public` | dữ liệu đã công khai | không cần đăng nhập | `/api/villages`, `/api/v1/*` |
| `own` | bản ghi mà `user_id` của principal là chủ | `row.owner_user_id = principal.userId` | hồ sơ, phiên, đóng góp của tôi (`survey_records.contributor_user_id`) |
| `tenant` | bản ghi thuộc tenant mà principal là thành viên **active**, tenant **active** | join `tenant_memberships` | hồ sơ tenant, danh sách thành viên |
| `provider` | bản ghi (booking/đơn) gắn với tenant/provider của principal | như `tenant` + `provider_id` | **chưa có đối tượng** (booking chưa có) |
| `related` | giao dịch mà principal là một bên | `customer_id = me OR provider tenant ∈ my tenants` | **chưa có đối tượng** (payment/review chưa có) |
| `village` | grant quản trị giới hạn theo danh sách làng | `row.village_id ∈ grant.scope_village_ids` | 4.1 phiếu, 4.4 tài nguyên, xuất Excel, làng/điểm/công trình |
| `global` | toàn hệ thống | grant `scope_type = global` | mọi route quản trị còn lại |

## 3. Tenant

- Loại: `merchant` (hộ gia đình kinh doanh / HTX / gian hàng — ACT-03) và `tour_operator` (ACT-04). Mỗi tenant có `id` riêng (Tenant ID).
- Vòng đời: `pending` (vừa đăng ký) → `active` (SYSTEM_ADMIN/OWNER duyệt, `tenant.A`) | `rejected`; `active` ↔ `suspended`.
  Người đăng ký **không** tự làm tenant active (UC-HKD-01, UC-LH-01; chỉ thị §6.1). Điều kiện duyệt chi tiết: **OPEN OI-02**.
- Thành viên: `owner` (người tạo), `manager`, `collaborator` (người dân tham gia gian hàng — FR-HKD-12, KT §11.1 "provider_id dưới tenant").
  - owner/manager: xem/sửa hồ sơ tenant, mời/thu hồi collaborator.
  - collaborator: chỉ xem hồ sơ tenant; dữ liệu riêng của collaborator (provider_id) — chờ đối tượng thương mại.
  - Không ai tự nâng mình lên owner; không thu hồi owner cuối cùng của tenant.
- ROLE_MERCHANT / ROLE_TOUR_OPERATOR có hiệu lực ⇔ ≥1 membership active trong tenant active cùng loại (AD-01).
- Tenant `suspended`: mọi quyền `@tenant` của thành viên bị từ chối ngay.

## 4. Cơ quan quản lý (ROLE_GOV_OFFICER) — OI-11 ĐÃ ĐÓNG (AD-IAM-04, 2026-11-30)

- Role và **địa bàn** chỉ do quản trị có `iam_role.U` (OWNER/SYSTEM_ADMIN) phân công; **bắt buộc lý do**; audit trước/sau
  (`iam.role.grant`, `iam.role.gov_jurisdiction_update`), `verification = admin_assigned`.
- Địa bàn = `user_roles.scope_village_ids` — danh sách làng **tường minh**. Không có giá trị "toàn hệ thống" hay "toàn vùng ĐBSH";
  quản lý nhiều địa bàn ⇒ liệt kê từng làng trong một phân công có lý do.
- **Chưa phân công** ⇒ chỉ dữ liệu công khai như mọi người (`/api/v1/gov/*` ⇒ `403 no_jurisdiction`).
- **Có phân công** ⇒ `tenant.V@village`: danh sách/chi tiết tổ chức (hộ KD, lữ hành) **đã duyệt** trong các làng đó
  (`/api/v1/gov/tenants`) — chỉ tên, loại, làng, trạng thái, ngày duyệt, số thành viên; **không** liên hệ, **không** danh tính thành viên.
- Ngoài phạm vi: chi tiết ⇒ 404; bộ lọc `villageId` ngoài phạm vi ⇒ `403 out_of_scope`. Phạm vi đọc từ CSDL mỗi request ⇒ gỡ phân
  công có hiệu lực ngay. Cơ quan QL **không** có quyền `/api/admin/*`, không xuất Excel, không xem đóng góp chưa duyệt / dữ liệu cá nhân.
- `assessment.V`, `txn_report.V`, `forecast.V` @village được khai báo cho chức năng tương lai — chưa có endpoint, không cấp.

## 5. Phạm vi quản trị theo làng

- Grant `{profile, scope_type: 'village', scope_village_ids: [...]}` (≥1 làng hợp lệ).
- Danh sách (4.4 tài nguyên, 4.1 phiếu, xuất Excel): backend **ép** bộ lọc làng = giao của bộ lọc client với tập làng được phép; client
  yêu cầu làng ngoài phạm vi ⇒ kết quả rỗng (không lỗi để tránh dò).
- Chi tiết / thao tác: tra `village_id` của bản ghi; ngoài phạm vi ⇒ 404.
- Tạo mới (4.4) với `villageId` ngoài phạm vi hoặc không có làng (tài nguyên độc lập) ⇒ 403 `out_of_scope`.
- Nhập lô (4.2), KML, Excel phiếu làng, đối tượng chung, danh mục 4.3, media chung ⇒ cần grant `global` (mặc định từ chối).
- Nhiều grant: quyền = hợp; phạm vi của một quyền = hợp phạm vi các grant chứa quyền đó (grant `global` thắng).

## 6. Riêng tư dữ liệu cá nhân (NFR-SEC-05, NFR-PRV-01, AC-SEC-01, KT §13.1)

| Trường | Chủ tài khoản | SYSTEM_ADMIN / OWNER (`iam_user.V`) | Thành viên cùng tenant | Moderator / Editor / Gov / khác |
|---|---|---|---|---|
| Họ tên | ✓ | ✓ | ✓ | — |
| Email, điện thoại | ✓ | ✓ | owner/manager thấy email thành viên | — |
| Trạng thái, vai trò, grant | ✓ | ✓ | vai trò trong tenant | — |
| Phiên đăng nhập (IP, trình duyệt) | ✓ | ✓ | — | — |
| Mật khẩu / băm / refresh token | **không bao giờ trả ra** | không | không | không |
| Đóng góp của người dùng | ✓ (của mình) | qua màn hình 4.1 (không hiện email người đóng góp nếu không có `iam_user.V`) | — | — |

Xuất Excel 4.2 tiếp tục **không** xuất trường nhạy cảm (đã có), không thêm trường người dùng nào.
