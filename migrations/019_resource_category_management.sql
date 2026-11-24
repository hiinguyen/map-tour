-- Mở rộng quản lý danh mục tài nguyên du lịch cho Module 4.3:
--   * Bổ sung các cột quản trị vào bảng tourism_resource_categories:
--     is_active, is_selectable, origin ('standard' cho 49 nút chuẩn có sẵn, mặc định 'admin'
--     cho nút mới), revision (khoá lạc quan), created_at, updated_at + trigger set_updated_at().
--   * Thay ràng buộc cấp level = số phân đoạn của mã bằng level BETWEEN 1 AND 6 (giữ nguyên
--     ràng buộc (level = 1) <=> (parent_code IS NULL) và định dạng mã) để hỗ trợ đổi cha
--     nhưng giữ ổn định mã danh mục.
--   * Tạo bảng tourism_resource_category_events lưu lịch sử thay đổi danh mục (chỉ thêm).
--
-- Vì sao mở rộng (expand-only):
--   Không sửa/xoá dữ liệu 49 nút chuẩn từ migration 018 hay dữ liệu gán hồ sơ khảo sát trong
--   survey_record_categories. Ngừng sử dụng là trạng thái mềm (is_active = false), không xoá
--   vĩnh viễn danh mục.
--
-- Bất biến:
--   * tourism_resource_categories.is_active mặc định true
--   * tourism_resource_categories.is_selectable mặc định true (chỉ có nghĩa với mục lá)
--   * tourism_resource_categories.origin thuộc ('standard', 'admin'); 49 nút có sẵn đặt 'standard',
--     nút thêm mới mặc định 'admin'
--   * tourism_resource_categories.revision > 0, mặc định 1
--   * tourism_resource_categories.level thuộc 1..6; (level = 1) <=> (parent_code IS NULL)
--   * tourism_resource_categories.code vẫn khớp '^[1-9](\.[1-9][0-9]?)*$'
--   * tourism_resource_category_events.action thuộc ('created', 'updated', 'moved', 'deactivated', 'reactivated')
--   * tourism_resource_category_events.actor = 'admin'
--   * tourism_resource_category_events.before và after (khi khác NULL) luôn là JSON object
--
-- Expand-only: không sửa/xoá dữ liệu hiện có.
-- Idempotent: ADD COLUMN IF NOT EXISTS, khối DO kiểm tra cột origin trước khi thêm,
-- DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT, CREATE TABLE/INDEX IF NOT EXISTS,
-- DROP TRIGGER IF EXISTS + CREATE TRIGGER, COMMENT ON.

BEGIN;

-- ============================================================
-- 1. Mở rộng cột quản trị trên bảng tourism_resource_categories
-- ============================================================
ALTER TABLE tourism_resource_categories
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

ALTER TABLE tourism_resource_categories
  ADD COLUMN IF NOT EXISTS is_selectable boolean NOT NULL DEFAULT true;

-- Thêm cột origin lần đầu với DEFAULT 'standard' để đánh dấu toàn bộ 49 nút có sẵn
-- (từ migration 018) mà không cần câu lệnh UPDATE, sau đó chuyển DEFAULT sang 'admin'
-- cho các nút do quản trị thêm mới. Chạy lại migration không làm thay đổi dữ liệu đã có.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'tourism_resource_categories'
       AND column_name = 'origin'
  ) THEN
    ALTER TABLE tourism_resource_categories
      ADD COLUMN origin text NOT NULL DEFAULT 'standard';
  END IF;
END $$;

ALTER TABLE tourism_resource_categories
  ALTER COLUMN origin SET DEFAULT 'admin';

ALTER TABLE tourism_resource_categories
  ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;

ALTER TABLE tourism_resource_categories
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE tourism_resource_categories
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- ============================================================
-- 2. Cập nhật ràng buộc CHECK và trigger updated_at
-- ============================================================
ALTER TABLE tourism_resource_categories
  DROP CONSTRAINT IF EXISTS chk_tourism_resource_categories_level;
ALTER TABLE tourism_resource_categories
  ADD CONSTRAINT chk_tourism_resource_categories_level CHECK (
    level BETWEEN 1 AND 6
  );

ALTER TABLE tourism_resource_categories
  DROP CONSTRAINT IF EXISTS chk_tourism_resource_categories_origin;
ALTER TABLE tourism_resource_categories
  ADD CONSTRAINT chk_tourism_resource_categories_origin CHECK (
    origin IN ('standard', 'admin')
  );

ALTER TABLE tourism_resource_categories
  DROP CONSTRAINT IF EXISTS chk_tourism_resource_categories_revision;
ALTER TABLE tourism_resource_categories
  ADD CONSTRAINT chk_tourism_resource_categories_revision CHECK (
    revision > 0
  );

DROP TRIGGER IF EXISTS trg_tourism_resource_categories_updated_at ON tourism_resource_categories;
CREATE TRIGGER trg_tourism_resource_categories_updated_at
  BEFORE UPDATE ON tourism_resource_categories
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON COLUMN tourism_resource_categories.is_active IS
  'Trạng thái hoạt động (ngừng sử dụng mềm khi false; không xoá vĩnh viễn).';

COMMENT ON COLUMN tourism_resource_categories.is_selectable IS
  'Cho phép chọn khi gán mới (chỉ có nghĩa với mục lá; mục hiệu lực cần đồng thời is_leaf, is_active, is_selectable và mọi tổ tiên is_active).';

COMMENT ON COLUMN tourism_resource_categories.origin IS
  'Nguồn gốc danh mục: standard (49 nút chuẩn từ migration 018, khoá tên và cha) hoặc admin (do quản trị thêm).';

COMMENT ON COLUMN tourism_resource_categories.revision IS
  'Số phiên bản phục vụ kiểm soát đồng thời lạc quan (optimistic locking), tăng mỗi lần thay đổi.';

-- ============================================================
-- 3. Bảng tourism_resource_category_events — lịch sử thay đổi danh mục
-- ============================================================
CREATE TABLE IF NOT EXISTS tourism_resource_category_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_code text NOT NULL REFERENCES tourism_resource_categories (code),
  action        text NOT NULL,
  actor         text NOT NULL DEFAULT 'admin',
  request_id    text,
  before        jsonb,
  after         jsonb,
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_tourism_resource_category_events_action CHECK (
    action IN ('created', 'updated', 'moved', 'deactivated', 'reactivated')
  ),
  CONSTRAINT chk_tourism_resource_category_events_actor CHECK (
    actor IN ('admin')
  ),
  CONSTRAINT chk_tourism_resource_category_events_before_object CHECK (
    before IS NULL OR jsonb_typeof(before) = 'object'
  ),
  CONSTRAINT chk_tourism_resource_category_events_after_object CHECK (
    after IS NULL OR jsonb_typeof(after) = 'object'
  )
);

CREATE INDEX IF NOT EXISTS idx_tourism_resource_category_events_code_created_at
  ON tourism_resource_category_events (category_code, created_at DESC);

COMMENT ON TABLE tourism_resource_category_events IS
  'Nhật ký lịch sử thay đổi danh mục tài nguyên du lịch (Module 4.3, chỉ thêm). KHÔNG phải dữ liệu công khai.';

COMMENT ON COLUMN tourism_resource_category_events.actor IS
  'Người thao tác (hiện chỉ dùng khoá quản trị chung: admin).';

COMMENT ON COLUMN tourism_resource_category_events.request_id IS
  'Mã phiên thao tác từ header x-request-id (hoặc UUID tự sinh nếu không có).';

COMMENT ON COLUMN tourism_resource_category_events.before IS
  'Giá trị các trường bị thay đổi trước thao tác (JSON object).';

COMMENT ON COLUMN tourism_resource_category_events.after IS
  'Giá trị các trường bị thay đổi sau thao tác (JSON object).';

COMMIT;
