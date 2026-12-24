-- Bổ sung bảng survey_records cho phân hệ 4.1 (biểu mẫu khảo sát 4.1.1–4.1.5)
-- và mở rộng CHECK constraint của bảng media để chứa tệp minh chứng hồ sơ khảo sát.
--
-- Vì sao tách riêng:
--   Hồ sơ khảo sát thô cần lưu độc lập với dữ liệu đã biên tập (villages, sites,
--   heritage_buildings, intangible_heritage_items, craft_products) và chỉ liên kết
--   tuỳ chọn tới chúng, tránh ghi đè dữ liệu biên tập đang hiển thị công khai.
--
-- Bất biến:
--   * media.owner_entity_type giữ toàn bộ giá trị cũ, bổ sung 'survey_records'
--   * media.kind giữ toàn bộ giá trị cũ, bổ sung 'tai_lieu'
--   * survey_records.form_key thuộc ('kien_truc', 'my_thuat', 'phi_vat_the', 'canh_quan', 'san_pham')
--   * survey_records.title (sau khi btrim) dài từ 1 đến 200 ký tự
--   * survey_records.status thuộc ('draft', 'submitted')
--   * (status = 'submitted') <=> (submitted_at IS NOT NULL)
--   * answers và restricted_answers luôn là JSON object
--   * revision > 0
--   * village_id dùng ON DELETE RESTRICT (không làm mất hồ sơ khi xoá làng — OPEN-04)
--   * 4 cột linked_* dùng ON DELETE SET NULL
--
-- Expand-only: không sửa/xoá dữ liệu cũ.
-- Idempotent: DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT, CREATE TABLE/INDEX IF NOT EXISTS,
-- DROP TRIGGER IF EXISTS + CREATE TRIGGER, COMMENT ON.

BEGIN;

-- ============================================================
-- 1. Mở rộng ràng buộc CHECK trên bảng media
-- ============================================================
ALTER TABLE media DROP CONSTRAINT IF EXISTS media_owner_entity_type_check;
ALTER TABLE media ADD CONSTRAINT media_owner_entity_type_check CHECK (
  owner_entity_type IN (
    'villages', 'sites', 'heritage_buildings', 'history_stories',
    'decorative_art_items', 'intangible_heritage_items', 'craft_products',
    'survey_records'
  )
);

ALTER TABLE media DROP CONSTRAINT IF EXISTS media_kind_check;
ALTER TABLE media ADD CONSTRAINT media_kind_check CHECK (
  kind IN ('anh', 'ban_ve', 'panorama', 'video', 'tai_lieu')
);

-- ============================================================
-- 2. Bảng survey_records — hồ sơ khảo sát phân hệ 4.1
-- ============================================================
CREATE TABLE IF NOT EXISTS survey_records (
  id                                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_key                            text NOT NULL,
  form_version                        text NOT NULL,
  village_id                          uuid NOT NULL REFERENCES villages (id) ON DELETE RESTRICT,
  title                               text NOT NULL,
  status                              text NOT NULL DEFAULT 'draft',
  answers                             jsonb NOT NULL DEFAULT '{}'::jsonb,
  restricted_answers                  jsonb NOT NULL DEFAULT '{}'::jsonb,
  linked_heritage_building_id         uuid REFERENCES heritage_buildings (id) ON DELETE SET NULL,
  linked_site_id                      uuid REFERENCES sites (id) ON DELETE SET NULL,
  linked_intangible_heritage_item_id  uuid REFERENCES intangible_heritage_items (id) ON DELETE SET NULL,
  linked_craft_product_id             uuid REFERENCES craft_products (id) ON DELETE SET NULL,
  revision                            integer NOT NULL DEFAULT 1,
  submitted_at                        timestamptz,
  created_at                          timestamptz NOT NULL DEFAULT now(),
  updated_at                          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_survey_records_form_key CHECK (
    form_key IN ('kien_truc', 'my_thuat', 'phi_vat_the', 'canh_quan', 'san_pham')
  ),
  CONSTRAINT chk_survey_records_title CHECK (
    char_length(btrim(title, E' \t\n\r')) BETWEEN 1 AND 200
  ),
  CONSTRAINT chk_survey_records_status CHECK (
    status IN ('draft', 'submitted')
  ),
  CONSTRAINT chk_survey_records_answers_object CHECK (
    jsonb_typeof(answers) = 'object'
  ),
  CONSTRAINT chk_survey_records_restricted_answers_object CHECK (
    jsonb_typeof(restricted_answers) = 'object'
  ),
  CONSTRAINT chk_survey_records_revision CHECK (
    revision > 0
  ),
  CONSTRAINT chk_survey_records_submitted_at CHECK (
    (status = 'submitted') = (submitted_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_survey_records_village_id
  ON survey_records (village_id);

CREATE INDEX IF NOT EXISTS idx_survey_records_form_key_status
  ON survey_records (form_key, status);

DROP TRIGGER IF EXISTS trg_survey_records_updated_at ON survey_records;
CREATE TRIGGER trg_survey_records_updated_at
  BEFORE UPDATE ON survey_records
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE survey_records IS
  'Hồ sơ khảo sát thô phân hệ 4.1 (biểu mẫu 4.1.1–4.1.5), tách khỏi dữ liệu đã biên tập và chỉ liên kết tuỳ chọn.';

COMMENT ON COLUMN survey_records.answers IS
  'Câu trả lời khảo sát không thuộc nhóm nhạy cảm, dạng JSON object, khoá theo định nghĩa biểu mẫu ở server. KHÔNG phải dữ liệu công khai: hồ sơ chỉ truy cập qua API quản trị.';

COMMENT ON COLUMN survey_records.restricted_answers IS
  'Câu trả lời nhạy cảm (thông tin người cung cấp thông tin, chủ sở hữu, doanh thu, tăng trưởng, tiêu thụ...) dạng JSON object, tách riêng khỏi answers.';

COMMENT ON COLUMN survey_records.revision IS
  'Số phiên bản phục vụ kiểm soát đồng thời lạc quan (optimistic locking), tăng mỗi lần cập nhật.';

COMMIT;
