# WP 3.4.6 — 11 Bằng chứng triển khai

Nhánh `feature/wp-3-4-6-multimedia-resources`, gốc `release/rc-2026-12-01` @ `e2f56d3`. Chỉ ở local: chưa push, chưa mở PR, chưa merge, chưa deploy.

Phân vai:
- **Worker**: Antigravity (`agy`, model `gemini-4-neon-high`) viết mã và test theo đề bài trong `docs/orca_runtime/tasks/AT-346-*/worker_prompt.md`.
  Thư mục này là nội bộ và không đưa vào PR.
- **Coordinator**: Claude soạn docs 01–12, review từng AT, **tự chạy lại** test, chạy pilot AT-346-020 và tạo commit.

Ở mỗi AT, cột "Coordinator chạy lại" là kết quả Coordinator tự chạy. Bằng chứng do worker tự ghi được trích riêng và ghi rõ nguồn.

## 1. Commit và kiểm chứng độc lập

| Commit | AT | Nội dung | Coordinator chạy lại |
|---|---|---|---|
| `6753495` | 001/002 | Docs 01–09 | — |
| `e1a9e16` | 004 | Migration 025 (14 bảng, trigger append-only/bất biến, unique một bản mở/một bản công bố) + lớp truy cập dữ liệu | typecheck sạch; server 57 tệp/409 test PASS; `migrations025` 11/11 |
| `75755ed` | 005 | Parser Profile A/B + fixture tổng hợp | server 59/414 PASS; parse workbook thật khớp kỳ vọng (§4) |
| `878fc27` | 007 | Staging/commit nhập + `/api/v1/imports` + tái sinh catalog | lần 1: 418/419 (thiếu đăng ký catalog) ⇒ worker sửa ⇒ 61/419 PASS |
| `6510d59` | — | `sharp@0.35.6` (ADR-05), chỉ thêm lockfile | `npm audit`: các cảnh báo có sẵn từ trước (chuỗi exceljs/unzipper), không do sharp |
| `f80df19` | 008 | Nhận media, fixity, phiên bản, derivative, quyền, URL ký | 63/425 PASS sau sửa schema (`created_by`/`actor_user_id` bỏ FK tới users để giữ lịch sử append-only) |
| `a9638bf` | 010 | Workflow revision, chặn tự duyệt, kiểm tra trước công bố, chỉ số chất lượng | 64/427 PASS |
| `5bcd4ca` | 012 | API công khai chỉ đọc bản published, tìm kiếm, phát media, xuất provenance | sau 2 sửa: 65/429 PASS (xem §3) |
| `97ed086` | 015 | Trang hồ sơ công khai + E2E | web typecheck/build sạch; E2E work-profile + ui-content + visual 4/4; Coordinator xem ảnh chụp 390 px |
| `0a7199f` | 014 | Giao diện quản trị | web build sạch; E2E work-admin, work-profile, admin-review, resource-import-export 6/6; Coordinator xem ảnh chụp 1280 px |
| `a542915` | 021 | Đo hiệu năng, T28, cô lập test | xem §2 |
| `63b01a4` | 020 | Kết quả pilot local, ghi chú F18, DR-10 | xem §4 |

## 2. AT-346-021: hiệu năng, sao lưu/khôi phục, hồi quy

Môi trường: WSL2 Linux 6.6, Intel Core 5 210H (12 nhân), 7,5 GiB RAM, Node 24.16, PostgreSQL 18.7 (embedded).

| Hạng mục | Worker ghi (`evidence/AT-346-021.md`) | Coordinator chạy lại |
|---|---|---|
| API đọc, 2.000 request, concurrency 8 (MM-QUALITY-01/02) | p95 tổng 20,26 ms, lỗi 0 % | p95 29,48 ms, lỗi 0 % — PASS (mục tiêu p95 < 500 ms, lỗi < 1 %) |
| Hero mobile, bản build production, giả lập CPU 4× + Fast 4G (MM-QUALITY-03) | trung vị 1.816 ms | trung vị 1.908 ms (không giới hạn: 616 ms) — PASS (< 2.500 ms). **Giả lập, không phải thiết bị thật** |
| T28 sao lưu/khôi phục | PASS (`COPY` logic, 14 bảng 025, fixity master/phiên bản/derivative, JSON công khai giống hệt) | PASS trong các lần chạy toàn bộ server bên dưới |
| Toàn bộ E2E | 47 PASS, 1 bỏ qua (spec hiệu năng chỉ chạy khi `WP346_PERF=1`) | 47 PASS, 1 bỏ qua |

**Lỗi hồi quy do Coordinator phát hiện, đã sửa.** Lần chạy lại đầu tiên cho kết quả 429/430: `resourcePerformance.int.test.ts` (module 4.2) trả 413 `export_too_large`.
- **Nguyên nhân:** các test tích hợp dùng chung một DB nhúng. Các test 3.4.6 để lại `tourism_resources` do `commitImport` tạo. Khi chạy trước, chúng đẩy tổng số qua giới hạn xuất 5.000 dòng.
- **Cách sửa (chỉ ở test, không sửa test 4.2 hay mã tính năng):** thêm helper chỉ dùng cho test `heritageWorks/testCleanup.ts`, gọi trong `afterAll` của 7 tệp test 3.4.6. Mỗi tệp tự kiểm rằng không còn tài nguyên nào nó đã tạo.
- **Chạy lại sau sửa:** toàn bộ server 2 lần, mỗi lần 66 tệp/430 test PASS. Lần ép các test 3.4.6 chạy trước test 4.2: 8 tệp/25 test PASS.

## 3. Sửa trong quá trình review

| AT | Vấn đề | Xử lý |
|---|---|---|
| 007 | Route `/api/v1/imports` chưa đăng ký catalog ⇒ test parity hỏng | Đăng ký route, tái sinh catalog xlsx/OpenAPI/guide |
| 008 | FK `created_by`/`actor_user_id` tới `users` mâu thuẫn với bảng append-only khi xóa user | Bỏ FK, giữ cột uuid làm định danh lịch sử (doc 04) |
| 012 | Thư mục `heritageWorks/public/` bị `.gitignore` (`public/`) bỏ qua ⇒ mã không vào git | Đổi tên thành `publicApi/` |
| 012 | Route Phụ lục C `/api/v1/villages/:slug/resources` đang BLOCKED trong catalog 4.2 | Dùng `/api/v1/villages/{id}/heritage-works`; DR-09 chờ Human |
| 021 | Test 3.4.6 rò dữ liệu sang test 4.2 | §2 |
| Môi trường | Worker tạo symlink `node_modules` sang worktree khác | Coordinator gỡ symlink, `npm ci` riêng |

## 4. AT-346-020: pilot workbook thật (local, ngoài repo)

- **Người chạy:** Coordinator, ngày 2026-12-10.
- **Môi trường:** DB nhúng tạm của harness tích hợp, làng `lang-chuong`.
- **Bảo vệ dữ liệu:** workbook nằm trong thư mục tạm, không commit; nhận diện bằng sha256 trong bằng chứng nội bộ.
- **Dọn dẹp:** test pilot tạm đã được xóa khỏi `src`. Sau khi chạy, không còn tài nguyên nào sót lại.

| Sheet | Profile | Kết quả |
|---|---|---|
| Kiến trúc công trình | A | 5 nhóm GT/KV/CT/KG/CTI; 12 section, 8 narrative, 26 link. 25 asset (24 `external_unverified`, 1 `missing` = E7 tên tệp); E5/E14 dùng chung 1 asset. Thiếu ảnh: E7, F17; câu hỏi chưa trả lời: C4, C17; hyperlink ẩn E7 |
| Đình Làng | B | 5 section, 5 narrative, 27 link = 25 URL dạng văn bản + tên tệp B7 + hyperlink ẩn B7; 26/27 dùng lại asset của sheet A |
| Đền Thượng | B | 5 section, 5 narrative, 18 link, 17 asset (B4 trùng B2) |
| Nhà ông Lê Văn Trường | B | 5 section, 5 narrative, 23 link, 22 asset (B4 trùng B2) |

Các bất biến kiểm trên cả 4 sheet (đều đạt):
- Chỉ có `external_unverified`/`missing`, quyền `pending`.
- 0 tệp được lưu, 0 toạ độ, 0 bản công bố, `verified_text` rỗng.
- Commit lại idempotent.
- 0 request mạng ra ngoài.

Phát hiện:
- **F18 "Bản vẽ mặt cắt Đình":** hàng 18 không có cờ D, nên theo quy tắc được nhập thành narrative của `CT`. Đã sửa doc 05 §4. Biên tập viên cần bỏ qua dòng này khi duyệt lô.
- **Trùng công trình:** sheet "Đình Làng" và sheet "Kiến trúc công trình" là cùng một đình. Ghi thành DR-10, chờ Human.

## 5. Kiểm chứng cuối (Gate 5) trên HEAD

Kết quả ở 12_FINAL_ACCEPTANCE_REPORT §3.

## 6. Bảo mật và an toàn vận hành

- Không có mật khẩu/khóa trong mã, docs hay bằng chứng.
  - Mã băm trong script đo hiệu năng là chuỗi giả.
  - `HERITAGE_MEDIA_SIGNING_KEY`: production không có khóa thì trả 503 (đóng an toàn); môi trường khác dùng khóa tạm.
- API quản trị 3.4.6 chỉ nhận phiên IAM; khóa dùng chung cũ nhận 403 `iam_session_required`.
- Không thao tác production: không deploy, không migration production, không đụng Docker/VPS, không push.
