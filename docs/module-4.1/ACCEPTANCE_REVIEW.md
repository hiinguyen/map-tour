# Module 4.1 — Nghiệm thu kỹ thuật độc lập (Final Acceptance Review)

Người rà soát: Claude Coordinator / Independent Reviewer (ORCA v3.5) · 2026-11-20 · nhánh `feature/hoang-next-feature`.
Môi trường: local cô lập (PostgreSQL nhúng, dữ liệu giả lập). Không dùng production, không push.

## 1. Phương pháp — vì sao không dừng ở "778/778 ô"

"778/778 ô được ánh xạ" chỉ chứng minh **không ô nguồn nào bị bỏ sót âm thầm**. Nghiệm thu này kiểm thêm, độc lập với worker:

1. **Nguồn**: trích xuất lại trực tiếp từ 5 file `.xlsx` (2 bộ phân tích khác nhau) → trùng byte với `source-inventory.json`;
   SHA-256 khớp. Rà ngữ nghĩa từng nhóm (mục §3): trường nhập liệu vs ghi chú/hướng dẫn/tiêu đề/ví dụ.
2. **API (Claude tự viết, không dùng code của worker)** `acceptance/claude_acceptance.mjs`: sinh giá trị hợp lệ cho **mọi** trường từ định
   nghĩa form, bộ đánh giá hiển thị viết riêng, 2 biến thể giá trị/nhóm để phủ các nhánh loại trừ nhau (vd. B28 ↔ B29); tải 1 file lên
   **mọi** trường ảnh/tài liệu; lưu → mở lại → so sánh từng trường. Kết quả: **216/216 kiểm tra PASS; 258/258 trường lưu–đọc lại đúng**
   (`acceptance/claude_acceptance_result.json`).
3. **Trình duyệt**: `e2e/acceptance.spec.ts` (worker) — mỗi nhóm đi đủ 8 bước nghiệp vụ; Claude tái chạy toàn bộ e2e: **15/15 PASS**.
4. **Lặp sửa lỗi**: 5 lỗi phát hiện trong đợt nghiệm thu (D1–D5) → sửa trong AT-41-13 → Claude kiểm lại → PASS.

## 2. Final Acceptance Matrix

Ký hiệu: ✔ PASS (có bằng chứng) · ◐ PARTIAL · ✖ BLOCKED (chờ quyết định) · — không áp dụng.

| Tiêu chí | 4.1.1 Kiến trúc | 4.1.2 Mỹ thuật | 4.1.3 Phi vật thể | 4.1.4 Cảnh quan | 4.1.5 Sản phẩm |
|---|---|---|---|---|---|
| Ô nguồn được đối chiếu (field/option/non-field) | ✔ 428 | ✔ 47 | ✔ 89 | ✔ 116 | ✔ 98 |
| Trường lưu–mở lại đúng (API, Claude) | ✔ 102/102 | ✔ 11/11 | ✔ 39/39 | ✔ 74/74 | ✔ 32/32 |
| Lựa chọn một/nhiều, "Khác" ghi rõ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Quan hệ cha–con | — | ✔ loại hình → chi tiết | ✔ cấp 1 → cấp 2 | — | — |
| Trường phụ thuộc (ẩn ⇒ không lưu) | ✔ 9 quan hệ | — | ✔ | ✔ có/không → vị trí, xếp hạng, ảnh | ✔ (detail) |
| Dữ liệu nhạy cảm tách riêng | ✔ người cung cấp, chủ sở hữu | — | ◐ tên tuổi nghệ nhân chưa đánh dấu (OPEN-13) | — | ✔ doanh thu, tăng trưởng, tiêu thụ |
| Toạ độ / bản đồ | ✔ 1 điểm | ✔ 1 điểm (bắt buộc) | — (sơ đồ tuyến là ảnh) | ✔ nhiều điểm | — |
| Ảnh / tài liệu minh chứng | ✔ 17 trường | ✔ ≤ 4 ảnh | ✔ ảnh + văn bản | ✔ 22 trường | ✔ PDF minh chứng (nhạy cảm) |
| Validation (kiểu, phạm vi, độ dài, từ) | ✔ | ✔ | ✔ 100 từ | ✔ | ✔ % 0–100, tăng trưởng −100..1000 |
| Nháp → đóng → mở lại → sửa (trình duyệt) | ✔ | ✔ | ✔ | ✔ | ✔ |
| Gửi + khoá (409 cho sửa/tải/gỡ/gửi lại) | ✔ | ✔ | ✔ | ✔ | ✔ |
| Trường bắt buộc khi gửi | ◐ tối thiểu (OPEN-05) | ◐ | ◐ | ◐ không có | ◐ không có |
| Số liệu gốc ≠ mức phân loại | — | — | — | — | ◐ lưu độc lập, chưa cảnh báo lệch (OPEN-14) |
| Mã đối tượng nghiệp vụ | — | ✖ "Gán mã đối tượng" (OPEN-12) | — | — | — |
| Tính điểm | — | — | ✖ (OPEN-06) | — | ✖ "tối đa 7 điểm" (OPEN-06) |

Kiểm tra chung (mọi nhóm): 401 ở 10/10 endpoint khi thiếu/sai khoá ✔ · file minh chứng không phục vụ công khai ✔ ·
IDOR media giữa 2 hồ sơ → 404 ✔ · xung đột chỉnh sửa đồng thời 409 + giữ nội dung đang sửa ✔ · hồi quy 13 trang cũ ✔.

## 3. Rà soát ngữ nghĩa nguồn — trường vs không phải trường

| Nhóm | Ô không phải trường (lý do) | Nhận xét ngữ nghĩa |
|---|---|---|
| 4.1.1 | A1–P1 tiêu đề cột | Cột A (khía cạnh Nara) là **phân loại**, gắn vào từng trường (`aspect`), không phải câu hỏi. Hàng 16/18/32/84 thiếu cột A → kế thừa. B30 "Số lượng giải pháp…" cài đặt bằng chọn nhiều (đếm được), không nhập số rời. Lỗi chính tả nguồn giữ nguyên (D73 "Gõ", B77, B32). |
| 4.1.2 | E5 tiêu đề bảng | Không có ô "tên đối tượng" → dùng **tiêu đề hồ sơ**. G6 "Cộng đồng" chỉ có chỉ báo "Mức độ nổi tiếng" → cài đặt đúng chỉ báo đó. Tên sheet "Gán mã đối tượng" gợi ý hệ thống mã chưa được định nghĩa → OPEN-12. |
| 4.1.3 | A2, C3/U3/AH3 (tiêu đề nhóm → tên mục), A6 | Hàng 6 là **yêu cầu minh chứng** → trường ghi chú + ảnh/tài liệu, không phải câu hỏi riêng. J5 là **ví dụ** → hiển thị làm gợi ý, không lưu. Ô X4 có ghi chú biên tập nội bộ (đã ẩn tên). |
| 4.1.4 | A1, B2, C2 tiêu đề; A3/A11/A15/A20/A21/A29 tên nhóm → tên mục | Một hồ sơ = khảo sát cảnh quan **một làng**. Cây cổ thụ/cây di sản dùng chung một trường "hoạt động" theo đúng cấu trúc nguồn (không theo từng cây). |
| 4.1.5 | C5–C7 "Như trên" | Hàng 4–8 là **mức phân loại**; K/M/P là **mô tả mức** → hiển thị dưới lựa chọn. Số liệu gốc (DERIVED theo yêu cầu Human) đi kèm mức. Không có ô người cung cấp thông tin trong nguồn. |

## 4. Danh sách tính năng

**PASS** — danh sách/lọc; tạo; nhập theo mục cho 5 nhóm; lưu nháp; mở lại & sửa; chống ghi đè đồng thời; trường phụ thuộc; cha–con;
"Khác" ghi rõ; bản đồ 1/nhiều điểm (click, kéo, nhập tay, kiểm tra phạm vi); ảnh/PDF minh chứng riêng tư (kiểm tra nội dung file,
dung lượng, số lượng); hiển thị tệp của trường đang ẩn; xem lại & gửi; khoá sau gửi; xem chỉ đọc; lỗi theo trường + nhảy tới trường;
trạng thái loading/empty/error/lưu thất bại; liên kết đối tượng cùng làng; tách dữ liệu nhạy cảm; giao diện 1440/1280/390.

**PARTIAL** — trường bắt buộc khi gửi (tối thiểu, OPEN-05) · dữ liệu cá nhân chưa đánh dấu nhạy cảm (OPEN-13) · cảnh báo lệch số liệu
gốc/mức (OPEN-14) · phân tách quyền xem dữ liệu nhạy cảm (đã tách cột, nhưng ai có khoá đều xem được — OPEN-02) · "Dùng vị trí hiện tại"
(chưa kiểm thử tự động: headless không có GPS) · nút chọn tệp theo ngôn ngữ trình duyệt.

**BLOCKED (chờ Human)** — người dân tự gửi (OPEN-01) · tài khoản/vai trò/danh tính người nhập (OPEN-02) · duyệt/trả lại/công bố/đồng bộ
(OPEN-03) · xoá hồ sơ (OPEN-04) · tính điểm (OPEN-06) · mã đối tượng (OPEN-12) · production (OPEN-10).

## 5. Phát hiện bảo mật & migration

| # | Mức | Phát hiện | Trạng thái |
|---|---|---|---|
| D1 | Cao (chức năng) | Hồ sơ hợp lệ > 100 KB (4.1.4 tới ~760 KB) → 500, không lưu được | **Đã sửa** (AT-41-13), kiểm lại |
| D2 | Trung bình | JSON hỏng / quá lớn → 500 trên mọi route | **Đã sửa** → 400/413 |
| D3 | Trung bình | Minh chứng của trường bị ẩn được lưu nhưng không ai thấy | **Đã sửa** (hiển thị + gỡ khi nháp) |
| D4 | Thấp (a11y) | Mục đang chọn mất chữ khi hover | **Đã sửa** |
| D5 | Thấp (quy trình) | Chạy e2e ghi đè bằng chứng đã commit | **Đã sửa** |
| S-1 | **Cao — trước khi công khai** | `docs/orca_runtime/ORCA_RUNTIME_MANIFEST.md` và `docs/orca_runtime/tasks/AT-ORCA-001/worker_prompt.md` ghi địa chỉ và trạng thái bảo mật của hạ tầng triển khai, các rủi ro dữ liệu/migration đã biết, tên môi trường máy chủ; các prompt worker có đường dẫn `/home/<user>/…`. Không có secret/mật khẩu/email. Các commit **chưa push**. | **Cần Human quyết định** (§6) |
| S-2 | Cao — production | Khoá quản trị và dữ liệu nhạy cảm chỉ được bảo vệ khi truyền qua HTTPS; TLS của môi trường triển khai chưa được xác minh | Điều kiện tiên quyết trước khi triển khai |
| S-3 | Trung bình | Khoá quản trị chung: không danh tính, không giới hạn số lần thử, so sánh không hằng-thời-gian, lưu `sessionStorage` (có sẵn từ trước, 4.1 dùng lại) | OPEN-02 |
| S-4 | Trung bình — production | Không có hạn mức lưu trữ: tối đa ~2,1 GB minh chứng/hồ sơ (4.1.4) | Cần hạn mức/giám sát khi triển khai |
| S-5 | Thấp | Mẫu `router.use(requireAdminKey)` gắn trên `/api` (có sẵn) → đường `/api/*` không tồn tại trả 401 thay vì 404 | Ghi nhận |
| — | Đã kiểm | SQL tham số hoá (SQLi, lọc danh sách → 400); khoá lạ/`__proto__`/NUL/kiểu sai → 400; IDOR media; path traversal tên trường; SVG/HTML giả ảnh bị từ chối; file chỉ qua API có khoá, `nosniff`, `no-store` | PASS |

**Migration 016**: chỉ mở rộng (không UPDATE/DELETE/DROP TABLE), một transaction, chạy lại được, kiểm thử trên DB nhúng (ràng buộc,
RESTRICT/SET NULL, đếm hàng không đổi). Khi áp lên DB thật: `ALTER TABLE media … ADD CONSTRAINT` khoá bảng `media` trong lúc kiểm tra
(bảng nhỏ — vài giây). **Chưa áp lên DB thật nào.** Rủi ro lớn nằm ở **quy trình** chứ không ở 016: `scripts/migrate.sh` trên CSDL tồn tại
trước sổ ghi cần `--baseline` đúng một lần, nếu không sẽ chạy lại 001–015 (cảnh báo Gate 0.6). Hoàn tác (chỉ khi chưa có dữ liệu 4.1):
`DROP TABLE survey_records;` rồi khôi phục 2 CHECK của `media` về danh sách cũ (đã ghi trong HANDOVER).

## 6. Quyết định Human cần trước khi push

S-1: vì commit chưa push, có thể xử lý trước khi công khai:
1. **(Khuyến nghị)** Tạo nhánh PR sạch từ `9ebebf7` chỉ gồm code + `docs/module-4.1/` + `docs/ui/evidence/`, **không** gồm
   `docs/orca_runtime/` (giữ nhánh hiện tại nguyên vẹn ở local làm hồ sơ điều phối). Không sửa lịch sử nhánh hiện tại.
2. Giữ nguyên lịch sử, chỉ thêm commit xoá/ẩn → **không đủ**: nội dung vẫn còn trong lịch sử khi push.
3. Đưa `docs/orca_runtime/` lên kho riêng tư.

**Cập nhật 2026-11-23:** đã làm theo phương án 1 trên local — nhánh `pr/module-4.1` tạo từ `origin/main` (`9ebebf7`), không chứa tài liệu điều phối nội bộ; chưa push.

## 7. Kết luận

Trong phạm vi local đã phê duyệt: **5/5 nhóm PASS** chức năng lõi, có bằng chứng độc lập; các mục PARTIAL/BLOCKED đều do quyết định
nghiệp vụ chưa có, không phải lỗi kỹ thuật còn tồn. Chưa sẵn sàng production (S-2, OPEN-01..03, OPEN-10).
