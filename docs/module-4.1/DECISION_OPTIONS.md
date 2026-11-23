# Module 4.1 — Phương án nghiệp vụ cho OPEN-01, OPEN-02, OPEN-03

> **Cập nhật 2026-11-21 — Human đã quyết định theo hướng B (rút gọn), xem `CHANGE_REQUEST_CR-01.md`:** người dân/khách tự nhập; quản trị chỉ
> duyệt và chỉnh sửa. Đã triển khai local (AT-41-14..16). Phần còn mở của B: tài khoản/danh tính (OPEN-02 — đang dùng mã tiếp tục thay
> tài khoản), công bố nội dung đã duyệt (OPEN-03 phần công bố), CAPTCHA/kiểm duyệt ảnh, chính sách dữ liệu cá nhân. Phân tích gốc giữ
> nguyên bên dưới để tham chiếu.

Tài liệu phân tích, **không triển khai**. Lập bởi Claude Coordinator (ORCA v3.5, vai trò Requirements Guardian), 2026-11-20.

## 1. Hiện trạng (sự thật đã kiểm chứng)

- Toàn bộ API 4.1 nằm sau **một khoá quản trị chia sẻ** (`x-admin-key`, biến `ADMIN_IMPORT_KEY`) — cơ chế duy nhất của repo.
  Không có tài khoản, không biết *ai* tạo/sửa/gửi hồ sơ.
- Vòng đời hiện có: `draft → submitted` (khoá). Không có duyệt, trả lại, công bố, đồng bộ sang dữ liệu đã biên tập.
- Dữ liệu nhạy cảm đã tách cột (`restricted_answers`) và file minh chứng đã nằm ngoài thư mục công khai — sẵn sàng để gắn quyền
  theo vai trò sau này mà không đổi cấu trúc dữ liệu.

## 2. Ba câu hỏi

| ID | Câu hỏi | Vì sao chặn |
|---|---|---|
| OPEN-01 | Người dân/khách/chuyên gia có tự gửi thông tin không? | Quyết định có mở đường ghi công khai (rủi ro spam, dữ liệu sai, dữ liệu cá nhân) |
| OPEN-02 | Có cần tài khoản, danh tính và vai trò (người nhập / kiểm duyệt / quản trị / người xem dữ liệu nhạy cảm)? | Không có danh tính → không thể kiểm duyệt có trách nhiệm, không audit được |
| OPEN-03 | Sau khi gửi: ai duyệt, tiêu chí gì, trả lại sửa thế nào, công bố cái gì, đồng bộ vào bảng `heritage_buildings`/… ra sao? | Quyết định dữ liệu khảo sát có xuất hiện trên trang công khai hay không |

## 3. Phương án A — Chỉ nhân sự được uỷ quyền nhập liệu (giai đoạn đầu)

**Mô tả.** Giữ mô hình hiện tại: cán bộ khảo sát / nhóm dự án nhập hồ sơ qua trang quản trị. Hồ sơ đã gửi được nhóm chuyên môn
đọc và tự quyết định đưa nội dung nào vào dữ liệu công bố (thủ công, qua trang quản trị sẵn có). Bổ sung tối thiểu để vận hành có
trách nhiệm:

- A1 (khuyến nghị tối thiểu): thêm trường "Người nhập" bắt buộc khi tạo hồ sơ (văn bản tự khai) + nhật ký thao tác
  (ai/lúc nào/hành động) — vẫn dùng khoá chung.
- A2 (tuỳ chọn): khoá riêng cho từng cán bộ (danh sách khoá trong cấu hình server) để audit thật thay vì tự khai.
- A3: thao tác "Trả lại để sửa" (submitted → draft) do quản trị thực hiện, có ghi lý do.

| | |
|---|---|
| Ưu điểm | Triển khai được ngay trên nền đã PASS; rủi ro bảo mật thấp (không có đường ghi công khai); chất lượng dữ liệu cao (người nhập được đào tạo); phù hợp giai đoạn thu thập ban đầu theo khung Excel chuyên môn (nhiều câu hỏi cần chuyên môn kiến trúc/văn hoá). |
| Nhược điểm | Không huy động được cộng đồng; phụ thuộc nhân lực khảo sát; khoá chung (nếu không làm A2) → audit yếu; phải giữ khoá an toàn khi nhiều người dùng. |
| Ảnh hưởng kiến trúc | Nhỏ. A1: thêm cột `created_by_label` hoặc trường trong `answers` + bảng `survey_record_events` (migration 017). A2: đổi `requireAdminKey` sang danh sách khoá có nhãn (cấu hình) — chạm middleware dùng chung. A3: một endpoint + quy tắc trạng thái. |
| Khối lượng ước tính | A1: 2–3 Atomic Task (~1–2 ngày). A2: 2 AT (~1 ngày, cần review bảo mật). A3: 2 AT (~1 ngày). |
| Quyết định Human cần | Ai được cấp khoá; có cần A2 không; ai được "trả lại"; quy trình đưa dữ liệu khảo sát sang trang công khai (thủ công). |

## 4. Phương án B — Người cung cấp thông tin tự gửi, có tài khoản, phân quyền và kiểm duyệt

**Mô tả.** Mở cổng đóng góp cho người dân/khách/chuyên gia; mọi đóng góp vào hàng chờ kiểm duyệt; chỉ nội dung đã duyệt mới có thể
được công bố.

Thành phần cần có:

1. **Danh tính & tài khoản** (OPEN-02): đăng ký/đăng nhập (email/OTP hoặc nhà cung cấp danh tính), phiên đăng nhập, khôi phục mật khẩu —
   *nhà cung cấp/kênh gửi email/SMS là quyết định Human + credential bên ngoài*.
2. **Vai trò & quyền**: `contributor` (chỉ hồ sơ của mình, không thấy dữ liệu nhạy cảm của người khác), `reviewer` (duyệt/trả lại),
   `admin`, `sensitive_viewer` (xem doanh thu/người cung cấp). Kiểm tra ở backend cho từng endpoint và từng bản ghi (sở hữu).
3. **Biểu mẫu công khai rút gọn**: nhiều câu 4.1.1/4.1.3/4.1.4 là câu hỏi chuyên môn — cần quyết định câu nào người dân được trả lời.
4. **Kiểm duyệt** (OPEN-03): trạng thái `submitted → in_review → approved | returned | rejected`, ghi chú người duyệt, lịch sử.
5. **Công bố**: ánh xạ hồ sơ đã duyệt → bảng đã biên tập hoặc trang công khai; quyết định trường nào tuyệt đối không công bố.
6. **Chống lạm dụng**: CAPTCHA/rate limit, giới hạn upload theo người, quét file, kiểm duyệt ảnh, xử lý dữ liệu cá nhân
   (đồng ý cung cấp, quyền xoá — theo quy định bảo vệ dữ liệu cá nhân hiện hành).

| | |
|---|---|
| Ưu điểm | Huy động tri thức cộng đồng (đúng tinh thần "người dùng cung cấp thông tin" của Công việc 4.1); mở rộng dữ liệu nhanh; có danh tính + audit thật. |
| Nhược điểm | Rủi ro bảo mật và pháp lý cao hơn nhiều (đường ghi công khai, dữ liệu cá nhân, nội dung sai/spam); cần nhân lực kiểm duyệt thường xuyên; phụ thuộc nhà cung cấp email/SMS/IdP; TLS của môi trường triển khai chưa được xác minh — **không thể mở đăng nhập công khai trước khi có HTTPS**. |
| Ảnh hưởng kiến trúc | Lớn: bảng `users`, `sessions`/token, `roles`; middleware xác thực mới song song khoá quản trị; quyền theo bản ghi trong toàn bộ `surveyService`; trạng thái mới (migration CHECK `status`); trang công khai mới; thay đổi triển khai (TLS, secrets, email). |
| Khối lượng ước tính | 15–25 Atomic Task (~3–5 tuần cho 1 nhóm nhỏ) + review bảo mật riêng + chuẩn bị production (TLS, sao lưu, giám sát). |
| Quyết định Human cần | Đối tượng được gửi; phương thức đăng nhập & nhà cung cấp; vai trò; tiêu chí duyệt; chính sách dữ liệu cá nhân; nội dung được công bố; ai vận hành kiểm duyệt. |

## 5. So sánh nhanh

| Tiêu chí | A | B |
|---|---|---|
| Thời gian đến khi dùng được | Ngay (A1 thêm 1–2 ngày) | 3–5 tuần + hạ tầng |
| Rủi ro bảo mật | Thấp | Cao (cần TLS, IdP, chống lạm dụng) |
| Chất lượng dữ liệu | Cao | Biến thiên, phụ thuộc kiểm duyệt |
| Quy mô thu thập | Giới hạn bởi nhân lực | Lớn |
| Tái sử dụng phần đã xây | ~100% | ~70% (form, validator, lưu trữ, UI nhập) — phải thêm lớp danh tính/quyền/kiểm duyệt |
| Có thể đi tiếp từ A sang B | — | Có: A không chặn B; dữ liệu nhạy cảm đã tách, trạng thái mở rộng được |

## 6. Khuyến nghị của Coordinator

**Bắt đầu bằng A (kèm A1, cân nhắc A2), giữ đường nâng cấp sang B.** Lý do: khung khảo sát 4.1 mang tính chuyên môn cao; HTTPS cho
production chưa được xác minh (điều kiện tiên quyết của B); B cần nhiều quyết định nghiệp vụ/pháp lý chưa có. Quyết định cuối thuộc Human.

## 7. Các OPEN khác (không chặn phương án)

| ID | Câu hỏi | Mặc định hiện tại | Lựa chọn đề xuất |
|---|---|---|---|
| OPEN-04 | Xoá hồ sơ | Không có chức năng xoá | (a) không xoá, chỉ "huỷ" bằng trạng thái; (b) chỉ admin xoá nháp; (c) xoá mềm có lưu vết |
| OPEN-05 | Trường bắt buộc khi gửi | Tối thiểu (tên/thể loại 4.1.1; địa điểm+loại hình 4.1.2; loại hình 4.1.3; không có cho 4.1.4/4.1.5) | Nhóm chuyên môn đánh dấu "bắt buộc" trên Excel → cập nhật định nghĩa (1 AT/nhóm) |
| OPEN-06 | Thang điểm/trọng số (4.1.3; 4.1.5 "tối đa 7 điểm") | Không tính điểm | Cung cấp công thức chính thức → module chấm điểm riêng, không sửa dữ liệu gốc |
| OPEN-07 | Tuổi/giới tính người cung cấp | Số 0–120, văn bản tự do; lưu nhạy cảm | Danh mục nhóm tuổi + giới tính chuẩn; hoặc bỏ nếu không cần (giảm dữ liệu cá nhân) |
| OPEN-08 | Cấp xếp hạng B13 | Quốc gia đặc biệt/Quốc gia/Tỉnh/Khác (suy ra từ 4.1.4) | Xác nhận danh mục |
| OPEN-09 | Câu chữ sức chứa X4 | Nguyên văn nguồn | Chuyên gia Quy hoạch–Kiến trúc chuẩn hoá |
| OPEN-10 | Production / lưu trữ file | Ngoài phạm vi | Kế hoạch triển khai riêng (TLS, volume `SURVEY_UPLOADS_DIR`, backup) |
| OPEN-11 | Phiên bản form khi Excel đổi | Lưu `form_version` | Quy tắc hiển thị hồ sơ cũ theo phiên bản cũ |
| OPEN-12 *(mới)* | Mã đối tượng: sheet 4.1.2 tên "Gán mã đối tượng" gợi ý có hệ thống mã | Chỉ có UUID nội bộ | Cung cấp quy tắc mã (vd. theo làng/loại hình) |
| OPEN-13 *(mới)* | Dữ liệu cá nhân trong câu hỏi không đánh dấu nhạy cảm: 4.1.3 Q4 "tên tuổi nghệ nhân", 4.1.1 B90 "ai bỏ tiền tu bổ" | Lưu ở `answers` (không nhạy cảm) | Xác nhận có chuyển sang `restricted` không (thay đổi nhỏ, 1 AT) |
| OPEN-14 *(mới)* | 4.1.5: số liệu gốc và mức phân loại có thể mâu thuẫn (vd. 6 tỷ nhưng chọn "Dưới 1 tỷ") | Lưu độc lập, không cảnh báo | Thêm cảnh báo không chặn khi lệch (cần xác nhận ngưỡng dùng đúng ngưỡng Excel) |
