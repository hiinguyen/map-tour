-- Bổ sung danh mục tài nguyên du lịch do quản trị gán theo CR-02:
--   * Bảng tourism_resource_categories: cây danh mục chuẩn hoá (49 nút, 36 mục lá).
--   * Bảng survey_record_categories: gắn mỗi hồ sơ khảo sát với 1 mục chính (primary)
--     và các mục phụ (secondary) — chỉ cho phép mục lá ở tầng CSDL.
--   * Mở rộng ràng buộc action trên survey_record_events thêm sự kiện 'categorized'.
--
-- Vì sao mở rộng (expand-only):
--   Không chỉnh sửa hay xoá dữ liệu hồ sơ khảo sát đã có và không đụng tới bảng sites
--   (loại điểm bản đồ là khái niệm độc lập). Danh mục tài nguyên là phân loại nội bộ
--   do quản trị gán, không phải nội dung do người dân gửi và không hiển thị công khai.
--
-- Bất biến:
--   * tourism_resource_categories.code khớp '^[1-9](\.[1-9][0-9]?)*$'
--   * level thuộc 1..4 và bằng số phân đoạn phân tách bởi dấu chấm trong code
--   * (level = 1) <=> (parent_code IS NULL)
--   * name sau khi btrim không rỗng; sort_order >= 1
--   * survey_record_categories chỉ tham chiếu mục lá qua khoá ngoại ghép (code, is_leaf)
--     với category_is_leaf = true
--   * Mỗi hồ sơ có tối đa 1 mục primary (chỉ mục duy nhất bán phần); không trùng cặp
--     (record_id, category_code)
--   * Giới hạn tối đa 3 mục secondary cho mỗi hồ sơ được kiểm soát ở tầng dịch vụ
--     (surveyService.ts), không đặt ràng buộc số lượng ở mức CSDL
--   * survey_record_events.action bổ sung 'categorized' (giữ nguyên toàn bộ giá trị của 017)
--
-- Expand-only: không sửa/xoá dữ liệu hồ sơ hiện có.
-- Idempotent: CREATE TABLE/INDEX IF NOT EXISTS, INSERT ... ON CONFLICT DO UPDATE
-- (cho bảng danh mục mới), DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT, COMMENT ON.

BEGIN;

-- ============================================================
-- 1. Bảng tourism_resource_categories — cây danh mục tài nguyên du lịch
-- ============================================================
CREATE TABLE IF NOT EXISTS tourism_resource_categories (
  code        text PRIMARY KEY,
  parent_code text REFERENCES tourism_resource_categories (code),
  level       smallint NOT NULL,
  name        text NOT NULL,
  examples    text,
  sort_order  int NOT NULL,
  is_leaf     boolean NOT NULL,
  CONSTRAINT uq_tourism_resource_categories_code_leaf UNIQUE (code, is_leaf),
  CONSTRAINT chk_tourism_resource_categories_code CHECK (
    code ~ '^[1-9](\.[1-9][0-9]?)*$'
  ),
  CONSTRAINT chk_tourism_resource_categories_level CHECK (
    level BETWEEN 1 AND 4
    AND level = array_length(string_to_array(code, '.'), 1)
  ),
  CONSTRAINT chk_tourism_resource_categories_parent_level CHECK (
    (level = 1) = (parent_code IS NULL)
  ),
  CONSTRAINT chk_tourism_resource_categories_name CHECK (
    char_length(btrim(name, E' \t\n\r')) > 0
  ),
  CONSTRAINT chk_tourism_resource_categories_sort_order CHECK (
    sort_order >= 1
  )
);

CREATE INDEX IF NOT EXISTS idx_tourism_resource_categories_parent_sort
  ON tourism_resource_categories (parent_code, sort_order);

COMMENT ON TABLE tourism_resource_categories IS
  'Danh mục tài nguyên du lịch chuẩn hoá theo CR-02 (49 nút, 36 mục lá). Chỉ dùng cho phân loại quản trị, KHÔNG phải nội dung do người dân gửi.';

-- Nạp đúng cây 49 nút (36 mục lá: 31 dưới nhánh 1, 5 dưới nhánh 2), cha trước con sau.
INSERT INTO tourism_resource_categories (code, parent_code, level, name, examples, sort_order, is_leaf)
VALUES
  ('1',       NULL,    1, 'Tài nguyên du lịch văn hóa', NULL, 1, false),
  ('1.1',     '1',     2, 'Văn hóa vật thể', NULL, 1, false),
  ('1.1.1',   '1.1',   3, 'Di sản kiến trúc, không gian và sản xuất', NULL, 1, false),
  ('1.1.1.1', '1.1.1', 4, 'Công trình tôn giáo tín ngưỡng', 'đình, chùa, đền, miếu, văn chỉ, nhà thờ họ…', 1, true),
  ('1.1.1.2', '1.1.1', 4, 'Công trình nhà ở truyền thống / nhà cổ', NULL, 2, true),
  ('1.1.1.3', '1.1.1', 4, 'Công trình sinh hoạt cộng đồng', 'cổng làng, giếng cổ, cầu đá, điếm canh, chợ làng…', 3, true),
  ('1.1.1.4', '1.1.1', 4, 'Công trình, không gian sản xuất nghề truyền thống', 'lò gạch, lò gốm, xưởng thủ công, sân phơi…', 4, true),
  ('1.1.1.5', '1.1.1', 4, 'Tổ hợp cảnh quan văn hóa – kiến trúc truyền thống', 'cụm cây đa – bến nước – sân đình, cổng làng – cây cổ thụ, tuyến đường làng ngõ xóm…', 5, true),
  ('1.1.2',   '1.1',   3, 'Di vật, cổ vật và nghệ thuật tạo hình – trang trí', NULL, 2, false),
  ('1.1.2.1', '1.1.2', 4, 'Hội họa truyền thống', 'tranh dân gian, tranh thờ, tranh tường hoặc các hình vẽ màu khác', 1, true),
  ('1.1.2.2', '1.1.2', 4, 'Chạm khắc và trang trí kiến trúc', 'trang trí gắn với mái nhà, chạm khắc trực tiếp trên cấu kiện kiến trúc, trang trí rời gắn với cấu kiện kiến trúc', 2, true),
  ('1.1.2.3', '1.1.2', 4, 'Điêu khắc', 'tượng thờ, tượng không thờ cúng, phù điêu', 3, true),
  ('1.1.2.4', '1.1.2', 4, 'Đồ thờ và đồ nghi lễ', 'án thờ, sập thờ, khám thờ, đồ tự khí, đồ tế khí, đồ nghi trượng', 4, true),
  ('1.1.2.5', '1.1.2', 4, 'Nhạc cụ nghi lễ', 'chuông, trống, khánh, mõ', 5, true),
  ('1.1.2.6', '1.1.2', 4, 'Văn bia và tư liệu Hán Nôm', 'bia chữ, bia phù điêu, bia ma nhai, sắc phong, gia phả…', 6, true),
  ('1.2',     '1',     2, 'Văn hóa phi vật thể', NULL, 2, false),
  ('1.2.1',   '1.2',   3, 'Lễ hội, tín ngưỡng và tập quán xã hội', NULL, 1, false),
  ('1.2.1.1', '1.2.1', 4, 'Lễ hội', 'lễ hội làng, lễ hội nghề, lễ hội theo mùa hoặc tưởng niệm nhân vật, sự kiện; nghi thức, hoạt động và không gian thực hành gắn với lễ hội', 1, true),
  ('1.2.1.2', '1.2.1', 4, 'Tín ngưỡng thờ Mẫu', NULL, 2, true),
  ('1.2.1.3', '1.2.1', 4, 'Tín ngưỡng phồn thực', NULL, 3, true),
  ('1.2.1.4', '1.2.1', 4, 'Tín ngưỡng thờ thành hoàng và thờ tổ nghề', NULL, 4, true),
  ('1.2.1.5', '1.2.1', 4, 'Tín ngưỡng, tập quán xã hội khác', 'hương ước, lệ làng, phong tục…', 5, true),
  ('1.2.1.6', '1.2.1', 4, 'Tập quán xã hội, hương ước, lệ làng, phong tục, nghi lễ cộng đồng và trò chơi dân gian', NULL, 6, true),
  ('1.2.2',   '1.2',   3, 'Nghệ thuật trình diễn dân gian', NULL, 2, false),
  ('1.2.2.1', '1.2.2', 4, 'Chèo', NULL, 1, true),
  ('1.2.2.2', '1.2.2', 4, 'Múa rối nước', NULL, 2, true),
  ('1.2.2.3', '1.2.2', 4, 'Quan họ', NULL, 3, true),
  ('1.2.2.4', '1.2.2', 4, 'Ca trù', NULL, 4, true),
  ('1.2.2.5', '1.2.2', 4, 'Xẩm', NULL, 5, true),
  ('1.2.2.6', '1.2.2', 4, 'Nghệ thuật trình diễn khác', 'chầu văn, hát trống quân, hát ví…', 6, true),
  ('1.2.3',   '1.2',   3, 'Nghề thủ công truyền thống', NULL, 3, false),
  ('1.2.3.1', '1.2.3', 4, 'Tri thức và kỹ năng nghề', 'tri thức, kỹ năng, bí quyết chế tác, quy trình thực hành nghề, công cụ nghề, nghệ nhân và hình thức truyền dạy', 1, true),
  ('1.2.3.2', '1.2.3', 4, 'Sản phẩm thủ công mỹ nghệ, sản phẩm nghề đặc trưng', 'thể hiện kỹ thuật, tri thức, thẩm mỹ và bản sắc của nghề tại địa phương', 2, true),
  ('1.2.4',   '1.2',   3, 'Ẩm thực và tri thức dân gian', NULL, 4, false),
  ('1.2.4.1', '1.2.4', 4, 'Ẩm thực truyền thống', 'món ăn, thức uống, nguyên liệu, cách chế biến, bảo quản và tập quán ẩm thực truyền thống của địa phương', 1, true),
  ('1.2.4.2', '1.2.4', 4, 'Tri thức chữa bệnh bằng lá thuốc / y dược cổ truyền', NULL, 2, true),
  ('1.2.4.3', '1.2.4', 4, 'Tri thức may đo trang phục truyền thống', NULL, 3, true),
  ('1.2.4.4', '1.2.4', 4, 'Tri thức dân gian khác', 'canh tác nông nghiệp, thủy lợi, xây dựng truyền thống', 4, true),
  ('1.2.5',   '1.2',   3, 'Tiếng nói, chữ viết và ngữ văn dân gian', NULL, 5, false),
  ('1.2.5.1', '1.2.5', 4, 'Ngữ văn dân gian', 'truyền thuyết, ca dao, tục ngữ, câu đố, giai thoại, truyện kể về làng và các hình thức ngữ văn dân gian khác…', 1, true),
  ('1.2.6',   '1.2',   3, 'Các giá trị văn hóa khác', NULL, 6, false),
  ('1.2.6.1', '1.2.6', 4, 'Sự kiện, nhân vật, danh nhân, tổ nghề và ký ức lịch sử – văn hóa của cộng đồng', 'anh hùng dân tộc, tổ nghề, danh nhân khoa bảng…', 1, true),
  ('2',       NULL,    1, 'Tài nguyên du lịch tự nhiên', NULL, 2, false),
  ('2.1',     '2',     2, 'Cảnh quan thiên nhiên', 'cánh đồng lúa, đầm sen, vùng trồng hoa / cây cảnh, vườn cây ăn quả và các không gian tự nhiên đặc trưng khác của làng…', 1, true),
  ('2.2',     '2',     2, 'Các yếu tố địa chất, địa mạo', 'núi, đồi, gò, hang động, bãi bồi ven sông…', 2, true),
  ('2.3',     '2',     2, 'Khí hậu, thủy văn, hệ sinh thái', NULL, 3, false),
  ('2.3.1',   '2.3',   3, 'Hệ thống sông, hồ tự nhiên, đầm phá, vùng đất ngập nước', NULL, 1, true),
  ('2.3.2',   '2.3',   3, 'Hệ sinh thái và đa dạng sinh học bản địa', 'nơi cư trú hoặc sinh sản của các loài động, thực vật tiêu biểu (khu vực chim làm tổ, vườn cò, rừng ngập mặn ven biển…)', 2, true),
  ('2.3.3',   '2.3',   3, 'Cây di sản, cây cổ thụ có giá trị tự nhiên, cảnh quan', NULL, 3, true)
ON CONFLICT (code) DO UPDATE SET
  parent_code = EXCLUDED.parent_code,
  level       = EXCLUDED.level,
  name        = EXCLUDED.name,
  examples    = EXCLUDED.examples,
  sort_order  = EXCLUDED.sort_order,
  is_leaf     = EXCLUDED.is_leaf;

-- ============================================================
-- 2. Bảng survey_record_categories — phân loại tài nguyên cho từng hồ sơ
-- ============================================================
CREATE TABLE IF NOT EXISTS survey_record_categories (
  record_id         uuid NOT NULL REFERENCES survey_records (id) ON DELETE CASCADE,
  category_code     text NOT NULL,
  category_is_leaf  boolean NOT NULL DEFAULT true,
  role              text NOT NULL,
  assigned_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, category_code),
  CONSTRAINT chk_survey_record_categories_is_leaf CHECK (category_is_leaf),
  CONSTRAINT fk_survey_record_categories_leaf
    FOREIGN KEY (category_code, category_is_leaf)
    REFERENCES tourism_resource_categories (code, is_leaf),
  CONSTRAINT chk_survey_record_categories_role CHECK (role IN ('primary', 'secondary'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_survey_record_categories_primary_unique
  ON survey_record_categories (record_id)
  WHERE role = 'primary';

CREATE INDEX IF NOT EXISTS idx_survey_record_categories_category_code
  ON survey_record_categories (category_code);

COMMENT ON TABLE survey_record_categories IS
  'Phân loại danh mục tài nguyên du lịch do quản trị gán cho hồ sơ khảo sát (CR-02). Đây là phân loại quản trị, KHÔNG phải nội dung do người dân cung cấp và KHÔNG công khai.';

COMMENT ON COLUMN survey_record_categories.role IS
  'Vai trò phân loại: primary (mục chính, tối đa 1 mục/hồ sơ ở mức CSDL) hoặc secondary (mục phụ, tối đa 3 mục/hồ sơ ở tầng dịch vụ).';

-- ============================================================
-- 3. Mở rộng ràng buộc action trên survey_record_events
-- ============================================================
ALTER TABLE survey_record_events DROP CONSTRAINT IF EXISTS chk_survey_record_events_action;
ALTER TABLE survey_record_events ADD CONSTRAINT chk_survey_record_events_action CHECK (
  action IN (
    'created',
    'saved',
    'submitted',
    'admin_edited',
    'returned',
    'approved',
    'rejected',
    'media_added',
    'media_removed',
    'categorized'
  )
);

COMMENT ON COLUMN survey_record_events.snapshot IS
  'Bản chụp JSON gắn với sự kiện: {title, answers, restricted_answers} khi action = submitted; {primary, secondary} (mã danh mục) khi action = categorized. KHÔNG phải dữ liệu công khai.';

COMMIT;
