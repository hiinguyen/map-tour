-- Đóng chính sách phân quyền & phạm vi quản lý IAM (AT-IAM-06):
--   * AD-02: Chuyển quyền `contribution.U` ("hiệu đính trước duyệt") từ DATA_EDITOR
--            sang CONTENT_MODERATOR; giữ nguyên OWNER và tập quyền khoá dùng chung suy ra.
--   * OI-11: Bổ sung `user_roles.scope_village_ids uuid[]` cho phạm vi địa bàn của
--            ROLE_GOV_OFFICER (nhiều làng tường minh, không có giá trị global/region),
--            backfill từ `village_id` hiện có và thêm ràng buộc CHECK.
--
-- Expand-only trên dữ liệu hiện hữu; KHÔNG sửa migration 022.
-- Idempotent: có thể chạy lại an toàn nhiều lần (ADD COLUMN IF NOT EXISTS,
-- kiểm tra pg_constraint trước khi ADD CONSTRAINT, DELETE/INSERT ON CONFLICT DO NOTHING).
--
-- ============================================================
-- ROLLBACK (023)
-- ============================================================
-- BEGIN;
-- ALTER TABLE user_roles DROP CONSTRAINT IF EXISTS chk_user_roles_gov_scope_villages;
-- UPDATE user_roles
--    SET village_id = scope_village_ids[1]
--  WHERE role_code = 'ROLE_GOV_OFFICER'
--    AND village_id IS NULL
--    AND cardinality(scope_village_ids) >= 1;
-- ALTER TABLE user_roles DROP COLUMN IF EXISTS scope_village_ids;
-- DELETE FROM admin_profile_permissions
--  WHERE profile_code = 'CONTENT_MODERATOR'
--    AND permission = 'contribution.U';
-- INSERT INTO admin_profile_permissions (profile_code, permission)
-- VALUES ('DATA_EDITOR', 'contribution.U')
-- ON CONFLICT (profile_code, permission) DO NOTHING;
-- DELETE FROM schema_migrations WHERE filename = '023_iam_policy_closure.sql';
-- COMMIT;

BEGIN;

-- ============================================================
-- 1. AD-02 — Chuyển contribution.U từ DATA_EDITOR sang CONTENT_MODERATOR
-- ============================================================
DELETE FROM admin_profile_permissions
 WHERE profile_code = 'DATA_EDITOR'
   AND permission = 'contribution.U';

INSERT INTO admin_profile_permissions (profile_code, permission)
VALUES ('CONTENT_MODERATOR', 'contribution.U')
ON CONFLICT (profile_code, permission) DO NOTHING;

-- ============================================================
-- 2. OI-11 — Phạm vi địa bàn nhiều làng cho ROLE_GOV_OFFICER
-- ============================================================
ALTER TABLE user_roles
  ADD COLUMN IF NOT EXISTS scope_village_ids uuid[] NOT NULL DEFAULT '{}'::uuid[];

-- Backfill từ village_id cho các dòng ROLE_GOV_OFFICER đã tồn tại trước 023
UPDATE user_roles
   SET scope_village_ids = ARRAY[village_id]
 WHERE role_code = 'ROLE_GOV_OFFICER'
   AND village_id IS NOT NULL
   AND cardinality(scope_village_ids) = 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_user_roles_gov_scope_villages'
       AND conrelid = 'user_roles'::regclass
  ) THEN
    ALTER TABLE user_roles
      ADD CONSTRAINT chk_user_roles_gov_scope_villages CHECK (
        role_code = 'ROLE_GOV_OFFICER' OR cardinality(scope_village_ids) = 0
      );
  END IF;
END $$;

COMMENT ON COLUMN user_roles.scope_village_ids IS
  'Danh sách ID làng nghề thuộc phạm vi quản lý tường minh của ROLE_GOV_OFFICER (OI-11). Mảng rỗng = chỉ xem dữ liệu công khai; các vai trò khác luôn là mảng rỗng.';

COMMIT;
