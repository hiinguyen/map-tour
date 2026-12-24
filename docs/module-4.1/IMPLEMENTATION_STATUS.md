# Module 4.1 — Trạng thái triển khai & RTM (4.1-G6; cập nhật sau nghiệm thu — xem ACCEPTANCE_REVIEW.md)

Ngày rà soát: 2026-11-20 · Nhánh `feature/hoang-next-feature` · Baseline `9ebebf7` → các commit 4.1 liệt kê ở §5.
Phạm vi: **local development** (không push, không deploy, không production).

Nhãn trạng thái (ORCA §4/§31): **LIVE** = chạy thật trên ứng dụng local với PostgreSQL thật (nhúng) và có test/bằng chứng ·
**PARTIAL** · **MOCK** · **BLOCKED** (chờ quyết định) · **NONE**. Không có hạng mục MOCK nào được tính là LIVE.

## 0. CR-01 (2026-11-21) — người dân nhập, quản trị duyệt

Thay thế luồng "quản trị nhập" mô tả ở các mục dưới (các mục đó vẫn đúng về biểu mẫu, validator, minh chứng, bản đồ).

| ID | Yêu cầu | Bằng chứng | Trạng thái |
|---|---|---|---|
| CR-01-FR-1 | Trang công khai từng làng, 5 nhóm, đủ 258 trường | `contribute.spec.ts`, 5 spec nhóm tạo qua trang người dân; runner 258/258 qua API công khai | LIVE (local) |
| CR-01-FR-2 | Người gửi: tên, liên hệ tuỳ chọn, đồng ý; không công khai | migration 017 + `publicSurveys.int.test.ts`; runner (consent, honeypot) | LIVE |
| CR-01-FR-3 | Lưu nháp, mã tiếp tục, gửi, xem trạng thái | `contribute.spec.ts` (mã trên ngữ cảnh mới, mã sai), runner (token chỉ qua header) | LIVE |
| CR-01-FR-4 | Quản trị không tạo; danh sách, sửa hồ sơ chờ duyệt, Duyệt/Trả lại/Từ chối | `admin-review.spec.ts`, runner (409 khi sửa nháp, duyệt, khoá) | LIVE |
| CR-01-FR-5 | Trả lại → người gửi thấy lý do, sửa, gửi lại; duyệt/từ chối chỉ đọc | `contribute.spec.ts` (returned), `admin-review.spec.ts`, probe 39/39 | LIVE |
| CR-01-FR-6 | Nhật ký + bản gốc người gửi | `survey_record_events`, runner (snapshot), ảnh `AT-41-16/06` | LIVE |
| CR-01-FR-7 | Giao diện người dân đẹp, thân thiện điện thoại | `docs/ui/evidence/AT-41-15/` (1440 + 375) | LIVE |

Đã nghiệm thu: server 17 file/202 test, E2E 22/22, runner độc lập 294/294 (258/258 trường), hoàn tác 017 thử trên DB tạm.
Còn mở: OPEN-02 (tài khoản), công bố nội dung đã duyệt (OPEN-03), `trust proxy` + HTTPS trước khi mở công khai.

## 1. Tổng quan

| Hạng mục | Trạng thái |
|---|---|
| Hoàn thành triển khai trong phạm vi local đã duyệt | **LIVE** cho cả 5 nhóm 4.1.1–4.1.5 |
| Sẵn sàng chạy local (DB nhúng + API + Vite) | **LIVE** (`npm --prefix map-tour/server run dev:local`, xem §6) |
| Sẵn sàng production | **NONE** — chưa đánh giá/không trong phạm vi (TLS, quyền vai trò, lưu trữ file, migration trên dữ liệu thật…) |
| Bao phủ ô nguồn Excel | **778/778** ô được ánh xạ hoặc ghi lý do (test tự động) |

## 2. Trạng thái 5 nhóm

| Nhóm | formKey | Trường / lựa chọn | Ô nguồn | Backend + validation | Giao diện | E2E | Trạng thái |
|---|---|---|---|---|---|---|---|
| 4.1.1 Di sản kiến trúc | `kien_truc` | 102 / 208 (10 mục) | 428/428 | ✔ | ✔ | `kien-truc.spec` | **LIVE** |
| 4.1.2 Mỹ thuật | `my_thuat` | 11 / 42 | 47/47 | ✔ | ✔ | `my-thuat.spec` (luồng chính + video) | **LIVE** |
| 4.1.3 Phi vật thể | `phi_vat_the` | 39 / 62 | 89/89 | ✔ | ✔ | `phi-vat-the.spec` | **LIVE** |
| 4.1.4 Tổ hợp cảnh quan | `canh_quan` | 74 / 35 | 116/116 | ✔ | ✔ | `canh-quan.spec` | **LIVE** |
| 4.1.5 Sản phẩm làng nghề | `san_pham` | 32 / 46 | 98/98 | ✔ | ✔ | `san-pham.spec` | **LIVE** |

Ánh xạ chi tiết từng ô → trường: `SOURCE_FIELD_MAPPING.md` (sinh tự động, test chống lệch).

## 3. RTM — trạng thái triển khai

| ID | Yêu cầu (tóm tắt) | Bằng chứng | Trạng thái |
|---|---|---|---|
| FR-01 | Danh sách + lọc | `GET /admin/surveys` test lọc; screenshot `*-list-data.png` | LIVE |
| FR-02 | Tạo hồ sơ | test 201/400/404; E2E my-thuat | LIVE |
| FR-03 | Nhập theo nhóm, chia mục | 5 định nghĩa form; E2E cả 5 nhóm | LIVE |
| FR-04 | Lưu nháp | PUT test; E2E lưu → tải lại → còn dữ liệu | LIVE |
| FR-05 | Sửa tiếp; chống ghi đè đồng thời | revision + 409 (test API + `conflict.spec` + video) | LIVE |
| FR-06 | Xem lại trước khi gửi | SurveyReview; `*-review.png` | LIVE |
| FR-07 | Gửi, không tự công bố | submit 422→200; hộp xác nhận; không có endpoint công khai | LIVE |
| FR-08 | Xem chi tiết (đã gửi) | `*-submitted-readonly.png` | LIVE |
| FR-09 | Trạng thái + lỗi theo trường | lỗi `{field,code,message}`; `*-edit-validation-errors.png` | LIVE |
| FR-10 | Liên kết làng/đối tượng cùng làng | link-options; test khác làng → 400 | LIVE |
| FR-11 | Vị trí bản đồ, nhiều vị trí | GeoPointPicker; `canh-quan.spec` 2 điểm bền vững | LIVE |
| FR-12 | Ảnh/tài liệu, giới hạn số lượng | upload riêng tư; 4 ảnh (4.1.2); PDF (4.1.5) | LIVE |
| FR-13 | loading/empty/error/save failure | `*-list-empty.png`; banner lỗi lưu; 409 banner | LIVE |
| FR-14 | Trường phụ thuộc; xoá giá trị ẩn | validator + `kien-truc.spec` (B12/B13, B28/B29) | LIVE |
| FR-15 | Một/nhiều lựa chọn; "Khác" ghi rõ | `single`/`multi` + `allowsDetail` | LIVE |
| FR-16 | 4.1.2 loại hình cha–con | `optionsFrom` + `invalid_parent`; E2E | LIVE |
| FR-17 | 4.1.3 nội dung đánh giá | form `phi_vat_the`; E2E 2 cấp + 100 từ | LIVE |
| FR-18 | 4.1.4 nhiều vị trí/thành phần | `geo_points`; E2E | LIVE |
| FR-19 | 4.1.5 số liệu gốc ≠ mức phân loại | cặp raw/level; E2E lưu độc lập | LIVE |
| FR-20 | Không tự tính điểm | không có trường/logic tính điểm (OPEN-06) | LIVE (bằng cách *không* cài đặt) |
| FR-21 | Không bỏ sót ô nguồn | `forms.test.ts` coverage + fidelity | LIVE |
| NFR-SEC-01 | Khoá quản trị ở backend | test 401 mọi endpoint; `auth.spec` | LIVE |
| NFR-SEC-02 | Không ghi vào dữ liệu đã công bố | bảng riêng `survey_records`; chỉ FK liên kết | LIVE |
| NFR-SEC-03 | Không tự công bố | không có route công khai; banner chỉ đọc | LIVE |
| NFR-SEC-04 | Dữ liệu nhạy cảm tách riêng | `restricted_answers`; list không trả answers (test) | LIVE (phân quyền theo vai trò: BLOCKED — OPEN-02) |
| NFR-SEC-05 | File không public | thư mục riêng; probe `/api/uploads/...` 404 (test) | LIVE |
| NFR-SEC-06 | Kiểm tra upload | MIME + magic bytes + dung lượng + số lượng (test) | LIVE |
| NFR-SEC-07 | Validate kiểu/độ dài/toạ độ/khoá lạ/NUL | 65+ unit test validator; test API | LIVE |
| NFR-SEC-08 | Đã gửi thì khoá | 409 cho PUT/upload/xoá sau gửi (test) | LIVE (quy tắc PROPOSED — OPEN-03) |
| NFR-DB-01 | Migration tiến, cô lập | 016 expand-only, idempotent, test trên DB nhúng | LIVE (chưa chạy trên DB thật nào) |
| NFR-TEST-01 | Unit + integration + E2E | 192 server test + 15 E2E + 216 kiểm tra API độc lập | LIVE |
| NFR-UI-01 | Tiếng Việt, 3 viewport, ảnh/video | 27 PNG + 2 WebM; review của Claude | LIVE |

## 4. Kiểm thử & bằng chứng

| Bộ | Lệnh | Kết quả (Claude tái lập) |
|---|---|---|
| Server unit + integration (PostgreSQL nhúng) | `npm --prefix map-tour/server test` | 15 file / **192 test PASS** (76 test cũ không đổi) |
| Typecheck | `npm --prefix map-tour/server run typecheck`, `npm --prefix map-tour run typecheck` | sạch |
| Build | `npm --prefix map-tour run build` | OK |
| E2E trình duyệt | `npm --prefix map-tour run e2e` | **15/15 PASS** (gồm nghiệm thu 5 nhóm AT-41-12) |
| Nghiệm thu API độc lập của Claude | `docs/module-4.1/acceptance/claude_acceptance.mjs` | **216/216**; 258/258 trường lưu–đọc lại đúng |
| Hồi quy giao diện cũ (G4) | spec độc lập của Claude, 13 route cũ + mới | PASS, 0 lỗi console — `docs/ui/evidence/G4-regression/` |
| Bằng chứng §6A | — | `docs/ui/evidence/AT-41-11/` (27 ảnh, 2 video, NOTES.md) |

Nhật ký điều phối, prompt worker và review từng Atomic Task được lưu ở nhánh làm việc nội bộ, không đưa vào PR (S-1).

## 5. Thay đổi database & lưu ý tích hợp

- **Một migration mới:** `migrations/016_survey_records.sql` — chỉ mở rộng: nới CHECK `media.owner_entity_type` (+`survey_records`)
  và `media.kind` (+`tai_lieu`), tạo bảng `survey_records`. Không UPDATE/DELETE dữ liệu cũ; chạy lại được.
- **Chưa chạy trên bất kỳ DB thật nào.** Cảnh báo Gate 0.6 vẫn nguyên: hệ `scripts/migrate.sh` hiện tại có rủi ro với CSDL tồn tại trước
  sổ ghi migration (cần `--baseline` đúng cách) và với seed 002–015. Trước khi áp 016 lên môi trường có dữ liệu: backup, kiểm tra
  `schema_migrations`, chạy `--dry-run`. Đây là quyết định của Human/nhóm phát triển.
- Biến môi trường mới (tuỳ chọn): `SURVEY_UPLOADS_DIR` (mặc định `map-tour/server/private-uploads/surveys`, gitignore; server từ chối
  khởi động nếu nằm trong `UPLOADS_DIR` công khai). Production cần volume bền vững riêng cho thư mục này.
- Phụ thuộc dev mới: `embedded-postgres` (server), `@playwright/test@1.63.0` (frontend). `pg` 8.22.0 → 8.23.1 (trong dải `^8.13.1`).
- Server: `createApp()` tách khỏi `index.ts` (không đổi hành vi).

## 6. Chạy Module 4.1 trên máy local

```bash
cd map-tour/server && npm ci && cd .. && npm ci        # lần đầu
npm --prefix map-tour/server run dev:local              # PostgreSQL nhúng (map-tour/server/.local-pg/) + API 127.0.0.1:8787
#   → in ra "LOCAL API READY …" và đường dẫn file khoá quản trị (.local-pg/admin-key.txt)
npm --prefix map-tour run dev                           # Vite http://localhost:5173 (proxy /api → 8787)
# Mở http://localhost:5173/admin/surveys, dán khoá trong .local-pg/admin-key.txt vào ô "Khóa quản trị".
```

Bản đồ nền cần `map-tour/public/tiles/vietnam.pmtiles` (gitignore; lấy từ bản checkout chính hoặc nguồn của nhóm).
Xoá `map-tour/server/.local-pg/` để làm mới DB local. Không cần Docker, không đọc `.env` production.

## 7. Giới hạn thực tế & quyết định OPEN

- OPEN-01 (người dân/khách tự gửi — **đã quyết, CR-01**), OPEN-02 (phân vai), OPEN-03 (duyệt/công bố/đồng bộ), OPEN-04 (xoá hồ sơ),
  OPEN-05 (trường bắt buộc), OPEN-06 (thang điểm), OPEN-07 (tuổi/giới tính), OPEN-08 (cấp xếp hạng B13), OPEN-09 (câu chữ X4),
  OPEN-10 (production), OPEN-11 (phiên bản form) — xem `REQUIREMENTS.md` §5. Mặc định an toàn đang áp dụng ở mỗi mục.
- Lỗi chính tả trong file nguồn được giữ nguyên văn và đánh dấu trong help: 4.1.1 D73 "Gõ", B77 "kết cấu kính", B32 "bị bởi";
  4.1.4 B10/C10, E28 "đôngj"; 4.1.5 S2 "mã Q".
- Một khoá quản trị chia sẻ cho mọi người nhập liệu → không truy vết được *ai* nhập (OPEN-02).
- Nút chọn tệp hiển thị theo ngôn ngữ trình duyệt ("Choose File" trên Chromium tiếng Anh).
- "Dùng vị trí hiện tại" (GPS trình duyệt) không kiểm thử tự động (headless không có GPS).
- Route khảo sát nhận JSON tới 1 MB (đủ cho trường hợp xấu nhất ~760 KB của 4.1.4); route khác giữ 100 KB. Xem ACCEPTANCE_REVIEW (D1/D2).
