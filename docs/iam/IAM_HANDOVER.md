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
