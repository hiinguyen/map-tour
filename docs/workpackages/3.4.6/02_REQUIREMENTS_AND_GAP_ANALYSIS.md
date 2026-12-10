# WP 3.4.6 — 02 Yêu cầu và phân tích khoảng trống

Phân loại nguồn: **SRC** = yêu cầu rút từ báo cáo/nguồn; **DES** = thiết kế kỹ thuật đề xuất trong báo cáo; **EXT** = mở rộng tương lai
(không làm trong đợt này). Trạng thái ban đầu (2026-12-10, trước khi triển khai): IMPLEMENTED / PARTIAL / MISSING / BLOCKED.
Cột "AT" là Atomic Task chịu trách nhiệm (09_ATOMIC_TASK_PLAN). Trạng thái sau triển khai được cập nhật trong 11_IMPLEMENTATION_EVIDENCE.

## MM-DATA — mô hình dữ liệu
| ID | Nguồn | Hành vi yêu cầu | Tiêu chí chấp nhận | Hiện trạng | AT |
|---|---|---|---|---|---|
| MM-DATA-01 | §4.2.1, B (Village) | Tài nguyên tham chiếu làng có định danh ổn định | FK `villages.id`; UUID | IMPLEMENTED (villages) | — |
| MM-DATA-02 | §4.1.1, §4.2.1, B | HeritageResource: mã ổn định, loại, làng, tiêu đề/mô tả, trạng thái công bố | Hồ sơ công trình gắn đúng 1 `tourism_resources` nhóm `kien_truc` | PARTIAL (4.4 không có `published`) | 01 |
| MM-DATA-03 | §4.2.1 | ArchitecturalWork chỉ mở rộng khi tài nguyên là công trình | Bảng 1–1 với resource; từ chối resource khác `kien_truc` | MISSING | 01 |
| MM-DATA-04 | §4.2.2, Bảng 18, B | WorkSection cây phân cấp, `parent_id`, loại linh hoạt, `sort_order`, nguồn sheet+hàng | Cây không chu trình; thứ tự xác định; loại không bị khóa cứng 5 nhóm | MISSING | 01 |
| MM-DATA-05 | §4.1.7 | Chi tiết (DetailPart) là section con có `part_type`, vị trí, ghi chú tình trạng | Nhiều "Vì nách" là các section/asset riêng | MISSING | 01 |
| MM-DATA-06 | §4.2.3, Bảng 19, B | MediaAsset: loại (IMAGE/DRAWING/PANORAMA_360/AUDIO/VIDEO/MODEL_3D), MIME, master, SHA-256 khi có tệp, kích thước/thời lượng, tác giả, quyền | Ràng buộc: có tệp ⇒ có `sha256`,`mime`; không tệp ⇒ chỉ `external_ref` | MISSING | 01, 04 |
| MM-DATA-07 | §4.2.3 | MediaDerivative tách khỏi master (thumb/cỡ web) | Master không bị sửa; derivative có kích thước, MIME, sha256 | MISSING | 04 |
| MM-DATA-08 | §4.2.4, Bảng 20, B | MediaLink: asset↔section, vai trò, caption theo section, thứ tự, ô nguồn; một master dùng nhiều section | 2 link, 1 master (T25) | MISSING | 01 |
| MM-DATA-09 | §4.2.6, Bảng 22, B | Narrative: body, ngôn ngữ, phiên bản, audio/video tùy chọn, fallback chữ | Text hiển thị khi không có media (T15) | MISSING | 01 |
| MM-DATA-10 | §4.2.7, Bảng 23 | GeoFeature: geometry, hệ tọa độ, nguồn, độ chính xác, quyền hiển thị; không tọa độ giả | Không có marker khi thiếu/không verified (T20) | MISSING | 01, 06 |
| MM-DATA-11 | §4.2.5, Bảng 21 | Provenance: sheet/ô/batch/agent; ánh xạ DCMI (title, description, source, rights, creator) | Mọi section/link/asset nhập từ Excel truy được về ô | MISSING | 01, 03 |
| MM-DATA-12 | §4.2.9, Bảng 25 | Mã tư liệu ổn định dạng `LC-KT-001-CTI-IMG-0007`, độc lập tên tệp; thay tệp giữ mã, tăng phiên bản | Mã duy nhất, không đổi khi thay tệp (T26) | MISSING | 01, 04 |
| MM-DATA-13 | §4.1.3, §4.1.5 | Tách `original_text` và `verified_text`; số đo xấp xỉ giữ nguyên văn, không tự chuyển thành số chính xác | Bản gốc không bị ghi đè | MISSING | 01, 05 |
| MM-DATA-14 | §4.3.5, Bảng 30 | Tách trạng thái: biên tập (draft…published) ≠ khả dụng media (missing/external_unverified/available/broken) ≠ quyền (pending/granted/restricted/denied) | 3 trường độc lập | MISSING | 01 |

## MM-IMPORT — nhập dữ liệu
| ID | Nguồn | Hành vi | Tiêu chí | Hiện trạng | AT |
|---|---|---|---|---|---|
| MM-IMPORT-01 | §4.3.1, Bảng 26, T01 | Profile A (A:F): nhóm A kế thừa qua ô gộp/ô trống, B tiểu mục, C câu hỏi khảo sát, D cờ `x`, E tệp/URL, F văn bản | Đúng 5 nhóm của sheet mẫu; ô gộp được điền xuống | MISSING | 02 |
| MM-IMPORT-02 | §4.3.2, Bảng 27, T02 | Profile B (Hạng mục–Ảnh–Mô tả), kế thừa nhãn section | 3 sheet mẫu nhập được | MISSING | 02 |
| MM-IMPORT-03 | §4.1.6, T03 | Một ô nhiều URL ⇒ nhiều tham chiếu, giữ thứ tự và ô nguồn | E19 ⇒ 3 tham chiếu `E19#1..3` | MISSING | 02 |
| MM-IMPORT-04 | §2.1.3, T04 | Cờ `x` / tên tệp không có URL ⇒ Missing, không tạo media giả | E7 (tên tệp) không thành asset "available" | MISSING | 02 |
| MM-IMPORT-05 | thực tế workbook | Đọc cả hyperlink ẩn của ô (E7 hiển thị tên tệp nhưng có hyperlink Drive) | Hyperlink được ghi nhận như tham chiếu riêng, đánh dấu nguồn `hyperlink` | MISSING | 02 |
| MM-IMPORT-06 | §1.1, §4.1.9 | Câu hỏi khảo sát (cột C, ô dạng "- …?") không đưa vào nội dung công bố | Lưu `survey_prompt`, không thành narrative | MISSING | 02 |
| MM-IMPORT-07 | T06 | Giữ Unicode tiếng Việt và văn bản nhiều dòng, NFC | So khớp byte sau NFC | MISSING | 02 |
| MM-IMPORT-08 | §4.3.1 | Lưu bản gốc (file, sha256), batch, sheet, hàng, ô | `import_batches.sha256` = hash tệp | MISSING | 03 |
| MM-IMPORT-09 | §4.3.1 | Staging + preview trước khi ghi hồ sơ | Không có bản ghi work/section trước khi commit | MISSING | 03 |
| MM-IMPORT-10 | §4.3.2 | Biên tập viên sửa ánh xạ (section, vai trò, bỏ qua) trước khi duyệt | Sửa ở staging, ghi audit | MISSING | 03 |
| MM-IMPORT-11 | T07 | Nhập lại cùng tệp/cùng nội dung không nhân bản | Cùng sha256 ⇒ trả batch cũ; commit lần 2 không tạo bản ghi mới | MISSING | 03 |
| MM-IMPORT-12 | T05, §4.3.5 | Phát hiện URL hỏng/hết quyền/trùng | Trạng thái `broken`/`duplicate` trong báo cáo lô; **không gọi mạng tới Drive trong đợt này** (ADR-03) | MISSING / BLOCKED (kiểm tra mạng thật) | 02, 04 |
| MM-IMPORT-13 | §4.1.9 | Báo cáo chất lượng mỗi lô (thiếu ảnh, câu hỏi chưa trả lời, URL trùng, thiếu nguồn) | JSON + hiển thị preview | MISSING | 03 |

## MM-MEDIA
| ID | Nguồn | Hành vi | Tiêu chí | Hiện trạng | AT |
|---|---|---|---|---|---|
| MM-MEDIA-01 | §4.3.3, T09 | Kiểm MIME + chữ ký tệp + phần mở rộng + giới hạn dung lượng | Tệp giả đuôi bị từ chối 415/422 | MISSING | 04 |
| MM-MEDIA-02 | §4.2.8 | SHA-256 fixity, kiểm tra lại được | Endpoint/CLI verify khớp | MISSING | 04 |
| MM-MEDIA-03 | §4.2.8 | Master riêng tư, không sửa; derivative phục vụ web | Master nằm ngoài thư mục công khai | MISSING | 04 |
| MM-MEDIA-04 | §4.3.3 | External ref (Drive) giữ dạng tham chiếu; không tự tải tệp có quyền chưa rõ | Không có HTTP fetch tới host ngoài | MISSING | 02, 04 |
| MM-MEDIA-05 | §4.5.5, T29 | Media hạn chế chỉ qua URL ký số thời hạn ngắn | URL hết hạn ⇒ 403 | MISSING | 04 |
| MM-MEDIA-06 | T26, §4.3.6 | Thay tệp giữ mã tư liệu, lưu lịch sử phiên bản | Phiên bản cũ còn truy được | MISSING | 04 |
| MM-MEDIA-07 | §4.4.5 | Panorama chỉ khi asset được xác minh là PANORAMA_360 (tỉ lệ 2:1) | Ảnh thường không được gắn vai trò 360 | MISSING | 04, 08 |
| MM-MEDIA-08 | §4.5.6 | Derivative nhiều cỡ + `srcset`, cache theo ETag | Header ETag/Cache-Control | MISSING | 04, 06 |
| MM-MEDIA-09 | an toàn | Tên tệp an toàn, chống path traversal | Tên lưu sinh từ mã; `..` bị từ chối | MISSING | 04 |
| MM-MEDIA-10 | §4.3.3 | Quét mã độc khi hạ tầng hỗ trợ | Không có ClamAV ⇒ ghi BLOCKED, giữ hook | BLOCKED (hạ tầng) | 04 |

## MM-WORKFLOW
| ID | Nguồn | Hành vi | Tiêu chí | Hiện trạng | AT |
|---|---|---|---|---|---|
| MM-WORKFLOW-01 | §4.3.4, Bảng 29 | DRAFT → SUBMITTED → IN_REVIEW → APPROVED → PUBLISHED, có RETURNED/REJECTED | Chuyển trạng thái sai ⇒ 409 | MISSING | 05 |
| MM-WORKFLOW-02 | §4.3.4 | Người duyệt thấy bản gốc và bản biên tập; lý do trả lại/từ chối bắt buộc | Thiếu lý do ⇒ 422 | MISSING | 05, 07 |
| MM-WORKFLOW-03 | §4.3.6, §4.3.9 | Bản đã duyệt bất biến; sửa ⇒ tạo phiên bản mới | UPDATE trên revision approved bị chặn | MISSING | 05 |
| MM-WORKFLOW-04 | §4.3.4 | Công bố snapshot đã duyệt; bản công khai không đổi khi nháp mới được sửa | Public đọc `published_revision_id` | MISSING | 05, 06 |
| MM-WORKFLOW-05 | T12 | Chặn tự duyệt | Người gửi/sửa cuối không được duyệt | MISSING | 05 |
| MM-WORKFLOW-06 | §4.5.3 | Khóa sửa khi revision đang duyệt | PATCH draft khi SUBMITTED/IN_REVIEW ⇒ 409 | MISSING | 05 |
| MM-WORKFLOW-07 | T10, T30, §2.1.7 | Trước khi công bố: mọi asset hiển thị phải `rights=granted`, có nguồn; mệnh đề niên đại/xếp hạng cần nguồn | Vi phạm ⇒ 422 với danh sách | MISSING | 05 |
| MM-WORKFLOW-08 | §4.3.7 | Chỉ số chất lượng hồ sơ | Endpoint quản trị trả tỉ lệ với mẫu số đúng | MISSING | 07 |

## MM-PUBLIC / MM-SEARCH
| ID | Nguồn | Hành vi | Tiêu chí | Hiện trạng | AT |
|---|---|---|---|---|---|
| MM-PUBLIC-01 | §4.5.2, C, T14 | `GET /api/v1/villages/{id}/resources`, `/heritage-resources/{id}`, `/works/{id}/sections`, `/works/{id}/media`, `/works/{id}/map` | Chỉ bản PUBLISHED; phân trang; ETag | MISSING | 06 |
| MM-PUBLIC-02 | T13 | Draft/không tồn tại ⇒ 404 như nhau (chống dò ID) | Phản hồi đồng nhất | MISSING | 06 |
| MM-PUBLIC-03 | §4.4.2, Bảng 36 | Trang hồ sơ: hero+caption, điều hướng 5 nhóm, nội dung theo section, liên quan cùng làng | E2E | MISSING | 08 |
| MM-PUBLIC-04 | §4.4.3, T17 | Album theo hạng mục: thumbnail, phóng to, caption đúng section, nguồn/quyền | E2E | MISSING | 08 |
| MM-PUBLIC-05 | §4.4.3 | Bản vẽ phóng to theo vùng (pan/zoom) | E2E | MISSING | 08 |
| MM-PUBLIC-06 | §4.4.5, T18/T19/T21 | 360° chỉ khi có scene hợp lệ; drag/zoom; mobile bottom sheet | Không có scene ⇒ không có control | PARTIAL (viewer có sẵn) | 08 |
| MM-PUBLIC-07 | §4.4.6 | Audio/video chỉ khi có tệp đã duyệt; transcript/phụ đề | Có transcript khi có audio | MISSING | 08 |
| MM-PUBLIC-08 | §4.4.7, T20 | Bản đồ chỉ khi geo verified + cho phép hiển thị | Không marker giả | PARTIAL (MapLibre có sẵn) | 06, 08 |
| MM-PUBLIC-09 | §4.4.8, Bảng 42 | Trạng thái LOADING/EMPTY/PARTIAL/RESTRICTED/ERROR/READY; ảnh lỗi có nút tải lại (T23) | E2E | MISSING | 08 |
| MM-PUBLIC-10 | §4.4.4, §4.4.10 | Mobile: 1 cột, tab/accordion, vuốt gallery, vùng chạm ≥44px, tải lười | E2E 390px | MISSING | 08 |
| MM-PUBLIC-11 | §4.4.8, T16 | Alt text, bàn phím, focus, tương phản WCAG 2.2 | axe/kiểm tra bàn phím | MISSING | 08 |
| MM-PUBLIC-12 | §4.4.1 | Dùng token thiết kế hiện có (kem/đỏ nâu/vàng đất, serif tiêu đề) | Không thêm hệ màu mới | — | 08 |
| MM-SEARCH-01 | §4.5.4, T24 | Tìm kiếm công khai chỉ trên bản published; không index draft | Draft không xuất hiện | MISSING | 06 |
| MM-SEARCH-02 | §4.5.4 | Trường: tên chuẩn hóa (không dấu), alias, loại, section, caption, làng; facet làng/loại | Tìm "vi nach" thấy "Vì nách" | MISSING | 06 |
| MM-SEARCH-03 | §4.5.4 | Reindex khi publish | Index đổi sau publish | MISSING | 06 |

## MM-SECURITY / MM-QUALITY / MM-TEST
| ID | Nguồn | Hành vi | Tiêu chí | Hiện trạng | AT |
|---|---|---|---|---|---|
| MM-SECURITY-01 | §4.5.5 | RBAC + kiểm tra phạm vi làng phía server cho mọi API quản trị | Ma trận route ⇒ 401/403 đúng | PARTIAL (IAM có sẵn) | 05, 07 |
| MM-SECURITY-02 | §4.5.5 | Audit import/duyệt/công bố/thay tệp (actor, thời gian, trước/sau) | Bản ghi `iam_audit_events` | PARTIAL (audit có sẵn) | 03–05 |
| MM-SECURITY-03 | §4.5.5 | Không lộ đường dẫn master, bí mật nguồn qua API công khai | Contract test | MISSING | 06 |
| MM-SECURITY-04 | §4.5.5 | Giới hạn tốc độ, giới hạn kích thước tải lên, CSRF theo cơ chế hiện có | Dùng middleware hiện có | PARTIAL | 03, 04 |
| MM-QUALITY-01 | §4.5.10 | P95 API đọc < 500 ms | Đo trong môi trường test, ghi điều kiện | MISSING | 09 |
| MM-QUALITY-02 | §4.5.10 | Tỉ lệ lỗi tải media < 1% | Đo trong E2E/benchmark | MISSING | 09 |
| MM-QUALITY-03 | §4.5.10 | Hero mobile < 2,5 s (4G giả lập) | Đo Playwright throttling; **không phải thiết bị thật** | MISSING | 09 |
| MM-TEST-01 | Phụ lục D | T01–T30 có test tự động hoặc ghi rõ BLOCKED | 10_TEST_AND_UAT_MATRIX | MISSING | 02–09 |
| MM-TEST-02 | §4.6.2 | Golden dataset theo ô nguồn | Fixture tổng hợp + chạy workbook thật ngoài repo | MISSING | 02, 09 |
| MM-TEST-03 | T28 | Sao lưu/khôi phục: master + metadata khớp | Test pg_dump/restore + fixity | MISSING | 09 |
| MM-TEST-04 | §4.6.8 | UAT với người dùng thật | **BLOCKED** — cần người tham gia thật | BLOCKED | — |

## EXT (không làm đợt này, ghi nhận)
IIIF manifest, CIDOC CRM ontology, mô hình 3D có dữ liệu thật, đa ngôn ngữ ngoài `vi` (mô hình hỗ trợ `language`, UI chỉ `vi`),
sự kiện `heritage.published` cho AI/Metaverse (ghi audit + hook nội bộ, không có message bus), CDN, Elasticsearch, lưu trạng thái
"đã xem" theo kịch bản người dùng (§4.4.9 — chỉ lưu cục bộ trình duyệt nếu làm).

## Phụ thuộc và vướng mắc (xem 04 §Decision Register)
- Quyền khai thác ảnh Drive chưa xác nhận ⇒ công bố media thật BLOCKED; pilot dùng fixture tổng hợp + văn bản nguồn.
- Không có người duyệt chuyên môn thật ⇒ "Approved/Published" trong pilot là minh họa kỹ thuật, không phải xác nhận lịch sử.
- Không có hạ tầng quét mã độc ⇒ MM-MEDIA-10 BLOCKED.
