# Bàn giao IAM — Quản lý người dùng, Xác thực, Phân quyền

Nhánh `feature/iam-user-management` (tách từ `feature/module-4.2-4.4-resource-platform` @ `3684513`). **Chưa push, chưa merge, chưa deploy,
chưa chạy migration production, chưa tạo Owner production.** Cập nhật 2026-11-30: đóng 6 quyết định chính sách (chỉ thị Human
"IAM FINAL POLICY CLOSURE").

## 1. Kết luận

**MAP-TOUR IAM FINAL ACCEPTANCE — HUMAN REVIEW REQUIRED**

| Hạng mục | Trạng thái |
|---|---|
| LOCAL | **PASS** — toàn bộ test, E2E, probe độc lập, hồi quy 4.1–4.4 (`SECURITY_TEST_REPORT.md`) |
| PR READY | **CÓ ĐIỀU KIỆN** — nhánh IAM sẵn sàng tách PR sạch theo §7, nhưng chỉ mở sau khi 4.1 → 4.3 → 4.4 → 4.2 đã merge |
| PRODUCTION READY | **KHÔNG** — BLOCKER/HIGH ở `SECURITY_TEST_REPORT.md` §6 và điều kiện §6 dưới đây |
| Quyết định đã đóng | IAM-OI-02 (CR-IAM-01), IAM-OI-04 (AD-IAM-05), IAM-OI-05 (AD-IAM-06), AD-02 (CR-IAM-02), AD-03 (CR-IAM-03), OI-11 (AD-IAM-04) — `CHANGE_REQUESTS_AND_DECISIONS.md` |
| Bằng chứng | `SECURITY_TEST_REPORT.md`; `docs/ui/evidence/AT-IAM-04/`, `docs/ui/evidence/AT-IAM-08/`; review từng AT lưu trong hồ sơ điều phối nội bộ (không đưa lên kho công khai) |

## 2. Tài liệu (`docs/iam/`)

| # | Tệp | Nội dung |
|---|---|---|
| 1 | `SRS_ARCHITECTURE_COMPLIANCE_MATRIX.md` | RTM, GAP G-01..G-10, vấn đề mở/đã đóng |
| 2 | `IAM_REQUIREMENTS_AND_DESIGN.md` | hiện trạng G0, mô hình, CSDL, threat model |
| 3 | `ROLE_PERMISSION_MATRIX.md` | Ch.8 nguyên văn → mã quyền → 70 route; CR-IAM-02/03; route Cơ quan QL |
| 4 | `TENANT_SCOPE_POLICY.md` | tenant, phạm vi làng, Cơ quan QL (AD-IAM-04) |
| 5 | `AUTHENTICATION_AND_JWT_ARCHITECTURE.md` | JWT Ed25519, refresh, CSRF, **MFA §4b**, phiên quản trị, rate limit |
| 6 | `API_GATEWAY_INTEGRATION.md` | middleware Express thay Gateway (không có Gateway độc lập) |
| 7 | `LEGACY_ADMIN_KEY_MIGRATION_PLAN.md` | khoá chung; lưu ý MFA |
| 8 | `SECURITY_TEST_REPORT.md` | ma trận 29 hạng mục, hồi quy, **phân loại rủi ro §6** |
| 9 | `USER_MANAGEMENT_GUIDE.md` | hướng dẫn người dùng/quản trị/vận hành |
| 10 | `IAM_HANDOVER.md` | tệp này |
| 11 | `CHANGE_REQUESTS_AND_DECISIONS.md` | CR/AD so với baseline SRS 2.2 + quyết định còn mở |
| 12 | `RELEASE_AND_ROLLBACK_PLAN.md` | kế hoạch phát hành, Owner production, rollback — **chưa thực hiện** |
| 13 | `PUBLIC_AND_ADMIN_PORTAL_GUIDE.md` | hai cổng đăng nhập, điều hướng, menu theo quyền, chức năng chưa có, thử local |
| — | API contracts | `docs/module-4.2-4.4/api/openapi.json`, `MAP_TOUR_API_CATALOG.xlsx`, `API_GUIDE.md` |
| — | Probe độc lập | `docs/iam/acceptance/run_security_probes.sh` (p1–p4) và `acceptance/regression/probe43_catalog.mjs` |

## 3. Commit (local, theo thứ tự)

Mã commit dưới đây là của nhánh phát triển nội bộ `feature/iam-user-management`. Trên nhánh PR `pr/iam` các commit được
chép lại (cùng tác giả, cùng tiêu đề, bỏ `docs/orca_runtime/**`) nên có mã khác.

| Commit | Nội dung |
|---|---|
| `3258aa2` | G0/G1 thiết kế |
| `33746da` | hợp đồng AT + manifest |
| `6c877c7` | AT-IAM-01 lõi định danh, migration 022 |
| `6957fdb` | AT-IAM-02 RBAC + phạm vi làng trên 70 route |
| `7eede26` | AT-IAM-03 API quản trị IAM, API Catalog |
| `adb38d6` | AT-IAM-04 giao diện + E2E |
| `09bcdef` | AT-IAM-05 gắn đóng góp với tài khoản; probe độc lập |
| `bf11877` | G8 tài liệu bàn giao |
| `3296735` | AT-IAM-06 đóng chính sách (OI-02, AD-02, AD-03, OI-11), migration 023, test rate limit, probe 4.3 theo D-5 |
| `34f1d68` | AT-IAM-07 MFA TOTP + thời hạn phiên quản trị, migration 024, CLI khôi phục, probe p4 |
| `98142de` | AT-IAM-08 giao diện MFA/đăng ký/Cơ quan QL, E2E, API catalog, sửa open redirect |
| (commit kế tiếp `98142de`) | tài liệu đóng chính sách: CR/AD, kế hoạch phát hành, cập nhật ma trận, báo cáo, bàn giao |

Dependency mới: server `jose`, `argon2`, `otpauth@9.5.2`; frontend `qrcode@1.5.4`, `@types/qrcode@1.5.6`; nâng `react-router-dom` 6.30.6.

## 4. Chạy local

```bash
npm --prefix map-tour/server ci && npm --prefix map-tour ci
npm --prefix map-tour/server run dev:local -- --ephemeral --owner-file /tmp/owner.json   # Owner tạm đã bật TOTP (JSON: email, password, totpSecret)
npm --prefix map-tour run dev                                                           # http://localhost:5173/dang-nhap
npm --prefix map-tour/server test            # 369
npm --prefix map-tour run e2e                # 36
bash docs/iam/acceptance/run_security_probes.sh   # 544 (p1 11, p2 422, p3 54, p4 57; ~6 phút vì có chờ hết hạn phiên)
npm --prefix map-tour/server run acceptance  # 4.1: 300/300 + 49/49
```

## 5. Kiến trúc mục tiêu chưa triển khai & quyết định còn mở

GAP G-01..G-10 (`SRS_ARCHITECTURE_COMPLIANCE_MATRIX.md` §3): **không có API Gateway độc lập** (middleware Express), chưa Redis, TLS,
circuit breaker, audit tập trung/Kafka/Elasticsearch, vault, đối tượng thương mại, notification/email, OpenTelemetry, mobile.
Còn mở: IAM-OI-01 (xác minh email, quên mật khẩu tự phục vụ), IAM-OI-03, IAM-OI-08, OI-01/02/03/10 — `CHANGE_REQUESTS_AND_DECISIONS.md` §3.

## 6. Điều kiện trước production (chưa đạt)

1. Merge theo thứ tự 4.1 → 4.3 → 4.4 → 4.2 → IAM; migration 022 → 023 → 024 sau 016–021 bằng `scripts/migrate.sh`, có sao lưu và diễn tập rollback.
2. HTTPS/TLS + `TRUST_PROXY` đúng số hop + `CORS_ORIGIN` tên miền thật.
3. Khoá ký JWT Ed25519 và khoá mã hoá MFA (32 byte) production, file 0600 ngoài repo / secret manager, có quy trình xoay khoá và bản dự phòng.
4. `AUTH_REGISTRATION_OPEN=false` cho tới khi có xác minh email và chống lạm dụng.
5. Chủ dự án tự tạo Owner bằng CLI, bật MFA; khuyến nghị 2 Owner; tạo tài khoản quản trị thật (mỗi người bật MFA).
6. Sau đó tắt khoá chung (`AUTH_LEGACY_ADMIN_KEY=disabled`) và đổi/xoá `ADMIN_IMPORT_KEY` (Human trên VPS).
7. Xử lý hoặc Human chấp nhận rủi ro HIGH `maplibre-gl` (PR riêng module bản đồ).
8. Human GO/NO-GO theo `RELEASE_AND_ROLLBACK_PLAN.md`.

## 7. Kế hoạch PR sạch (khi 4.1–4.4 đã merge)

- Không push vào `main` cũ; không rebase/rewrite nhánh hiện có. Tạo nhánh mới `pr/iam` từ `main` **sau** khi 4.1 → 4.3 → 4.4 → 4.2 đã merge.
- Cherry-pick theo thứ tự: `3258aa2`, `6c877c7`, `6957fdb`, `7eede26`, `adb38d6`, `09bcdef`, `bf11877`, `3296735`, `34f1d68`, `98142de`, commit tài liệu —
  loại `docs/orca_runtime/**` (nhật ký điều phối) khỏi PR.
- **Phân biệt phạm vi trong mô tả PR:**
  - *Thuần IAM (mới):* `migrations/022–024`, `server/src/iam/**`, `middleware/{gatewayContext,authenticate,adminAudit}.ts`,
    `scripts/{bootstrap-owner,reset-mfa,reset-password}.ts`, trang/lib IAM frontend, `e2e/iam*.spec.ts`, `docs/iam/**`.
  - *Tích hợp IAM vào mã Module 4.1* (chỉ đổi cơ chế xác thực/phân quyền, không đổi nghiệp vụ): `routes/{admin,publicSurveys,adminSurveys}.ts`,
    `survey/*`, `lib/importCommit.ts` (sửa rò kết nối), trang `AdminSurvey*`, `AdminImportPage`, `surveyApi/surveyClient`.
  - *Tích hợp vào Module 4.3:* `survey/resourceCategoryAdmin.ts`, `AdminResourceCategoriesPage`, `resourceCategoryApi`.
  - *Tích hợp vào Module 4.4:* `routes/adminResources.ts`, `resources/resourceService.ts`, trang `AdminResource*`, `resourceApi/resourceDataApi`.
  - *Tích hợp vào Module 4.2:* `routes/{adminResourceImports,adminResourceExports,adminApiCatalog}.ts`, `apiCatalog/registry.ts`,
    `docs/module-4.2-4.4/api/*` (tái sinh), trang `AdminResourceImport/Export/Templates`, `AdminApiCatalogPage`.
  - *Dữ liệu chung (làng/điểm/công trình/KML/generic):* `routes/{adminSites,adminHeritageBuildings,adminKml,adminGeneric}.ts` và trang tương ứng.
  - *Công cụ kiểm thử hồi quy:* `docs/iam/acceptance/regression/probe43_catalog.mjs` (probe 4.3 đã căn theo D-5).
- Trước khi push: chạy lại test, E2E, acceptance 4.1, probe 4.2/4.3/4.4, probe IAM, `npm audit`, quét secret; push không force (chờ Human cho phép).

## 8. Kỹ thuật

Thứ tự rollback bắt buộc: **024 → 023 → 022** (SQL rollback nằm ở đầu từng file migration; 022 ở dưới).

### Rollback 022

Rollback SQL for `migrations/022_identity_access.sql` (removes only IAM tables, triggers, function, and the nullable `survey_records.contributor_user_id` column; leaves all data from migrations `001`–`021` untouched):

```sql
BEGIN;
DROP INDEX IF EXISTS idx_survey_records_contributor_user_id;
ALTER TABLE survey_records DROP COLUMN IF EXISTS contributor_user_id;
DROP TRIGGER IF EXISTS trg_iam_audit_events_no_truncate ON iam_audit_events;
DROP TRIGGER IF EXISTS trg_iam_audit_events_no_update_delete ON iam_audit_events;
DROP FUNCTION IF EXISTS prevent_iam_audit_events_mutation();
DROP TABLE IF EXISTS iam_audit_events;
DROP TABLE IF EXISTS auth_sessions;
DROP TABLE IF EXISTS tenant_memberships;
DROP TABLE IF EXISTS tenants;
DROP TABLE IF EXISTS admin_grants;
DROP TABLE IF EXISTS admin_profile_permissions;
DROP TABLE IF EXISTS admin_profiles;
DROP TABLE IF EXISTS user_roles;
DROP TABLE IF EXISTS users;
DELETE FROM schema_migrations WHERE filename = '022_identity_access.sql';
COMMIT;
```

### Environment Variables

| Variable | Default | Notes |
|---|---|---|
| `AUTH_JWT_PRIVATE_KEY_FILE` | *(unset)* | Path to PKCS#8 Ed25519 private key PEM (mode `0600`, never committed). When unset and `ADMIN_IMPORT_KEY` is also unset, auth & admin routes return `503 auth_not_configured`. |
| `AUTH_JWT_ISSUER` | `map-tour-iam` | Expected JWT `iss` claim. |
| `AUTH_JWT_AUDIENCE` | `map-tour-api` | Expected JWT `aud` claim. |
| `AUTH_ACCESS_TTL_SECONDS` | `600` | Access token lifetime (seconds). |
| `AUTH_REFRESH_IDLE_SECONDS` | `604800` | Refresh token idle expiry (7 days). |
| `AUTH_REFRESH_ABSOLUTE_SECONDS` | `2592000` | Refresh token absolute family expiry (30 days). |
| `AUTH_COOKIE_SECURE` | `true` | Set `false` only for local HTTP (`dev-local.ts` sets `false`). |
| `AUTH_REGISTRATION_OPEN` | `false` when `NODE_ENV=production`, else `true` | Toggle self-registration (`POST /api/v1/auth/register`, always generic `202`). |
| `AUTH_MFA_ENCRYPTION_KEY_FILE` | *(unset)* | 0600 file with a base64 32-byte AES-256-GCM key for TOTP secrets. Unset/invalid ⇒ MFA endpoints `503 mfa_not_configured` and no admin capability (fail closed). |
| `AUTH_ADMIN_IDLE_SECONDS` | `1800` | Privileged session idle limit (server-side, activity-based, not extended by refresh). |
| `AUTH_ADMIN_ABSOLUTE_SECONDS` | `28800` | Privileged session absolute limit from session creation. |
| `AUTH_MFA_VERIFY_RATE_LIMIT_MAX` / `_WINDOW_MS` | `10` / `300000` | Per-IP limit on `POST /api/v1/auth/mfa/verify`. |
| `TRUST_PROXY` | *(unset ⇒ false)* | Express `trust proxy`: hop count or `loopback`. Required behind a reverse proxy for per-IP limits; invalid value ⇒ startup error. |
| `AUTH_LEGACY_ADMIN_KEY` | `enabled` when `ADMIN_IMPORT_KEY` is set, else `disabled` | Set `disabled` to reject all `x-admin-key` requests with `401 legacy_key_disabled` (Bearer JWT only). When `enabled`, legacy key receives `Deprecation: true` and cannot access IAM/tenant/audit/config routes. |

## 9. Hai cổng đăng nhập (nhánh `feature/dual-login-role-portals`, 2026-11-30)

Cổng người dùng `/dang-nhap`, cổng quản lý `/admin/login`, bảng điều khiển theo quyền `/admin`, trang "không đủ quyền", điều hướng hết phiên
theo cổng, menu theo quyền. Dùng nguyên IAM (không đổi backend, migration, API). Kiểm thử: `e2e/portals.spec.ts` (22 tình huống),
`portalAccess.test.ts`; bằng chứng `docs/ui/evidence/AT-PORTAL/` (6 kích thước). Hướng dẫn: `PUBLIC_AND_ADMIN_PORTAL_GUIDE.md`.
