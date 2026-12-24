-- Rollback cho migration 025 (WP 3.4.6). Chỉ xoá đối tượng do 025 tạo; không đụng bảng 000–024.
-- Nguồn: ROLLBACK_025_SQL trong map-tour/server/src/migrations025.int.test.ts @ d43620f.
-- Đã diễn tập 2026-12-15 trên PostgreSQL 16.16: schema và dữ liệu sau rollback giống hệt trước 025.
-- CẢNH BÁO: xoá toàn bộ dữ liệu hồ sơ công trình 3.4.6. Chỉ dùng khi chưa có dữ liệu 3.4.6 cần giữ; nếu có, khôi phục từ bản pg_dump trước 025.
BEGIN;
DROP TABLE IF EXISTS work_search_documents;
DROP TABLE IF EXISTS work_revision_events;
ALTER TABLE IF EXISTS heritage_works DROP CONSTRAINT IF EXISTS fk_heritage_works_published_revision;
DROP TABLE IF EXISTS work_revisions;
DROP TABLE IF EXISTS work_geo_features;
DROP TABLE IF EXISTS work_media_links;
DROP TABLE IF EXISTS work_narratives;
DROP TABLE IF EXISTS media_derivatives;
DROP TABLE IF EXISTS media_asset_versions;
DROP TABLE IF EXISTS media_assets;
DROP TABLE IF EXISTS work_sections;
DROP TABLE IF EXISTS source_references;
DROP TABLE IF EXISTS work_import_items;
DROP TABLE IF EXISTS work_import_batches;
DROP TABLE IF EXISTS heritage_works;
DROP FUNCTION IF EXISTS prevent_work_revision_content_mutation();
DROP FUNCTION IF EXISTS check_work_geo_feature_section();
DROP FUNCTION IF EXISTS check_media_asset_type_against_links();
DROP FUNCTION IF EXISTS validate_work_media_link();
DROP FUNCTION IF EXISTS prevent_work_narrative_original_text_change();
DROP FUNCTION IF EXISTS check_work_section_hierarchy();
DROP FUNCTION IF EXISTS check_heritage_work_resource_group();
DROP FUNCTION IF EXISTS is_valid_wgs84_geojson(jsonb);
DROP FUNCTION IF EXISTS prevent_heritage_append_only_mutation();
DELETE FROM schema_migrations WHERE filename = '025_heritage_work_media.sql';
COMMIT;
