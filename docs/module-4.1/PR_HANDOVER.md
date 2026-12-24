# Bàn giao PR Module 4.1: hồ sơ tư liệu cộng đồng

Người nhận: anh Nguyễn Ngọc Hải (reviewer). Nhánh: `pr/module-4.1`, tạo từ `origin/main` `9ebebf7`. Ngày: 2026-11-23. **Nhánh này chưa push.**

Chi tiết kỹ thuật đầy đủ nằm trong `HANDOVER.md`; tài liệu này là bản tóm tắt để review.

## 1. Mục tiêu

Người dân và du khách gửi tư liệu về làng truyền thống theo 5 nhóm biểu mẫu:

- 4.1.1 Kiến trúc
- 4.1.2 Mỹ thuật
- 4.1.3 Phi vật thể
- 4.1.4 Cảnh quan
- 4.1.5 Sản phẩm

Ban quản lý tiếp nhận hồ sơ, chỉnh sửa, xếp vào **danh mục tài nguyên du lịch** (cây 49 nút lấy từ tài liệu "Tài nguyên du lịch của làng truyền thống vùng đồng bằng sông Hồng"), rồi duyệt hoặc từ chối. Hồ sơ được duyệt **không tự công bố** ra trang công khai.

## 2. Chức năng đã hoàn thành

**Phía người dân** (`/lang/:slug/dong-gop`)
- Giới thiệu quy trình 3 bước, sau đó chọn chủ đề, nhập tên và liên hệ kèm đồng ý, điền nội dung theo từng phần, tải ảnh hoặc PDF minh chứng, kiểm tra lại rồi gửi.
- Không cần tài khoản và không có mã tiếp tục. Thông tin chỉ chỉnh được trong tab đang mở. Nếu gặp lỗi kiểm tra dữ liệu hoặc tải lại trang trong cùng tab, nội dung vẫn còn.
- Các trường phân loại khó (thể loại, loại hình) có lựa chọn "Không rõ"; Ban quản lý sẽ chọn giá trị thật khi duyệt.

**Phía quản trị** (`/admin/surveys`)
- Danh sách có bộ lọc theo nhóm, làng, trạng thái, nguồn và danh mục.
- Trang duyệt cho phép sửa nội dung, so sánh với bản gốc người gửi và xem lịch sử.
- Danh mục tài nguyên: 1 mục chính (bắt buộc khi duyệt) và tối đa 3 mục phụ. Chỉ chọn được mục lá. Có tìm kiếm không cần gõ dấu và gợi ý theo nhóm.
- Quyết định duyệt:
  - **Duyệt**: cần có danh mục chính và các trường "bắt buộc khi duyệt".
  - **Từ chối**: cần nhập lý do.
  - **Trả lại**: bị **tắt** với hồ sơ người dân, vì người gửi không mở lại được hồ sơ.

**Nội dung hiển thị**: văn bản trên giao diện tách khỏi metadata nội bộ. Các ghi chú truy vết (mã OPEN, ô Excel, giả định) nằm ở `internalNote` và `SOURCE_FIELD_MAPPING.md`, không gửi ra API. Trường nhạy cảm vẫn lưu tách như cũ; phía quản trị gắn nhãn "Không công khai".

**Hiển thị tiếng Việt**: font tiêu đề là Noto Serif Display. Font cũ Playfair Display vẽ dấu thanh của các chữ có dấu kép bị lệch hẳn khỏi chữ.

## 3. Dữ liệu và API

**Migration** (tất cả chỉ mở rộng và chạy lại nhiều lần không lỗi; kịch bản hoàn tác ở `HANDOVER.md` §5)

| Migration | Nội dung |
|---|---|
| `016_survey_records.sql` | Bảng `survey_records` (câu trả lời dạng JSONB, tách `restricted_answers` cho dữ liệu nhạy cảm, `revision`); mở rộng CHECK của `media` cho tệp minh chứng |
| `017_survey_contributions.sql` | Thông tin người gửi, `source` (public/admin), `access_token_hash`, trạng thái duyệt, bảng nhật ký `survey_record_events` |
| `018_tourism_resource_categories.sql` | Cây danh mục `tourism_resource_categories` (nạp sẵn 49 nút), bảng gán `survey_record_categories` (chỉ mục lá, 1 chính), sự kiện `categorized` |

Không thay đổi bảng `sites`. Các migration **chưa chạy trên DB thật nào**.

**API**
- Công khai: `/api/public/surveys`, xác thực từng hồ sơ bằng header `x-survey-token` dùng trong phiên.
- Quản trị: `/api/admin/surveys` và `/api/admin/resource-categories`, xác thực bằng header `x-admin-key`.
- Bảng endpoint, mã lỗi và thứ tự kiểm tra: `HANDOVER.md` §6.

## 4. Quy trình

```
Người dân: chọn chủ đề → nhập tên/liên hệ + đồng ý → điền + minh chứng → kiểm tra → Gửi     (draft → submitted)
Quản trị : mở hồ sơ "Chờ duyệt" → (sửa nội dung) → chọn danh mục chính/phụ → Duyệt | Từ chối  (→ approved | rejected)
           Danh mục vẫn đổi được sau khi duyệt (có ghi nhật ký); nội dung hồ sơ đã duyệt bị khoá.
```

## 5. Kết quả kiểm thử

Lần chạy cuối: 2026-11-23. Toàn bộ chạy trên DB nhúng local, dữ liệu giả lập.

| Bộ | Kết quả |
|---|---|
| `npm --prefix map-tour/server test` (unit và integration, PostgreSQL nhúng) | 18 file, 226/226 |
| Typecheck server và frontend; `npm --prefix map-tour run build` | Sạch |
| `npm --prefix map-tour run e2e` (Playwright, Chromium) | 26/26, không test nào bị bỏ qua (gồm `ui-content.spec.ts`: không còn ghi chú kỹ thuật trên mọi phần của 5 biểu mẫu và màn quản trị) |
| `npm --prefix map-tour/server run acceptance` (`claude_acceptance.mjs` + `category_probe.mjs` trên DB nhúng tạm ở cổng trống; tuyệt đối không chạy vào `dev:local` persistent — cả hai script tự chặn với mã thoát 2 nếu không phải `ephemeral`) | 300/300 và 49/49 |

## 6. Ảnh tiêu biểu (`docs/ui/evidence/`, xem README)

- Trang đóng góp: `AT-41-21/after/landing-1440.png`, `landing-375.png`
- Gửi thành công: `AT-41-20/07-success-1440.png`
- Chọn danh mục: `AT-41-18/03-picker-desktop.png`, `06-picker-375.png`
- Khung duyệt hồ sơ người dân: `AT-41-22/decision-area-public-1440.png`
- Phần "Người cung cấp thông tin", trước và sau: `AT-41-23/before/wizard-kien_truc-1440.png`, `after/contributor-section-375.png`
- Lỗi dấu, trước và sau: `AT-41-21/root-cause/playfair-vs-noto-serif.png`, `after/specimen-1440.png`

## 7. Chạy local (không cần Docker)

```bash
npm --prefix map-tour/server ci && npm --prefix map-tour ci
npm --prefix map-tour/server run dev:local   # PostgreSQL nhúng + API 127.0.0.1:8787; khoá quản trị ở map-tour/server/.local-pg/admin-key.txt
npm --prefix map-tour run dev                # http://localhost:5173 — người dân: /lang/<slug>/dong-gop · quản trị: /admin/surveys
npm --prefix map-tour run e2e                # tự khởi động DB nhúng tạm + API + Vite
npm --prefix map-tour/server run acceptance  # tự khởi động DB nhúng tạm ở cổng trống, chạy nghiệm thu + probe rồi dọn sạch (không đụng .local-pg)
```

## 8. Rủi ro cần xem trước khi merge

1. **Migration 016–018 trên DB thật.** Cần sao lưu trước và chạy theo quy trình `migrate.sh` của dự án. Hoàn tác sẽ **xoá** toàn bộ hồ sơ và phân loại.
2. **Thay đổi dùng chung trong `app.ts`.** JSON hỏng hoặc quá lớn giờ trả 400/413 thay vì 500 cho mọi route. `index.ts` được tách ra thành `createApp()`.
3. **Một khoá quản trị dùng chung.** Không biết được quản trị viên nào đã duyệt (OPEN-02) và không giới hạn số lần thử khoá.
4. **Chống spam phía công khai.** Chỉ có giới hạn tần suất trong bộ nhớ và trường bẫy. Phía sau proxy phải cấu hình `trust proxy`, và **bắt buộc có HTTPS**.
5. **Lỗ hổng phụ thuộc có sẵn từ `main`, không do PR này đưa vào.** `npm audit --omit=dev` ở server báo các mức high/critical cho `multer` 2.2.0, `body-parser`, `qs`, `proxy-addr`, `fast-xml-parser`. Module này dùng `multer` để tải minh chứng, nên cần nâng cấp trong một PR riêng.
6. **Dev dependency mới.** `embedded-postgres` bản beta và `@playwright/test`. Cả hai là dev-only, bị loại khỏi image chạy.
7. **Hồ sơ nháp bỏ dở và dữ liệu cá nhân trong đó.** Xem `ABANDONED_DRAFTS_ASSESSMENT.md`; thời hạn lưu giữ chưa được chọn.
8. **Hồ sơ người dân đang ở trạng thái "Trả lại" từ trước.** Không ai xử lý tiếp được: người gửi không mở lại được, còn quản trị chỉ thao tác trên hồ sơ "Chờ duyệt". Cần quyết định nghiệp vụ. Hiện mới chỉ thấy trường hợp này trong dữ liệu thử local; production chưa kiểm.
9. **Tổng dung lượng minh chứng mỗi hồ sơ chưa có hạn mức.**

## 9. Chưa đủ điều kiện đưa lên production

- Chưa chạy migration trên DB thật và chưa diễn tập hoàn tác trên bản sao dữ liệu thật.
- Chưa có HTTPS và cấu hình `trust proxy`; giới hạn tần suất chưa dùng kho chung.
- Chưa có tài khoản và phân quyền quản trị (OPEN-02), chưa có quy tắc công bố (OPEN-03), chưa có chính sách xoá và lưu giữ (OPEN-04, nháp bỏ dở).
- Các lỗ hổng phụ thuộc ở mục 8.5 chưa được xử lý.
- Chưa kiểm thử với người dùng thật hay trên thiết bị thật. Phạm vi đã kiểm chỉ gồm Chromium với 6 cỡ màn hình giả lập.
