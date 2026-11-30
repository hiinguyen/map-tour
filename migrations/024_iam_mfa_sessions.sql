-- Bổ sung hạ tầng xác thực hai lớp (MFA / TOTP) cho tài khoản quản trị và
-- giới hạn vòng đời phiên quản trị cưỡng bức ở server (AT-IAM-07: IAM-OI-04, IAM-OI-05).
--
-- Expand-only trên dữ liệu hiện hữu; KHÔNG sửa migration 022 hoặc 023.
-- Idempotent: CREATE TABLE/INDEX IF NOT EXISTS, ADD COLUMN IF NOT EXISTS.
--
-- ============================================================
-- ROLLBACK (024)
-- ============================================================
-- BEGIN;
-- ALTER TABLE auth_sessions
--   DROP COLUMN IF EXISTS last_activity_at,
--   DROP COLUMN IF EXISTS privileged,
--   DROP COLUMN IF EXISTS mfa_verified_at;
-- DROP TABLE IF EXISTS auth_mfa_challenges;
-- DROP TABLE IF EXISTS user_mfa_recovery_codes;
-- DROP TABLE IF EXISTS user_mfa_factors;
-- DELETE FROM schema_migrations WHERE filename = '024_iam_mfa_sessions.sql';
-- COMMIT;

BEGIN;

-- ============================================================
-- 1. user_mfa_factors — yếu tố MFA (TOTP RFC 6238, bí mật mã hoá AES-256-GCM)
-- ============================================================
CREATE TABLE IF NOT EXISTS user_mfa_factors (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  type               text NOT NULL DEFAULT 'totp',
  secret_ciphertext  bytea NOT NULL,
  secret_iv          bytea NOT NULL,
  secret_tag         bytea NOT NULL,
  key_id             text NOT NULL,
  status             text NOT NULL DEFAULT 'pending',
  last_used_step     bigint,
  created_at         timestamptz NOT NULL DEFAULT now(),
  activated_at       timestamptz,
  revoked_at         timestamptz,
  revoked_by         uuid REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT chk_user_mfa_factors_type CHECK (
    type IN ('totp')
  ),
  CONSTRAINT chk_user_mfa_factors_iv_len CHECK (
    octet_length(secret_iv) = 12
  ),
  CONSTRAINT chk_user_mfa_factors_tag_len CHECK (
    octet_length(secret_tag) = 16
  ),
  CONSTRAINT chk_user_mfa_factors_ciphertext CHECK (
    octet_length(secret_ciphertext) > 0
  ),
  CONSTRAINT chk_user_mfa_factors_key_id CHECK (
    key_id ~ '^[0-9a-f]{8}$'
  ),
  CONSTRAINT chk_user_mfa_factors_status CHECK (
    status IN ('pending', 'active', 'revoked')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_mfa_factors_user_type_live
  ON user_mfa_factors (user_id, type)
  WHERE status IN ('pending', 'active');

CREATE INDEX IF NOT EXISTS idx_user_mfa_factors_user_status
  ON user_mfa_factors (user_id, status);

COMMENT ON TABLE user_mfa_factors IS
  'Yếu tố xác thực hai lớp (TOTP) của người dùng. Khoá bí mật được mã hoá AES-256-GCM; tối đa 1 yếu tố chưa thu hồi theo từng (user_id, type).';

-- ============================================================
-- 2. user_mfa_recovery_codes — mã khôi phục dùng một lần (SHA-256)
-- ============================================================
CREATE TABLE IF NOT EXISTS user_mfa_recovery_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  code_hash   char(64) NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_user_mfa_recovery_codes_hash CHECK (
    code_hash ~ '^[0-9a-f]{64}$'
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_mfa_recovery_codes_user_hash
  ON user_mfa_recovery_codes (user_id, code_hash);

CREATE INDEX IF NOT EXISTS idx_user_mfa_recovery_codes_user_unused
  ON user_mfa_recovery_codes (user_id)
  WHERE used_at IS NULL;

COMMENT ON TABLE user_mfa_recovery_codes IS
  'Mã khôi phục MFA dùng một lần (chỉ lưu băm SHA-256, hiển thị một lần duy nhất khi kích hoạt/tạo lại).';

-- ============================================================
-- 3. auth_mfa_challenges — phiên thách thức đăng nhập MFA ngắn hạn (5 phút)
-- ============================================================
CREATE TABLE IF NOT EXISTS auth_mfa_challenges (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  challenge_hash  char(64) NOT NULL UNIQUE,
  expires_at      timestamptz NOT NULL,
  attempts        integer NOT NULL DEFAULT 0,
  consumed_at     timestamptz,
  ip              text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_auth_mfa_challenges_hash CHECK (
    challenge_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT chk_auth_mfa_challenges_attempts CHECK (
    attempts >= 0 AND attempts <= 5
  )
);

CREATE INDEX IF NOT EXISTS idx_auth_mfa_challenges_user_expires
  ON auth_mfa_challenges (user_id, expires_at DESC);

COMMENT ON TABLE auth_mfa_challenges IS
  'Thử thách MFA ngắn hạn (tối đa 5 phút, tối đa 5 lần thử sai) giữa bước kiểm tra mật khẩu và bước cấp phiên đăng nhập.';

-- ============================================================
-- 4. auth_sessions — theo dõi xác minh MFA, cờ phiên đặc quyền & hoạt động gần nhất
-- ============================================================
ALTER TABLE auth_sessions
  ADD COLUMN IF NOT EXISTS mfa_verified_at timestamptz NULL;

ALTER TABLE auth_sessions
  ADD COLUMN IF NOT EXISTS privileged boolean NOT NULL DEFAULT false;

ALTER TABLE auth_sessions
  ADD COLUMN IF NOT EXISTS last_activity_at timestamptz NOT NULL DEFAULT now();

COMMENT ON COLUMN auth_sessions.mfa_verified_at IS
  'Thời điểm phiên đã hoàn tất xác minh MFA (TOTP hoặc mã khôi phục). NULL = phiên chưa xác minh MFA.';

COMMENT ON COLUMN auth_sessions.privileged IS
  'Cờ phiên đặc quyền (người dùng có admin grant khi tạo phiên hoặc khi hoàn tất MFA); áp dụng idle 30 phút và absolute 8 giờ.';

COMMENT ON COLUMN auth_sessions.last_activity_at IS
  'Thời điểm hoạt động API xác thực gần nhất (không cập nhật bởi /auth/refresh) để tính idle timeout cho phiên quản trị.';

COMMIT;
