# Đánh giá hồ sơ nháp bỏ dở (chỉ đánh giá — chưa xoá dữ liệu)

Lập ngày 2026-11-23 theo yêu cầu của Human. **Không có thao tác dọn dẹp nào được thực hiện.** Mọi thời hạn dưới đây chỉ là đề xuất, cần Human chọn.

## 1. Hồ sơ nháp được tạo như thế nào

1. Người dân chọn chủ đề, rồi nhập tên, liên hệ và đánh dấu đồng ý ở trang bắt đầu.
2. `POST /api/public/surveys` tạo một dòng `survey_records` với:
   - `status = 'draft'`, `source = 'public'`, `submitted_at = NULL`;
   - tên và liên hệ người gửi, `consent_at`;
   - `access_token_hash` (SHA-256 của khoá phiên).
   
   Đồng thời ghi sự kiện `created`.
3. Trong lúc điền:
   - "Lưu tạm" gọi `PUT /api/public/surveys/:id`. Trigger cập nhật `updated_at`. Các sự kiện `saved` liền nhau trong vòng 10 phút được gộp làm một.
   - Mỗi lần tải ảnh hoặc tài liệu thì ghi một tệp lên đĩa (`SURVEY_UPLOADS_DIR`) và một dòng `media` với `owner_entity_type = 'survey_records'`.
4. Khi bấm "Gửi": `status` chuyển thành `'submitted'`, `submitted_at` được đặt, ghi sự kiện `submitted`. Từ lúc này hồ sơ thoát khỏi diện "nháp".

## 2. Khi nào một nháp bị bỏ dở

- Người dùng đóng tab hoặc trình duyệt trước khi bấm "Gửi".
- Khoá phiên chỉ nằm trong `sessionStorage` của tab đó. Từ AT-41-20 không còn mã tiếp tục, nên **sau khi tab đóng thì không ai mở lại được nháp đó**, kể cả chính người gửi.
- Người dùng bỏ ngang ở bước đầu: hồ sơ được tạo ngay khi xong trang bắt đầu, nên có thể có nháp chỉ chứa tên và liên hệ mà chưa có nội dung.
- Lỗi mạng hoặc người dùng không bấm gửi lại sau khi gặp lỗi.

## 3. Nháp có thể còn đang được dùng không

- Có. Khi tab vẫn mở, người gửi vẫn đang điền. Không có giới hạn thời gian phía máy chủ, nên một tab để mở nhiều ngày vẫn ghi tiếp được.
- Máy chủ **không biết** tab đã đóng hay chưa. Tín hiệu duy nhất là mức độ không hoạt động: `updated_at` và thời điểm sự kiện mới nhất trong `survey_record_events`.
- Vì vậy mọi quy tắc dọn dẹp phải dựa trên **khoảng thời gian không hoạt động**, không dựa trên việc có hay không có phiên.

## 4. Cách phân biệt nháp với hồ sơ đã gửi

| Dấu hiệu | Nháp | Đã gửi trở đi |
|---|---|---|
| `status` | `draft` | `submitted`, `approved`, `rejected`, `returned` (cũ) |
| `submitted_at` | `NULL` | có giá trị |

- Hai dấu hiệu trên được ràng buộc ngay trong DB bằng CHECK `chk_survey_records_submitted_at: (status = 'draft') = (submitted_at IS NULL)`, nên không thể lệch nhau.
- `source = 'public'` cho biết hồ sơ do người dân tạo.
- Quản trị chỉ **xem** nháp ở tab "Đang soạn". Nháp không sửa, không gán danh mục, không duyệt được (409). Vì thế nháp không lẫn vào quy trình duyệt.

## 5. Vì sao nên có chính sách

- **Dữ liệu cá nhân:** nháp chứa tên và liên hệ của người gửi, có thể kèm ảnh. Giữ vô thời hạn những hồ sơ mà người gửi không bao giờ hoàn tất là rủi ro về quyền riêng tư.
- **Dung lượng đĩa:** tệp minh chứng của nháp nằm trên đĩa máy chủ.
- **Danh sách quản trị:** tab "Đang soạn" sẽ ngày càng dài.

## 6. Đề xuất (Human chọn — chưa thực hiện)

### 6.1. Thời hạn lưu giữ, tính theo số ngày không hoạt động (`updated_at`)

| Phương án | Ưu | Nhược |
|---|---|---|
| 7 ngày | Ít dữ liệu cá nhân tồn đọng | Có thể trùng với người để tab mở lâu (hiếm) |
| **30 ngày (khuyến nghị)** | Cân bằng; vượt xa mọi phiên điền thực tế | — |
| 90 ngày | An toàn nhất về mất nội dung | Dữ liệu cá nhân tồn lâu |

### 6.2. Cách dọn dẹp an toàn (khi Human duyệt, làm thành một task riêng)

1. **Báo cáo chạy thử trước, không xoá gì.** Một lệnh chỉ đọc liệt kê số nháp quá hạn, ngày tạo, ngày cập nhật cuối, số tệp và dung lượng. Human xem báo cáo trước khi quyết định.
2. **Sao lưu** DB và thư mục tệp trước lần xoá đầu tiên.
3. **Xoá theo lô, mỗi lô một giao dịch,** chỉ áp dụng cho `status = 'draft' AND source = 'public' AND updated_at < now() - interval 'N days'` và khoá dòng bằng `FOR UPDATE SKIP LOCKED`.
   - `survey_record_events` và `survey_record_categories` tự xoá theo (`ON DELETE CASCADE`).
   - **`media` không có khoá ngoại tới `survey_records`** (owner đa hình), nên phải xoá các dòng `media` một cách tường minh trong cùng giao dịch.
   - Chỉ xoá tệp trên đĩa **sau khi** giao dịch đã commit. Tệp nào xoá lỗi thì ghi lại để dọn sau.
4. **Ghi nhật ký vận hành:** số hồ sơ, số tệp, dung lượng đã giải phóng. Không ghi tên hay liên hệ vào nhật ký.
5. **Lựa chọn thay cho xoá:** ẩn danh hoá (xoá tên, liên hệ và tệp, giữ nội dung) nếu Ban quản lý muốn giữ tư liệu.
6. **Tuỳ chọn bổ sung:** từ chối ghi vào nháp đã quá hạn (trả 404 như phiên đã kết thúc), để thời hạn trên máy chủ khớp với chính sách. Đây là thay đổi hành vi nên cần Human duyệt.

### 6.3. Những gì không làm khi chưa được duyệt

- Không chọn thời hạn.
- Không chạy lệnh xoá.
- Không thêm job định kỳ.
- Không đổi trạng thái hồ sơ cũ.
- Không chạy gì trên DB production.
