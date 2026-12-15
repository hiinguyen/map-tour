# WP 3.4.6 — Rà soát phụ thuộc với nhánh release (40 commit nền)

Ngày 2026-12-15. Phân tích **chỉ đọc**: không push, không rebase, không cherry-pick, không đổi lịch sử nhánh nào.
Tài liệu không coi `release/rc-2026-12-01` là đã được duyệt: 40 commit nền vẫn chờ người phụ trách repo review.

## 1. Sơ đồ ancestry

```
origin/main 9ebebf7  (Nguyen Hai, 2026-09-25; đã chứa feature/village-introduction 036cf86)
  │
  ├─ 4.1        +8   → 8bb1f07  = pr/module-4.1-lite
  ├─ 4.3        +3   → 4554b0d  = pr/module-4.3-lite
  ├─ 4.4        +3   → da17364  = pr/module-4.4
  ├─ 4.2        +8   → 4144d17  = pr/module-4.2
  ├─ IAM        +12  → 0359f74  = pr/iam
  ├─ security   +1   → d875c92  = pr/security-deps
  ├─ portals    +2   → fa1fe30  = pr/portals
  ├─ RC extras  +3   → e2f56d3  = release/rc-2026-12-01   (40 commit trên main)
  │
  └─ WP 3.4.6  +14  → d43620f  = feature/wp-3-4-6-multimedia-resources
        └─ readiness (CI, tài liệu này) = feature/wp-3-4-6-integration-readiness
```

Đặc điểm của chuỗi:
- Tuyến tính, không có merge commit.
- Mỗi nhánh `pr/*` là tổ tiên trực tiếp của nhánh kế tiếp, và không nhánh nào chứa `docs/orca_runtime/`.
- Remote `devhai-commit/map-tour` chỉ có `main` và `feature/village-introduction`; cả hai đều đã nằm trong lịch sử của chuỗi này.

**Rủi ro lớn nhất:** bản RC `e2f56d3` đã chạy trên production từ 2026-12-01 (phase 1, migrations 016–024), nhưng **chưa có trên GitHub**. Mã đang chạy production hiện chỉ tồn tại trên máy dev này. Đưa chuỗi lên GitHub để review là việc cần làm sớm, kể cả khi chưa có 3.4.6.

## 2. Commit theo module

Tác giả cả 40 commit: BlackholeMTA (phát triển có ORCA). Người phụ trách review: chủ repo (anh Hải).

| Nhóm | Commit | Migration | Quy mô (file / dòng thêm) | Nội dung |
|---|---|---|---|---|
| 4.1 | 9197452, cac3b18, 15a164a, 0aebd50, 90d2f21, 44adab8, 1094d63, 8bb1f07 | 016, 017, 018 | 235 / 38,5 nghìn | Phiếu khảo sát, đóng góp của người dân, duyệt, danh mục tài nguyên; vá phụ thuộc server |
| 4.3 | 47c04e8, d965367, 4554b0d | 019 | 43 / 6,5 nghìn | Quản lý danh mục tài nguyên |
| 4.4 | d7142f0, 2424dbb, da17364 | 020 | gộp cùng 4.2: 130 / 35,2 nghìn | Sổ đăng ký tài nguyên du lịch, trang quản trị |
| 4.2 | 8ca8d18, ab6c648, 0469371, e9979f2, 616fd6e, 311644c, 7277b9b, 4144d17 | 021 | (như trên) | Nhập/xuất Excel, **API công khai v1**, catalog API (xlsx + OpenAPI) |
| IAM | bcda1ce, b46f445, 03dc6e6, 37d211e, fe782ab, edf4703, 6de49b0, 82aef91, 6e90db7, f359caa, c770a33, 0359f74 | 022, 023, 024 | 257 / 41,2 nghìn | Định danh, Argon2id, JWT Ed25519, RBAC + ABAC theo làng trên 70 route `/api/admin`, MFA TOTP, phiên, audit |
| Security | d875c92 | — | 4 / 19 | maplibre-gl 6.4.1 (GHSA-jrc7-96c5-q579), express 4.22.3 (qs) |
| Portals | 7a659b8, fa1fe30 | — | gộp: 114 / 6,7 nghìn | Cổng đăng nhập công khai `/dang-nhap` và nhân viên `/admin/login` |
| RC extras | ffcd740, cc25e39, e2f56d3 | — | (như trên) | DB demo cô lập cho dev; bỏ link cổng nhân viên; chế độ khi auth không khả dụng |
| **WP 3.4.6** | 6753495 … d43620f (14) | 025 | 110 / 34,5 nghìn | Xem docs 01–13 |

Ghi chú về quy mô: số dòng lớn chủ yếu đến từ lockfile, catalog/OpenAPI sinh tự động, fixture nhị phân và ảnh bằng chứng UI.

## 3. 3.4.6 phụ thuộc gì (truy từ import thực tế và khóa ngoại của migration 025)

| Module | Phụ thuộc bắt buộc | Bằng chứng |
|---|---|---|
| main | `villages`, `media` | FK trong 025 |
| 4.1 | `survey/surveyStorage`, `surveyCommon`, `resourceCategories` (lưu tệp, tiện ích), middleware `rateLimit` | import trong `heritageWorks/*`, `routes/heritage*` |
| 4.4 | Bảng `tourism_resources` (migration 020): mỗi hồ sơ gắn đúng 1 tài nguyên nhóm `kien_truc` | 2 FK + trigger trong 025; `commitImport` tạo tài nguyên |
| 4.2 | `resourceImport/detect`, `parseXlsx`, `templateWorkbook` (đọc xlsx); router `apiV1` (API công khai đặt trong v1); catalog API | import; test parity catalog |
| IAM | `users` (022), `iam_audit_events`, `authorize`/`requirePermission`, `scopeResolvers`, `authenticate`, `AuthContext` ở frontend | 9 FK tới `users`; mọi API quản trị 3.4.6 bắt buộc phiên IAM |
| Portals | `portalAccess` (hiện mục quản trị theo quyền) | import ở frontend |
| Security / RC extras | Không bắt buộc về chức năng, nhưng nằm trong lịch sử | — |

**Kết luận:** không thể đưa 3.4.6 lên trước các module nền. 3.4.6 cần tối thiểu 4.1 → 4.3 → 4.4 → 4.2 → IAM → portals. Bỏ qua một module sẽ làm hỏng build, FK của migration 025 hoặc kiểm tra quyền.

## 4. Ảnh hưởng tới phần dùng chung và người cộng tác

| Khu vực dùng chung | Do module | Cần người phụ trách xem |
|---|---|---|
| `migrations/016–025` | 4.1 … 3.4.6 | Chuỗi migration và bảng `schema_migrations`. Production đã ở 024; chỉ 025 là mới |
| `server/src/app.ts`, `routes/apiV1.ts` | 4.2, IAM, 3.4.6 | Thứ tự mount router, CORS, rate limit v1 |
| `apiCatalog/*`, `docs/module-4.2-4.4/api/*` | 4.2, 3.4.6 | Contract API công khai; route BLOCKED `PUB-BLK-*` giữ nguyên |
| `iam/*`, `middleware/authenticate.ts` | IAM | Cơ chế đăng nhập và quyền cho toàn hệ thống |
| `src/App.tsx`, `routes.ts`, `AdminNav.tsx`, `HeritageListPage.tsx`, `PanoramaModal.tsx` | 4.1, IAM, portals, 3.4.6 | Trang công khai và điều hướng quản trị |
| `package.json` / lockfile | 4.1, security, 3.4.6 (`sharp`) | Phụ thuộc mới, kèm binary native |

- Nhánh của người cộng tác trên remote (`feature/village-introduction`) đã nằm trong `main`, nên không có xung đột.
- Các nhánh local khác (`feature/hoang-next-feature`, `osprey`, worktree module cũ) là bản phát triển trước của cùng chuỗi, không phải công việc của người khác. Tài liệu này không đụng tới chúng.

## 5. Rủi ro tích hợp

1. **Mã production không có trên remote:** xem §1. Nếu máy dev hỏng sẽ mất nguồn của bản đang chạy.
2. **PR quá lớn để review một lần:** cả chuỗi khoảng 160 nghìn dòng thêm; chia theo module là bắt buộc.
3. **Thứ tự migration:** 016–025 phải vào `main` đúng thứ tự. Mỗi PR chỉ mang migration của module mình.
4. **Phụ thuộc chéo frontend:** `App.tsx` và `AdminNav.tsx` được nhiều module sửa nối tiếp. PR xếp chồng giữ nguyên thứ tự này, nên không có xung đột.
5. **Bảo mật khi deploy 3.4.6:**
   - nginx production chỉ chặn truy cập ngoài vào `/api/admin` và API IAM. API quản trị 3.4.6 nằm dưới `/api/v1/{imports,media-assets,works,revisions}`, nên quy tắc này không che được.
   - Trên production IAM đang tắt, nên các API này hiện không dùng được.
   - Trước khi bật, cần bổ sung quy tắc nginx hoặc xác nhận IAM đã hoạt động. Chi tiết trong báo cáo readiness (§G).
6. **Bản RC trên production khác `main`:** sau khi chuỗi vào `main`, cần đối chiếu image đang chạy (`rc-e2f56d3`) với commit `e2f56d3`. Đây là cùng commit, nhưng cần xác nhận lại bằng label hoặc digest.

## 6. Thứ tự đề xuất đưa lên GitHub (chưa thực hiện, cần Human duyệt)

**Phương án A — stacked PR theo module (khuyến nghị).** Dùng các nhánh `pr/*` có sẵn, không cần tạo lại lịch sử:

| Bước | Nhánh push | PR vào | Commit | Người review chính |
|---|---|---|---|---|
| 1 | `pr/module-4.1-lite` | `main` | 8 | anh Hải: schema 016–018, khảo sát/đóng góp |
| 2 | `pr/module-4.3-lite` | `pr/module-4.1-lite` | 3 | danh mục, 019 |
| 3 | `pr/module-4.4` | `pr/module-4.3-lite` | 3 | `tourism_resources`, 020 |
| 4 | `pr/module-4.2` | `pr/module-4.4` | 8 | API công khai v1, catalog, 021 |
| 5 | `pr/iam` | `pr/module-4.2` | 12 | bảo mật, 022–024 (nên có người review bảo mật) |
| 6 | `pr/security-deps` | `pr/iam` | 1 | cập nhật phụ thuộc |
| 7 | `pr/portals` | `pr/security-deps` | 2 | giao diện đăng nhập |
| 8 | `release/rc-2026-12-01` | `pr/portals` | 3 | RC extras (bản đang chạy production) |
| 9 | `feature/wp-3-4-6-multimedia-resources` | `release/rc-2026-12-01` | 14 | Draft PR 3.4.6, đề xuất sẵn ở `docs/orca_runtime/wp346/PR_DESCRIPTION.md` |

Cách vận hành:
- Mỗi PR chỉ hiện diff của module mình. Merge từ dưới lên; sau khi PR dưới vào `main`, đổi base của PR kế tiếp sang `main`.
- GitHub làm được việc này mà không cần rebase, nếu dùng merge commit; squash hoặc rebase-merge sẽ buộc phải rebase các nhánh phía trên.
- **Khuyến nghị dùng merge commit** để giữ nguyên SHA, khớp với bản production `e2f56d3`.

**Phương án B — một PR cho cả release:** đẩy `release/rc-2026-12-01` vào `main` trong một PR (40 commit, khoảng 128 nghìn dòng thêm), rồi PR 3.4.6. Nhanh hơn nhưng khó review; chỉ hợp lý nếu chủ repo chấp nhận review theo commit.

**Phương án C — chỉ đưa bản production lên trước:** push `release/rc-2026-12-01` sang một nhánh chỉ để lưu trữ (ví dụ `archive/rc-2026-12-01`), không mở PR, nhằm xử lý rủi ro mất nguồn (§5.1) trong khi chờ review. Cần Human duyệt vì vẫn là công bố 40 commit.

## 7. Việc cần người phụ trách phê duyệt

1. Đồng ý đưa chuỗi lên remote, chọn phương án A, B hay C.
2. Chính sách merge (khuyến nghị merge commit để giữ SHA khớp production).
3. Review migrations 016–024 (đã chạy trên production) và 025 (mới).
4. Review IAM (bảo mật) và contract API công khai v1.
5. Bật GitHub Actions (workflow đề xuất trong `14_CI_PIPELINE.md`) và quy tắc bảo vệ nhánh `main`.
