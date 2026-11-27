# Hướng dẫn tích hợp API — Nền tảng Tài nguyên Du lịch Map Tour

- **Phiên bản danh mục:** `1.0.0`
- **Thời điểm sinh tài liệu:** `2026-11-27T12:11:58.150Z`
- **Thống kê sẵn sàng:** 67 LIVE · 0 PARTIAL · 2 PLANNED · 6 BLOCKED (tổng 75 mục)
- **Phạm vi:** Phạm vi danh mục: chỉ các API liên quan 4.1–4.4 và dữ liệu làng/điểm; không phải toàn hệ thống.

Tài liệu liên quan cùng thư mục:
- `MAP_TOUR_API_CATALOG.xlsx` — Bảng danh mục 17 cột (tiếng Việt) kèm sheet Hướng dẫn và Thông tin.
- `openapi.json` — Đặc tả OpenAPI 3.0.3 cho các API đang hoạt động và mục `x-planned` cho các API dự kiến/tạm chặn.

---

## 1. Xác thực & Chính sách truy cập

| Nhóm API | Cơ chế xác thực | Ghi chú bảo mật |
|---|---|---|
| API công khai `/api/v1/*` | Không cần khoá (chỉ `GET`) | Bật CORS `*`, chỉ cho phép `GET, HEAD, OPTIONS`, không gửi credentials; giới hạn 120 yêu cầu/phút/IP |
| API quản trị `/api/admin/*` | Header `x-admin-key: <ADMIN_KEY>` | Chỉ dùng nội bộ quản trị; **không** cấp khoá quản trị chung cho đối tác bên ngoài |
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
