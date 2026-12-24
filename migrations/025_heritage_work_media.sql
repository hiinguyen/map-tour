-- Bổ sung hạ tầng quản lý hồ sơ công trình kiến trúc di sản, tài nguyên đa phương tiện,
-- nguồn gốc nhập liệu (provenance), staging nhập profile A/B, quy trình duyệt/công bố
-- theo phiên bản bất biến và chỉ mục tìm kiếm toàn văn cho WP 3.4.6:
--   * heritage_works: hồ sơ công trình kiến trúc (1-1 với tourism_resources nhóm 'kien_truc').
--   * work_import_batches, work_import_items: lô nhập staging profile A/B và báo cáo chất lượng.
--   * source_references: tham chiếu ô/sheet/hàng nguồn gốc bất biến (append-only).
--   * work_sections: cây hạng mục/chi tiết công trình (chống chu trình, cùng work).
--   * media_assets, media_asset_versions, media_derivatives: kho media tách master/derivative,
--     quản lý khả dụng & quyền độc lập; media_asset_versions bất biến (append-only).
--   * work_narratives: văn bản thuyết minh theo ngôn ngữ; original_text bất biến khi đã có.
--   * work_media_links: gắn asset vào section theo vai trò và kiểm tra loại media.
--   * work_geo_features: đối tượng không gian GeoJSON (Point/Polygon WGS84) có xác minh & quyền hiển thị.
--   * work_revisions, work_revision_events: phiên bản biên tập/công bố có snapshot bất biến,
--     ràng buộc tối đa 1 bản mở và tối đa 1 bản published mỗi công trình; sự kiện append-only.
--   * work_search_documents: tài liệu tìm kiếm toàn văn (chỉ ghi khi publish) với cột tsv sinh tự động + GIN.
--
-- Thiết kế tham chiếu:
--   * docs/workpackages/3.4.6/04_DOMAIN_MODEL_AND_SCHEMA_PROPOSAL.md §2–§4
--   * docs/workpackages/3.4.6/07_WORKFLOW_AND_RBAC.md §2
--
-- Vì sao mở rộng (expand-only):
--   Không ALTER/UPDATE/DELETE bất kỳ bảng hay dòng dữ liệu nào từ các migration 000–024;
--   chỉ tạo bảng/hàm/trigger/chỉ mục mới với khoá ngoại trỏ tới villages, tourism_resources,
--   media và users.
--
-- Bất biến chính:
--   * heritage_works.resource_id phải trỏ tới tourism_resources có resource_group = 'kien_truc' (trigger).
--   * heritage_works.work_code ~ '^[A-Z]{1,6}-KT-[0-9]{3}$'.
--   * work_sections: parent_id thuộc cùng work_id và không tạo chu trình (trigger);
--     section_code ~ '^[A-Z0-9_-]{1,40}$', duy nhất theo (work_id, section_code).
--   * work_narratives.original_text bất biến khi đã khác NULL (trigger); language ~ '^[a-z]{2}(-[A-Z]{2})?$'.
--   * media_assets.asset_code ~ '^[A-Z]{1,6}-[A-Z]{2,3}-[0-9]{3}-[A-Z]{2,3}-(IMG|DRW|PAN|AUD|VID|M3D)-[0-9]{4}$';
--     availability = 'available' => (storage_key, sha256, mime đều NOT NULL);
--     storage_key IS NOT NULL => availability IN ('available', 'broken').
--   * media_asset_versions, source_references, work_revision_events bất biến (append-only; UPDATE/DELETE/TRUNCATE bị chặn).
--   * work_media_links: role='panorama' => PANORAMA_360; role IN ('plan','section_drawing') => DRAWING;
--     section_id thuộc đúng work_id (trigger).
--   * work_geo_features.geometry: GeoJSON Point hoặc Polygon hợp lệ trong phạm vi WGS84 (lon -180..180, lat -90..90).
--   * work_revisions: content/content_sha256 bất biến khi đã khác NULL (trigger);
--     partial unique index tối đa 1 bản mở (draft/submitted/in_review) và tối đa 1 bản published mỗi work.
--   * work_search_documents.tsv sinh tự động từ title_norm || body_norm bằng cấu hình 'simple', có chỉ mục GIN.
--
-- Expand-only: không sửa/xoá bảng hay dữ liệu hiện có.
-- Idempotent: CREATE TABLE/INDEX IF NOT EXISTS, CREATE OR REPLACE FUNCTION,
-- DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT (chỉ trên bảng mới của 025),
-- DROP TRIGGER IF EXISTS + CREATE TRIGGER, COMMENT ON.

BEGIN;

-- ============================================================
-- 0. Các hàm hỗ trợ & trigger dùng chung của migration 025
-- ============================================================

-- Chặn mọi thao tác UPDATE/DELETE/TRUNCATE trên các bảng append-only
CREATE OR REPLACE FUNCTION prevent_heritage_append_only_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% is forbidden)', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

-- Kiểm tra GeoJSON Point / Polygon hợp lệ trong phạm vi WGS84
CREATE OR REPLACE FUNCTION is_valid_wgs84_geojson(geom jsonb)
RETURNS boolean AS $$
DECLARE
  v_type text;
  v_coords jsonb;
  v_ring jsonb;
  v_pt jsonb;
  v_lon double precision;
  v_lat double precision;
BEGIN
  IF geom IS NULL OR jsonb_typeof(geom) <> 'object' THEN
    RETURN false;
  END IF;

  v_type := geom->>'type';
  v_coords := geom->'coordinates';

  IF v_coords IS NULL OR jsonb_typeof(v_coords) <> 'array' THEN
    RETURN false;
  END IF;

  IF v_type = 'Point' THEN
    IF jsonb_array_length(v_coords) < 2 OR jsonb_array_length(v_coords) > 3 THEN
      RETURN false;
    END IF;
    IF jsonb_typeof(v_coords->0) <> 'number' OR jsonb_typeof(v_coords->1) <> 'number' THEN
      RETURN false;
    END IF;
    v_lon := (v_coords->>0)::double precision;
    v_lat := (v_coords->>1)::double precision;
    RETURN v_lon >= -180 AND v_lon <= 180 AND v_lat >= -90 AND v_lat <= 90;

  ELSIF v_type = 'Polygon' THEN
    IF jsonb_array_length(v_coords) < 1 THEN
      RETURN false;
    END IF;
    FOR v_ring IN SELECT value FROM jsonb_array_elements(v_coords) LOOP
      IF jsonb_typeof(v_ring) <> 'array' OR jsonb_array_length(v_ring) < 4 THEN
        RETURN false;
      END IF;
      FOR v_pt IN SELECT value FROM jsonb_array_elements(v_ring) LOOP
        IF jsonb_typeof(v_pt) <> 'array'
           OR jsonb_array_length(v_pt) < 2
           OR jsonb_array_length(v_pt) > 3 THEN
          RETURN false;
        END IF;
        IF jsonb_typeof(v_pt->0) <> 'number' OR jsonb_typeof(v_pt->1) <> 'number' THEN
          RETURN false;
        END IF;
        v_lon := (v_pt->>0)::double precision;
        v_lat := (v_pt->>1)::double precision;
        IF NOT (v_lon >= -180 AND v_lon <= 180 AND v_lat >= -90 AND v_lat <= 90) THEN
          RETURN false;
        END IF;
      END LOOP;
    END LOOP;
    RETURN true;
  END IF;

  RETURN false;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- ============================================================
-- 1. heritage_works — hồ sơ công trình kiến trúc di sản
-- ============================================================
CREATE TABLE IF NOT EXISTS heritage_works (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id            uuid NOT NULL UNIQUE REFERENCES tourism_resources (id) ON DELETE RESTRICT,
  work_code              text NOT NULL UNIQUE,
  published_revision_id  uuid,
  created_by             uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_heritage_works_work_code CHECK (
    work_code ~ '^[A-Z]{1,6}-KT-[0-9]{3}$'
  )
);

CREATE INDEX IF NOT EXISTS idx_heritage_works_published_revision_id
  ON heritage_works (published_revision_id)
  WHERE published_revision_id IS NOT NULL;

CREATE OR REPLACE FUNCTION check_heritage_work_resource_group()
RETURNS trigger AS $$
DECLARE
  v_group text;
BEGIN
  SELECT resource_group INTO v_group
    FROM tourism_resources
   WHERE id = NEW.resource_id;

  IF v_group IS NULL OR v_group <> 'kien_truc' THEN
    RAISE EXCEPTION 'heritage_works.resource_id (%) must reference tourism_resources with resource_group = ''kien_truc'' (got %)',
      NEW.resource_id, COALESCE(v_group, 'NULL')
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_heritage_works_check_resource_group ON heritage_works;
CREATE TRIGGER trg_heritage_works_check_resource_group
  BEFORE INSERT OR UPDATE OF resource_id ON heritage_works
  FOR EACH ROW EXECUTE FUNCTION check_heritage_work_resource_group();

DROP TRIGGER IF EXISTS trg_heritage_works_updated_at ON heritage_works;
CREATE TRIGGER trg_heritage_works_updated_at
  BEFORE UPDATE ON heritage_works
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE heritage_works IS
  'Hồ sơ công trình kiến trúc di sản (WP 3.4.6), mở rộng 1-1 từ tourism_resources có resource_group = ''kien_truc''.';

COMMENT ON COLUMN heritage_works.work_code IS
  'Mã công trình ổn định dạng <MA_LANG>-KT-<NNN>, ví dụ LC-KT-001.';

COMMENT ON COLUMN heritage_works.published_revision_id IS
  'Trỏ tới phiên bản đang công bố trong work_revisions; API công khai chỉ đọc snapshot của phiên bản này.';

-- ============================================================
-- 2. work_import_batches — lô nhập staging profile A/B
-- ============================================================
CREATE TABLE IF NOT EXISTS work_import_batches (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile           text NOT NULL,
  village_id        uuid NOT NULL REFERENCES villages (id) ON DELETE RESTRICT,
  resource_id       uuid REFERENCES tourism_resources (id) ON DELETE SET NULL,
  work_id           uuid REFERENCES heritage_works (id) ON DELETE SET NULL,
  source_file_name  text NOT NULL,
  source_sheet      text NOT NULL,
  sha256            char(64) NOT NULL,
  byte_size         bigint NOT NULL,
  storage_key       text NOT NULL,
  status            text NOT NULL DEFAULT 'staged',
  quality_report    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by        uuid REFERENCES users (id) ON DELETE SET NULL,
  committed_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  committed_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_work_import_batches_file_sheet UNIQUE (sha256, source_sheet, profile, village_id),
  CONSTRAINT chk_work_import_batches_profile CHECK (
    profile IN ('A', 'B')
  ),
  CONSTRAINT chk_work_import_batches_source_file_name CHECK (
    char_length(btrim(source_file_name, E' \t\n\r')) BETWEEN 1 AND 255
  ),
  CONSTRAINT chk_work_import_batches_source_sheet CHECK (
    char_length(btrim(source_sheet, E' \t\n\r')) BETWEEN 1 AND 255
  ),
  CONSTRAINT chk_work_import_batches_sha256 CHECK (
    sha256 ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT chk_work_import_batches_byte_size CHECK (
    byte_size > 0
  ),
  CONSTRAINT chk_work_import_batches_storage_key CHECK (
    char_length(btrim(storage_key, E' \t\n\r')) BETWEEN 1 AND 512
  ),
  CONSTRAINT chk_work_import_batches_status CHECK (
    status IN ('staged', 'committed', 'discarded', 'failed')
  ),
  CONSTRAINT chk_work_import_batches_quality_report CHECK (
    jsonb_typeof(quality_report) = 'object'
  )
);

CREATE INDEX IF NOT EXISTS idx_work_import_batches_village_created
  ON work_import_batches (village_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_work_import_batches_status
  ON work_import_batches (status);

CREATE INDEX IF NOT EXISTS idx_work_import_batches_work_id
  ON work_import_batches (work_id)
  WHERE work_id IS NOT NULL;

COMMENT ON TABLE work_import_batches IS
  'Nhật ký và vùng đệm lô nhập công trình kiến trúc từ workbook profile A/B (WP 3.4.6). Nhập lại cùng tệp/sheet/profile/làng trả về lô cũ.';

-- ============================================================
-- 3. work_import_items — các mục staging trong lô nhập
-- ============================================================
CREATE TABLE IF NOT EXISTS work_import_items (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id          uuid NOT NULL REFERENCES work_import_batches (id) ON DELETE CASCADE,
  item_kind         text NOT NULL,
  source_cell       text,
  source_row        integer,
  group_label       text,
  subsection_label  text,
  url_index         integer,
  parsed            jsonb NOT NULL DEFAULT '{}'::jsonb,
  mapping           jsonb NOT NULL DEFAULT '{}'::jsonb,
  issues            text[] NOT NULL DEFAULT '{}'::text[],
  sort_order        integer NOT NULL DEFAULT 0,
  CONSTRAINT chk_work_import_items_item_kind CHECK (
    item_kind IN ('section', 'narrative', 'media_ref', 'survey_prompt', 'issue')
  ),
  CONSTRAINT chk_work_import_items_source_cell CHECK (
    source_cell IS NULL OR source_cell ~ '^[A-Z]{1,3}[0-9]{1,6}$'
  ),
  CONSTRAINT chk_work_import_items_source_row CHECK (
    source_row IS NULL OR source_row >= 1
  ),
  CONSTRAINT chk_work_import_items_url_index CHECK (
    url_index IS NULL OR url_index >= 1
  ),
  CONSTRAINT chk_work_import_items_parsed_object CHECK (
    jsonb_typeof(parsed) = 'object'
  ),
  CONSTRAINT chk_work_import_items_mapping_object CHECK (
    jsonb_typeof(mapping) = 'object'
  )
);

CREATE INDEX IF NOT EXISTS idx_work_import_items_batch_sort
  ON work_import_items (batch_id, sort_order, id);

COMMENT ON TABLE work_import_items IS
  'Chi tiết từng mục phân tích ở vùng đệm staging (section, narrative, media_ref, survey_prompt, issue); cho phép chỉnh mapping trước khi commit.';

-- ============================================================
-- 4. source_references — tham chiếu nguồn gốc bất biến (append-only)
-- ============================================================
CREATE TABLE IF NOT EXISTS source_references (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id          uuid REFERENCES work_import_batches (id) ON DELETE RESTRICT,
  source_file_name  text NOT NULL,
  source_sheet      text NOT NULL,
  source_cell       text NOT NULL,
  source_row        integer NOT NULL,
  source_column     text NOT NULL,
  url_index         integer,
  raw_value         text,
  link_origin       text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_source_references_source_file_name CHECK (
    char_length(btrim(source_file_name, E' \t\n\r')) BETWEEN 1 AND 255
  ),
  CONSTRAINT chk_source_references_source_sheet CHECK (
    char_length(btrim(source_sheet, E' \t\n\r')) BETWEEN 1 AND 255
  ),
  CONSTRAINT chk_source_references_source_cell CHECK (
    source_cell ~ '^[A-Z]{1,3}[0-9]{1,6}$'
  ),
  CONSTRAINT chk_source_references_source_row CHECK (
    source_row >= 1
  ),
  CONSTRAINT chk_source_references_source_column CHECK (
    source_column ~ '^[A-Z]{1,3}$'
  ),
  CONSTRAINT chk_source_references_url_index CHECK (
    url_index IS NULL OR url_index >= 1
  ),
  CONSTRAINT chk_source_references_link_origin CHECK (
    link_origin IS NULL OR link_origin IN ('cell_text', 'hyperlink')
  )
);

CREATE INDEX IF NOT EXISTS idx_source_references_batch_id
  ON source_references (batch_id)
  WHERE batch_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_source_references_no_update_delete ON source_references;
CREATE TRIGGER trg_source_references_no_update_delete
  BEFORE UPDATE OR DELETE ON source_references
  FOR EACH ROW EXECUTE FUNCTION prevent_heritage_append_only_mutation();

DROP TRIGGER IF EXISTS trg_source_references_no_truncate ON source_references;
CREATE TRIGGER trg_source_references_no_truncate
  BEFORE TRUNCATE ON source_references
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_heritage_append_only_mutation();

COMMENT ON TABLE source_references IS
  'Bản ghi nguồn gốc nhập liệu bất biến (append-only): tên tệp, sheet, ô, hàng, cột, thứ tự URL và giá trị thô.';

-- ============================================================
-- 5. work_sections — cây hạng mục / chi tiết công trình
-- ============================================================
CREATE TABLE IF NOT EXISTS work_sections (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id           uuid NOT NULL REFERENCES heritage_works (id) ON DELETE CASCADE,
  parent_id         uuid REFERENCES work_sections (id) ON DELETE CASCADE,
  section_code      text NOT NULL,
  section_type      text NOT NULL,
  title             text NOT NULL,
  sort_order        integer NOT NULL DEFAULT 0,
  part_type         text,
  location_in_work  text,
  condition_note    text,
  survey_prompt     text,
  source_ref_id     uuid REFERENCES source_references (id) ON DELETE RESTRICT,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_work_sections_work_code UNIQUE (work_id, section_code),
  CONSTRAINT chk_work_sections_section_code CHECK (
    section_code ~ '^[A-Z0-9_-]{1,40}$'
  ),
  CONSTRAINT chk_work_sections_section_type CHECK (
    section_type IN (
      'general_intro',
      'courtyard',
      'building',
      'roof',
      'frame',
      'porch',
      'interior',
      'detail',
      'other'
    )
  ),
  CONSTRAINT chk_work_sections_title CHECK (
    char_length(btrim(title, E' \t\n\r')) BETWEEN 1 AND 300
  ),
  CONSTRAINT chk_work_sections_not_self_parent CHECK (
    parent_id IS NULL OR parent_id <> id
  )
);

CREATE INDEX IF NOT EXISTS idx_work_sections_work_parent_sort
  ON work_sections (work_id, parent_id, sort_order, section_code);

CREATE OR REPLACE FUNCTION check_work_section_hierarchy()
RETURNS trigger AS $$
DECLARE
  v_parent_work_id uuid;
  v_cursor uuid;
  v_depth integer := 0;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.work_id <> OLD.work_id THEN
    IF EXISTS (SELECT 1 FROM work_sections WHERE parent_id = NEW.id) THEN
      RAISE EXCEPTION 'Cannot change work_sections.work_id while child sections exist'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.parent_id = NEW.id THEN
    RAISE EXCEPTION 'work_sections cannot reference itself as parent'
      USING ERRCODE = '23514';
  END IF;

  SELECT work_id INTO v_parent_work_id
    FROM work_sections
   WHERE id = NEW.parent_id;

  IF v_parent_work_id IS NULL OR v_parent_work_id <> NEW.work_id THEN
    RAISE EXCEPTION 'work_sections.parent_id (%) must belong to the same work_id (%)',
      NEW.parent_id, NEW.work_id
      USING ERRCODE = '23514';
  END IF;

  v_cursor := NEW.parent_id;
  WHILE v_cursor IS NOT NULL LOOP
    IF v_cursor = NEW.id THEN
      RAISE EXCEPTION 'work_sections hierarchy cycle detected involving section %', NEW.id
        USING ERRCODE = '23514';
    END IF;
    v_depth := v_depth + 1;
    IF v_depth > 100 THEN
      RAISE EXCEPTION 'work_sections hierarchy exceeds maximum nesting depth (100)'
        USING ERRCODE = '23514';
    END IF;
    SELECT parent_id INTO v_cursor
      FROM work_sections
     WHERE id = v_cursor;
  END LOOP;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_work_sections_check_hierarchy ON work_sections;
CREATE TRIGGER trg_work_sections_check_hierarchy
  BEFORE INSERT OR UPDATE OF parent_id, work_id ON work_sections
  FOR EACH ROW EXECUTE FUNCTION check_work_section_hierarchy();

DROP TRIGGER IF EXISTS trg_work_sections_updated_at ON work_sections;
CREATE TRIGGER trg_work_sections_updated_at
  BEFORE UPDATE ON work_sections
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE work_sections IS
  'Cấu trúc cây hạng mục và chi tiết bộ phận của công trình kiến trúc (WP 3.4.6).';

COMMENT ON COLUMN work_sections.survey_prompt IS
  'Câu hỏi/hướng dẫn khảo sát từ cột C của mẫu nhập; KHÔNG BAO GIỜ đưa vào snapshot công bố.';

-- ============================================================
-- 6. media_assets — kho tài nguyên đa phương tiện (master + metadata + quyền)
-- ============================================================
CREATE TABLE IF NOT EXISTS media_assets (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_code        text NOT NULL UNIQUE,
  village_id        uuid NOT NULL REFERENCES villages (id) ON DELETE RESTRICT,
  media_type        text NOT NULL,
  availability      text NOT NULL DEFAULT 'missing',
  rights_status     text NOT NULL DEFAULT 'pending',
  rights_holder     text,
  license           text,
  creator           text,
  captured_at_text  text,
  title             text,
  alt_text          text,
  external_ref      text,
  external_kind     text,
  external_key      text UNIQUE,
  current_version   integer NOT NULL DEFAULT 0,
  mime              text,
  byte_size         bigint,
  sha256            char(64),
  width             integer,
  height            integer,
  duration_ms       integer,
  storage_key       text,
  legacy_media_id   uuid REFERENCES media (id) ON DELETE SET NULL,
  created_by        uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_media_assets_asset_code CHECK (
    asset_code ~ '^[A-Z]{1,6}-[A-Z]{2,3}-[0-9]{3}-[A-Z]{2,3}-(IMG|DRW|PAN|AUD|VID|M3D)-[0-9]{4}$'
  ),
  CONSTRAINT chk_media_assets_media_type CHECK (
    media_type IN ('IMAGE', 'DRAWING', 'PANORAMA_360', 'AUDIO', 'VIDEO', 'MODEL_3D')
  ),
  CONSTRAINT chk_media_assets_availability CHECK (
    availability IN ('missing', 'external_unverified', 'available', 'broken')
  ),
  CONSTRAINT chk_media_assets_rights_status CHECK (
    rights_status IN ('pending', 'granted', 'restricted', 'denied')
  ),
  CONSTRAINT chk_media_assets_external_kind CHECK (
    external_kind IS NULL OR external_kind IN ('drive_url', 'url', 'filename')
  ),
  CONSTRAINT chk_media_assets_current_version CHECK (
    current_version >= 0
  ),
  CONSTRAINT chk_media_assets_mime CHECK (
    mime IS NULL OR char_length(btrim(mime, E' \t\n\r')) BETWEEN 3 AND 128
  ),
  CONSTRAINT chk_media_assets_byte_size CHECK (
    byte_size IS NULL OR byte_size >= 0
  ),
  CONSTRAINT chk_media_assets_sha256 CHECK (
    sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT chk_media_assets_width CHECK (
    width IS NULL OR width > 0
  ),
  CONSTRAINT chk_media_assets_height CHECK (
    height IS NULL OR height > 0
  ),
  CONSTRAINT chk_media_assets_duration_ms CHECK (
    duration_ms IS NULL OR duration_ms >= 0
  ),
  CONSTRAINT chk_media_assets_storage_key CHECK (
    storage_key IS NULL OR char_length(btrim(storage_key, E' \t\n\r')) BETWEEN 1 AND 512
  )
);

ALTER TABLE media_assets
  DROP CONSTRAINT IF EXISTS chk_media_assets_available_fields,
  DROP CONSTRAINT IF EXISTS chk_media_assets_available_requires_master,
  DROP CONSTRAINT IF EXISTS chk_media_assets_storage_key_availability;
ALTER TABLE media_assets
  ADD CONSTRAINT chk_media_assets_available_requires_master CHECK (
    availability <> 'available'
    OR (storage_key IS NOT NULL AND sha256 IS NOT NULL AND mime IS NOT NULL)
  ),
  ADD CONSTRAINT chk_media_assets_storage_key_availability CHECK (
    storage_key IS NULL OR availability IN ('available', 'broken')
  );

CREATE INDEX IF NOT EXISTS idx_media_assets_village_id
  ON media_assets (village_id);

CREATE INDEX IF NOT EXISTS idx_media_assets_availability_rights
  ON media_assets (availability, rights_status);

CREATE INDEX IF NOT EXISTS idx_media_assets_media_type
  ON media_assets (media_type);

CREATE INDEX IF NOT EXISTS idx_media_assets_legacy_media_id
  ON media_assets (legacy_media_id)
  WHERE legacy_media_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_media_assets_updated_at ON media_assets;
CREATE TRIGGER trg_media_assets_updated_at
  BEFORE UPDATE ON media_assets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE media_assets IS
  'Tài nguyên đa phương tiện của WP 3.4.6 tách khỏi bảng media đa hình cũ; quản lý độc lập khả dụng (availability), quyền (rights_status) và định danh phiên bản master.';

-- ============================================================
-- 7. media_asset_versions — lịch sử phiên bản master bất biến (append-only)
-- ============================================================
CREATE TABLE IF NOT EXISTS media_asset_versions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id     uuid NOT NULL REFERENCES media_assets (id) ON DELETE RESTRICT,
  version      integer NOT NULL,
  storage_key  text NOT NULL,
  sha256       char(64) NOT NULL,
  mime         text NOT NULL,
  byte_size    bigint NOT NULL,
  width        integer,
  height       integer,
  duration_ms  integer,
  reason       text,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_media_asset_versions_asset_version UNIQUE (asset_id, version),
  CONSTRAINT chk_media_asset_versions_version CHECK (
    version >= 1
  ),
  CONSTRAINT chk_media_asset_versions_storage_key CHECK (
    char_length(btrim(storage_key, E' \t\n\r')) BETWEEN 1 AND 512
  ),
  CONSTRAINT chk_media_asset_versions_sha256 CHECK (
    sha256 ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT chk_media_asset_versions_mime CHECK (
    char_length(btrim(mime, E' \t\n\r')) BETWEEN 3 AND 128
  ),
  CONSTRAINT chk_media_asset_versions_byte_size CHECK (
    byte_size > 0
  ),
  CONSTRAINT chk_media_asset_versions_width CHECK (
    width IS NULL OR width > 0
  ),
  CONSTRAINT chk_media_asset_versions_height CHECK (
    height IS NULL OR height > 0
  ),
  CONSTRAINT chk_media_asset_versions_duration_ms CHECK (
    duration_ms IS NULL OR duration_ms >= 0
  )
);

ALTER TABLE media_asset_versions
  DROP CONSTRAINT IF EXISTS media_asset_versions_created_by_fkey;

CREATE INDEX IF NOT EXISTS idx_media_asset_versions_asset_id
  ON media_asset_versions (asset_id, version DESC);

DROP TRIGGER IF EXISTS trg_media_asset_versions_no_update_delete ON media_asset_versions;
CREATE TRIGGER trg_media_asset_versions_no_update_delete
  BEFORE UPDATE OR DELETE ON media_asset_versions
  FOR EACH ROW EXECUTE FUNCTION prevent_heritage_append_only_mutation();

DROP TRIGGER IF EXISTS trg_media_asset_versions_no_truncate ON media_asset_versions;
CREATE TRIGGER trg_media_asset_versions_no_truncate
  BEFORE TRUNCATE ON media_asset_versions
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_heritage_append_only_mutation();

COMMENT ON TABLE media_asset_versions IS
  'Nhật ký bất biến (append-only) các phiên bản tệp gốc master của media_assets.';

-- ============================================================
-- 8. media_derivatives — bản dẫn xuất (thumb, web, large) theo phiên bản
-- ============================================================
CREATE TABLE IF NOT EXISTS media_derivatives (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id       uuid NOT NULL REFERENCES media_assets (id) ON DELETE CASCADE,
  asset_version  integer NOT NULL,
  variant        text NOT NULL,
  mime           text NOT NULL,
  width          integer NOT NULL,
  height         integer NOT NULL,
  byte_size      bigint NOT NULL,
  sha256         char(64) NOT NULL,
  storage_key    text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_media_derivatives_asset_ver_variant UNIQUE (asset_id, asset_version, variant),
  CONSTRAINT fk_media_derivatives_asset_version
    FOREIGN KEY (asset_id, asset_version)
    REFERENCES media_asset_versions (asset_id, version)
    ON DELETE RESTRICT,
  CONSTRAINT chk_media_derivatives_asset_version CHECK (
    asset_version >= 1
  ),
  CONSTRAINT chk_media_derivatives_variant CHECK (
    variant IN ('thumb', 'web', 'large')
  ),
  CONSTRAINT chk_media_derivatives_mime CHECK (
    char_length(btrim(mime, E' \t\n\r')) BETWEEN 3 AND 128
  ),
  CONSTRAINT chk_media_derivatives_width CHECK (
    width > 0
  ),
  CONSTRAINT chk_media_derivatives_height CHECK (
    height > 0
  ),
  CONSTRAINT chk_media_derivatives_byte_size CHECK (
    byte_size > 0
  ),
  CONSTRAINT chk_media_derivatives_sha256 CHECK (
    sha256 ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT chk_media_derivatives_storage_key CHECK (
    char_length(btrim(storage_key, E' \t\n\r')) BETWEEN 1 AND 512
  )
);

CREATE INDEX IF NOT EXISTS idx_media_derivatives_asset_version
  ON media_derivatives (asset_id, asset_version);

COMMENT ON TABLE media_derivatives IS
  'Các tệp dẫn xuất (thumb, web, large) sinh từ phiên bản master của media_assets.';

-- ============================================================
-- 9. work_narratives — văn bản thuyết minh theo section & ngôn ngữ
-- ============================================================
CREATE TABLE IF NOT EXISTS work_narratives (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id      uuid NOT NULL REFERENCES work_sections (id) ON DELETE CASCADE,
  language        text NOT NULL DEFAULT 'vi',
  original_text   text,
  verified_text   text,
  citation        text,
  audio_asset_id  uuid REFERENCES media_assets (id) ON DELETE SET NULL,
  video_asset_id  uuid REFERENCES media_assets (id) ON DELETE SET NULL,
  transcript      text,
  editor_note     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_work_narratives_section_language UNIQUE (section_id, language),
  CONSTRAINT chk_work_narratives_language CHECK (
    language ~ '^[a-z]{2}(-[A-Z]{2})?$'
  )
);

CREATE INDEX IF NOT EXISTS idx_work_narratives_section_id
  ON work_narratives (section_id);

CREATE OR REPLACE FUNCTION prevent_work_narrative_original_text_change()
RETURNS trigger AS $$
BEGIN
  IF OLD.original_text IS NOT NULL AND NEW.original_text IS DISTINCT FROM OLD.original_text THEN
    RAISE EXCEPTION 'work_narratives.original_text is immutable once set'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_work_narratives_immutable_original_text ON work_narratives;
CREATE TRIGGER trg_work_narratives_immutable_original_text
  BEFORE UPDATE ON work_narratives
  FOR EACH ROW EXECUTE FUNCTION prevent_work_narrative_original_text_change();

DROP TRIGGER IF EXISTS trg_work_narratives_updated_at ON work_narratives;
CREATE TRIGGER trg_work_narratives_updated_at
  BEFORE UPDATE ON work_narratives
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE work_narratives IS
  'Thuyết minh văn bản (và audio/video thuyết minh kèm transcript) theo section và ngôn ngữ; original_text bất biến khi đã khác NULL.';

-- ============================================================
-- 10. work_media_links — liên kết asset ↔ section theo vai trò
-- ============================================================
CREATE TABLE IF NOT EXISTS work_media_links (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id        uuid NOT NULL REFERENCES heritage_works (id) ON DELETE CASCADE,
  section_id     uuid NOT NULL REFERENCES work_sections (id) ON DELETE CASCADE,
  asset_id       uuid NOT NULL REFERENCES media_assets (id) ON DELETE RESTRICT,
  role           text NOT NULL,
  caption        text,
  sort_order     integer NOT NULL DEFAULT 0,
  source_ref_id  uuid REFERENCES source_references (id) ON DELETE RESTRICT,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_work_media_links_section_asset_role UNIQUE (section_id, asset_id, role),
  CONSTRAINT chk_work_media_links_role CHECK (
    role IN (
      'cover',
      'gallery',
      'detail',
      'plan',
      'section_drawing',
      'panorama',
      'narration_audio',
      'narration_video',
      'evidence'
    )
  ),
  CONSTRAINT chk_work_media_links_caption CHECK (
    caption IS NULL OR char_length(caption) <= 300
  )
);

CREATE INDEX IF NOT EXISTS idx_work_media_links_work_section_sort
  ON work_media_links (work_id, section_id, sort_order, id);

CREATE INDEX IF NOT EXISTS idx_work_media_links_asset_id
  ON work_media_links (asset_id);

CREATE OR REPLACE FUNCTION validate_work_media_link()
RETURNS trigger AS $$
DECLARE
  v_section_work_id uuid;
  v_media_type text;
BEGIN
  SELECT work_id INTO v_section_work_id
    FROM work_sections
   WHERE id = NEW.section_id;

  IF v_section_work_id IS NULL OR v_section_work_id <> NEW.work_id THEN
    RAISE EXCEPTION 'work_media_links.section_id (%) must belong to work_id (%)',
      NEW.section_id, NEW.work_id
      USING ERRCODE = '23514';
  END IF;

  SELECT media_type INTO v_media_type
    FROM media_assets
   WHERE id = NEW.asset_id;

  IF NEW.role = 'panorama' AND v_media_type IS DISTINCT FROM 'PANORAMA_360' THEN
    RAISE EXCEPTION 'work_media_links role ''panorama'' requires media_assets.media_type = ''PANORAMA_360'' (got %)',
      COALESCE(v_media_type, 'NULL')
      USING ERRCODE = '23514';
  END IF;

  IF NEW.role IN ('plan', 'section_drawing') AND v_media_type IS DISTINCT FROM 'DRAWING' THEN
    RAISE EXCEPTION 'work_media_links role ''%'' requires media_assets.media_type = ''DRAWING'' (got %)',
      NEW.role, COALESCE(v_media_type, 'NULL')
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_work_media_links_validate ON work_media_links;
CREATE TRIGGER trg_work_media_links_validate
  BEFORE INSERT OR UPDATE OF work_id, section_id, asset_id, role ON work_media_links
  FOR EACH ROW EXECUTE FUNCTION validate_work_media_link();

-- Bảo vệ tính nhất quán khi đổi media_type trên media_assets đã gắn vào work_media_links
CREATE OR REPLACE FUNCTION check_media_asset_type_against_links()
RETURNS trigger AS $$
BEGIN
  IF NEW.media_type IS DISTINCT FROM OLD.media_type THEN
    IF NEW.media_type <> 'PANORAMA_360' AND EXISTS (
      SELECT 1 FROM work_media_links WHERE asset_id = NEW.id AND role = 'panorama'
    ) THEN
      RAISE EXCEPTION 'Cannot change media_assets.media_type to ''%'' while linked with role ''panorama''',
        NEW.media_type
        USING ERRCODE = '23514';
    END IF;

    IF NEW.media_type <> 'DRAWING' AND EXISTS (
      SELECT 1 FROM work_media_links WHERE asset_id = NEW.id AND role IN ('plan', 'section_drawing')
    ) THEN
      RAISE EXCEPTION 'Cannot change media_assets.media_type to ''%'' while linked with role ''plan''/''section_drawing''',
        NEW.media_type
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_media_assets_check_type_links ON media_assets;
CREATE TRIGGER trg_media_assets_check_type_links
  BEFORE UPDATE OF media_type ON media_assets
  FOR EACH ROW EXECUTE FUNCTION check_media_asset_type_against_links();

COMMENT ON TABLE work_media_links IS
  'Liên kết media_assets vào work_sections theo vai trò, chú thích theo ngữ cảnh và thứ tự hiển thị.';

-- ============================================================
-- 11. work_geo_features — đối tượng không gian của công trình
-- ============================================================
CREATE TABLE IF NOT EXISTS work_geo_features (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id             uuid NOT NULL REFERENCES heritage_works (id) ON DELETE CASCADE,
  section_id          uuid REFERENCES work_sections (id) ON DELETE SET NULL,
  geometry            jsonb NOT NULL,
  crs                 text NOT NULL DEFAULT 'EPSG:4326',
  source              text NOT NULL,
  precision_m         numeric,
  verification        text NOT NULL DEFAULT 'unverified',
  display_permission  text NOT NULL DEFAULT 'hidden',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_work_geo_features_geometry CHECK (
    is_valid_wgs84_geojson(geometry)
  ),
  CONSTRAINT chk_work_geo_features_crs CHECK (
    char_length(btrim(crs, E' \t\n\r')) BETWEEN 1 AND 64
  ),
  CONSTRAINT chk_work_geo_features_source CHECK (
    char_length(btrim(source, E' \t\n\r')) BETWEEN 1 AND 300
  ),
  CONSTRAINT chk_work_geo_features_precision_m CHECK (
    precision_m IS NULL OR precision_m >= 0
  ),
  CONSTRAINT chk_work_geo_features_verification CHECK (
    verification IN ('unverified', 'verified')
  ),
  CONSTRAINT chk_work_geo_features_display_permission CHECK (
    display_permission IN ('public', 'restricted', 'hidden')
  )
);

CREATE INDEX IF NOT EXISTS idx_work_geo_features_work_id
  ON work_geo_features (work_id);

CREATE INDEX IF NOT EXISTS idx_work_geo_features_public
  ON work_geo_features (work_id)
  WHERE verification = 'verified' AND display_permission = 'public';

CREATE OR REPLACE FUNCTION check_work_geo_feature_section()
RETURNS trigger AS $$
DECLARE
  v_section_work_id uuid;
BEGIN
  IF NEW.section_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT work_id INTO v_section_work_id
    FROM work_sections
   WHERE id = NEW.section_id;

  IF v_section_work_id IS NULL OR v_section_work_id <> NEW.work_id THEN
    RAISE EXCEPTION 'work_geo_features.section_id (%) must belong to work_id (%)',
      NEW.section_id, NEW.work_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_work_geo_features_check_section ON work_geo_features;
CREATE TRIGGER trg_work_geo_features_check_section
  BEFORE INSERT OR UPDATE OF work_id, section_id ON work_geo_features
  FOR EACH ROW EXECUTE FUNCTION check_work_geo_feature_section();

DROP TRIGGER IF EXISTS trg_work_geo_features_updated_at ON work_geo_features;
CREATE TRIGGER trg_work_geo_features_updated_at
  BEFORE UPDATE ON work_geo_features
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE work_geo_features IS
  'Đối tượng không gian GeoJSON (Point/Polygon WGS84) của công trình có nguồn, độ chính xác, trạng thái xác minh và quyền hiển thị.';

-- ============================================================
-- 12. work_revisions — phiên bản biên tập & snapshot công bố
-- ============================================================
CREATE TABLE IF NOT EXISTS work_revisions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id            uuid NOT NULL REFERENCES heritage_works (id) ON DELETE CASCADE,
  revision_no        integer NOT NULL,
  state              text NOT NULL DEFAULT 'draft',
  content            jsonb,
  content_sha256     char(64),
  created_by         uuid REFERENCES users (id) ON DELETE SET NULL,
  submitted_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  submitted_at       timestamptz,
  review_started_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  review_started_at  timestamptz,
  decided_by         uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at         timestamptz,
  decision_reason    text,
  published_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  published_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_work_revisions_work_rev_no UNIQUE (work_id, revision_no),
  CONSTRAINT chk_work_revisions_revision_no CHECK (
    revision_no >= 1
  ),
  CONSTRAINT chk_work_revisions_state CHECK (
    state IN (
      'draft',
      'submitted',
      'in_review',
      'approved',
      'returned',
      'rejected',
      'published',
      'superseded'
    )
  ),
  CONSTRAINT chk_work_revisions_content_object CHECK (
    content IS NULL OR jsonb_typeof(content) = 'object'
  ),
  CONSTRAINT chk_work_revisions_content_sha256 CHECK (
    content_sha256 IS NULL OR content_sha256 ~ '^[0-9a-f]{64}$'
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_work_revisions_one_open_per_work
  ON work_revisions (work_id)
  WHERE state IN ('draft', 'submitted', 'in_review');

CREATE UNIQUE INDEX IF NOT EXISTS uq_work_revisions_one_published_per_work
  ON work_revisions (work_id)
  WHERE state = 'published';

CREATE INDEX IF NOT EXISTS idx_work_revisions_work_state
  ON work_revisions (work_id, state, revision_no DESC);

CREATE OR REPLACE FUNCTION prevent_work_revision_content_mutation()
RETURNS trigger AS $$
BEGIN
  IF OLD.content IS NOT NULL AND NEW.content IS DISTINCT FROM OLD.content THEN
    RAISE EXCEPTION 'work_revisions.content is immutable once set'
      USING ERRCODE = '23514';
  END IF;
  IF OLD.content_sha256 IS NOT NULL AND NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256 THEN
    RAISE EXCEPTION 'work_revisions.content_sha256 is immutable once set'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_work_revisions_immutable_content ON work_revisions;
CREATE TRIGGER trg_work_revisions_immutable_content
  BEFORE UPDATE ON work_revisions
  FOR EACH ROW EXECUTE FUNCTION prevent_work_revision_content_mutation();

DROP TRIGGER IF EXISTS trg_work_revisions_updated_at ON work_revisions;
CREATE TRIGGER trg_work_revisions_updated_at
  BEFORE UPDATE ON work_revisions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE heritage_works
  DROP CONSTRAINT IF EXISTS fk_heritage_works_published_revision;
ALTER TABLE heritage_works
  ADD CONSTRAINT fk_heritage_works_published_revision
  FOREIGN KEY (published_revision_id) REFERENCES work_revisions (id) ON DELETE SET NULL;

COMMENT ON TABLE work_revisions IS
  'Phiên bản biên tập/duyệt/công bố của công trình; content và content_sha256 bất biến khi đã thiết lập, tối đa 1 bản mở và tối đa 1 bản published mỗi công trình.';

-- ============================================================
-- 13. work_revision_events — nhật ký chuyển trạng thái bất biến (append-only)
-- ============================================================
CREATE TABLE IF NOT EXISTS work_revision_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id    uuid NOT NULL REFERENCES work_revisions (id) ON DELETE RESTRICT,
  from_state     text,
  to_state       text NOT NULL,
  actor_user_id  uuid,
  reason         text,
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT chk_work_revision_events_from_state CHECK (
    from_state IS NULL OR from_state IN (
      'draft',
      'submitted',
      'in_review',
      'approved',
      'returned',
      'rejected',
      'published',
      'superseded'
    )
  ),
  CONSTRAINT chk_work_revision_events_to_state CHECK (
    to_state IN (
      'draft',
      'submitted',
      'in_review',
      'approved',
      'returned',
      'rejected',
      'published',
      'superseded'
    )
  )
);

ALTER TABLE work_revision_events
  DROP CONSTRAINT IF EXISTS work_revision_events_actor_user_id_fkey;

CREATE INDEX IF NOT EXISTS idx_work_revision_events_revision_created
  ON work_revision_events (revision_id, created_at ASC, id ASC);

DROP TRIGGER IF EXISTS trg_work_revision_events_no_update_delete ON work_revision_events;
CREATE TRIGGER trg_work_revision_events_no_update_delete
  BEFORE UPDATE OR DELETE ON work_revision_events
  FOR EACH ROW EXECUTE FUNCTION prevent_heritage_append_only_mutation();

DROP TRIGGER IF EXISTS trg_work_revision_events_no_truncate ON work_revision_events;
CREATE TRIGGER trg_work_revision_events_no_truncate
  BEFORE TRUNCATE ON work_revision_events
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_heritage_append_only_mutation();

COMMENT ON TABLE work_revision_events IS
  'Nhật ký chuyển trạng thái phiên bản biên tập/công bố bất biến (append-only).';

-- ============================================================
-- 14. work_search_documents — chỉ mục tìm kiếm công khai (chỉ ghi khi publish)
-- ============================================================
CREATE TABLE IF NOT EXISTS work_search_documents (
  work_id      uuid PRIMARY KEY REFERENCES heritage_works (id) ON DELETE CASCADE,
  village_id   uuid NOT NULL REFERENCES villages (id) ON DELETE RESTRICT,
  revision_id  uuid NOT NULL REFERENCES work_revisions (id) ON DELETE CASCADE,
  title        text NOT NULL,
  title_norm   text NOT NULL,
  body_norm    text NOT NULL DEFAULT '',
  work_type    text,
  tsv          tsvector GENERATED ALWAYS AS (
                 setweight(to_tsvector('simple', COALESCE(title_norm, '')), 'A')
                 || setweight(to_tsvector('simple', COALESCE(body_norm, '')), 'B')
               ) STORED,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_work_search_documents_title CHECK (
    char_length(btrim(title, E' \t\n\r')) BETWEEN 1 AND 300
  ),
  CONSTRAINT chk_work_search_documents_title_norm CHECK (
    char_length(btrim(title_norm, E' \t\n\r')) >= 1
  )
);

CREATE INDEX IF NOT EXISTS idx_work_search_documents_tsv
  ON work_search_documents USING GIN (tsv);

CREATE INDEX IF NOT EXISTS idx_work_search_documents_village_type
  ON work_search_documents (village_id, work_type);

DROP TRIGGER IF EXISTS trg_work_search_documents_updated_at ON work_search_documents;
CREATE TRIGGER trg_work_search_documents_updated_at
  BEFORE UPDATE ON work_search_documents
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE work_search_documents IS
  'Tài liệu tìm kiếm toàn văn chỉ chứa các công trình đang ở trạng thái published (MM-SEARCH-01); cột tsv tự động sinh từ title_norm và body_norm bằng cấu hình ''simple''.';

COMMIT;
