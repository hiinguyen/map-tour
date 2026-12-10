# WP 3.4.6 — 09 Kế hoạch Atomic Task

Suy ra từ 02 (khoảng trống); các task gợi ý trùng phạm vi được gộp để mỗi task có một ranh giới tệp rõ ràng (không hai worker sửa
cùng tệp). Worker: ANTIGRAVITY-PRIMARY (`agy`, `gemini-4-neon-high`, TASK_CLASS ENGINEERING_CRITICAL). Reviewer: Claude (đọc diff,
chạy lại kiểm thử, PASS/FAIL). Commit: chỉ Claude, sau khi PASS. Rollback mỗi task = revert commit của task (migration 025 chỉ thêm
bảng mới, không sửa dữ liệu cũ).

| AT | Gộp từ gợi ý | Mục tiêu | Yêu cầu | Phụ thuộc | Tệp/khu vực sở hữu | Test kỳ vọng | Exit |
|---|---|---|---|---|---|---|---|
| AT-346-001 | 001 | Baseline Git/worktree | — | — | docs/workpackages/3.4.6/01 | — | **PASS (Claude)** |
| AT-346-002 | 002, 003 | Yêu cầu, RTM, kiến trúc, schema | tất cả | 001 | docs 02–09 | review | **PASS (Claude)** |
| AT-346-004 | 004 | Migration 025 + tầng truy cập dữ liệu | MM-DATA-02..14 | 002 | `migrations/025_*.sql`, `server/src/heritageWorks/db/*`, `server/src/migrations025.int.test.ts` | ràng buộc, trigger bất biến/chu trình, idempotent chạy 2 lần | test xanh, review schema |
| AT-346-005 | 005, 006 | Parser Profile A/B thuần + fixture tổng hợp | MM-IMPORT-01..07, 12 | 004 | `server/src/heritageWorks/import/parse*.ts`, `server/test/fixtures/wp346/*` | T01–T06 (unit) | PASS |
| AT-346-007 | 007, 013 (import) | Staging, preview, sửa ánh xạ, commit idempotent, provenance, báo cáo chất lượng, API `/imports` | MM-IMPORT-08..13, MM-DATA-11 | 005 | `server/src/heritageWorks/import/service.ts`, `routes/heritageImports.ts` | T01, T02, T04, T07 (integration) | PASS |
| AT-346-008 | 008, 009 | Media intake, chữ ký tệp, sha256, version, derivative (`sharp`), quyền, URL ký, fixity | MM-MEDIA-01..09 | 004 | `server/src/heritageWorks/media/*`, `routes/heritageMedia.ts` | T09, T26, T29, T30 | PASS |
| AT-346-010 | 010, 011, 013 (workflow) | Nháp, revision, máy trạng thái, chặn tự duyệt, kiểm tra công bố, audit, quality | MM-WORKFLOW-01..08, MM-SECURITY-01/02 | 007, 008 | `server/src/heritageWorks/workflow/*`, `routes/heritageWorks.ts` | T10–T13, route matrix | PASS |
| AT-346-012 | 012, 019 | API công khai, tìm kiếm published, xuất nguồn, phục vụ derivative công khai | MM-PUBLIC-01/02/08, MM-SEARCH-*, MM-SECURITY-03 | 010 | `routes/heritagePublic.ts`, `server/src/heritageWorks/search/*` | T08, T13, T14, T20, T24, T25, T27 + contract | PASS |
| AT-346-014 | 013 (UI) | UI quản trị: nhập + preview + sửa ánh xạ; biên tập hồ sơ; hàng đợi duyệt; công bố; media/quyền | MM-IMPORT-09/10, MM-WORKFLOW-* | 012 | `src/pages/AdminWork*.tsx`, `src/components/works/admin/*` | E2E admin | PASS |
| AT-346-015 | 014–018 | Trang hồ sơ công trình công khai: section nav, gallery+zoom, bản vẽ, thuyết minh/audio, 360, bản đồ, nguồn, trạng thái UI, mobile, a11y | MM-PUBLIC-03..12 | 012 | `src/pages/WorkProfilePage.tsx`, `src/components/works/*`, `e2e/work-*.spec.ts` | T15–T23, T25 (E2E 1280/390) | PASS |
| AT-346-020 | 020 | Pilot Đình làng Chuông trên workbook thật (local, ngoài repo) | MM-TEST-02 | 007 | Coordinator chạy; bằng chứng `docs/orca_runtime/wp346/` (nội bộ) | đối chiếu 05 §4 | PASS/PARTIAL |
| AT-346-021 | 021, 022 | Toàn bộ regression + T28 backup/restore + đo P95/LCP | MM-QUALITY-*, MM-TEST-01/03 | 015 | `server/src/heritageWorks/*.int.test.ts` (T28), script đo | full server+E2E | PASS |
| AT-346-023 | 023, 024 | Tài liệu 10–12, review độc lập, chuẩn bị PR (không push/merge) | — | 021 | docs 10–12 | — | Gate 5 |

Ngoài phạm vi đợt này: UAT người dùng thật (BLOCKED), quét mã độc (BLOCKED hạ tầng), công bố media thật (BLOCKED quyền), mọi thao tác production.
