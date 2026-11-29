# Báo cáo nghiệm thu local — Module 4.2 & 4.4

Ngày: 2026-11-29 · Người nghiệm thu: Claude (ORCA v3.5 Coordinator / Reviewer)
Nhánh: `feature/module-4.2-4.4-resource-platform` · Worktree: `.orca/worktrees/map-tour/module-4.2-4.4`
HEAD khi nghiệm thu: `968f109` (cây làm việc sạch trước khi chạy)

Đây là lần **khôi phục phiên và kiểm thử lại**, không triển khai mới. Toàn bộ Atomic Task đã PASS và commit từ trước;
lần này chạy lại độc lập mọi bộ kiểm thử trên DB tạm/ephemeral, không động tới DB thật hay production.

## 1. Trạng thái Atomic Task

| AT | Nội dung | Review | Commit |
|---|---|---|---|
| AT-44-01 | Backend tài nguyên du lịch, migration 020 | PASS (sau 1 lần sửa) | `18b4289` |
| AT-44-02 | Giao diện quản lý tài nguyên | PASS (sau 1 lần sửa UX) | `15e7c15` |
| AT-42-01 | Mẫu Excel động + trình nhập an toàn, migration 021 | PASS (sau 1 lần sửa) | `3045f2e` |
| AT-42-02 | Xuất Excel, Public API v1, danh mục API/OpenAPI | PASS (sau 1 lần sửa) | `9166cd0` |
| AT-42-03 | Giao diện nhập/xuất/mẫu/danh mục API | PASS (lần đầu) | `9705766` |
| AT-42-04 | Màu liên kết nội dòng, nhãn cột lỗi nhập | PASS (lần đầu) | `1220f08` |

Không có AT nào đang dở hoặc chưa review. Hợp đồng và review: `docs/orca_runtime/tasks/AT-4{2,4}-*`.

## 2. Kết quả kiểm thử lại (2026-11-29)

| Bộ | Kết quả |
|---|---|
| `npm --prefix map-tour/server test` | 30 file, **281/281** |
| Typecheck server + frontend, `vite build` | sạch |
| `npm --prefix map-tour run e2e` (full) | lần 1: 28/29 — 1 lỗi ở `acceptance.spec.ts` 4.1.1 (Module 4.1, không thuộc 4.2/4.4); chạy riêng test đó: PASS; chạy lại toàn bộ: **29/29** → xếp loại *flaky dưới tải*, không phải lỗi chức năng |
| `npm --prefix map-tour/server run acceptance` (hồi quy 4.1) | **300/300 + 49/49** |
| `resource_probe.mjs` (4.4) | **77/77** |
| `import_probe.mjs` (mẫu Excel + nhập xlsx/xml/json) | **66/66** |
| `export_api_probe.mjs` (xuất Excel thực tế + `/api/v1` + catalog) | **73/73** |
| `npm audit --omit=dev` (server) | 0 critical, 0 high, 4 moderate (`qs`, `uuid`) — không đổi |
| Quét secret trên diff nhánh so với `main` | không phát hiện |

Mỗi probe chạy trên một DB ephemeral riêng (cổng 8797). Khi chạy nối tiếp trên cùng DB, `import_probe` (64/66) và
`export_api_probe` (72/73) báo lỗi giả do dữ liệu `resource_probe` để lại; đã sửa hướng dẫn trong `HANDOVER.md` §7.

## 3. Ba sản phẩm được kiểm tra riêng

1. **Bộ mẫu Excel nhập** — `import_probe` tự sinh mẫu chung, mẫu nhóm, mẫu mục lá, mẫu thử; xác minh 5 sheet, danh mục
   tham chiếu chỉ gồm mục lá, rồi nhập lại chính các mẫu đó (xem trước → xác nhận → nhập lại báo "Đã nhập trước đó").
2. **Xuất Excel thực tế** — `export_api_probe` tải `GET /api/admin/resource-exports.xlsx` với nhiều bộ lọc (nhánh danh
   mục, nhóm có cột chuyên ngành), đọc lại bằng openpyxl (trình đọc thứ hai): 3 sheet, mã dạng text, chống formula
   injection, giới hạn 5.000 dòng.
3. **`MAP_TOUR_API_CATALOG.xlsx` + OpenAPI** — sinh lại bằng `npm run api:catalog`: chỉ khác dấu thời gian
   `x-generated-at`, tức bản lưu trong `docs/module-4.2-4.4/api/` **khớp mã nguồn** (đã khôi phục bản commit).
   Catalog: 75 API (LIVE 67 · PLANNED 2 · BLOCKED 6), 17 cột tiếng Việt + sheet `Hướng dẫn`, `Thông tin`.
   `openapi.json`: OpenAPI 3.0.3, 61 path.

## 4. Mức sẵn sàng

- **IMPLEMENTATION COMPLETION:** COMPLETE WITHIN APPROVED SCOPE (local).
- **PRODUCTION READINESS:** NOT READY — phụ thuộc merge 4.1 → 4.3 trước, volume riêng tư chưa có trong
  `compose.production.yml`, và các điều kiện ở `HANDOVER.md` §11.
- **LOCAL RUNTIME READINESS:** LIVE (DB nhúng / ephemeral).
- **REQUIREMENT COVERAGE:** như `HANDOVER.md` §9 — LIVE cho quản lý tài nguyên, mẫu, nhập, xuất, API v1, danh mục API;
  PARTIAL cho thuộc tính tài nguyên tự nhiên; BLOCKED cho công bố, `/api/v1/resources`, Partner API, nhập ghi đè
  (chờ quyết định nghiệp vụ §10); PLANNED cho kết nối hệ thống ngoài.

## 5. Worker

ANTIGRAVITY-PRIMARY còn sống tại terminal Orca `term_fb82ea89…`, cwd/nhánh đúng worktree 4.2–4.4 (handshake OK sau
1 lần treo và khôi phục bằng Escape). Model CLI báo "Gemini 4 Neon (High)". Lần này không giao task triển khai nào nên
không cần kiểm tra binding cho task critical.

## 6. Kết luận

**MODULE 4.2 & 4.4: NGHIỆM THU LOCAL — PASS.**
Chưa push, chưa merge, chưa deploy. Bước tiếp theo theo `HANDOVER.md` §12 sau khi 4.1 và 4.3 được merge.
