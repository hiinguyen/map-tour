# Hướng dẫn tích hợp API — Nền tảng Tài nguyên Du lịch Map Tour

- **Phiên bản danh mục:** `1.0.0`
- **Thời điểm sinh tài liệu:** `2026-12-10T11:29:28.583Z`
- **Thống kê sẵn sàng:** 147 LIVE · 0 PARTIAL · 2 PLANNED · 6 BLOCKED (tổng 155 mục)
- **Phạm vi:** Phạm vi danh mục: chỉ các API liên quan 4.1–4.4 và dữ liệu làng/điểm; không phải toàn hệ thống.

Tài liệu liên quan cùng thư mục:
- `MAP_TOUR_API_CATALOG.xlsx` — Bảng danh mục 17 cột (tiếng Việt) kèm sheet Hướng dẫn và Thông tin.
- `openapi.json` — Đặc tả OpenAPI 3.0.3 cho các API đang hoạt động và mục `x-planned` cho các API dự kiến/tạm chặn.

---

## 1. Xác thực & Chính sách truy cập

| Nhóm API | Cơ chế xác thực | Ghi chú bảo mật |
|---|---|---|
| API công khai `/api/v1/*` (làng, điểm, danh mục) | Không cần khoá (chỉ `GET`) | Bật CORS `*`, chỉ cho phép `GET, HEAD, OPTIONS`, không gửi credentials; giới hạn 120 yêu cầu/phút/IP |
| API định danh & quản lý người dùng `/api/v1/auth|users|roles|admin-profiles|tenants|audit-events` | `Authorization: Bearer <JWT>` (riêng `/auth/refresh`, `/auth/logout` dùng cookie `mt_refresh` + `X-CSRF-Token`) | Bật CORS `CORS_ORIGIN` + `credentials: true`; khoá quản trị dùng chung luôn bị từ chối `401` |
| API quản trị `/api/admin/*` | `Authorization: Bearer <JWT>` theo quyền & phạm vi làng (khoá `x-admin-key` chỉ trong chế độ chuyển tiếp) | Kiểm tra quyền RBAC + phạm vi làng tại backend; ghi nhật ký thao tác đặc quyền |
| Đóng góp khảo sát `/api/public/surveys/:id*` | Header `x-survey-token: <SURVEY_TOKEN>` | Token chỉ gửi qua header, không truyền trên query string |

---

## 2. Cấu trúc lỗi chuẩn & Truy vết yêu cầu (`/api/v1/*`)

Mọi phản hồi từ `/api/v1/*` đều kèm header `X-Request-Id` (hệ thống tự sinh UUID hoặc giữ lại `X-Request-Id` hợp lệ do phía gọi gửi lên).
Mọi lỗi trên `/api/v1/*` dùng cùng một cấu trúc JSON và **không bao giờ** trả stack trace:

```json
{
  "error": {
    "code": "invalid_parameter",
    "message": "Tham số pageSize phải từ 1 đến 100.",
    "details": {
      "param": "pageSize",
      "value": "500",
      "min": 1,
      "max": 100
    }
  }
}
```

Các mã lỗi chính của `/api/v1/*`:
- `400 invalid_parameter`: tham số phân trang, sắp xếp, ngày ISO 8601 hoặc bộ lọc không hợp lệ.
- `404 not_found`: không tìm thấy bản ghi hoặc đường dẫn API (kể cả các đường dẫn đang tạm chặn).
- `405 method_not_allowed`: gọi phương thức khác `GET`/`HEAD`/`OPTIONS` vào endpoint công khai.
- `429 rate_limited`: vượt quá 120 yêu cầu/phút/IP (kèm header `Retry-After`).
- `500 internal_error`: lỗi phía máy chủ (đã ẩn toàn bộ chi tiết nội bộ).

---

## 3. Phân trang, lọc, sắp xếp và đồng bộ tăng dần

- **Phân trang:** `page` (số nguyên `>= 1`, mặc định `1`), `pageSize` (số nguyên `1..100`, mặc định `20`).
- **Kết quả phân trang:** `{ "items": [...], "total": 25, "page": 1, "pageSize": 20 }`.
- **Tìm kiếm không dấu:** tham số `q` hỗ trợ nhập có dấu hoặc không dấu tiếng Việt.
- **Đồng bộ tăng dần:** tham số `updatedSince` theo chuẩn ISO 8601 (ví dụ `2026-01-01` hoặc `2026-01-01T00:00:00Z`) lọc các bản ghi có `updatedAt >= updatedSince`.
- **Sắp xếp an toàn:** chỉ chấp nhận các trường trong danh sách cho phép (`sort`) và chiều `order=asc|desc`.

---

## 4. Ví dụ tích hợp nhanh (dữ liệu giả lập)

### 4.1 Lấy danh sách làng công khai (`/api/v1/villages`)

```bash
curl -s "http://localhost:8787/api/v1/villages?page=1&pageSize=20&sort=name&order=asc"
```

```json
{
  "items": [
    {
      "id": "10000000-0000-4000-8000-000000000001",
      "slug": "lang-uoc-le",
      "name": "Làng Ước Lễ",
      "adminLocation": "Xã Dân Hoà, huyện Thanh Oai, Hà Nội",
      "mainOccupations": ["Làm giò chả truyền thống"],
      "foundedPeriod": "Thế kỷ XVI",
      "coverUrl": "/api/uploads/villages/sample.jpg",
      "updatedAt": "2026-01-15T08:30:00.000Z"
    }
  ],
  "total": 1,
  "page": 1,
  "pageSize": 20
}
```

### 4.2 Đồng bộ tăng dần điểm bản đồ (`/api/v1/sites`)

```bash
curl -s "http://localhost:8787/api/v1/sites?village=lang-uoc-le&updatedSince=2026-01-01T00:00:00Z&sort=updatedAt&order=asc&pageSize=50"
```

### 4.3 Lấy cây danh mục phân loại chuẩn (`/api/v1/resource-categories/tree`)

```bash
curl -s "http://localhost:8787/api/v1/resource-categories/tree?activeOnly=true"
```

### 4.4 Tải mẫu Excel, nhập và xuất dữ liệu (Khu quản trị)

```bash
# 1) Tải mẫu Excel nhóm Di sản kiến trúc
curl -s -H "x-admin-key: <ADMIN_KEY>" \
  -o mau-kien-truc.xlsx \
  "http://localhost:8787/api/admin/resource-templates/group/kien_truc.xlsx"

# 2) Tải tệp lên vùng đệm xem trước (hỗ trợ .xlsx, .xml, .json)
curl -s -X POST -H "x-admin-key: <ADMIN_KEY>" \
  -F "file=@mau-kien-truc.xlsx" \
  -F "sourceName=Sở VHTTDL Hà Nội" \
  "http://localhost:8787/api/admin/resource-imports"

# 3) Xác nhận nhập lô dữ liệu (thay <BATCH_ID> bằng id trả về ở bước 2)
curl -s -X POST -H "x-admin-key: <ADMIN_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"acceptDuplicates": [], "acceptReview": []}' \
  "http://localhost:8787/api/admin/resource-imports/<BATCH_ID>/commit"

# 4) Xuất Excel theo bộ lọc hiện tại
curl -s -H "x-admin-key: <ADMIN_KEY>" \
  -o tai-nguyen-du-lich.xlsx \
  "http://localhost:8787/api/admin/resource-exports.xlsx?village=lang-uoc-le&group=kien_truc"
```

---

## 5. Giới hạn kỹ thuật & An toàn hệ thống

- **Tốc độ truy cập `/api/v1/*`:** 120 yêu cầu/phút/IP.
- **Kích thước tệp nhập liệu:** tối đa `10 MB`, tối đa `2.000` dòng/lô; nhận diện định dạng theo magic bytes (`.xlsx`, `.xml`, `.json`).
- **Bảo vệ tệp nhập:** chặn zip bomb (đo dung lượng giải nén thực tế `<= 50 MB`, tỷ lệ `<= 100:1`, tối đa `200` entry), chặn macro VBA, chặn công thức Excel, chặn XXE/DOCTYPE, giới hạn độ sâu XML/JSON tối đa `10` cấp.
- **Xuất Excel:** tối đa `5.000` dòng/lần xuất (vượt quá trả `413 export_too_large`), ghi theo luồng (streaming), tự động thêm dấu `'` chống formula injection cho chuỗi bắt đầu bằng `= + - @ \t \r`.
- **Bảo mật dữ liệu nhạy cảm:** không bao giờ xuất hay trả qua API công khai dữ liệu doanh thu nội bộ sản phẩm nghề, thông tin liên hệ người đóng góp khảo sát hay các trường hạn chế.

---

## 6. Tổng hợp API công khai đang hoạt động vs. Đang tạm chặn / Dự kiến

### 6.1 API công khai v1 đang hoạt động (`LIVE`)

| Mã API | Method | Endpoint | Mục đích |
|---|---|---|---|
| `PUB-01` | `GET` | `/api/v1` | Cung cấp thông tin phiên bản, danh sách endpoint công khai, giới hạn phân trang và tần suất của API v1. |
| `PUB-02` | `GET` | `/api/v1/villages` | Tra cứu danh sách làng công khai có phân trang, tìm kiếm không dấu, sắp xếp và đồng bộ tăng dần. |
| `PUB-03` | `GET` | `/api/v1/villages/:slug` | Lấy thông tin tóm tắt công khai của một làng theo slug. |
| `PUB-04` | `GET` | `/api/v1/villages/:slug/sites` | Lấy danh sách điểm/vùng bản đồ công khai thuộc một làng cụ thể có phân trang, lọc và đồng bộ tăng dần. |
| `PUB-05` | `GET` | `/api/v1/sites` | Tra cứu và đồng bộ tăng dần toàn bộ điểm bản đồ công khai trên các làng. |
| `PUB-06` | `GET` | `/api/v1/sites/:id` | Lấy thông tin công khai của một điểm bản đồ theo mã định danh UUID. |
| `PUB-07` | `GET` | `/api/v1/resource-categories` | Cung cấp bảng mã phân loại tài nguyên du lịch dạng danh sách phẳng để hệ thống ngoài đối chiếu mã chuẩn. |
| `PUB-08` | `GET` | `/api/v1/resource-categories/tree` | Cung cấp cây phân loại tài nguyên du lịch dạng phân cấp đầy đủ. |
| `IAM-AUTH-01` | `GET` | `/api/v1/auth/config` | Trả về trạng thái mở đăng ký, chính sách MFA cho quản trị, chế độ khoá chuyển tiếp và thời hạn access token. |
| `IAM-AUTH-07` | `GET` | `/api/v1/auth/me` | Trả về hồ sơ, vai trò, địa bàn cơ quan quản lý (nếu có) và tập quyền hiệu lực của phiên đăng nhập hiện tại. |
| `IAM-AUTH-02` | `GET` | `/api/v1/auth/jwks.json` | Công bố khoá công khai Ed25519 (EdDSA) để xác minh chữ ký JWT. |
| `IAM-AUTH-03` | `POST` | `/api/v1/auth/register` | Tiếp nhận yêu cầu tạo tài khoản với vai trò ROLE_TOURIST hoặc ROLE_RESIDENT (gắn làng nghề), chống dò email tồn tại. |
| `IAM-AUTH-04` | `POST` | `/api/v1/auth/login` | Xác thực thông tin đăng nhập, kiểm tra khoá chống brute-force; trả thử thách MFA nếu đã bật TOTP hoặc cấp phiên đăng nhập. |
| `IAM-AUTH-08` | `POST` | `/api/v1/auth/mfa/verify` | Hoàn tất đăng nhập bước 2 bằng mã TOTP 6 chữ số hoặc mã khôi phục dùng một lần, chống phát lại bước TOTP và cấp phiên đặc quyền. |
| `IAM-AUTH-05` | `POST` | `/api/v1/auth/refresh` | Cấp access token mới và xoay vòng refresh token; phát hiện dùng lại token cũ để thu hồi cả họ phiên. |
| `IAM-AUTH-06` | `POST` | `/api/v1/auth/logout` | Thu hồi phiên hiện tại trong CSDL và xoá cookie xác thực. |
| `IAM-ME-01` | `GET` | `/api/v1/users/me` | Trả về thông tin tài khoản, vai trò, hồ sơ quản trị, tenant và danh sách quyền có phạm vi của người đang đăng nhập. |
| `IAM-ME-02` | `PATCH` | `/api/v1/users/me` | Cập nhật họ tên và số điện thoại của người đang đăng nhập. |
| `IAM-ME-03` | `POST` | `/api/v1/users/me/password` | Xác minh mật khẩu hiện tại, lưu mật khẩu mới (Argon2id) và thu hồi toàn bộ phiên đăng nhập khác. |
| `IAM-ME-04` | `GET` | `/api/v1/users/me/sessions` | Liệt kê các phiên đang hoạt động của người đang đăng nhập kèm cờ phiên hiện tại. |
| `IAM-ME-05` | `POST` | `/api/v1/users/me/sessions/revoke-all` | Thu hồi ngay lập tức toàn bộ phiên đăng nhập của chính người dùng. |
| `IAM-ME-06` | `POST` | `/api/v1/users/me/sessions/:id/revoke` | Thu hồi phiên theo mã phiên thuộc sở hữu của người đang đăng nhập. |
| `IAM-ME-07` | `GET` | `/api/v1/users/me/contributions` | Xem tóm tắt trạng thái các phiếu khảo sát do chính tài khoản đang đăng nhập đóng góp. |
| `IAM-ME-08` | `GET` | `/api/v1/users/me/mfa` | Trả về trạng thái bật/chờ kích hoạt TOTP, thời điểm tạo và số mã khôi phục còn lại. |
| `IAM-ME-09` | `POST` | `/api/v1/users/me/mfa/totp/setup` | Xác minh mật khẩu hiện tại, tạo yếu tố TOTP ở trạng thái pending và trả otpauthUri + secretBase32 duy nhất một lần. |
| `IAM-ME-10` | `POST` | `/api/v1/users/me/mfa/totp/confirm` | Xác minh mã TOTP 6 chữ số để kích hoạt MFA, nâng cấp phiên hiện tại, thu hồi mọi phiên khác và trả 10 mã khôi phục một lần duy nhất. |
| `IAM-ME-11` | `POST` | `/api/v1/users/me/mfa/recovery-codes` | Xác minh mã TOTP hiện tại, vô hiệu hoá toàn bộ mã khôi phục cũ và cấp 10 mã khôi phục mới. |
| `IAM-ME-12` | `POST` | `/api/v1/users/me/mfa/disable` | Thu hồi TOTP và xoá mã khôi phục của tài khoản không có quyền quản trị sau khi xác nhận mật khẩu và mã TOTP. |
| `IAM-USR-01` | `GET` | `/api/v1/users` | Tra cứu tài khoản người dùng theo từ khoá không dấu, trạng thái, vai trò, hồ sơ quản trị hoặc tenant. |
| `IAM-USR-02` | `GET` | `/api/v1/users/:id` | Xem hồ sơ, vai trò nghiệp vụ, admin grant, thành viên tenant, tóm tắt phiên và 20 sự kiện audit gần nhất. |
| `IAM-USR-03` | `POST` | `/api/v1/users/:id/status` | Thay đổi trạng thái tài khoản có ghi lý do, khoá lạc quan revision và thu hồi phiên ngay khi khoá/vô hiệu hoá. |
| `IAM-USR-04` | `POST` | `/api/v1/users/:id/sessions/revoke-all` | Buộc đăng xuất ngay lập tức tất cả phiên của một tài khoản người dùng. |
| `IAM-USR-05` | `POST` | `/api/v1/users/:id/roles` | Gán vai trò ROLE_TOURIST, ROLE_RESIDENT (kèm villageId) hoặc ROLE_GOV_OFFICER (kèm villageIds và lý do) cho tài khoản. |
| `IAM-USR-09` | `PUT` | `/api/v1/users/:id/roles/ROLE_GOV_OFFICER/jurisdiction` | Cập nhật danh sách làng nghề thuộc phạm vi quản lý của tài khoản có vai trò ROLE_GOV_OFFICER. |
| `IAM-USR-06` | `POST` | `/api/v1/users/:id/roles/:role/revoke` | Thu hồi vai trò nghiệp vụ trực tiếp đang hoạt động của tài khoản. |
| `IAM-USR-07` | `POST` | `/api/v1/users/:id/admin-grants` | Cấp hồ sơ quyền quản trị kèm phạm vi toàn hệ thống hoặc theo danh sách làng cho người dùng đang hoạt động. |
| `IAM-USR-08` | `POST` | `/api/v1/users/:id/admin-grants/:grantId/revoke` | Thu hồi ngay lập tức một bản ghi admin grant của người dùng. |
| `IAM-USR-10` | `POST` | `/api/v1/users/:id/mfa/reset` | Thu hồi yếu tố TOTP, xoá mã khôi phục và thu hồi toàn bộ phiên đăng nhập của tài khoản đích kèm lý do kiểm toán. |
| `IAM-ROL-01` | `GET` | `/api/v1/roles` | Trả về danh sách chỉ đọc 5 vai trò nghiệp vụ và ROLE_ADMIN kèm mô tả và tập quyền. |
| `IAM-PRF-01` | `GET` | `/api/v1/admin-profiles` | Liệt kê các hồ sơ quyền quản trị hệ thống và tuỳ biến kèm tập quyền và số lượng grant đang dùng. |
| `IAM-PRF-02` | `POST` | `/api/v1/admin-profiles` | Tạo hồ sơ quyền tuỳ biến trong giới hạn trần phân quyền Admin và không chứa quyền cấu hình đặc quyền. |
| `IAM-PRF-03` | `PATCH` | `/api/v1/admin-profiles/:code` | Cập nhật tên, mô tả hoặc tập quyền của hồ sơ tuỳ biến (có khoá lạc quan revision). |
| `IAM-PRF-04` | `POST` | `/api/v1/admin-profiles/:code/archive` | Chuyển hồ sơ tuỳ biến không còn grant hoạt động sang trạng thái archived. |
| `IAM-PRF-05` | `POST` | `/api/v1/admin-profiles/:code/restore` | Kích hoạt lại hồ sơ tuỳ biến từ trạng thái archived về active. |
| `IAM-TEN-01` | `POST` | `/api/v1/tenants` | Người dùng đang hoạt động nộp hồ sơ đăng ký tenant (merchant hoặc tour_operator) ở trạng thái chờ duyệt. |
| `IAM-TEN-02` | `GET` | `/api/v1/tenants/mine` | Liệt kê các đơn vị mà người đang đăng nhập là thành viên (pending hoặc active). |
| `IAM-TEN-03` | `GET` | `/api/v1/tenants` | Liệt kê và lọc danh sách tenant theo trạng thái, loại hình và tên không dấu. |
| `IAM-TEN-04` | `GET` | `/api/v1/tenants/:id` | Thành viên xem hồ sơ đơn vị của mình; quản trị có tenant.V xem đầy đủ thông tin xét duyệt; người ngoài nhận 404. |
| `IAM-TEN-05` | `PATCH` | `/api/v1/tenants/:id` | Chủ sở hữu/quản lý của đơn vị đang hoạt động hoặc quản trị có quyền tenant.U cập nhật thông tin đơn vị. |
| `IAM-TEN-06` | `POST` | `/api/v1/tenants/:id/decision` | Quản trị ra quyết định vòng đời đơn vị; khi duyệt sẽ tự động kích hoạt tư cách owner và vai trò ROLE_MERCHANT/ROLE_TOUR_OPERATOR. |
| `IAM-TEN-07` | `GET` | `/api/v1/tenants/:id/members` | Liệt kê thành viên đơn vị với DTO tách biệt theo quyền riêng tư (collaborator không thấy email thành viên khác). |
| `IAM-TEN-08` | `POST` | `/api/v1/tenants/:id/members` | Mời người dùng đang hoạt động tham gia đơn vị với vai trò manager hoặc collaborator. |
| `IAM-TEN-09` | `POST` | `/api/v1/tenants/:id/members/:userId/revoke` | Thu hồi tư cách thành viên của một người dùng trong đơn vị. |
| `IAM-AUD-01` | `GET` | `/api/v1/audit-events` | Truy vấn nhật ký sự kiện bảo mật và thao tác quản trị (chỉ đọc, sắp xếp mới nhất trước). |
| `IAM-GOV-01` | `GET` | `/api/v1/gov/jurisdiction` | Trả về danh sách làng nghề thuộc phạm vi quản lý của cán bộ cơ quan quản lý đang đăng nhập. |
| `IAM-GOV-02` | `GET` | `/api/v1/gov/tenants` | Cơ quan quản lý tra cứu chỉ đọc các đơn vị đã được duyệt (active) thuộc các làng nghề trong địa bàn quản lý. |
| `IAM-GOV-03` | `GET` | `/api/v1/gov/tenants/:id` | Xem thông tin tóm tắt chỉ đọc của một đơn vị đã duyệt thuộc địa bàn quản lý. |
| `HW-IMP-01` | `POST` | `/api/v1/imports` | Phân tích tệp .xlsx theo cấu trúc profile A hoặc B, kiểm tra an toàn tệp nén, lưu tệp gốc trong kho riêng tư và tạo lô vùng đệm kèm báo cáo chất lượng. |
| `HW-IMP-02` | `GET` | `/api/v1/imports/:id` | Tra cứu thông tin lô nhập, danh sách mục staging (section, narrative, media_ref, survey_prompt, issue) và báo cáo chất lượng. |
| `HW-IMP-03` | `PATCH` | `/api/v1/imports/:id/items/:itemId` | Cập nhật mapping (section_code, role hoặc skip) của một mục khi lô đang ở trạng thái staged trước khi xác nhận ghi. |
| `HW-IMP-04` | `POST` | `/api/v1/imports/:id/commit` | Ghi các mục hợp lệ từ vùng đệm vào hồ sơ công trình, cây hạng mục, thuyết minh gốc, tham chiếu nguồn gốc bất biến và tài sản media trong một giao dịch nguyên tử. |
| `HW-IMP-05` | `POST` | `/api/v1/imports/:id/discard` | Chuyển lô nhập đang ở trạng thái staged sang discarded mà không ghi dữ liệu vào hồ sơ công trình. |
| `HW-MED-01` | `POST` | `/api/v1/media-assets/:id/versions` | Kiểm tra chữ ký magic bytes, MIME, phần mở rộng và dung lượng; lưu bản master bất biến ở kho riêng tư, tăng số phiên bản giữ nguyên mã tài sản và sinh dẫn xuất WebP (thumb, web, large) đã loại bỏ siêu dữ liệu EXIF/GPS. |
| `HW-MED-02` | `PATCH` | `/api/v1/media-assets/:id` | Chỉnh sửa siêu dữ liệu mô tả/tác giả/giấy phép (quyền media.U) hoặc phê duyệt trạng thái quyền khai thác rights_status (quyền media.A). |
| `HW-MED-03` | `GET` | `/api/v1/media-assets/:id/signed-url` | Sinh URL ký HMAC-SHA256 thời hạn tối đa 300 giây cho phiên bản hiện tại của tệp master hoặc bản dẫn xuất (large, web, thumb). |
| `HW-MED-04` | `GET` | `/api/v1/media-assets/:id/fixity` | Tính lại SHA-256 trực tiếp từ tệp gốc master trong kho riêng tư và đối chiếu với bản ghi CSDL; nếu sai lệch hoặc mất tệp sẽ chuyển availability sang broken và ghi kiểm toán. |
| `HW-MED-05` | `GET` | `/api/v1/media-files/:token` | Xác thực chữ ký HMAC-SHA256 thời gian hằng số và hạn sử dụng, sau đó truyền trực tiếp luồng tệp với Content-Type từ CSDL, X-Content-Type-Options: nosniff, Cache-Control riêng tư và ETag SHA-256. |
| `HW-WRK-01` | `GET` | `/api/v1/works` | Liệt kê các hồ sơ công trình kiến trúc trong phạm vi làng được cấp quyền, hỗ trợ lọc theo làng và trạng thái phiên bản. |
| `HW-WRK-02` | `GET` | `/api/v1/works/:id/admin` | Trả về toàn bộ cấu trúc làm việc của hồ sơ công trình gồm cây mục, thuyết minh gốc và đã xác minh, liên kết media, nguồn trích dẫn, dữ liệu không gian, danh sách phiên bản và lịch sử chuyển trạng thái. |
| `HW-WRK-03` | `PATCH` | `/api/v1/works/:id/draft` | Cập nhật mục nội dung, văn bản thuyết minh đã xác minh, trích dẫn, liên kết media và dữ liệu không gian trên các bảng làm việc khi phiên bản đang mở ở trạng thái draft. |
| `HW-WRK-04` | `POST` | `/api/v1/works/:id/revisions` | Tạo phiên bản bản nháp mới (tăng số phiên bản) từ trạng thái đã công bố hoặc bị trả lại khi chưa có phiên bản đang mở. |
| `HW-WRK-05` | `POST` | `/api/v1/works/:id/unpublish` | Chuyển phiên bản đang công bố sang superseded, xóa con trỏ công bố trên hồ sơ công trình và xóa chỉ mục tìm kiếm công khai trong cùng một giao dịch. |
| `HW-WRK-06` | `GET` | `/api/v1/works/:id/quality` | Tính các chỉ số sẵn sàng công bố với tử số và mẫu số rõ ràng: tỉ lệ mục có văn bản xác minh, tỉ lệ liên kết media đủ điều kiện công bố, tỉ lệ tài sản có ghi công/giấy phép, số lỗi thiếu media đang mở và danh sách điều kiện chưa đạt. |
| `HW-REV-01` | `POST` | `/api/v1/revisions/:id/submit` | Đóng băng bản chụp nội dung chuẩn (canonical JSON + SHA-256, đã loại bỏ thông tin nội bộ và ghi chú khảo sát) và chuyển phiên bản từ draft sang submitted. |
| `HW-REV-02` | `POST` | `/api/v1/revisions/:id/withdraw` | Cho phép chính người đã gửi duyệt rút lại phiên bản từ trạng thái submitted về draft để tiếp tục chỉnh sửa trước khi có người nhận duyệt. |
| `HW-REV-03` | `POST` | `/api/v1/revisions/:id/start-review` | Chuyển phiên bản từ submitted sang in_review với khóa hàng giao dịch và thực thi quy tắc chặn tự duyệt (người duyệt phải khác người gửi duyệt và mọi người đã chỉnh sửa phiên bản). |
| `HW-REV-04` | `POST` | `/api/v1/revisions/:id/approve` | Chuyển phiên bản từ in_review sang approved (chỉ người đã nhận duyệt); chạy bộ kiểm tra điều kiện công bố ở chế độ cảnh báo để trả về danh sách cảnh báo nếu còn tồn đọng. |
| `HW-REV-05` | `POST` | `/api/v1/revisions/:id/return` | Chuyển phiên bản từ in_review sang returned kèm lý do bắt buộc để biên tập viên mở bản nháp mới chỉnh sửa. |
| `HW-REV-06` | `POST` | `/api/v1/revisions/:id/reject` | Chuyển phiên bản từ in_review sang rejected kèm lý do bắt buộc khi hồ sơ không đủ điều kiện tiếp nhận. |
| `HW-REV-07` | `POST` | `/api/v1/revisions/:id/publish` | Kiểm tra nghiêm ngặt toàn bộ điều kiện công bố (quyền khai thác media, tính sẵn có, ghi công/giấy phép, văn bản xác minh và trích dẫn niên đại/xếp hạng); trong một giao dịch chuyển bản công bố cũ sang superseded, đánh dấu bản mới published, cập nhật con trỏ công bố và đồng bộ chỉ mục tìm kiếm công khai. |
| `HW-WRK-07` | `GET` | `/api/v1/works/:id/provenance-export` | Xuất danh sách truy nguyên nguồn theo từng hạng mục, thuyết minh, liên kết và tài sản media gồm tên tệp, sheet, ô nguồn, chỉ số URL, nguồn liên kết, mã lô nhập, mã tư liệu, khả dụng và trạng thái quyền. |
| `HW-PUB-01` | `GET` | `/api/v1/villages/:villageIdOrSlug/heritage-works` | Trả về danh sách rút gọn các hồ sơ công trình đã công bố của một làng (theo UUID hoặc slug), kèm ảnh bìa đủ điều kiện quyền và hỗ trợ phân trang con trỏ. |
| `HW-PUB-02` | `GET` | `/api/v1/heritage-resources/:resourceId` | Trả về thông tin tổng quan, thông số cơ bản, tóm tắt ghi công nguồn công khai, thông tin phiên bản đã công bố và đường dẫn tới các phần mục, tư liệu và bản đồ của công trình. |
| `HW-PUB-03` | `GET` | `/api/v1/works/:workId/sections` | Trả về cấu trúc cây hạng mục kiến trúc kèm văn bản thuyết minh đã kiểm chứng, nguồn trích dẫn và liên kết media thuyết minh đủ điều kiện công khai. |
| `HW-PUB-04` | `GET` | `/api/v1/works/:workId/media` | Trả về các liên kết ảnh, bản vẽ, toàn cảnh 360 và media của công trình đã công bố, hỗ trợ lọc theo hạng mục hoặc vai trò; tự động loại bỏ tài sản bị thu hồi quyền ngay lập tức. |
| `HW-PUB-05` | `GET` | `/api/v1/works/:workId/map` | Trả về GeoJSON FeatureCollection chỉ gồm các đối tượng không gian đã xác minh và cho phép hiển thị công khai từ bản chụp đã công bố. |
| `HW-PUB-06` | `GET` | `/api/v1/heritage-search` | Tìm kiếm toàn văn tiếng Việt không dấu (chuẩn hoá NFD, chuyển đ thành d) trên chỉ mục chỉ chứa các hồ sơ đã công bố, hỗ trợ lọc theo làng, loại công trình và trả về thống kê facet. |
| `HW-PUB-07` | `GET` | `/api/v1/media/:assetId/:variant` | Phục vụ tệp dẫn xuất kích thước web của phiên bản tài sản nằm trong bản chụp đang công bố khi tài sản hiện tại có quyền khai thác granted và khả dụng available. |

### 6.2 API đang tạm chặn (`BLOCKED` — chưa mở route)

| Mã API | Method | Endpoint | Lý do tạm chặn |
|---|---|---|---|
| `PUB-BLK-01` | `GET` | `/api/v1/resources` | Tạm chặn: chờ phê duyệt quy tắc công bố tài nguyên du lịch (xác minh nội bộ chưa đồng nghĩa công bố công khai). Không tồn tại route thật. |
| `PUB-BLK-02` | `GET` | `/api/v1/resources/:id` | Tạm chặn: chờ phê duyệt quy tắc công bố tài nguyên du lịch. Không tồn tại route thật. |
| `PUB-BLK-03` | `GET` | `/api/v1/villages/:slug/resources` | Tạm chặn: chờ phê duyệt quy tắc công bố tài nguyên du lịch. Không tồn tại route thật. |
| `PUB-BLK-04` | `GET` | `/api/v1/categories/:code/resources` | Tạm chặn: chờ phê duyệt quy tắc công bố tài nguyên du lịch. Không tồn tại route thật. |
| `PRT-BLK-01` | `GET` | `/api/partner/v1/resources` | Tạm chặn: chưa có chính sách chia sẻ dữ liệu nội bộ và cơ chế cấp phát/thu hồi khoá đối tác. Tuyệt đối không cấp khoá quản trị chung cho đối tác. |
| `IMP-BLK-01` | `POST` | `/api/admin/resource-imports/:id/merge` | Tạm chặn: chờ quyết định nghiệp vụ về chính sách đối chiếu và ghi đè tài nguyên có sẵn. Hiện tại luồng nhập chỉ tạo mới. |

### 6.3 API đã lên kế hoạch (`PLANNED` — chưa triển khai)

| Mã API | Method | Endpoint | Ghi chú lộ trình |
|---|---|---|---|
| `EXT-PLN-01` | `GET` | `/api/admin/resource-imports/external-sources` | Đã lên kế hoạch: chờ đặc tả cụ thể về URL, cấu trúc dữ liệu và phương thức xác thực của hệ thống nguồn ngoài; hiện dùng cơ chế nhập tệp tổng quát Excel/XML/JSON. |
| `EXT-PLN-02` | `POST` | `/api/admin/resource-imports/external-sync` | Đã lên kế hoạch: chờ đặc tả hệ thống nguồn cụ thể; mọi dữ liệu đồng bộ vẫn đi qua vùng đệm xem trước và kiểm tra an toàn. |
