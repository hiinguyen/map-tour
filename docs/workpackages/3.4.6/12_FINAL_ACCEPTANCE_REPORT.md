# WP 3.4.6 — 12 Báo cáo nghiệm thu cuối

**Phân loại: PARTIAL_WITH_BLOCKERS.** Toàn bộ chức năng trong phạm vi đã được triển khai và kiểm chứng độc lập trên dữ liệu tổng hợp, kèm pilot local
với workbook thật. Các mục còn BLOCKED đều phụ thuộc người dùng thật, hạ tầng hoặc quyết định của Human. Không có mục nào bị bỏ qua lặng lẽ.

- Ngày: 2026-12-10.
- Nhánh: `feature/wp-3-4-6-multimedia-resources` @ `63b01a4`, gốc `release/rc-2026-12-01` @ `e2f56d3`.
- Trạng thái: chưa push, chưa mở PR, chưa merge, chưa deploy.

## 1. Gate

| Gate | Điều kiện | Kết quả |
|---|---|---|
| 0 — Nguồn và môi trường | Báo cáo 3.4.6, ORCA v3.5, worker thật | PASS — `docs/orca_runtime/ORCA_RUNTIME_MANIFEST.md` (nội bộ) |
| 1 — Yêu cầu và gap | Docs 01–03 | PASS |
| 2 — Kiến trúc và tích hợp | Docs 04–08, ADR-01…08 | PASS. Quyết định còn mở: DR-01/02/03/04/09/10 (§5); mỗi DR có mặc định an toàn, không tự coi là đã duyệt |
| 3 — Triển khai Micro-Atomic | AT-346-004…021 theo 09 | PASS — 12 commit, mỗi AT được Coordinator review và chạy lại (11 §1) |
| 4 — Kiểm chứng kỹ thuật | Test tái lập, không còn lỗi bảo mật/toàn vẹn dữ liệu chưa xử lý | PASS (§3). Lỗi hồi quy 4.2 phát hiện ở AT-346-021 đã sửa và kiểm lại |
| 5 — Sẵn sàng PR | Nhánh tách biệt, diff đã review, có bằng chứng test, không thao tác production | PASS về mặt kỹ thuật. Chưa có CI vì chưa push; **push và mở PR cần Human cho phép** |
| 6 — Deploy production | — | **KHÔNG ĐƯỢC PHÉP** — cần quyết định mới của Human |

## 2. Phạm vi đã giao

- **Dữ liệu:** migration 025 bổ sung (không sửa bảng cũ), gồm 14 bảng:
  - hồ sơ công trình, cây section, narrative (tách `original_text`/`verified_text`);
  - media asset, phiên bản, derivative, liên kết media–section;
  - geo, tham chiếu nguồn, lô nhập và dòng nhập;
  - revision và sự kiện revision, tài liệu tìm kiếm.

  Trigger chặn sửa/xóa các bảng append-only và bất biến. Unique index bảo đảm mỗi công trình có tối đa một revision mở và một bản công bố.
- **Nhập Excel:** Profile A (6 cột) và Profile B (3 cột).
  - Quy trình staging → preview → sửa ánh xạ → commit idempotent.
  - Có báo cáo chất lượng lô; provenance truy được tới từng ô.
  - Không gọi mạng tới Drive.
- **Media:**
  - Kiểm MIME, chữ ký tệp và dung lượng; SHA-256 fixity.
  - Master riêng tư; derivative WebP qua `sharp`.
  - Thay tệp giữ mã tư liệu và lưu phiên bản; URL ký số có thời hạn.
  - Panorama phải đúng tỉ lệ 2:1.
  - Ba trục trạng thái tách riêng: biên tập, khả dụng, quyền.
- **Workflow:**
  - draft → submitted → in_review → approved → published, cùng các nhánh returned/rejected/superseded.
  - Chặn tự duyệt.
  - Trước khi công bố, kiểm quyền `granted` và nguồn của mọi asset hiển thị.
  - Có chỉ số chất lượng và audit IAM.
- **API công khai** (`/api/v1`, có CORS, rate limit và envelope 404/405 riêng):
  - Chỉ trả bản đã công bố; draft và id không tồn tại đều trả 404 như nhau.
  - Danh sách theo làng: `/api/v1/villages/{id}/heritage-works` (DR-09).
  - Các endpoint chi tiết, section, media, bản đồ.
  - Tìm kiếm không dấu; xuất provenance DCMI.
- **Giao diện:**
  - Trang hồ sơ công khai `/lang/:slug/cong-trinh/:id`: hero, điều hướng 5 nhóm, album theo hạng mục, viewer bản vẽ, panorama khi có scene hợp lệ, bản đồ khi geo đã xác minh, các trạng thái tải/rỗng/lỗi.
  - Giao diện quản trị: nhập, sửa, media và quyền, hàng chờ duyệt, công bố, chất lượng.
- **Catalog API:** mọi route mới được đăng ký; catalog xlsx, OpenAPI và guide đã tái sinh.

## 3. Kiểm chứng cuối trên HEAD `63b01a4` (Coordinator chạy, 2026-12-10)

| Kiểm tra | Kết quả |
|---|---|
| Typecheck server | sạch |
| Typecheck web | sạch |
| Build production web | thành công |
| Toàn bộ test server (unit + integration, PG nhúng) | 66 tệp / 430 test PASS |
| Toàn bộ E2E Playwright | 47 PASS, 1 bỏ qua có chủ đích (spec hiệu năng, chạy riêng khi `WP346_PERF=1`) |
| Hiệu năng API đọc (AT-346-021) | p95 29,48 ms, lỗi 0 % (mục tiêu < 500 ms, < 1 %) |
| Hero mobile (AT-346-021) | trung vị 1.908 ms trên bản build production, **giả lập** CPU 4× + Fast 4G (mục tiêu < 2.500 ms) |

T01–T30 được tổng hợp ở doc 10: 26 PASS, 3 PASS (giới hạn) (T19, T22, T28), 1 PARTIAL (T05).

## 4. Yêu cầu chưa đạt đầy đủ

| Yêu cầu | Trạng thái | Ghi chú |
|---|---|---|
| MM-TEST-04 UAT người dùng thật | BLOCKED | Không có người tham gia; không giả lập UAT |
| MM-MEDIA-10 quét mã độc | BLOCKED | Không có ClamAV; hook giữ sẵn |
| MM-IMPORT-12 / T05 kiểm tra URL Drive qua mạng | PARTIAL | Kiểm cú pháp, trùng lặp và đánh dấu `broken` thủ công; kiểm tra qua mạng BLOCKED theo ADR-03/DR-04 |
| MM-QUALITY-03 hero mobile | PASS (giới hạn) | Chỉ đo giả lập trong Playwright, chưa đo trên thiết bị thật |
| MM-TEST-03 sao lưu/khôi phục | PASS (giới hạn) | Dùng `COPY` logic; khôi phục bằng `pg_dump`/`pg_restore` như trên VPS chưa thử |
| MM-SECURITY-04 giới hạn tốc độ | PARTIAL | API công khai có rate limit, upload có giới hạn dung lượng; API quản trị chỉ dựa vào phiên IAM, chưa có rate limit riêng |
| Công bố media thật | BLOCKED | Quyền khai thác ảnh Drive chưa xác nhận (DR-04). Mọi asset nhập từ workbook ở `external_unverified`/`missing`, quyền `pending` |

## 5. Quyết định chờ Human

| DR | Câu hỏi | Mặc định đang áp dụng |
|---|---|---|
| DR-01, DR-02, DR-03 | Xem doc 04 | Theo doc 04 |
| DR-04 | Quyền khai thác ảnh Drive | Không tải, không công bố media Drive |
| DR-09 | Mở route BLOCKED `/api/v1/villages/{id}/resources` cho hồ sơ 3.4.6? | Giữ BLOCKED, dùng `/heritage-works` |
| DR-10 | Sheet "Đình Làng" (B) và "Kiến trúc công trình" (A) là cùng một đình: nguồn nào là chính? | Chỉ nhập Profile A cho đình; sheet B chỉ để đối chiếu |

## 6. Rủi ro và lưu ý khi tích hợp

- **Pilot với workbook thật** (doc 05 §4, doc 11 §4): F18 "Bản vẽ mặt cắt Đình" được nhập thành narrative. Biên tập viên cần bỏ qua dòng này khi duyệt lô.
- **Biến môi trường:** production cần `HERITAGE_MEDIA_SIGNING_KEY`. Nếu thiếu, endpoint media ký trả 503 (đóng an toàn).
- **Migration 025:** cần diễn tập trên bản sao DB trước khi chạy production. Việc này thuộc Gate 6, chưa được phép.
- **Kích thước diff:** 106 tệp, khoảng 34 nghìn dòng thêm. Phần lớn là lockfile, catalog/OpenAPI tái sinh và fixture nhị phân; mã viết tay nằm trong `server/src/heritageWorks`, `server/src/routes/heritage*`, `src/components/works`, `src/pages/*Work*`.
- **Phụ thuộc mới:** `sharp@0.35.6` có binary native.
  - Image server production dùng `node:22-alpine` (musl). Lockfile đã có `@img/sharp-linuxmusl-x64` và `@img/sharp-libvips-linuxmusl-x64`, nên `npm ci` trong image sẽ chọn đúng biến thể.
  - Chưa build thử image Docker trong đợt này. Cần build và chạy kiểm tạo derivative trong container trước khi deploy.

## 7. Bước tiếp theo đề xuất

1. Human quyết định DR-09, DR-10 và DR-04, rồi cho phép push nhánh và mở PR vào `release/rc-2026-12-01`. Không tự merge.
2. Sau khi CI xanh và có review của người thứ hai: diễn tập migration 025 trên bản sao DB, thử khôi phục bằng `pg_dump`/`pg_restore`, build image Docker và kiểm `sharp` trong container, cấu hình `HERITAGE_MEDIA_SIGNING_KEY`.
3. Tổ chức UAT với biên tập viên và người duyệt thật, đo hero trên điện thoại thật.
4. Deploy production chỉ khi có quyết định Gate 6 riêng.
