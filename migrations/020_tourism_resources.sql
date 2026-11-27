-- Bổ sung lớp đăng ký quản lý từng tài nguyên du lịch cụ thể cho Module 4.4:
--   * Sequence tourism_resource_code_seq sinh mã ổn định TN-000001, TN-000002, ...
--   * Bảng tourism_resources: mỗi dòng hoặc liên kết tới đúng một thực thể biên tập có sẵn
--     (sites, heritage_buildings, decorative_art_items, intangible_heritage_items, craft_products)
--     với các cột nội dung là ghi đè tuỳ chọn, hoặc là tài nguyên độc lập do quản trị tạo/nhập.
--   * Bảng tourism_resource_category_assignments: gán 1 danh mục chính và tối đa 3 danh mục phụ
--     (chỉ cho phép mục lá qua khoá ngoại ghép tới tourism_resource_categories).
--   * Bảng tourism_resource_survey_links: liên kết thủ công tới hồ sơ khảo sát 4.1 đã duyệt.
--   * Bảng tourism_resource_events: nhật ký lịch sử thay đổi tài nguyên (chỉ thêm).
--   * Mở rộng ràng buộc CHECK media.owner_entity_type thêm 'tourism_resources' (giữ toàn bộ giá trị cũ).
--
-- Vì sao mở rộng (expand-only):
--   Không sao chép hay backfill dữ liệu từ các bảng thực thể hiện có; không sửa đổi dữ liệu ở
--   villages, sites, heritage_buildings, decorative_art_items, intangible_heritage_items,
--   craft_products, survey_records, tourism_resource_categories hay media.
--
-- Bất biến:
--   * tourism_resources.code duy nhất, mặc định 'TN-' || lpad(nextval('tourism_resource_code_seq')::text, 6, '0')
--   * tourism_resources.village_id dùng ON DELETE RESTRICT
--   * tourism_resources.resource_group thuộc 6 nhóm A-3 ('kien_truc', 'my_thuat', 'phi_vat_the',
--     'canh_quan', 'san_pham', 'tu_nhien')
--   * Tối đa 1 trong 5 cột linked_* khác NULL; mỗi cột linked_* UNIQUE và ON DELETE SET NULL
--   * name IS NOT NULL hoặc có đúng 1 cột linked_* khác NULL
--   * position_lat và position_lng phải cùng NULL hoặc cùng có, trong phạm vi WGS84 (-90..90, -180..180)
--   * status thuộc ('draft', 'pending_review', 'verified', 'archived'); không có 'published'
--   * source_type thuộc ('manual', 'linked_entity', 'import'); cặp (source_name, external_ref)
--     duy nhất khi external_ref IS NOT NULL
--   * attributes luôn là JSON object; revision > 0
--   * tourism_resource_category_assignments chỉ tham chiếu mục lá (is_leaf = true), tối đa 1 mục chính/tài nguyên
--   * tourism_resource_survey_links dùng ON DELETE RESTRICT với survey_records
--   * tourism_resource_events.actor = 'admin'; before và after (nếu khác NULL) là JSON object
--   * media.owner_entity_type giữ đủ 8 giá trị của migration 016 và thêm 'tourism_resources'
--
-- Expand-only: không sửa/xoá dữ liệu hiện có.
-- Idempotent: CREATE SEQUENCE/TABLE/INDEX IF NOT EXISTS, DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT,
-- DROP TRIGGER IF EXISTS + CREATE TRIGGER, COMMENT ON.

BEGIN;

-- ============================================================
-- 1. Sequence sinh mã tài nguyên ổn định (A-5)
-- ============================================================
CREATE SEQUENCE IF NOT EXISTS tourism_resource_code_seq
  START WITH 1
  INCREMENT BY 1
  NO MINVALUE
  NO MAXVALUE
  CACHE 1;

-- ============================================================
-- 2. Bảng tourism_resources — sổ đăng ký tài nguyên du lịch (4.4)
-- ============================================================
CREATE TABLE IF NOT EXISTS tourism_resources (
  id                                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                                text NOT NULL UNIQUE DEFAULT (
                                        'TN-' || lpad(nextval('tourism_resource_code_seq')::text, 6, '0')
                                      ),
  village_id                          uuid NOT NULL REFERENCES villages (id) ON DELETE RESTRICT,
  resource_group                      text NOT NULL,
  name                                text,
  name_key                            text,
  short_description                   text,
  description                         text,
  address_text                        text,
  position_lat                        double precision,
  position_lng                        double precision,
  linked_site_id                      uuid UNIQUE REFERENCES sites (id) ON DELETE SET NULL,
  linked_heritage_building_id         uuid UNIQUE REFERENCES heritage_buildings (id) ON DELETE SET NULL,
  linked_decorative_art_item_id       uuid UNIQUE REFERENCES decorative_art_items (id) ON DELETE SET NULL,
  linked_intangible_heritage_item_id  uuid UNIQUE REFERENCES intangible_heritage_items (id) ON DELETE SET NULL,
  linked_craft_product_id             uuid UNIQUE REFERENCES craft_products (id) ON DELETE SET NULL,
  status                              text NOT NULL DEFAULT 'draft',
  archived_from_status                text,
  archive_reason                      text,
  source_type                         text NOT NULL DEFAULT 'manual',
  source_name                         text,
  source_note                         text,
  external_ref                        text,
  import_batch_id                     uuid,
  attributes                          jsonb NOT NULL DEFAULT '{}'::jsonb,
  attributes_form_version             text,
  cover_media_id                      uuid REFERENCES media (id) ON DELETE SET NULL,
  revision                            integer NOT NULL DEFAULT 1,
  created_at                          timestamptz NOT NULL DEFAULT now(),
  updated_at                          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_tourism_resources_resource_group CHECK (
    resource_group IN ('kien_truc', 'my_thuat', 'phi_vat_the', 'canh_quan', 'san_pham', 'tu_nhien')
  ),
  CONSTRAINT chk_tourism_resources_name CHECK (
    name IS NULL OR char_length(btrim(name, E' \t\n\r')) BETWEEN 1 AND 300
  ),
  CONSTRAINT chk_tourism_resources_short_description CHECK (
    short_description IS NULL OR char_length(short_description) <= 500
  ),
  CONSTRAINT chk_tourism_resources_description CHECK (
    description IS NULL OR char_length(description) <= 20000
  ),
  CONSTRAINT chk_tourism_resources_address_text CHECK (
    address_text IS NULL OR char_length(address_text) <= 500
  ),
  CONSTRAINT chk_tourism_resources_position_pair CHECK (
    (position_lat IS NULL) = (position_lng IS NULL)
  ),
  CONSTRAINT chk_tourism_resources_position_range CHECK (
    position_lat IS NULL
    OR (position_lat BETWEEN -90 AND 90 AND position_lng BETWEEN -180 AND 180)
  ),
  CONSTRAINT chk_tourism_resources_single_link CHECK (
    num_nonnulls(
      linked_site_id,
      linked_heritage_building_id,
      linked_decorative_art_item_id,
      linked_intangible_heritage_item_id,
      linked_craft_product_id
    ) <= 1
  ),
  CONSTRAINT chk_tourism_resources_name_or_link CHECK (
    name IS NOT NULL
    OR num_nonnulls(
      linked_site_id,
      linked_heritage_building_id,
      linked_decorative_art_item_id,
      linked_intangible_heritage_item_id,
      linked_craft_product_id
    ) = 1
  ),
  CONSTRAINT chk_tourism_resources_status CHECK (
    status IN ('draft', 'pending_review', 'verified', 'archived')
  ),
  CONSTRAINT chk_tourism_resources_archived_from_status CHECK (
    archived_from_status IS NULL
    OR archived_from_status IN ('draft', 'pending_review', 'verified')
  ),
  CONSTRAINT chk_tourism_resources_archive_reason CHECK (
    archive_reason IS NULL OR char_length(archive_reason) <= 1000
  ),
  CONSTRAINT chk_tourism_resources_source_type CHECK (
    source_type IN ('manual', 'linked_entity', 'import')
  ),
  CONSTRAINT chk_tourism_resources_source_name CHECK (
    source_name IS NULL OR char_length(source_name) <= 200
  ),
  CONSTRAINT chk_tourism_resources_source_note CHECK (
    source_note IS NULL OR char_length(source_note) <= 2000
  ),
  CONSTRAINT chk_tourism_resources_external_ref CHECK (
    external_ref IS NULL OR char_length(external_ref) <= 200
  ),
  CONSTRAINT chk_tourism_resources_attributes_object CHECK (
    jsonb_typeof(attributes) = 'object'
  ),
  CONSTRAINT chk_tourism_resources_revision CHECK (
    revision > 0
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tourism_resources_source_external_ref_unique
  ON tourism_resources (source_name, external_ref)
  WHERE external_ref IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tourism_resources_village_id
  ON tourism_resources (village_id);

CREATE INDEX IF NOT EXISTS idx_tourism_resources_status
  ON tourism_resources (status);

CREATE INDEX IF NOT EXISTS idx_tourism_resources_resource_group
  ON tourism_resources (resource_group);

CREATE INDEX IF NOT EXISTS idx_tourism_resources_name_key
  ON tourism_resources (name_key);

CREATE INDEX IF NOT EXISTS idx_tourism_resources_updated_at
  ON tourism_resources (updated_at DESC);

DROP TRIGGER IF EXISTS trg_tourism_resources_updated_at ON tourism_resources;
CREATE TRIGGER trg_tourism_resources_updated_at
  BEFORE UPDATE ON tourism_resources
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE tourism_resources IS
  'Sổ đăng ký quản lý từng tài nguyên du lịch cụ thể (Module 4.4). Liên kết tới tối đa 1 thực thể biên tập có sẵn mà không sao chép dữ liệu, hoặc lưu tài nguyên độc lập. KHÔNG phải dữ liệu công khai (OPEN-03).';

COMMENT ON COLUMN tourism_resources.code IS
  'Mã tài nguyên ổn định (TN-000001...), sinh tự động từ tourism_resource_code_seq và không đổi.';

COMMENT ON COLUMN tourism_resources.name_key IS
  'Tên hiệu lực đã bỏ dấu tiếng Việt, chuyển chữ thường và gộp khoảng trắng, phục vụ tìm kiếm không dấu và cảnh báo trùng (A-6).';

COMMENT ON COLUMN tourism_resources.attributes IS
  'Thuộc tính chuyên ngành dạng JSON object theo field key của biểu mẫu 4.1 cùng nhóm (chỉ gồm kiểu được phép theo A-4; không chứa trường restricted, media hoặc geo).';

-- ============================================================
-- 3. Bảng tourism_resource_category_assignments — phân loại tài nguyên
-- ============================================================
CREATE TABLE IF NOT EXISTS tourism_resource_category_assignments (
  resource_id   uuid NOT NULL REFERENCES tourism_resources (id) ON DELETE CASCADE,
  category_code text NOT NULL,
  is_leaf       boolean NOT NULL DEFAULT true,
  is_primary    boolean NOT NULL DEFAULT false,
  assigned_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (resource_id, category_code),
  CONSTRAINT chk_tourism_resource_category_assignments_is_leaf CHECK (is_leaf),
  CONSTRAINT fk_tourism_resource_category_assignments_leaf
    FOREIGN KEY (category_code, is_leaf)
    REFERENCES tourism_resource_categories (code, is_leaf)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tourism_resource_category_assignments_primary_unique
  ON tourism_resource_category_assignments (resource_id)
  WHERE is_primary;

CREATE INDEX IF NOT EXISTS idx_tourism_resource_category_assignments_category_code
  ON tourism_resource_category_assignments (category_code);

COMMENT ON TABLE tourism_resource_category_assignments IS
  'Gán danh mục tài nguyên du lịch (Module 4.3) cho tài nguyên 4.4: 1 mục chính và tối đa 3 mục phụ (tầng dịch vụ), chỉ mục lá ở tầng CSDL.';

-- ============================================================
-- 4. Bảng tourism_resource_survey_links — liên kết hồ sơ khảo sát 4.1
-- ============================================================
CREATE TABLE IF NOT EXISTS tourism_resource_survey_links (
  resource_id       uuid NOT NULL REFERENCES tourism_resources (id) ON DELETE CASCADE,
  survey_record_id  uuid NOT NULL REFERENCES survey_records (id) ON DELETE RESTRICT,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (resource_id, survey_record_id)
);

CREATE INDEX IF NOT EXISTS idx_tourism_resource_survey_links_survey_record_id
  ON tourism_resource_survey_links (survey_record_id);

COMMENT ON TABLE tourism_resource_survey_links IS
  'Liên kết thủ công giữa tài nguyên du lịch 4.4 và hồ sơ khảo sát 4.1 đã duyệt cùng làng (không chuyển đổi tự động).';

-- ============================================================
-- 5. Bảng tourism_resource_events — lịch sử thay đổi tài nguyên
-- ============================================================
CREATE TABLE IF NOT EXISTS tourism_resource_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL REFERENCES tourism_resources (id) ON DELETE CASCADE,
  action      text NOT NULL,
  actor       text NOT NULL DEFAULT 'admin',
  request_id  text,
  before      jsonb,
  after       jsonb,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_tourism_resource_events_action CHECK (
    action IN (
      'created',
      'registered',
      'updated',
      'status_changed',
      'archived',
      'restored',
      'categorized',
      'survey_linked',
      'survey_unlinked',
      'media_added',
      'media_removed',
      'imported'
    )
  ),
  CONSTRAINT chk_tourism_resource_events_actor CHECK (
    actor IN ('admin')
  ),
  CONSTRAINT chk_tourism_resource_events_before_object CHECK (
    before IS NULL OR jsonb_typeof(before) = 'object'
  ),
  CONSTRAINT chk_tourism_resource_events_after_object CHECK (
    after IS NULL OR jsonb_typeof(after) = 'object'
  )
);

CREATE INDEX IF NOT EXISTS idx_tourism_resource_events_resource_created_at
  ON tourism_resource_events (resource_id, created_at DESC);

COMMENT ON TABLE tourism_resource_events IS
  'Nhật ký lịch sử thao tác trên sổ đăng ký tài nguyên du lịch (Module 4.4, chỉ thêm). KHÔNG phải dữ liệu công khai.';

-- ============================================================
-- 6. Mở rộng ràng buộc CHECK trên media.owner_entity_type
-- ============================================================
ALTER TABLE media DROP CONSTRAINT IF EXISTS media_owner_entity_type_check;
ALTER TABLE media ADD CONSTRAINT media_owner_entity_type_check CHECK (
  owner_entity_type IN (
    'villages',
    'sites',
    'heritage_buildings',
    'history_stories',
    'decorative_art_items',
    'intangible_heritage_items',
    'craft_products',
    'survey_records',
    'tourism_resources'
  )
);

COMMIT;
