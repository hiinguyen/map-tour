# WP 3.4.6 — 05 Ánh xạ nhập và kiểm tra

Dựa trên báo cáo §4.1, §4.3.1–4.3.2, §4.3.5 và **cấu trúc thực tế** của workbook (khảo sát chỉ đọc 2026-12-10, xem 01 §1).

## 1. Profile A — sheet "Kiến trúc công trình" (A:F)

Hàng 1 có nhãn `E1 = "Mô tả ví dụ làng Chuông"`; hàng 2 là tiêu đề (`A2=Hạng mục, C2=text (kèm video thuyết minh), D2=Ảnh, E2=Ảnh, F2=text`).
Dữ liệu bắt đầu từ hàng 3. Ô gộp thực tế: `A3:A6, A7:A13, A14:A18, B5:B6, C5:C6, B7:C13, F3:F6`.

| Cột | Nghĩa | Quy tắc |
|---|---|---|
| A | Nhóm (section cấp 1) | Ô gộp/ô trống ⇒ kế thừa nhóm gần nhất phía trên (`group_label`); ánh xạ nhãn → mã: "Giới thiệu chung"→`GT/general_intro`, "Khuôn viên công trình"→`KV/courtyard`, "Công trình"→`CT/building`, "Không gian bên trong"→`KG/interior`, "Chi tiết"→`CTI/detail`; nhãn lạ ⇒ `other` + issue `unknown_group` |
| B | Tiểu mục (section cấp 2) | Ô gộp được điền xuống; "Mái"→`roof`, "Bộ khung kết cấu, Cột"→`frame`, "Hiên, tam cấp"→`porch`, khác→`other` |
| C | Câu hỏi/hướng dẫn khảo sát | Lưu `survey_prompt` của section; **không bao giờ** thành narrative (MM-IMPORT-06) |
| D | Cờ `x` | Chỉ là nhu cầu ảnh; nếu hàng không có tham chiếu E ⇒ issue `media_missing` (T04); không tạo asset |
| E | Tệp/URL | Tách theo xuống dòng/khoảng trắng/`;`; mỗi URL ⇒ một `media_ref` với `url_index` 1..n (T03). Tên tệp không URL ⇒ `media_ref` `external_kind=filename`, availability `missing`. **Hyperlink của ô** (khác văn bản ô) ⇒ thêm `media_ref` `link_origin=hyperlink` (E7) |
| F | Văn bản | Ô gộp F3:F6 ⇒ một narrative gốc cho nhóm GT, nguồn `F3`; F ở hàng có URL ⇒ caption cho link của hàng đó (F8→E8…); F ở hàng có cờ D mà không URL (F17, F18) ⇒ caption "chờ tư liệu" + issue `media_missing` |

Chuẩn hóa: NFC, giữ xuống dòng, cắt khoảng trắng hai đầu; không sửa chính tả, không chuyển "khoảng 5,9m" thành số.
Drive URL ⇒ `external_key = gdrive:<fileId>` (dạng `/file/d/<id>/` hoặc `?id=<id>`); cùng fileId ở nhiều ô (E5, E14) ⇒ **một asset, nhiều link**
(T25). URL không phải http(s) hoặc chứa ký tự điều khiển ⇒ issue `invalid_url`, bỏ qua.

## 2. Profile B — sheet ba cột (Hạng mục | Ảnh | Mô tả)

Hàng 1 tiêu đề. Cột A trống ⇒ kế thừa nhãn trên. "Ảnh đại diện" ⇒ link vai trò `cover` (section `GT`). "Niên đại" không có ảnh và mô tả
⇒ issue `empty_row`. Mô tả ở hàng đầu tiên của một nhãn ⇒ narrative gốc của section; mô tả ở các hàng sau ⇒ caption của ảnh cùng hàng.
Nhãn được ánh xạ như Profile A (cùng bảng mã), kể cả "Giá trị văn hoá lịch sử" ⇒ `GT`.

## 3. Báo cáo chất lượng lô (MM-IMPORT-13)
`{ rows, sections, narratives, mediaRefs, distinctAssets, missingMedia[], surveyPromptsUnanswered[], duplicateRefs[], invalidUrls[],
unknownGroups[], hyperlinkOnly[] }` — mỗi mục có `source_cell`.

## 4. Kỳ vọng trên workbook thật (đối chiếu khi chạy pilot local; không phải fixture repo)

| Sheet | Kỳ vọng tối thiểu kiểm chứng được |
|---|---|
| Kiến trúc công trình | 5 nhóm GT/KV/CT/KG/CTI; E19 ⇒ 3 tham chiếu `E19#1..3`; E7 ⇒ tên tệp (missing) + hyperlink; E5 và E14 cùng `gdrive:1Du_J…` ⇒ 1 asset 2 link; F17 ⇒ `media_missing` (có cờ D, không tham chiếu); F18 *không* có cờ D nên theo quy tắc được nhập thành narrative gốc của `CT` ("Bản vẽ mặt cắt Đình") — biên tập viên bỏ qua/ánh xạ lại khi duyệt lô (kết quả pilot AT-346-020); C3–C19 là survey prompt |
| Đình Làng / Đền Thượng / Nhà ông Lê Văn Trường | Nhập được bằng Profile B; số `media_ref` = số URL đếm được (25 / 18 / 23 URL dạng văn bản theo khảo sát chỉ đọc; pilot: Đình Làng có 27 `media_ref` = 25 URL + tên tệp B7 + hyperlink ẩn B7) |

Fixture trong repo (`server/test/fixtures/wp346/`) là **tổng hợp**: tái tạo đúng *cấu trúc* (ô gộp, E19 ba URL, hyperlink ẩn, cờ x, câu
hỏi C, tiếng Việt nhiều dòng) với nội dung và URL giả `https://drive.google.com/file/d/SYNTHETIC…/view` — có ghi chú "dữ liệu tổng hợp".

### Kết quả pilot local (AT-346-020, 2026-12-10)
Nhập + commit cả bốn sheet vào DB tạm: khớp số đếm parser, 0 request mạng ra ngoài, mọi asset `external_unverified`/`missing` + quyền `pending`, 0 tệp lưu trữ, 0 toạ độ, 0 bản công bố, `verified_text` rỗng, commit lại idempotent. Phát hiện: F18 như trên; trùng công trình giữa hai sheet (DR-10). Bằng chứng chi tiết giữ nội bộ, ngoài repo.
