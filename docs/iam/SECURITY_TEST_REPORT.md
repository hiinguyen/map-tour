# Báo cáo kiểm thử bảo mật IAM (G6) và hồi quy (G7)

Cập nhật: 2026-11-30 (đóng chính sách — AT-IAM-06/07/08) · Nhánh `feature/iam-user-management` · Môi trường: local, PostgreSQL nhúng tạm
thời (ephemeral) cho mọi bộ test/probe — **không** dùng dữ liệu thật, không dùng CSDL trình diễn, không production.

## 1. Ba lớp bằng chứng

| Lớp | Ai viết | Chạy bằng | Kết quả |
|---|---|---|---|
| Unit + integration (vitest, DB tạm) | Antigravity (AT-IAM-01..08), Claude chạy lại | `npm --prefix map-tour/server test` | 53 file, **369/369** |
| E2E Playwright (trình duyệt thật) | Antigravity, Claude chạy lại + chụp bằng chứng | `npm --prefix map-tour run e2e` | **36/36** |
| Probe độc lập của Coordinator | **Claude** (độc lập với worker; TOTP tự cài theo RFC 6238, không dùng thư viện của server) | `bash docs/iam/acceptance/run_security_probes.sh` | **544/544** (p1 11, p2 422, p3 54, p4 57) |

Probe độc lập dựng 4 server tạm: `:8797` (khoá chung bật — chế độ chuyển tiếp), `:8798` (`AUTH_LEGACY_ADMIN_KEY=disabled`), `:8799`
(probe chính sách p4) và `:8800` (phiên quản trị rút ngắn 130 s / 200 s để kiểm chứng hết hạn trên server thật),
**liệt kê route trực tiếp từ stack Express** (không dựa vào danh sách của worker) — 70 route `/api/admin/*`.

## 2. Ma trận kiểm thử theo yêu cầu G6

| # | Hạng mục | Bằng chứng | Kết quả |
|---|---|---|---|
| 1 | Đăng nhập đúng / sai / email không tồn tại (phản hồi chung, so sánh băm giả) | auth.int; auth_jwt_probe | PASS |
| 2 | JWT giả mạo: đổi `alg` sang HS256 dùng khoá công khai làm secret, `alg:none`, sửa payload, khoá khác, sai iss/aud/typ | tokens.test (9); auth_jwt_probe | PASS |
| 3 | JWT hết hạn; phiên bị thu hồi khi token còn hạn ⇒ 401 ngay | tokens.test; auth.int | PASS |
| 4 | Quyền không hợp lệ: ẩn danh ⇒ 401, du khách ⇒ 403 trên **mọi** 70 route quản trị | routeMatrix.int (11 principal × bảng §5); route_matrix_probe (420) | PASS |
| 5 | IDOR: người ngoài nhận 404 ở mọi endpoint tenant khác; du khách không đọc được người dùng khác | tenants.int; governance_probe | PASS |
| 6 | Chéo tenant: header `x-tenant-id` giả không có tác dụng; thành viên tenant bị đình chỉ mất quyền | tenants.int; governance_probe | PASS |
| 7 | Chéo provider / related | — | **N/A** — chưa có booking/payment (GAP G-07); khung `@tenant` đã kiểm |
| 8 | Leo thang đặc quyền: SYSTEM_ADMIN không cấp được grant (kể cả OWNER cho chính mình), không sửa/khoá quản trị viên khác, không tạo profile; profile chứa quyền nguy hiểm bị chặn; người đăng ký không tự lấy MERCHANT/ADMIN | grants.int; governance_probe; auth.int | PASS |
| 9 | Bảo vệ Owner: không thu hồi/khoá Owner cuối cùng, không tự khoá, không tự cấp quyền; profile hệ thống bất biến | grants.int; governance_probe | PASS |
| 10 | Khoá / vô hiệu hoá tài khoản: phiên đang mở bị đá ngay ở request kế tiếp; refresh thất bại | auth.int; users.int; e2e iam; governance_probe | PASS |
| 11 | Đăng xuất / thu hồi: logout, thu hồi một phiên, thu hồi tất cả; đổi mật khẩu thu hồi phiên khác; dùng lại refresh token ⇒ thu hồi cả họ phiên | auth.int | PASS |
| 12 | Bypass khoá chung: `disabled` + khoá đúng ⇒ 401 trên 70/70 route; `enabled` ⇒ không chạm được bất kỳ endpoint IAM nào; Bearer luôn thắng (Bearer du khách + khoá đúng ⇒ 403) | legacyKey.int; route_matrix_probe; governance_probe | PASS |
| 13 | Xuất dữ liệu trái phép: thiếu `resource.E` ⇒ 403; biên tập theo làng chỉ xuất làng của mình | routeMatrix.int; scope.int | PASS |
| 14 | Duyệt trái phép: DATA_EDITOR không duyệt/xác minh; CONTENT_MODERATOR không sửa; moderator ngoài phạm vi ⇒ 404 | scope.int; e2e iam | PASS |
| 15 | Riêng tư: DTO theo người xem; moderator/editor không nhận email/điện thoại; audit không chứa mật khẩu/băm/token; JWKS không có khoá bí mật; access token không nằm trong localStorage/sessionStorage | privacy.int; e2e iam; auth_jwt_probe | PASS |
| 16 | Giả mạo header danh tính `X-User-Id`/`X-User-Roles`/`X-Tenant-Id` | auth.int; route_matrix_probe (70 route); e2e iam | PASS |
| 17 | Brute-force: khoá tạm sau 5 lần; 12 lần sai **song song** đếm đủ 12 (đã sửa lỗi race F2) | auth.int; auth_jwt_probe | PASS |
| 17b | Giới hạn theo IP: 25 đăng nhập **song song** (giới hạn 20) ⇒ đúng 20 không-429 + 5 × 429 có `Retry-After`; `X-Forwarded-For` giả không lách được khi chưa đặt `TRUST_PROXY`; có `TRUST_PROXY=1` ⇒ tách bucket theo client; khởi động lại ⇒ bộ đếm mất; 2 tiến trình ⇒ bộ đếm IP riêng nhưng khoá tài khoản (PostgreSQL) dùng chung; `/auth/register` song song | rateLimit.int (AT-IAM-06) | PASS — giới hạn ghi ở §5 |
| 17c | "Khoá nhầm": kẻ tấn công sai 5 lần trên email nạn nhân ⇒ nạn nhân bị khoá **tạm** ~15 phút, nhận cùng lỗi chung (không lộ "bị khoá"); quản trị mở khoá được; IP kẻ tấn công bị 429 độc lập | rateLimit.int | PASS — rủi ro còn lại MODERATE §6 |
| 18 | CSRF: refresh/logout thiếu hoặc sai `X-CSRF-Token`, sai Origin ⇒ 403 | auth.int | PASS |
| 19 | Audit append-only: UPDATE/DELETE/TRUNCATE bị trigger từ chối; người thực hiện là danh tính đã xác minh (đăng nhập sai ghi "ẩn danh" — đã sửa F1) | migrations022.int; adminAudit.int; auditQuery.int | PASS |
| 20 | Đóng góp gắn tài khoản chỉ từ token hợp lệ; token giả ⇒ vẫn ẩn danh 201; không ghi đè; đóng góp **không cần đăng nhập** vẫn chạy | publicSurveys.int (AT-IAM-05); e2e 4.1; acceptance 4.1 | PASS |
| 21 | **IAM-OI-02** đăng ký email mới vs đã tồn tại: cùng 202, body giống từng byte, cùng header, không cookie/token; mật khẩu kẻ tấn công không mở được tài khoản cũ; tài khoản cũ không đổi; mặc định đóng khi production | auth.int; p4 | PASS |
| 22 | **MFA**: bước 2 bắt buộc cho quản trị; sai mã; **phát lại** cùng bước thời gian; dùng lại/giả challenge; 5 lần thử; mã khôi phục dùng một lần; secret không lộ sau thiết lập, không trong audit/log, ciphertext ≠ plaintext; thiếu khoá ⇒ fail closed 503; quản trị chưa bật MFA ⇒ 403 trên mọi route quản trị/IAM; không tự tắt MFA khi có quyền quản trị; rate limit `/auth/mfa/verify` | mfa.int; p4; e2e iam-mfa | PASS |
| 23 | **Phiên quản trị**: nhàn rỗi ⇒ `401 session_expired` dù access token còn hạn; `/auth/refresh` không gia hạn; hoạt động thật giữ phiên; tuyệt đối ⇒ hết hạn dù đang hoạt động; phiên du khách không bị ảnh hưởng | adminSession.int; p4 (server thật) | PASS |
| 24 | **Đổi quyền**: grant mới giữa phiên không hiệu lực tới khi đăng nhập lại có MFA; thu hồi grant/khoá/thu hồi phiên có hiệu lực ngay; Owner đặt lại MFA ⇒ phiên mục tiêu bị đá; không tự đặt lại MFA; SYSTEM_ADMIN không đặt lại được | adminSession.int; mfa.int; p4 | PASS |
| 25 | **IAM-OI-05**: khi chưa có Owner, không đường HTTP nào tạo/cấp OWNER (đăng ký, grant API, profile API); CLI khôi phục từ chối production nếu thiếu cờ xác nhận | mfa.int; bootstrapOwner.int; p4 | PASS |
| 26 | **AD-02 (CR-IAM-02)**: DATA_EDITOR 403 khi sửa phiếu; CONTENT_MODERATOR sửa được trước duyệt, ngoài làng ⇒ 404; sửa ghi audit với danh tính đã xác minh | scope.int; p4; e2e iam-mfa | PASS |
| 27 | **AD-03 (CR-IAM-03)**: chỉ OWNER/DATA_EDITOR xuất; MODERATOR/SYSTEM_ADMIN/Cơ quan QL 403; theo làng; quét toàn bộ ô workbook không có giá trị `restricted`, liên hệ người đóng góp, email người dùng | scope.int; p4 | PASS |
| 28 | **OI-11 (AD-IAM-04)**: nhiều làng lưu đủ; bắt buộc lý do; ngoài phạm vi ⇒ 404/403 `out_of_scope`; chưa phân công ⇒ `no_jurisdiction`; header giả không mở rộng; gỡ phân công có hiệu lực ngay; DTO không có liên hệ; Cơ quan QL 403 trên 70 route quản trị | gov.int; routeMatrix.int; p4; e2e iam-mfa | PASS |
| 29 | **Open redirect** sau đăng nhập (`?next=`): 20 biến thể (`//`, `/\`, `%5C`, `%2F%2F`, mã hoá kép, tab, `javascript:`, `https://`) bị chặn | safeRedirect.test; e2e iam-mfa #5; Coordinator thử thêm 20 biến thể | PASS (lỗi do Coordinator phát hiện ở Gate 4, đã sửa) |

## 3. Lỗi phát hiện trong quá trình review và đã khắc phục

| Mã | Mức | Mô tả | Khắc phục |
|---|---|---|---|
| AT-IAM-01 F1 | Trung bình | Đăng nhập sai ghi người thực hiện = chủ tài khoản (nạn nhân) | ghi `anonymous`, tài khoản là đối tượng |
| AT-IAM-01 F2 | Cao | Bộ đếm sai mật khẩu đọc-rồi-ghi ⇒ tấn công song song vượt ngưỡng khoá | `UPDATE … + 1 RETURNING` nguyên tử + test 12 song song |
| AT-IAM-02 (phụ) | Thấp | Rò kết nối PostgreSQL trong `lib/importCommit.ts` (có từ trước) | đưa vào `try/finally` |
| AT-IAM-04 U1–U3 | Thấp (UI) | thanh danh tính bị cắt trên điện thoại; bảng mất cột; nhật ký hiện mã kỹ thuật | thẻ xếp chồng ≤768 px, nhãn tiếng Việt |
| G8 gap | Trung bình | `contributor_user_id` không bao giờ được ghi ⇒ "Đóng góp của tôi" rỗng | AT-IAM-05 |
| Gate 2 (OI-11) | Trung bình | Gán Cơ quan QL nhiều làng nhưng chỉ lưu làng đầu (cắt dữ liệu âm thầm) | migration 023 `scope_village_ids`, AT-IAM-06 |
| Gate 4 | **Cao** | Open redirect sau đăng nhập: `?next=/\evil.com` được chấp nhận (React Router coi `\` như `/`) | `safeRedirect.ts` allow-list + test; `react-router-dom` 6.30.6 |
| AT-IAM-08 U-01/U-02 | Thấp (UI) | thiếu nhãn tiếng Việt cho 2 hành động audit; nút đặt lại MFA hiện khi chưa bật MFA | sửa trong AT-IAM-08 |

## 4. Hồi quy các module đã nghiệm thu (G7)

| Bộ | Kết quả |
|---|---|
| Nghiệm thu 4.1 (`npm run acceptance`) | 300/300 + 49/49 |
| Probe 4.2 nhập | 66/66 |
| Probe 4.2 xuất + API v1 + catalog | 88/88 (catalog có thêm endpoint IAM) |
| Probe 4.4 | 77/77 |
| Probe 4.3 (`docs/iam/acceptance/regression/probe43_catalog.mjs`) | **50/50**. Bản cũ: **45/48** (báo cáo trước ghi nhầm "50/53"); 3 kiểm tra lỗi thời kỳ vọng tạo được mục con dưới mục lá chuẩn — trái quy tắc **D-5** (Human 2026-11-24, AT-43-03). Đã **sửa kỳ vọng** (không xoá): mục lá chuẩn đang dùng và chưa dùng ⇒ `409 standard_leaf_locked`, 2.1 vẫn là mục lá chọn được; **thêm** 2 kiểm tra: mục lá quản trị đang dùng ⇒ `409 parent_in_use`, không chuyển nút vào dưới mục lá chuẩn. Chạy trên snapshot `bf11877` và mã cuối: 50/50. |
| `npm audit` server | 0 critical, 0 high, 4 moderate (qs/express, uuid/exceljs — có từ trước); dependency mới `jose`, `argon2`, `otpauth` không thêm lỗ hổng |
| `npm audit` frontend | runtime: **1 critical `maplibre-gl` (có từ trước IAM)**, 2 moderate `react-router` (bản sửa đầy đủ cần v7); dev/build: vite, esbuild, nanoid, postcss, source-map-js (không đóng gói vào sản phẩm). Phân loại §6 |
| Migration test | 022/023/024: tạo bảng, ràng buộc, idempotent, rollback + áp lại (migrations02x.int) |
| Nghiệm thu 4.1 / probe 4.2 / 4.4 trên mã cuối | 300/300 + 49/49 · 66/66 · 88/88 · 77/77 |
| Typecheck server + frontend, build | sạch |

## 5. Giới hạn bảo đảm thực tế (không tuyên bố quá mức)

- **Không có API Gateway độc lập, mTLS, Redis, Kafka, Elasticsearch** — xem `API_GATEWAY_INTEGRATION.md`, GAP G-01..G-06.
- Rate limit trong bộ nhớ tiến trình — không chia sẻ giữa nhiều bản sao; sau reverse proxy phải cấu hình `trust proxy` đúng, nếu không mọi
  người dùng chung một IP.
- Audit append-only bằng trigger: chặn ứng dụng và người dùng CSDL thông thường; **chủ sở hữu CSDL / superuser vẫn có thể gỡ trigger**.
  Không phải immutable log tập trung (G-05).
- Khoá ký JWT là tệp PEM qua biến môi trường, chưa có vault/xoay vòng khoá tự động (G-06).
- MFA chỉ TOTP (chưa WebAuthn); chưa MFA cho người dùng thường; chưa xác minh email / quên mật khẩu tự phục vụ (IAM-OI-01).
- Ghi hoạt động phiên quản trị tối đa 1 lần/phút ⇒ giới hạn nhàn rỗi thực tế 29–30 phút (không bao giờ dài hơn 30).
- HTTPS/TLS chưa được cấu hình trong repo — cookie `Secure` đã bật mặc định, **bắt buộc** HTTPS trước khi triển khai.
- Không kiểm thử tải/hiệu năng xác thực (OI-15/16 chưa có ngưỡng).

## 6. Phân loại rủi ro chưa xử lý (Gate 4)

| Mức | Rủi ro | Căn cứ / xử lý đề xuất | Ai quyết |
|---|---|---|---|
| **BLOCKER** (trước production) | Chưa có HTTPS/TLS, `TRUST_PROXY`, `CORS_ORIGIN` thật; khoá JWT và khoá MFA production chưa tạo | Cookie `Secure`, rate limit theo IP và MFA phụ thuộc cấu hình này | Human (VPS) |
| **BLOCKER** (trước mở đăng ký công khai) | Chưa xác minh email ⇒ vẫn suy luận được email tồn tại qua đăng ký + thử đăng nhập; spam tài khoản | Giữ `AUTH_REGISTRATION_OPEN=false` trên production tới khi có hạ tầng email (G-08) | Human |
| **HIGH** | `maplibre-gl` 6.0.0 — GHSA-jrc7-96c5-q579 (XSS sanitizer bypass), có từ trước IAM | App tự escape mọi chuỗi đưa vào popup (`escapeHtml`) ⇒ khai thác khó; nâng 6.x mới nhất bằng PR riêng module bản đồ + chạy lại E2E bản đồ | Human |
| **HIGH** | Khoá quản trị dùng chung còn bật (chế độ chuyển tiếp) — không MFA, không danh tính | Tắt theo `LEGACY_ADMIN_KEY_MIGRATION_PLAN.md` sau khi tài khoản quản trị thật đã bật MFA | Human |
| MODERATE | Rate limit trong bộ nhớ: mất khi restart, không chia sẻ giữa nhiều tiến trình | Đã kiểm thử và ghi rõ; một tiến trình duy nhất là cấu hình hiện tại; mục tiêu Redis (G-02) | Human |
| MODERATE | "Khoá nhầm" tài khoản bằng cách cố tình nhập sai (khoá tạm 15 phút, tăng dần) | Đánh đổi chuẩn để chống brute-force; quản trị mở khoá được; IP kẻ tấn công bị 429 | Human chấp nhận hoặc yêu cầu khoá theo cặp (tài khoản, IP) |
| MODERATE | `react-router` 6.30.6 còn GHSA-wrjc (open redirect qua `\`) và GHSA-337j (data router) | Đường redirect duy nhất từ dữ liệu người dùng (`?next=`) đã qua `safeRedirect`; app dùng `BrowserRouter`, không dùng data router; sửa đầy đủ cần v7 | Human |
| MODERATE | Audit append-only bằng trigger — superuser CSDL gỡ được | Audit tập trung bất biến (G-05) | Human |
| MODERATE | Server: qs/express, uuid/exceljs (moderate, có từ trước) | Không ảnh hưởng đường IAM; nâng cấp khi có bản tương thích | Human |
| LOW / nit | `toUserDto` sau `loadPrincipal` không phiên có thể liệt kê quyền quản trị cho phiên chưa MFA (chỉ hiển thị) | Mọi request đều được phân quyền lại theo phiên | — |
| Dev-only | vite, esbuild, nanoid, postcss, source-map-js | Không đóng gói vào bản build; nâng cấp công cụ build riêng | — |
| **Không có** | Quên mật khẩu tự phục vụ | Trạng thái: khôi phục bằng quản trị/CLI `iam:reset-password`; tự phục vụ cần email (IAM-OI-01) | — |

Coordinator **không** tự chấp nhận rủi ro nào ở mức BLOCKER/HIGH thay Human.

## 7. Hai cổng đăng nhập (2026-11-30, nhánh `feature/dual-login-role-portals`)

| Bộ | Kết quả |
|---|---|
| `e2e/portals.spec.ts` — 22 tình huống bắt buộc + đổi tài khoản (giao diện thật, kiểm tra cả mã lỗi backend) | PASS |
| `portalAccess.test.ts` (quyền khu vực quản lý, điều hướng, `next` không an toàn, nhiều vai trò, MFA) | PASS |
| Kiểm tra độc lập của Coordinator bằng trình duyệt (khách → `/admin/login?next`; du khách ở cổng quản lý; du khách mở `/admin/users` ⇒ trang không đủ quyền, URL đứng yên; Owner + MFA với `next=//evil` ⇒ ở lại site; `next=/\\evil` ở cổng người dùng ⇒ `/tai-khoan`; đổi tài khoản không còn tên/menu người trước; `next=/admin/login` không vòng lặp) | 10/10 |
| Server 384/384 · E2E 41/41 (1 lần trong 3 lần chạy có 1 test lỗi khi máy tải nặng ngay sau probe, 2 lần chạy lại đều 41/41 — xếp loại flaky) · 4.1 300/300 + 49/49 · 4.3 50/50 · 4.4 77/77 · 4.2 66/66 + 88/88 · IAM probe 544/544 · audit 0 critical/0 high | PASS |

Không đổi backend, migration, API contract. Lưu ý môi trường: làm mới phiên dùng kiểm tra `Origin` ⇒ `CORS_ORIGIN` phải đúng địa chỉ
giao diện (local mặc định `http://127.0.0.1:5173`; production = tên miền HTTPS thật), nếu không người dùng bị đăng xuất khi tải lại trang.
