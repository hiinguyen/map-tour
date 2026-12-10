# WP 3.4.6 — 10 Ma trận kiểm thử và UAT

Phạm vi: T01–T30 (Phụ lục D của báo cáo 3.4.6) và UAT (§4.6.8). Trạng thái được ghi theo kết quả **chạy lại độc lập của Coordinator**
(Claude) trên nhánh `feature/wp-3-4-6-multimedia-resources`, không dựa trên tự báo cáo của worker. Số liệu chạy cụ thể ở 11_IMPLEMENTATION_EVIDENCE.

Quy ước trạng thái:
- **PASS**: có test tự động, chạy xanh.
- **PASS (giới hạn)**: chạy xanh nhưng trong điều kiện được ghi rõ (giả lập, phương pháp thay thế).
- **PARTIAL**: một phần được kiểm, phần còn lại BLOCKED.
- **BLOCKED**: không thể kiểm trong đợt này, có lý do.

Toàn bộ dữ liệu test trong repo là **tổng hợp** (`server/test/fixtures/wp346/*.synthetic.xlsx`, URL `SYNTHETIC…`). Workbook thật chỉ được dùng
cho pilot local ngoài repo (AT-346-020).

## 1. T01–T30

| Test | Yêu cầu | Nội dung | Loại | Tệp test | Trạng thái |
|---|---|---|---|---|---|
| T01 | MM-IMPORT-01, MM-DATA-04 | Profile A: 5 nhóm, kế thừa ô gộp, survey prompt, narrative | unit + integration | `parseProfileA.test.ts`, `import/service.int.test.ts` | PASS |
| T02 | MM-IMPORT-02 | Profile B (3 cột) | unit + integration | `parseProfileB.test.ts`, `import/service.int.test.ts` | PASS |
| T03 | MM-IMPORT-03 | E19 ⇒ 3 tham chiếu `E19#1..3` | unit | `parseProfileA.test.ts`, `parseProfileB.test.ts` | PASS |
| T04 | MM-IMPORT-04/05 | Cờ `x`/tên tệp ⇒ `missing`, không tạo media giả; hyperlink ẩn | unit + integration | `parseProfileA.test.ts`, `import/service.int.test.ts` | PASS |
| T05 | MM-IMPORT-12 | URL không hợp lệ, trùng, đánh dấu `broken` thủ công | unit | `parseProfileA.test.ts`, `parseProfileB.test.ts` | PARTIAL — kiểm tra URL Drive qua mạng thật BLOCKED (ADR-03, không gọi mạng) |
| T06 | MM-IMPORT-07 | Unicode tiếng Việt, nhiều dòng, NFC, giữ nguyên văn | unit | `parseProfileA.test.ts`, `parseProfileB.test.ts` | PASS |
| T07 | MM-IMPORT-11 | Nhập lại cùng tệp không nhân bản; commit idempotent | unit + integration | `import/service.int.test.ts` | PASS |
| T08 | MM-MEDIA-05, MM-PUBLIC-02 | Media không công khai chỉ qua URL ký | API integration | `heritagePublic.int.test.ts` | PASS |
| T09 | MM-MEDIA-01 | Kiểm MIME + chữ ký tệp + đuôi + dung lượng | unit + API integration | `media.test.ts`, `heritageMedia.int.test.ts` | PASS |
| T10 | MM-WORKFLOW-07 | Chặn công bố khi asset chưa `granted`/thiếu nguồn | API integration | `heritageWorks.int.test.ts` | PASS |
| T11 | MM-SECURITY-02 | Audit import/duyệt/công bố/thay tệp | API integration | `heritageWorks.int.test.ts` | PASS |
| T12 | MM-WORKFLOW-05 | Chặn tự duyệt | API integration | `heritageWorks.int.test.ts` | PASS |
| T13 | MM-PUBLIC-02 | Draft và không tồn tại ⇒ 404 như nhau | API integration | `heritagePublic.int.test.ts` | PASS |
| T14 | MM-PUBLIC-01 | API công khai chỉ trả bản published | API integration + E2E | `heritagePublic.int.test.ts`, `work-profile.spec.ts` | PASS |
| T15 | MM-DATA-09 | Văn bản hiển thị khi không có media | E2E | `work-profile.spec.ts` | PASS |
| T16 | MM-PUBLIC-11 | axe, bàn phím, focus | E2E | `work-profile.spec.ts` | PASS |
| T17 | MM-PUBLIC-04 | Album theo hạng mục, caption đúng section | E2E | `work-profile.spec.ts` | PASS |
| T18 | MM-PUBLIC-06 | Không có scene 360° ⇒ không có control | E2E | `work-profile.spec.ts` | PASS |
| T19 | MM-PUBLIC-06 | Panorama 2:1 tổng hợp hiển thị | E2E | `work-profile.spec.ts` | PASS (ảnh tổng hợp) |
| T20 | MM-PUBLIC-08 | Không marker khi geo chưa verified | API integration + E2E | `heritagePublic.int.test.ts`, `work-profile.spec.ts` | PASS |
| T21 | MM-PUBLIC-06/10 | Mobile 390 px, bottom sheet | E2E | `work-profile.spec.ts` | PASS |
| T22 | MM-PUBLIC-10, MM-QUALITY-03 | Hero mobile < 2,5 s | E2E đo hiệu năng (bật bằng `WP346_PERF=1`) | `work-profile-perf.spec.ts` | PASS (giới hạn) — bản build production, giả lập CPU 4× + Fast 4G trong Playwright; **không phải thiết bị thật** |
| T23 | MM-PUBLIC-09 | Ảnh lỗi có nút tải lại | E2E (route lỗi giả lập) | `work-profile.spec.ts` | PASS |
| T24 | MM-SEARCH-01/02 | Tìm kiếm chỉ trên published; không dấu ("vi nach") | API integration | `heritagePublic.int.test.ts` | PASS |
| T25 | MM-DATA-08 | 1 master, nhiều link/section | unit + integration + E2E | `parseProfileA.test.ts`, `heritagePublic.int.test.ts`, `work-profile.spec.ts` | PASS |
| T26 | MM-MEDIA-06 | Thay tệp giữ mã, lưu phiên bản | API integration | `heritageMedia.int.test.ts` | PASS |
| T27 | MM-DATA-11 | Provenance truy về ô nguồn; xuất DCMI | API integration | `heritagePublic.int.test.ts` | PASS |
| T28 | MM-TEST-03 | Sao lưu/khôi phục + fixity | integration | `heritageWorks/backupRestore.int.test.ts` | PASS (giới hạn) — dùng `COPY` logic vì máy dev không có `pg_dump`; khôi phục bằng `pg_dump`/`pg_restore` chưa thử |
| T29 | MM-MEDIA-05 | URL ký hết hạn/sai chữ ký ⇒ 403 | unit + API integration | `media.test.ts`, `heritageMedia.int.test.ts` | PASS |
| T30 | MM-WORKFLOW-07 | Quyền mặc định `pending` | API integration | `heritageMedia.int.test.ts` | PASS |

Tổng: 26 PASS, 3 PASS (giới hạn) (T19, T22, T28), 1 PARTIAL (T05).

## 2. Kiểm thử bổ sung ngoài Phụ lục D

| Nội dung | Tệp | Trạng thái |
|---|---|---|
| Migration 025: bảng, ràng buộc, trigger append-only/bất biến, rollback/áp lại | `migrations025.int.test.ts` (+ rollback trong `migrations018/020/022.int.test.ts`) | PASS |
| Phân quyền theo phạm vi làng, phiên IAM bắt buộc (khóa dùng chung ⇒ 403 `iam_session_required`) | `heritageImports/Media/Works.int.test.ts` | PASS |
| Parity catalog API (route ⇔ `apiCatalog/registry.ts`, OpenAPI, guide) | `apiCatalog` tests | PASS |
| Không ảnh hưởng module 4.2: test hiệu năng xuất 5.000 tài nguyên chạy bất kể thứ tự | `resourcePerformance.int.test.ts` + helper `heritageWorks/testCleanup.ts` | PASS |
| Hiệu năng API đọc (2.000 request) | `server/scripts/wp346-perf.ts` | PASS — p95 < 500 ms, lỗi 0 % |
| Giao diện quản trị: nhập, sửa, media & quyền, hàng chờ duyệt, công bố, chất lượng | `e2e/work-admin.spec.ts` | PASS |
| Pilot workbook thật (local, ngoài repo) | AT-346-020, bằng chứng nội bộ | PASS — xem 05 §4 và 11 §4 |

## 3. UAT (§4.6.8)

| Hạng mục | Trạng thái | Lý do |
|---|---|---|
| UAT biên tập viên/người duyệt (nhập → sửa → duyệt → công bố) | **BLOCKED** | Cần người tham gia thật; không giả lập UAT |
| UAT khách tham quan trên thiết bị di động thật | **BLOCKED** | Cần thiết bị và người dùng thật; T22 chỉ là giả lập |
| Kịch bản UAT đề xuất | Sẵn sàng | Dùng các luồng trong `work-admin.spec.ts` và `work-profile.spec.ts` làm kịch bản thủ công; ghi kết quả theo người tham gia, thiết bị, ngày |

## 4. Mục BLOCKED khác

| Mục | Lý do | Điều kiện mở |
|---|---|---|
| MM-MEDIA-10 quét mã độc | Không có ClamAV trên hạ tầng; hook giữ sẵn | Human cung cấp dịch vụ quét |
| Kiểm tra URL Drive qua mạng (T05) | ADR-03: không gọi mạng tới Drive khi quyền chưa rõ | DR-04 quyền khai thác ảnh Drive |
| Công bố media thật | Quyền khai thác chưa xác nhận (DR-04); mọi asset nhập ở trạng thái `external_unverified`/`missing`, quyền `pending` | Human xác nhận quyền từng tư liệu |
