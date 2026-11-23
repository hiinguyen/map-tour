# CR-01 — Người dân/khách tự cung cấp thông tin; quản trị chỉ duyệt và chỉnh sửa

Lập bởi Claude Coordinator (ORCA v3.5, Requirements Guardian), 2026-11-21. Gate G0 của thay đổi.

## 1. Quyết định của Human (nguồn)

> "phần nhập thông tin của các di sản, sản phẩm, cảnh quan,... là do khách hàng, người dân nhập vào nên không để ở phần của
> admin, phần admin chỉ duyệt và chỉnh sửa thông tin của người dân, khách hàng cung cấp … giao diện của khách hàng, người dùng
> cũng nên phải đẹp hơn giao diện nhập như hiện tại."

Hệ quả với các câu hỏi mở:

| ID | Trước | Sau CR-01 |
|---|---|---|
| OPEN-01 | Chưa quyết | **Quyết định: Có** — người dân/khách tự gửi qua trang công khai |
| OPEN-03 | Chưa quyết | **Một phần**: quản trị duyệt / trả lại / từ chối và được chỉnh sửa hồ sơ đã gửi. **Công bố lên trang công khai vẫn chưa quyết** → "Đã duyệt" KHÔNG tự hiển thị công khai |
| OPEN-02 | Chưa quyết | Vẫn mở (tài khoản người dân). Áp dụng mặc định tạm ở §3 |

## 2. Yêu cầu chức năng (CR-01-FR)

| ID | Yêu cầu |
|---|---|
| FR-1 | Trang công khai trong từng làng (`/lang/:slug/dong-gop`) cho phép chọn 1 trong 5 nhóm 4.1.1–4.1.5 và nhập toàn bộ biểu mẫu (giữ nguyên 778 ô nguồn / 258 trường, validator, minh chứng, bản đồ). |
| FR-2 | Người gửi khai tên hiển thị (bắt buộc), thông tin liên hệ (tuỳ chọn) và đồng ý cho Ban quản lý sử dụng thông tin (bắt buộc). Thông tin người gửi là dữ liệu nhạy cảm, không bao giờ công khai. |
| FR-3 | Lưu nháp, tiếp tục sau bằng **mã tiếp tục** bí mật (không cần tài khoản); gửi để duyệt; xem trạng thái hồ sơ. |
| FR-4 | Trang quản trị **không còn tạo hồ sơ**. Quản trị: danh sách hồ sơ (mặc định "Chờ duyệt"), mở, chỉnh sửa hồ sơ chờ duyệt, gắn liên kết dữ liệu sẵn có, **Duyệt / Trả lại bổ sung (kèm lý do) / Từ chối (kèm lý do)**. |
| FR-5 | Hồ sơ bị trả lại: người gửi thấy lý do, sửa và gửi lại bằng mã tiếp tục. Đã duyệt / từ chối: chỉ đọc với cả hai phía. |
| FR-6 | Nhật ký thao tác cho mỗi hồ sơ (tạo, gửi, quản trị sửa, trả lại, duyệt, từ chối, thêm/gỡ tệp), lưu bản chụp nội dung lúc người dân gửi để không mất bản gốc khi quản trị sửa. |
| FR-7 | Giao diện người dân thiết kế riêng, đẹp, theo nhận diện di sản của trang công khai: chọn nhóm bằng thẻ minh hoạ, trình hướng dẫn từng bước có thanh tiến độ, nút to, thân thiện điện thoại; trang xem lại & cảm ơn. |

## 3. Mặc định tạm do Coordinator chọn (Human có thể đổi)

| ID | Mặc định | Lý do |
|---|---|---|
| D-1 | Không tài khoản; mỗi hồ sơ có mã tiếp tục ngẫu nhiên 256-bit, hiển thị 1 lần, server chỉ lưu băm SHA-256 | Đúng yêu cầu "người dân nhập" mà không phải chờ OPEN-02 |
| D-2 | Chống lạm dụng không thêm thư viện: giới hạn tần suất theo IP (bộ nhớ trong), trường bẫy (honeypot), tối đa 40 tệp/hồ sơ, giới hạn 1 MB/JSON, 20 MB/tệp | Đường ghi công khai cần chặn spam tối thiểu |
| D-3 | Trạng thái: `draft → submitted (chờ duyệt) → approved \| rejected \| returned → submitted …` | Tối thiểu cho "duyệt" |
| D-4 | Quản trị chỉ sửa hồ sơ ở trạng thái `submitted`; không sửa nháp của người dân | Tôn trọng quyền của người gửi khi chưa gửi |
| D-5 | "Đã duyệt" không công bố tự động | OPEN-03 phần công bố chưa quyết; quy tắc từ G0 gốc |
| D-6 | Liên kết với dữ liệu đã biên tập (`heritage_buildings`…) chỉ quản trị gán | Người dân không biết mã nội bộ |
| D-7 | Hồ sơ cũ do quản trị tạo (nếu có) giữ `source = 'admin'` | Expand-only, không mất dữ liệu |

## 4. Không thuộc phạm vi CR-01

Tài khoản/đăng nhập người dân, gửi email/SMS, CAPTCHA của bên thứ ba, công bố lên trang công khai, chấm điểm, xoá hồ sơ,
triển khai production (TLS, `trust proxy` cho giới hạn theo IP, volume lưu trữ).

## 5. Tác động kiến trúc

- Migration **017** expand-only: cột người gửi, nguồn, băm mã tiếp tục, thông tin duyệt; mở rộng CHECK trạng thái;
  bảng `survey_record_events`. Hồ sơ hiện có không đổi nghĩa.
- API mới `/api/public/surveys/*` (xác thực bằng header `x-survey-token`), gắn **trước** các router quản trị.
- API quản trị: bỏ `POST /api/admin/surveys` (tạo), thêm sửa hồ sơ chờ duyệt và `approve / return / reject`.
- Frontend: lớp "client" chung cho component khảo sát (quản trị dùng khoá, người dân dùng mã tiếp tục); trang công khai mới;
  trang quản trị chuyển thành màn duyệt.

## 6. Atomic Task

| AT | Lớp | Nội dung |
|---|---|---|
| AT-41-14 | ENGINEERING_CRITICAL | Migration 017 + service (máy trạng thái, mã tiếp tục, nhật ký) + API công khai & quản trị + kiểm thử tích hợp |
| AT-41-15 | ENGINEERING_CRITICAL | Giao diện người dân (thiết kế mới) + client abstraction + E2E người dân |
| AT-41-16 | ENGINEERING_CRITICAL | Giao diện quản trị duyệt/sửa + chuyển E2E cũ sang luồng mới + bằng chứng hình ảnh |
