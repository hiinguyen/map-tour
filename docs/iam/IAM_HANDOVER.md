# Bàn giao IAM — Quản lý người dùng, Xác thực, Phân quyền

Nhánh `feature/iam-user-management` (tách từ `feature/module-4.2-4.4-resource-platform` @ `3684513`). **Chưa push, chưa merge, chưa deploy.**

## 1. Kết luận

**MAP-TOUR USER MANAGEMENT — SRS 2.2 & ARCHITECTURE 2.3 COMPLIANT — HUMAN REVIEW REQUIRED**

| Hạng mục | Trạng thái |
|---|---|
| LOCAL IMPLEMENTATION | **COMPLETE** trong phạm vi Map-Tour hiện có (chi tiết thiếu: §5) |
| PRODUCTION READINESS | **NOT READY** — điều kiện §6 |
| Năm nhóm người dùng nghiệp vụ | giữ nguyên (BR-USER-01), + ROLE_ADMIN chi tiết hoá bằng 5 hồ sơ quyền, OWNER theo chỉ thị |
| Bằng chứng | `SECURITY_TEST_REPORT.md`; `docs/ui/evidence/AT-IAM-04/`; review từng AT: `docs/orca_runtime/tasks/AT-IAM-0*/review.md` |

## 2. Tài liệu bàn giao (`docs/iam/`)

| # | Yêu cầu | Tệp |
|---|---|---|
| 1 | SRS_ARCHITECTURE_COMPLIANCE_MATRIX | `SRS_ARCHITECTURE_COMPLIANCE_MATRIX.md` (RTM, GAP, OPEN) |
| 2 | IAM_REQUIREMENTS_AND_DESIGN | `IAM_REQUIREMENTS_AND_DESIGN.md` (G0 hiện trạng, mô hình, CSDL, threat model) |
| 3 | ROLE_PERMISSION_MATRIX | `ROLE_PERMISSION_MATRIX.md` (Ch.8 nguyên văn → mã quyền → 70 route) |
| 4 | TENANT_SCOPE_POLICY | `TENANT_SCOPE_POLICY.md` |
| 5 | AUTHENTICATION_AND_JWT_ARCHITECTURE | `AUTHENTICATION_AND_JWT_ARCHITECTURE.md` |
| 6 | API_GATEWAY_INTEGRATION | `API_GATEWAY_INTEGRATION.md` |
| 7 | LEGACY_ADMIN_KEY_MIGRATION_PLAN | `LEGACY_ADMIN_KEY_MIGRATION_PLAN.md` |
| 8 | SECURITY_TEST_REPORT | `SECURITY_TEST_REPORT.md` |
| 9 | USER_MANAGEMENT_GUIDE | `USER_MANAGEMENT_GUIDE.md` |
| 10 | IAM_HANDOVER | tệp này |
| — | API contracts | `docs/module-4.2-4.4/api/openapi.json`, `MAP_TOUR_API_CATALOG.xlsx`, `API_GUIDE.md` (104 LIVE, gồm 37 endpoint IAM) |
| — | Probe độc lập | `docs/iam/acceptance/run_security_probes.sh` |

## 3. Commit (local)

| Commit | Nội dung |
|---|---|
| `3258aa2` | G0/G1 thiết kế |
| `33746da` | hợp đồng AT + manifest |
| `6c877c7` | AT-IAM-01 lõi định danh: migration 022, Argon2id, JWT Ed25519, auth API, phiên, gateway context, chống brute-force, audit append-only, bootstrap Owner |
| `6957fdb` | AT-IAM-02 RBAC + phạm vi làng trên 70 route quản trị, chế độ khoá chung, audit thao tác đặc quyền |
| `7eede26` | AT-IAM-03 API quản trị người dùng/vai trò/hồ sơ quyền/grant/tenant/nhật ký, API Catalog |
| `adb38d6` | AT-IAM-04 giao diện + E2E + bằng chứng 6 cỡ màn hình |
| `09bcdef` | AT-IAM-05 gắn đóng góp với tài khoản; probe độc lập; hướng dẫn |

Dependency mới (server): `jose`, `argon2`.

## 4. Chạy local

```bash
npm --prefix map-tour/server ci && npm --prefix map-tour ci
npm --prefix map-tour/server run dev:local -- --ephemeral --owner-file /tmp/owner.txt   # tạo Owner tạm, khoá JWT tạm
npm --prefix map-tour run dev                                                          # http://localhost:5173/dang-nhap
npm --prefix map-tour/server test            # 339
npm --prefix map-tour run e2e                # 31
bash docs/iam/acceptance/run_security_probes.sh   # 483
```

## 5. Kiến trúc mục tiêu chưa triển khai & quyết định còn mở

Xem `SRS_ARCHITECTURE_COMPLIANCE_MATRIX.md` §3 (GAP G-01..G-10: Gateway độc lập, Redis rate limit, TLS, circuit breaker,
audit tập trung/Kafka/Elasticsearch, vault, đối tượng thương mại, notification/xác minh email, OpenTelemetry, mobile) và §4
(OI-01/02/03/10/11; IAM-OI-01..08). Cần Human quyết trước production: **IAM-OI-02** (báo trùng email), **IAM-OI-04** (MFA quản trị,
thời hạn phiên), **IAM-OI-05** (ai là Owner production), **IAM-OI-06/07** (AD-02 sửa đóng góp, AD-03 xuất tài nguyên), **OI-11**.

## 6. Điều kiện trước production (chưa đạt)

1. Merge theo thứ tự 4.1 → 4.3 → 4.4 → 4.2 → IAM; migration 022 chạy sau 016–021 bằng `scripts/migrate.sh`, có sao lưu và diễn tập rollback.
2. HTTPS/TLS + `trust proxy` đúng (rate limit theo IP, cookie `Secure`).
3. Tạo khoá Ed25519 production, lưu ngoài repo (0600 / secret manager), đặt `AUTH_JWT_PRIVATE_KEY_FILE`; quy trình xoay khoá.
4. Tạo Owner bằng `iam:bootstrap-owner` do Human thực hiện; tạo tài khoản quản trị thật; sau đó `AUTH_LEGACY_ADMIN_KEY=disabled`
   và đổi/xoá `ADMIN_IMPORT_KEY` (Human trên VPS) — `LEGACY_ADMIN_KEY_MIGRATION_PLAN.md` §3.
5. `CORS_ORIGIN` đúng tên miền thật (endpoint IAM dùng credentials).
6. Quyết định các mục §5; cân nhắc MFA cho Owner/SYSTEM_ADMIN.
7. Thêm test tự động cho giới hạn theo IP (`SECURITY_TEST_REPORT` 17b).

## 7. Kế hoạch PR (khi 4.1–4.4 đã merge)

Nhánh `pr/iam` từ `main` mới; cherry-pick `3258aa2`, `6c877c7`, `6957fdb`, `7eede26`, `adb38d6`, `09bcdef` (bỏ `docs/orca_runtime/**`);
chạy lại test, E2E, acceptance, probe, audit, quét secret; push không force; mở PR cho người review.

## 8. Kỹ thuật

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
| `AUTH_REGISTRATION_OPEN` | `true` | Toggle self-registration (`POST /api/v1/auth/register`). |
| `AUTH_LEGACY_ADMIN_KEY` | `enabled` when `ADMIN_IMPORT_KEY` is set, else `disabled` | Set `disabled` to reject all `x-admin-key` requests with `401 legacy_key_disabled` (Bearer JWT only). When `enabled`, legacy key receives `Deprecation: true` and cannot access IAM/tenant/audit/config routes. |

