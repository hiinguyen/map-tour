# IAM Handover

## Rollback 022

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

## Environment Variables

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

