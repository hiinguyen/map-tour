-- Mở rộng bảng survey_records và bổ sung bảng nhật ký survey_record_events
-- theo CR-01: người dân/khách tự tạo và gửi hồ sơ khảo sát công khai bằng mã
-- tiếp tục bí mật; quản trị duyệt, chỉnh sửa hồ sơ chờ duyệt và ghi nhật ký.
--
-- Vì sao mở rộng (expand-only):
--   Hồ sơ hiện có (do quản trị tạo trước CR-01) giữ nguyên source = 'admin',
--   trạng thái draft/submitted và không bị sửa hay xoá dữ liệu.
--
-- Bất biến:
--   * survey_records.source thuộc ('admin', 'public'), mặc định 'admin'
--   * contributor_name (khi khác NULL) sau khi btrim dài 1..120 ký tự
--   * contributor_contact (khi khác NULL) dài <= 200 ký tự
--   * source = 'public' => contributor_name, consent_at, access_token_hash NOT NULL
--   * access_token_hash (khi khác NULL) là chuỗi SHA-256 hex 64 ký tự thường và duy nhất
--   * review_note (khi khác NULL) dài <= 2000 ký tự
--   * status thuộc ('draft', 'submitted', 'returned', 'approved', 'rejected')
--   * (status = 'draft') <=> (submitted_at IS NULL)
--   * status thuộc ('approved', 'rejected') => reviewed_at NOT NULL
--   * status thuộc ('returned', 'rejected') => review_note NOT NULL và không rỗng
--   * survey_record_events lưu nhật ký thao tác và bản chụp lúc gửi (snapshot)
--
-- Expand-only: không sửa/xoá dữ liệu cũ.
-- Idempotent: ADD COLUMN IF NOT EXISTS, DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT,
-- CREATE TABLE/INDEX IF NOT EXISTS, COMMENT ON.

BEGIN;

-- ============================================================
-- 1. Mở rộng cột trên bảng survey_records
-- ============================================================
ALTER TABLE survey_records ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'admin';
ALTER TABLE survey_records ADD COLUMN IF NOT EXISTS contributor_name text;
ALTER TABLE survey_records ADD COLUMN IF NOT EXISTS contributor_contact text;
ALTER TABLE survey_records ADD COLUMN IF NOT EXISTS consent_at timestamptz;
ALTER TABLE survey_records ADD COLUMN IF NOT EXISTS access_token_hash text;
ALTER TABLE survey_records ADD COLUMN IF NOT EXISTS review_note text;
ALTER TABLE survey_records ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;

-- ============================================================
-- 2. Ràng buộc CHECK mới & cập nhật CHECK trạng thái trên survey_records
-- ============================================================
ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_source;
ALTER TABLE survey_records ADD CONSTRAINT chk_survey_records_source CHECK (
  source IN ('admin', 'public')
);

ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_contributor_name;
ALTER TABLE survey_records ADD CONSTRAINT chk_survey_records_contributor_name CHECK (
  contributor_name IS NULL OR char_length(btrim(contributor_name, E' \t\n\r')) BETWEEN 1 AND 120
);

ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_contributor_contact;
ALTER TABLE survey_records ADD CONSTRAINT chk_survey_records_contributor_contact CHECK (
  contributor_contact IS NULL OR char_length(contributor_contact) <= 200
);

ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_public_contributor;
ALTER TABLE survey_records ADD CONSTRAINT chk_survey_records_public_contributor CHECK (
  source <> 'public' OR (contributor_name IS NOT NULL AND consent_at IS NOT NULL)
);

ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_access_token_hash;
ALTER TABLE survey_records ADD CONSTRAINT chk_survey_records_access_token_hash CHECK (
  access_token_hash IS NULL OR access_token_hash ~ '^[0-9a-f]{64}$'
);

ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_public_access_token;
ALTER TABLE survey_records ADD CONSTRAINT chk_survey_records_public_access_token CHECK (
  source <> 'public' OR access_token_hash IS NOT NULL
);

ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_review_note;
ALTER TABLE survey_records ADD CONSTRAINT chk_survey_records_review_note CHECK (
  review_note IS NULL OR char_length(review_note) <= 2000
);

ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_status;
ALTER TABLE survey_records ADD CONSTRAINT chk_survey_records_status CHECK (
  status IN ('draft', 'submitted', 'returned', 'approved', 'rejected')
);

ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_submitted_at;
ALTER TABLE survey_records ADD CONSTRAINT chk_survey_records_submitted_at CHECK (
  (status = 'draft') = (submitted_at IS NULL)
);

ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_reviewed_at;
ALTER TABLE survey_records ADD CONSTRAINT chk_survey_records_reviewed_at CHECK (
  status NOT IN ('approved', 'rejected') OR reviewed_at IS NOT NULL
);

ALTER TABLE survey_records DROP CONSTRAINT IF EXISTS chk_survey_records_review_note_required;
ALTER TABLE survey_records ADD CONSTRAINT chk_survey_records_review_note_required CHECK (
  status NOT IN ('returned', 'rejected')
  OR (review_note IS NOT NULL AND char_length(btrim(review_note, E' \t\n\r')) > 0)
);

-- ============================================================
-- 3. Chỉ mục mới trên survey_records
-- ============================================================
CREATE UNIQUE INDEX IF NOT EXISTS idx_survey_records_access_token_hash_unique
  ON survey_records (access_token_hash)
  WHERE access_token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_survey_records_status_submitted_at
  ON survey_records (status, submitted_at DESC);

-- ============================================================
-- 4. Chú thích cột dữ liệu không công khai trên survey_records
-- ============================================================
COMMENT ON COLUMN survey_records.source IS
  'Nguồn tạo hồ sơ (public: người dân/khách đóng góp; admin: hồ sơ quản trị tạo trước CR-01).';

COMMENT ON COLUMN survey_records.contributor_name IS
  'Tên hiển thị của người cung cấp thông tin. KHÔNG phải dữ liệu công khai: chỉ dùng cho quy trình duyệt nội bộ và chủ hồ sơ.';

COMMENT ON COLUMN survey_records.contributor_contact IS
  'Thông tin liên hệ tuỳ chọn của người cung cấp thông tin. KHÔNG phải dữ liệu công khai: không bao giờ hiển thị công khai.';

COMMENT ON COLUMN survey_records.consent_at IS
  'Thời điểm người cung cấp thông tin đồng ý cho Ban quản lý sử dụng dữ liệu. KHÔNG phải dữ liệu công khai.';

COMMENT ON COLUMN survey_records.access_token_hash IS
  'Mã băm SHA-256 (hex 64 ký tự) của mã tiếp tục bí mật. KHÔNG phải dữ liệu công khai: tuyệt đối không trả về API hay ghi log.';

COMMENT ON COLUMN survey_records.review_note IS
  'Ghi chú hoặc lý do trả lại/từ chối của quản trị viên. KHÔNG phải dữ liệu công khai.';

COMMENT ON COLUMN survey_records.reviewed_at IS
  'Thời điểm quản trị viên duyệt, trả lại hoặc từ chối hồ sơ.';

-- ============================================================
-- 5. Bảng survey_record_events — nhật ký thao tác hồ sơ khảo sát
-- ============================================================
CREATE TABLE IF NOT EXISTS survey_record_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id   uuid NOT NULL REFERENCES survey_records (id) ON DELETE CASCADE,
  action      text NOT NULL,
  actor       text NOT NULL,
  note        text,
  snapshot    jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_survey_record_events_action CHECK (
    action IN (
      'created',
      'saved',
      'submitted',
      'admin_edited',
      'returned',
      'approved',
      'rejected',
      'media_added',
      'media_removed'
    )
  ),
  CONSTRAINT chk_survey_record_events_actor CHECK (
    actor IN ('contributor', 'admin')
  ),
  CONSTRAINT chk_survey_record_events_snapshot_object CHECK (
    snapshot IS NULL OR jsonb_typeof(snapshot) = 'object'
  )
);

CREATE INDEX IF NOT EXISTS idx_survey_record_events_record_id_created_at
  ON survey_record_events (record_id, created_at);

COMMENT ON TABLE survey_record_events IS
  'Nhật ký thao tác và lịch sử duyệt hồ sơ khảo sát (CR-01). KHÔNG phải dữ liệu công khai.';

COMMENT ON COLUMN survey_record_events.snapshot IS
  'Bản chụp nội dung gốc ({answers, restricted_answers, title}) tại thời điểm người dân gửi (action = submitted). KHÔNG phải dữ liệu công khai.';

COMMIT;
