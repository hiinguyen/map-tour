-- Bổ sung vùng đệm nhập tài nguyên du lịch cho Module 4.2 (nhập .xlsx, .xml, .json):
--   * Bảng resource_import_batches: nhật ký lô nhập (định dạng, tên file đã làm sạch, SHA-256,
--     dung lượng, thông tin mẫu, nguồn dữ liệu, trạng thái previewed/committed/cancelled/expired,
--     số liệu theo outcome, actor = 'admin', request_id, thời điểm tạo và xác nhận).
--   * Bảng resource_import_rows: từng dòng dữ liệu đã chuẩn hoá (normalized jsonb), danh sách lỗi
--     và cảnh báo theo cột/trường, trạng thái outcome, danh sách tài nguyên nghi trùng và liên kết
--     tới tài nguyên đã tạo sau khi xác nhận. Không lưu file gốc.
--   * Bổ sung khoá ngoại tourism_resources.import_batch_id → resource_import_batches(id) ON DELETE SET NULL.
--
-- Vì sao mở rộng (expand-only):
--   Không sửa/xoá dữ liệu tài nguyên hiện có hay các luồng nhập cũ (phiếu khảo sát làng, KML).
--   Mọi dòng nhập chỉ đi vào vùng đệm xem trước và chỉ tạo mới tourism_resources sau khi quản trị
--   xác nhận trong một giao dịch duy nhất.
--
-- Bất biến:
--   * resource_import_batches.format thuộc ('xlsx', 'xml', 'json')
--   * resource_import_batches.file_name sau btrim dài 1..255; file_sha256 là 64 ký tự hex thường; file_size > 0
--   * resource_import_batches.source_name sau btrim dài 1..200
--   * resource_import_batches.status thuộc ('previewed', 'committed', 'cancelled', 'expired')
--   * resource_import_batches.template_kind thuộc ('general', 'group', 'category', 'none') khi khác NULL
--   * resource_import_batches.counts là JSON object; row_count >= 0; actor = 'admin'
--   * resource_import_rows.row_no >= 1; PK (batch_id, row_no)
--   * resource_import_rows.outcome thuộc ('new', 'duplicate_suspect', 'already_imported', 'error',
--     'needs_review', 'imported', 'skipped')
--   * resource_import_rows.normalized là JSON object; errors và warnings là JSON array
--   * tourism_resources.import_batch_id tham chiếu resource_import_batches(id) ON DELETE SET NULL
--
-- Expand-only: không sửa/xoá dữ liệu hiện có.
-- Idempotent: CREATE TABLE/INDEX IF NOT EXISTS, DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT, COMMENT ON.

BEGIN;

-- ============================================================
-- 1. Bảng resource_import_batches — nhật ký lô nhập tài nguyên
-- ============================================================
CREATE TABLE IF NOT EXISTS resource_import_batches (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  format                  text NOT NULL,
  file_name               text NOT NULL,
  file_sha256             char(64) NOT NULL,
  file_size               integer NOT NULL,
  template_kind           text,
  template_group          text,
  template_category_code  text,
  template_version        text,
  source_name             text NOT NULL,
  status                  text NOT NULL DEFAULT 'previewed',
  row_count               integer NOT NULL DEFAULT 0,
  counts                  jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor                   text NOT NULL DEFAULT 'admin',
  request_id              text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  committed_at            timestamptz,
  CONSTRAINT chk_resource_import_batches_format CHECK (
    format IN ('xlsx', 'xml', 'json')
  ),
  CONSTRAINT chk_resource_import_batches_file_name CHECK (
    char_length(btrim(file_name, E' \t\n\r')) BETWEEN 1 AND 255
  ),
  CONSTRAINT chk_resource_import_batches_file_sha256 CHECK (
    file_sha256 ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT chk_resource_import_batches_file_size CHECK (
    file_size > 0
  ),
  CONSTRAINT chk_resource_import_batches_template_kind CHECK (
    template_kind IS NULL OR template_kind IN ('general', 'group', 'category', 'none')
  ),
  CONSTRAINT chk_resource_import_batches_template_group CHECK (
    template_group IS NULL
    OR template_group IN ('kien_truc', 'my_thuat', 'phi_vat_the', 'canh_quan', 'san_pham', 'tu_nhien')
  ),
  CONSTRAINT chk_resource_import_batches_source_name CHECK (
    char_length(btrim(source_name, E' \t\n\r')) BETWEEN 1 AND 200
  ),
  CONSTRAINT chk_resource_import_batches_status CHECK (
    status IN ('previewed', 'committed', 'cancelled', 'expired')
  ),
  CONSTRAINT chk_resource_import_batches_row_count CHECK (
    row_count >= 0
  ),
  CONSTRAINT chk_resource_import_batches_counts_object CHECK (
    jsonb_typeof(counts) = 'object'
  ),
  CONSTRAINT chk_resource_import_batches_actor CHECK (
    actor IN ('admin')
  )
);

CREATE INDEX IF NOT EXISTS idx_resource_import_batches_created_at
  ON resource_import_batches (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_resource_import_batches_status
  ON resource_import_batches (status);

COMMENT ON TABLE resource_import_batches IS
  'Nhật ký và vùng đệm lô nhập tài nguyên du lịch từ file .xlsx/.xml/.json (Module 4.2). Không lưu file gốc, chỉ lưu checksum SHA-256 và dữ liệu đã chuẩn hoá.';

-- ============================================================
-- 2. Bảng resource_import_rows — chi tiết từng dòng của lô nhập
-- ============================================================
CREATE TABLE IF NOT EXISTS resource_import_rows (
  batch_id      uuid NOT NULL REFERENCES resource_import_batches (id) ON DELETE CASCADE,
  row_no        integer NOT NULL,
  external_ref  text,
  normalized    jsonb NOT NULL DEFAULT '{}'::jsonb,
  errors        jsonb NOT NULL DEFAULT '[]'::jsonb,
  warnings      jsonb NOT NULL DEFAULT '[]'::jsonb,
  outcome       text NOT NULL,
  duplicate_of  uuid[],
  resource_id   uuid REFERENCES tourism_resources (id) ON DELETE SET NULL,
  PRIMARY KEY (batch_id, row_no),
  CONSTRAINT chk_resource_import_rows_row_no CHECK (
    row_no >= 1
  ),
  CONSTRAINT chk_resource_import_rows_normalized_object CHECK (
    jsonb_typeof(normalized) = 'object'
  ),
  CONSTRAINT chk_resource_import_rows_errors_array CHECK (
    jsonb_typeof(errors) = 'array'
  ),
  CONSTRAINT chk_resource_import_rows_warnings_array CHECK (
    jsonb_typeof(warnings) = 'array'
  ),
  CONSTRAINT chk_resource_import_rows_outcome CHECK (
    outcome IN (
      'new',
      'duplicate_suspect',
      'already_imported',
      'error',
      'needs_review',
      'imported',
      'skipped'
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_resource_import_rows_batch_outcome
  ON resource_import_rows (batch_id, outcome);

COMMENT ON TABLE resource_import_rows IS
  'Chi tiết từng dòng trong lô nhập tài nguyên du lịch (Module 4.2): dữ liệu chuẩn hoá, lỗi/cảnh báo theo cột và kết quả đối chiếu.';

-- ============================================================
-- 3. Khoá ngoại tourism_resources.import_batch_id → resource_import_batches
-- ============================================================
ALTER TABLE tourism_resources
  DROP CONSTRAINT IF EXISTS fk_tourism_resources_import_batch;
ALTER TABLE tourism_resources
  ADD CONSTRAINT fk_tourism_resources_import_batch
  FOREIGN KEY (import_batch_id) REFERENCES resource_import_batches (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tourism_resources_import_batch_id
  ON tourism_resources (import_batch_id)
  WHERE import_batch_id IS NOT NULL;

COMMIT;
