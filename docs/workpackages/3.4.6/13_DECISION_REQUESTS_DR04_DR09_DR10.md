# WP 3.4.6 — 13 Phân tích các quyết định chờ Human: DR-04, DR-09, DR-10

Trạng thái: **chờ Human phê duyệt**. Tài liệu này chỉ đưa phương án và khuyến nghị. Hệ thống tiếp tục chạy theo mặc định an toàn ghi ở doc 04.
Phân tích ngày 2026-12-11, dựa trên mã ở nhánh này và workbook thật. Workbook được đọc chỉ đọc, sha256 `4cb3e0e7…428a`, khớp bằng chứng pilot AT-346-020.
Tài liệu chỉ dẫn theo ô và độ dài, không chép nội dung hay Drive ID.

## DR-09 — Route danh sách theo làng: `/heritage-works` hay `/resources`

### Hiện trạng

| Route | Trạng thái | Client đang dùng | Contract |
|---|---|---|---|
| `GET /api/v1/villages/:slug/resources` | **Chưa từng tồn tại.** Catalog 4.2 ghi `PUB-BLK-03` = BLOCKED, chờ quy tắc công bố tài nguyên du lịch; `apiV1.int.test.ts` khẳng định trả 404 | Không có (không client nào trong `map-tour/src`, server hay chatbot) | Chỉ là dự kiến: tài nguyên du lịch mọi nhóm, query `group`, `category`, `page`, `pageSize` |
| `GET /api/v1/villages/:villageIdOrSlug/heritage-works` | Mới trong WP 3.4.6 | Chỉ `map-tour/src/lib/heritageWorksApi.ts` (trang danh sách và trang hồ sơ) | Chỉ hồ sơ công trình kiến trúc **đã công bố**, cursor `limit`/`cursor`, lọc `type` |

### Đánh giá

- **Không có rủi ro tương thích ngược.** `/resources` chưa từng phục vụ client nào; `/heritage-works` là route thêm mới, không đổi route có sẵn.
- **Hai route có ngữ nghĩa khác nhau.**
  - `/resources` thuộc miền tài nguyên du lịch của 4.2/4.4: mọi nhóm, quy tắc công bố riêng, đang chờ duyệt.
  - `/heritage-works` thuộc miền hồ sơ công trình của 3.4.6: chỉ công bố qua workflow duyệt có snapshot.
  - Gộp hai miền vào `/resources` lúc này nghĩa là mở một route BLOCKED khi quy tắc công bố tài nguyên chưa được duyệt.

### Phương án

| PA | Mô tả | Ưu | Nhược |
|---|---|---|---|
| **A (khuyến nghị)** | Giữ `/heritage-works` làm contract 3.4.6; giữ `/resources` BLOCKED. Khi quy tắc công bố tài nguyên được duyệt, mở `/resources` theo contract riêng và thêm trường liên kết `heritageWorkId` cho tài nguyên có hồ sơ đã công bố | Không đụng quyết định 4.2; không phá test 4.2; tách rõ hai miền | Lệch tên so với Phụ lục C của báo cáo 3.4.6, cần ghi chú trong catalog |
| B | Mở `/resources` ngay, chỉ trả hồ sơ 3.4.6 đã công bố | Khớp Phụ lục C | Mở route BLOCKED khi chưa duyệt quy tắc; sau này phải đổi ngữ nghĩa ⇒ phá contract |
| C | Giữ `/heritage-works` và thêm `/resources` làm alias | Khớp tên Phụ lục C | Hai tên cho một nội dung; vẫn chạm route BLOCKED |

Nếu chọn B hoặc C về sau, đường chuyển là thuần thêm mới: đăng ký route trong catalog, sửa `apiV1.int.test.ts` có duyệt, rồi tái sinh OpenAPI. `/heritage-works` giữ nguyên ít nhất một chu kỳ phát hành.

## DR-10 — Hai sheet cùng mô tả Đình làng Chuông

### So sánh "Kiến trúc công trình" (Profile A) với "Đình Làng" (Profile B)

| Hạng mục | A | B | Kết luận |
|---|---|---|---|
| Tham chiếu media khác nhau | 25 | 25 | **Trùng 25/25.** 24 Drive ID giống hệt; E7 và B7 là cùng tên tệp chưa có link |
| Nhóm (section cấp 1) của tham chiếu dùng chung | — | — | 0 khác biệt |
| Cấu trúc | 12 section (có tiểu mục: địa điểm, mái, khung, hiên…), câu hỏi khảo sát cột C | 5 section phẳng | A chi tiết hơn |
| Narrative KV, CT, KG, CTI | F7, F14, F19, F24 | C7, C15, C21, C26 | **Giống hệt từng ký tự** (4/4) |
| Narrative giới thiệu (GT) | F3: 456 ký tự | C5: 236 ký tự, cùng câu mở đầu | B là bản rút gọn của A |
| Chú thích ảnh | — | 8 tham chiếu dùng chung có chú thích khác | Xem phát hiện bên dưới |

### Phát hiện: có thể đã có bản vẽ mà sheet A báo thiếu

- Trong sheet B, **B18** và **B19** chú thích lần lượt "Bản vẽ mặt bằng Đình" và "Bản vẽ mặt cắt Đình".
- Hai Drive ID này chính là URL thứ 2 và thứ 3 trong ô **E19** của sheet A (`E19#2`, `E19#3`). Ở sheet A, chúng đang mang chú thích nội thất Đại bái.
- Sheet A lại báo thiếu đúng hai bản vẽ đó ở **F17** (có cờ `x`) và **F18**.

Giả thuyết: hai bản vẽ đã được tải lên nhưng dán nhầm vào E19. **Chưa xác minh.** Cần người có quyền xem Drive mở hai tệp để xác nhận, vì quyền khai thác vẫn đang `pending` (DR-04).

### Phương án nguồn chính và chính sách gộp

| PA | Mô tả | Đánh giá |
|---|---|---|
| **A (khuyến nghị)** | **Sheet A là nguồn chính.** Sheet B không commit thành hồ sơ riêng, chỉ dùng để đối chiếu. Biên tập viên duyệt lô A và áp các điều chỉnh có bằng chứng: (1) nếu xác minh được E19#2/#3 là bản vẽ thì chuyển hai link đó sang section CT với vai trò `plan`, dùng chú thích của B18/B19, và đánh dấu F17/F18 đã có tư liệu; (2) giữ narrative GT của A (F3). Bản rút gọn C5 chỉ ghi làm nguồn tham khảo, không thay thế | Không mất thông tin: A chứa toàn bộ narrative của B. Mọi điều chỉnh đi qua sửa ánh xạ ở staging, có audit |
| B | Sheet B là nguồn chính | Mất cấu trúc tiểu mục, câu hỏi khảo sát, 4 tiểu mục và narrative GT đầy đủ |
| C | Nhập cả hai thành 2 hồ sơ | Hai hồ sơ cho một công trình trên trang công khai; không khuyến nghị |

Việc gộp **không tự động**. Hệ thống không có chức năng gộp hai lô; điều chỉnh làm thủ công qua sửa ánh xạ staging và màn hình sửa hồ sơ, có duyệt và audit.

Ghi chú phụ: ở sheet A, F15 và F16 là chú thích ngắn nhưng được nhập thành narrative của tiểu mục mái và khung, cùng loại với F18 (doc 05 §4). Biên tập viên cần kiểm khi duyệt lô.

## DR-04 — Quyền khai thác ảnh Google Drive

Hiện trạng đã được mã và test bảo đảm:

- Mọi asset nhập từ workbook có availability `external_unverified` hoặc `missing`, quyền `pending`. Hệ thống không tải, không sao chép tệp từ Drive và không gọi mạng ra Drive (MM-MEDIA-04, ADR-03; pilot ghi 0 request).
- Công bố bị chặn (422) nếu bất kỳ asset hiển thị nào chưa có quyền `granted` và nguồn (MM-WORKFLOW-07, T10, T30).
- API công khai không trả media chưa `granted` + `available` (T08).

Để mở: cần văn bản xác nhận quyền theo từng tư liệu (tác giả, chủ sở hữu, phạm vi sử dụng). Sau đó người có quyền `media.A` cập nhật quyền từng asset và tải tệp master lên qua luồng nhận media (kiểm MIME, chữ ký, fixity). Không tự động chuyển quyền hàng loạt.

**Không thay đổi nào được thực hiện trong đợt này.**
