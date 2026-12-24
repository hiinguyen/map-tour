-- Bổ sung hạ tầng định danh, phiên đăng nhập, tenant, hồ sơ quyền quản trị và nhật ký kiểm toán
-- bất biến cho phân hệ Quản lý người dùng & IAM (AT-IAM-01).
--
-- Thiết kế tham chiếu:
--   * docs/iam/IAM_REQUIREMENTS_AND_DESIGN.md §5
--   * docs/iam/ROLE_PERMISSION_MATRIX.md §4
--
-- Expand-only: không sửa/xoá bảng hay dữ liệu từ migration 001..021.
-- Idempotent: CREATE TABLE/INDEX IF NOT EXISTS, ADD COLUMN IF NOT EXISTS,
-- DROP TRIGGER IF EXISTS + CREATE TRIGGER, INSERT ... ON CONFLICT DO NOTHING.

BEGIN;

-- ============================================================
-- 1. users — định danh người dùng
-- ============================================================
CREATE TABLE IF NOT EXISTS users (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                text NOT NULL,
  email_normalized     text NOT NULL UNIQUE,
  full_name            text NOT NULL,
  phone                text,
  password_hash        text NOT NULL,
  status               text NOT NULL DEFAULT 'active',
  status_reason        text,
  failed_login_count   integer NOT NULL DEFAULT 0,
  locked_until         timestamptz,
  password_changed_at  timestamptz NOT NULL DEFAULT now(),
  last_login_at        timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  revision             integer NOT NULL DEFAULT 1,
  CONSTRAINT chk_users_email CHECK (
    char_length(btrim(email, E' \t\n\r')) BETWEEN 3 AND 254
  ),
  CONSTRAINT chk_users_email_normalized CHECK (
    email_normalized = lower(btrim(email_normalized, E' \t\n\r'))
    AND char_length(email_normalized) BETWEEN 3 AND 254
  ),
  CONSTRAINT chk_users_full_name CHECK (
    char_length(btrim(full_name, E' \t\n\r')) BETWEEN 1 AND 120
  ),
  CONSTRAINT chk_users_phone CHECK (
    phone IS NULL OR char_length(btrim(phone, E' \t\n\r')) BETWEEN 1 AND 32
  ),
  CONSTRAINT chk_users_password_hash CHECK (
    char_length(password_hash) > 0
  ),
  CONSTRAINT chk_users_status CHECK (
    status IN ('active', 'locked', 'deactivated')
  ),
  CONSTRAINT chk_users_failed_login_count CHECK (
    failed_login_count >= 0
  ),
  CONSTRAINT chk_users_revision CHECK (
    revision > 0
  )
);

CREATE INDEX IF NOT EXISTS idx_users_status
  ON users (status);

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE users IS
  'Định danh tài khoản người dùng (IAM). Mỗi người một tài khoản; email_normalized duy nhất không phân biệt hoa thường.';

-- ============================================================
-- 2. user_roles — vai trò nghiệp vụ gắn trực tiếp
-- ============================================================
CREATE TABLE IF NOT EXISTS user_roles (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role_code     text NOT NULL,
  village_id    uuid REFERENCES villages (id) ON DELETE RESTRICT,
  verification  text NOT NULL DEFAULT 'self_declared',
  status        text NOT NULL DEFAULT 'active',
  granted_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  granted_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  revoked_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT chk_user_roles_role_code CHECK (
    role_code IN ('ROLE_TOURIST', 'ROLE_RESIDENT', 'ROLE_GOV_OFFICER')
  ),
  CONSTRAINT chk_user_roles_resident_village CHECK (
    role_code <> 'ROLE_RESIDENT' OR village_id IS NOT NULL
  ),
  CONSTRAINT chk_user_roles_verification CHECK (
    char_length(btrim(verification, E' \t\n\r')) BETWEEN 1 AND 64
  ),
  CONSTRAINT chk_user_roles_status CHECK (
    status IN ('active', 'revoked')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_roles_active
  ON user_roles (user_id, role_code)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_user_roles_user_status
  ON user_roles (user_id, status);

COMMENT ON TABLE user_roles IS
  'Vai trò nghiệp vụ trực tiếp (ROLE_TOURIST, ROLE_RESIDENT, ROLE_GOV_OFFICER). ROLE_MERCHANT và ROLE_TOUR_OPERATOR được suy ra từ tenant_memberships.';

-- ============================================================
-- 3. admin_profiles & admin_profile_permissions
-- ============================================================
CREATE TABLE IF NOT EXISTS admin_profiles (
  code         text PRIMARY KEY,
  name         text NOT NULL,
  description  text NOT NULL DEFAULT '',
  is_system    boolean NOT NULL DEFAULT false,
  status       text NOT NULL DEFAULT 'active',
  revision     integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_admin_profiles_code CHECK (
    code ~ '^[A-Z][A-Z0-9_]{1,63}$'
  ),
  CONSTRAINT chk_admin_profiles_name CHECK (
    char_length(btrim(name, E' \t\n\r')) BETWEEN 1 AND 120
  ),
  CONSTRAINT chk_admin_profiles_status CHECK (
    status IN ('active', 'archived')
  ),
  CONSTRAINT chk_admin_profiles_revision CHECK (
    revision > 0
  )
);

DROP TRIGGER IF EXISTS trg_admin_profiles_updated_at ON admin_profiles;
CREATE TRIGGER trg_admin_profiles_updated_at
  BEFORE UPDATE ON admin_profiles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS admin_profile_permissions (
  profile_code  text NOT NULL REFERENCES admin_profiles (code) ON DELETE CASCADE,
  permission    text NOT NULL,
  PRIMARY KEY (profile_code, permission),
  CONSTRAINT chk_admin_profile_permissions_code CHECK (
    char_length(btrim(permission, E' \t\n\r')) BETWEEN 3 AND 64
  )
);

-- ============================================================
-- 4. admin_grants — cấp hồ sơ quyền quản trị kèm phạm vi dữ liệu
-- ============================================================
CREATE TABLE IF NOT EXISTS admin_grants (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  profile_code       text NOT NULL REFERENCES admin_profiles (code) ON DELETE RESTRICT,
  scope_type         text NOT NULL,
  scope_village_ids  uuid[] NOT NULL DEFAULT '{}'::uuid[],
  status             text NOT NULL DEFAULT 'active',
  granted_by         uuid REFERENCES users (id) ON DELETE SET NULL,
  granted_at         timestamptz NOT NULL DEFAULT now(),
  revoked_by         uuid REFERENCES users (id) ON DELETE SET NULL,
  revoked_at         timestamptz,
  reason             text,
  CONSTRAINT chk_admin_grants_scope_type CHECK (
    scope_type IN ('global', 'village')
  ),
  CONSTRAINT chk_admin_grants_scope_villages CHECK (
    (scope_type = 'global' AND cardinality(scope_village_ids) = 0)
    OR (scope_type = 'village' AND cardinality(scope_village_ids) >= 1)
  ),
  CONSTRAINT chk_admin_grants_status CHECK (
    status IN ('active', 'revoked')
  )
);

CREATE INDEX IF NOT EXISTS idx_admin_grants_user_status
  ON admin_grants (user_id, status);

CREATE INDEX IF NOT EXISTS idx_admin_grants_profile_status
  ON admin_grants (profile_code, status);

-- ============================================================
-- 5. tenants & tenant_memberships
-- ============================================================
CREATE TABLE IF NOT EXISTS tenants (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind           text NOT NULL,
  name           text NOT NULL,
  village_id     uuid REFERENCES villages (id) ON DELETE RESTRICT,
  contact        text,
  status         text NOT NULL DEFAULT 'pending',
  decision_note  text,
  decided_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at     timestamptz,
  created_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  revision       integer NOT NULL DEFAULT 1,
  CONSTRAINT chk_tenants_kind CHECK (
    kind IN ('merchant', 'tour_operator')
  ),
  CONSTRAINT chk_tenants_name CHECK (
    char_length(btrim(name, E' \t\n\r')) BETWEEN 1 AND 200
  ),
  CONSTRAINT chk_tenants_contact CHECK (
    contact IS NULL OR char_length(contact) <= 500
  ),
  CONSTRAINT chk_tenants_status CHECK (
    status IN ('pending', 'active', 'rejected', 'suspended')
  ),
  CONSTRAINT chk_tenants_revision CHECK (
    revision > 0
  )
);

CREATE INDEX IF NOT EXISTS idx_tenants_status_kind
  ON tenants (status, kind);

DROP TRIGGER IF EXISTS trg_tenants_updated_at ON tenants;
CREATE TRIGGER trg_tenants_updated_at
  BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS tenant_memberships (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  member_role  text NOT NULL,
  status       text NOT NULL DEFAULT 'active',
  invited_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  joined_at    timestamptz NOT NULL DEFAULT now(),
  revoked_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_tenant_memberships_role CHECK (
    member_role IN ('owner', 'manager', 'collaborator')
  ),
  CONSTRAINT chk_tenant_memberships_status CHECK (
    status IN ('pending', 'active', 'revoked')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_memberships_live
  ON tenant_memberships (tenant_id, user_id)
  WHERE status IN ('pending', 'active');

CREATE INDEX IF NOT EXISTS idx_tenant_memberships_user_status
  ON tenant_memberships (user_id, status);

DROP TRIGGER IF EXISTS trg_tenant_memberships_updated_at ON tenant_memberships;
CREATE TRIGGER trg_tenant_memberships_updated_at
  BEFORE UPDATE ON tenant_memberships
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- 6. auth_sessions — phiên đăng nhập & xoay vòng refresh token
-- ============================================================
CREATE TABLE IF NOT EXISTS auth_sessions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  refresh_token_hash   char(64) NOT NULL UNIQUE,
  family_id            uuid NOT NULL,
  status               text NOT NULL DEFAULT 'active',
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_used_at         timestamptz NOT NULL DEFAULT now(),
  idle_expires_at      timestamptz NOT NULL,
  absolute_expires_at  timestamptz NOT NULL,
  revoked_at           timestamptz,
  revoked_reason       text,
  revoked_by           uuid REFERENCES users (id) ON DELETE SET NULL,
  ip                   text,
  user_agent           text,
  CONSTRAINT chk_auth_sessions_refresh_hash CHECK (
    refresh_token_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT chk_auth_sessions_status CHECK (
    status IN ('active', 'revoked', 'rotated')
  )
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_status
  ON auth_sessions (user_id, status);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_family_id
  ON auth_sessions (family_id);

-- ============================================================
-- 7. iam_audit_events — nhật ký kiểm toán bất biến (append-only)
-- ============================================================
CREATE TABLE IF NOT EXISTS iam_audit_events (
  id              bigserial PRIMARY KEY,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  actor_user_id   uuid,
  actor_kind      text NOT NULL,
  actor_label     text,
  action          text NOT NULL,
  target_type     text,
  target_id       text,
  outcome         text NOT NULL,
  http_method     text,
  route           text,
  status_code     integer,
  correlation_id  text,
  ip              text,
  before          jsonb,
  after           jsonb,
  detail          jsonb,
  CONSTRAINT chk_iam_audit_events_actor_kind CHECK (
    actor_kind IN ('user', 'legacy_key', 'anonymous', 'system')
  ),
  CONSTRAINT chk_iam_audit_events_outcome CHECK (
    outcome IN ('success', 'denied', 'failed')
  )
);

CREATE INDEX IF NOT EXISTS idx_iam_audit_events_occurred_at
  ON iam_audit_events (occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_iam_audit_events_actor_user_id
  ON iam_audit_events (actor_user_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_iam_audit_events_action
  ON iam_audit_events (action, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_iam_audit_events_correlation_id
  ON iam_audit_events (correlation_id);

CREATE OR REPLACE FUNCTION prevent_iam_audit_events_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'iam_audit_events is append-only (% is forbidden)', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_iam_audit_events_no_update_delete ON iam_audit_events;
CREATE TRIGGER trg_iam_audit_events_no_update_delete
  BEFORE UPDATE OR DELETE ON iam_audit_events
  FOR EACH ROW EXECUTE FUNCTION prevent_iam_audit_events_mutation();

DROP TRIGGER IF EXISTS trg_iam_audit_events_no_truncate ON iam_audit_events;
CREATE TRIGGER trg_iam_audit_events_no_truncate
  BEFORE TRUNCATE ON iam_audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_iam_audit_events_mutation();

COMMENT ON TABLE iam_audit_events IS
  'Nhật ký kiểm toán IAM bất biến (append-only). Mọi thao tác UPDATE, DELETE, TRUNCATE đều bị trigger từ chối.';

-- ============================================================
-- 8. Liên kết đóng góp 4.1 với tài khoản đăng nhập
-- ============================================================
ALTER TABLE survey_records
  ADD COLUMN IF NOT EXISTS contributor_user_id uuid REFERENCES users (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_survey_records_contributor_user_id
  ON survey_records (contributor_user_id)
  WHERE contributor_user_id IS NOT NULL;

COMMENT ON COLUMN survey_records.contributor_user_id IS
  'ID tài khoản người dùng đã đăng nhập khi gửi đóng góp (dùng cho phạm vi V-own /users/me/contributions).';

-- ============================================================
-- 9. Seed 5 hồ sơ quản trị hệ thống & quyền theo ROLE_PERMISSION_MATRIX §4
-- ============================================================
INSERT INTO admin_profiles (code, name, description, is_system, status)
VALUES
  (
    'OWNER',
    'Chủ sở hữu hệ thống',
    'Toàn quyền quản trị hệ thống, quản lý tài khoản quản trị, cấp/thu hồi grant và quản lý hồ sơ quyền.',
    true,
    'active'
  ),
  (
    'SYSTEM_ADMIN',
    'Quản trị hệ thống',
    'Quản lý tài khoản không phải quản trị, vai trò nghiệp vụ, tenant, danh mục dùng chung, cấu hình và nhật ký.',
    true,
    'active'
  ),
  (
    'CONTENT_MODERATOR',
    'Kiểm duyệt nội dung',
    'Xem và phê duyệt đóng góp 4.1, xác minh/trả lại/lưu trữ tài nguyên và media.',
    true,
    'active'
  ),
  (
    'DATA_EDITOR',
    'Biên tập dữ liệu',
    'Tạo, chỉnh sửa dữ liệu làng, điểm, công trình, tài nguyên, media và nhập/xuất dữ liệu.',
    true,
    'active'
  ),
  (
    'DATA_AI_OPERATOR',
    'Vận hành dữ liệu & AI',
    'Quản lý dataset và mô hình AI (dự phòng theo SRS UC-ADM-09/10).',
    true,
    'active'
  )
ON CONFLICT (code) DO NOTHING;

INSERT INTO admin_profile_permissions (profile_code, permission)
VALUES
  -- OWNER
  ('OWNER', 'village.V'),
  ('OWNER', 'village.C'),
  ('OWNER', 'village.U'),
  ('OWNER', 'village.A'),
  ('OWNER', 'resource.V'),
  ('OWNER', 'resource.C'),
  ('OWNER', 'resource.U'),
  ('OWNER', 'resource.A'),
  ('OWNER', 'resource.P'),
  ('OWNER', 'resource.E'),
  ('OWNER', 'media.V'),
  ('OWNER', 'media.C'),
  ('OWNER', 'media.U'),
  ('OWNER', 'media.A'),
  ('OWNER', 'media.P'),
  ('OWNER', 'contribution.V'),
  ('OWNER', 'contribution.U'),
  ('OWNER', 'contribution.A'),
  ('OWNER', 'category.V'),
  ('OWNER', 'category.C'),
  ('OWNER', 'category.U'),
  ('OWNER', 'iam_user.V'),
  ('OWNER', 'iam_user.U'),
  ('OWNER', 'iam_user.U_admin'),
  ('OWNER', 'iam_role.V'),
  ('OWNER', 'iam_role.U'),
  ('OWNER', 'iam_grant.V'),
  ('OWNER', 'iam_grant.C'),
  ('OWNER', 'iam_grant.U'),
  ('OWNER', 'iam_profile.V'),
  ('OWNER', 'iam_profile.C'),
  ('OWNER', 'iam_profile.U'),
  ('OWNER', 'tenant.V'),
  ('OWNER', 'tenant.A'),
  ('OWNER', 'tenant.U'),
  ('OWNER', 'audit.V'),
  ('OWNER', 'config.V'),
  ('OWNER', 'config.C'),
  ('OWNER', 'config.U'),
  ('OWNER', 'api_catalog.V'),
  ('OWNER', 'dataset.V'),
  ('OWNER', 'dataset.C'),
  ('OWNER', 'dataset.U'),
  ('OWNER', 'ai_model.V'),
  ('OWNER', 'ai_model.C'),
  ('OWNER', 'ai_model.U'),

  -- SYSTEM_ADMIN
  ('SYSTEM_ADMIN', 'village.V'),
  ('SYSTEM_ADMIN', 'resource.V'),
  ('SYSTEM_ADMIN', 'media.V'),
  ('SYSTEM_ADMIN', 'contribution.V'),
  ('SYSTEM_ADMIN', 'category.V'),
  ('SYSTEM_ADMIN', 'category.C'),
  ('SYSTEM_ADMIN', 'category.U'),
  ('SYSTEM_ADMIN', 'iam_user.V'),
  ('SYSTEM_ADMIN', 'iam_user.U'),
  ('SYSTEM_ADMIN', 'iam_role.V'),
  ('SYSTEM_ADMIN', 'iam_role.U'),
  ('SYSTEM_ADMIN', 'iam_grant.V'),
  ('SYSTEM_ADMIN', 'iam_profile.V'),
  ('SYSTEM_ADMIN', 'tenant.V'),
  ('SYSTEM_ADMIN', 'tenant.A'),
  ('SYSTEM_ADMIN', 'tenant.U'),
  ('SYSTEM_ADMIN', 'audit.V'),
  ('SYSTEM_ADMIN', 'config.V'),
  ('SYSTEM_ADMIN', 'config.C'),
  ('SYSTEM_ADMIN', 'config.U'),
  ('SYSTEM_ADMIN', 'api_catalog.V'),

  -- CONTENT_MODERATOR
  ('CONTENT_MODERATOR', 'village.V'),
  ('CONTENT_MODERATOR', 'resource.V'),
  ('CONTENT_MODERATOR', 'resource.A'),
  ('CONTENT_MODERATOR', 'media.V'),
  ('CONTENT_MODERATOR', 'media.A'),
  ('CONTENT_MODERATOR', 'contribution.V'),
  ('CONTENT_MODERATOR', 'contribution.A'),
  ('CONTENT_MODERATOR', 'category.V'),
  ('CONTENT_MODERATOR', 'api_catalog.V'),

  -- DATA_EDITOR
  ('DATA_EDITOR', 'village.V'),
  ('DATA_EDITOR', 'village.C'),
  ('DATA_EDITOR', 'village.U'),
  ('DATA_EDITOR', 'resource.V'),
  ('DATA_EDITOR', 'resource.C'),
  ('DATA_EDITOR', 'resource.U'),
  ('DATA_EDITOR', 'resource.E'),
  ('DATA_EDITOR', 'media.V'),
  ('DATA_EDITOR', 'media.C'),
  ('DATA_EDITOR', 'media.U'),
  ('DATA_EDITOR', 'contribution.V'),
  ('DATA_EDITOR', 'contribution.U'),
  ('DATA_EDITOR', 'category.V'),
  ('DATA_EDITOR', 'api_catalog.V'),

  -- DATA_AI_OPERATOR
  ('DATA_AI_OPERATOR', 'dataset.V'),
  ('DATA_AI_OPERATOR', 'dataset.C'),
  ('DATA_AI_OPERATOR', 'dataset.U'),
  ('DATA_AI_OPERATOR', 'ai_model.V'),
  ('DATA_AI_OPERATOR', 'ai_model.C'),
  ('DATA_AI_OPERATOR', 'ai_model.U')
ON CONFLICT (profile_code, permission) DO NOTHING;

COMMIT;
