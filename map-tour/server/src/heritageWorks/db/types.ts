import type { Pool, PoolClient } from 'pg';

export type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

// ============================================================
// Enum-like domain unions matching migration 025 CHECK constraints
// ============================================================

export type WorkSectionType =
  | 'general_intro'
  | 'courtyard'
  | 'building'
  | 'roof'
  | 'frame'
  | 'porch'
  | 'interior'
  | 'detail'
  | 'other';

export type MediaAssetType =
  | 'IMAGE'
  | 'DRAWING'
  | 'PANORAMA_360'
  | 'AUDIO'
  | 'VIDEO'
  | 'MODEL_3D';

export type MediaAvailability =
  | 'missing'
  | 'external_unverified'
  | 'available'
  | 'broken';

export type MediaRightsStatus =
  | 'pending'
  | 'granted'
  | 'restricted'
  | 'denied';

export type MediaExternalKind = 'drive_url' | 'url' | 'filename';

export type MediaDerivativeVariant = 'thumb' | 'web' | 'large';

export type WorkMediaLinkRole =
  | 'cover'
  | 'gallery'
  | 'detail'
  | 'plan'
  | 'section_drawing'
  | 'panorama'
  | 'narration_audio'
  | 'narration_video'
  | 'evidence';

export type GeoVerification = 'unverified' | 'verified';

export type GeoDisplayPermission = 'public' | 'restricted' | 'hidden';

export type GeoJsonPosition = [number, number] | [number, number, number];

export interface GeoJsonPoint {
  type: 'Point';
  coordinates: GeoJsonPosition;
}

export interface GeoJsonPolygon {
  type: 'Polygon';
  coordinates: GeoJsonPosition[][];
}

export type GeoJsonGeometry = GeoJsonPoint | GeoJsonPolygon;

export type SourceLinkOrigin = 'cell_text' | 'hyperlink';

export type WorkImportProfile = 'A' | 'B';

export type WorkImportBatchStatus = 'staged' | 'committed' | 'discarded' | 'failed';

export type WorkImportItemKind =
  | 'section'
  | 'narrative'
  | 'media_ref'
  | 'survey_prompt'
  | 'issue';

export type WorkRevisionState =
  | 'draft'
  | 'submitted'
  | 'in_review'
  | 'approved'
  | 'returned'
  | 'rejected'
  | 'published'
  | 'superseded';

// ============================================================
// Database row interfaces (14 tables of migration 025)
// ============================================================

export interface HeritageWorkRow {
  id: string;
  resource_id: string;
  work_code: string;
  published_revision_id: string | null;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface WorkSectionRow {
  id: string;
  work_id: string;
  parent_id: string | null;
  section_code: string;
  section_type: WorkSectionType;
  title: string;
  sort_order: number;
  part_type: string | null;
  location_in_work: string | null;
  condition_note: string | null;
  survey_prompt: string | null;
  source_ref_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface WorkSectionTreeNode extends WorkSectionRow {
  children: WorkSectionTreeNode[];
}

export interface WorkNarrativeRow {
  id: string;
  section_id: string;
  language: string;
  original_text: string | null;
  verified_text: string | null;
  citation: string | null;
  audio_asset_id: string | null;
  video_asset_id: string | null;
  transcript: string | null;
  editor_note: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface MediaAssetRow {
  id: string;
  asset_code: string;
  village_id: string;
  media_type: MediaAssetType;
  availability: MediaAvailability;
  rights_status: MediaRightsStatus;
  rights_holder: string | null;
  license: string | null;
  creator: string | null;
  captured_at_text: string | null;
  title: string | null;
  alt_text: string | null;
  external_ref: string | null;
  external_kind: MediaExternalKind | null;
  external_key: string | null;
  current_version: number;
  mime: string | null;
  byte_size: string | null;
  sha256: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  storage_key: string | null;
  legacy_media_id: string | null;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface MediaAssetVersionRow {
  id: string;
  asset_id: string;
  version: number;
  storage_key: string;
  sha256: string;
  mime: string;
  byte_size: string;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  reason: string | null;
  created_by: string | null;
  created_at: Date;
}

export interface MediaDerivativeRow {
  id: string;
  asset_id: string;
  asset_version: number;
  variant: MediaDerivativeVariant;
  mime: string;
  width: number;
  height: number;
  byte_size: string;
  sha256: string;
  storage_key: string;
  created_at: Date;
}

export interface WorkMediaLinkRow {
  id: string;
  work_id: string;
  section_id: string;
  asset_id: string;
  role: WorkMediaLinkRole;
  caption: string | null;
  sort_order: number;
  source_ref_id: string | null;
  created_at: Date;
}

export interface WorkGeoFeatureRow {
  id: string;
  work_id: string;
  section_id: string | null;
  geometry: GeoJsonGeometry;
  crs: string;
  source: string;
  precision_m: string | null;
  verification: GeoVerification;
  display_permission: GeoDisplayPermission;
  created_at: Date;
  updated_at: Date;
}

export interface SourceReferenceRow {
  id: string;
  batch_id: string | null;
  source_file_name: string;
  source_sheet: string;
  source_cell: string;
  source_row: number;
  source_column: string;
  url_index: number | null;
  raw_value: string | null;
  link_origin: SourceLinkOrigin | null;
  created_at: Date;
}

export interface WorkImportBatchRow {
  id: string;
  profile: WorkImportProfile;
  village_id: string;
  resource_id: string | null;
  work_id: string | null;
  source_file_name: string;
  source_sheet: string;
  sha256: string;
  byte_size: string;
  storage_key: string;
  status: WorkImportBatchStatus;
  quality_report: Record<string, unknown>;
  created_by: string | null;
  committed_by: string | null;
  committed_at: Date | null;
  created_at: Date;
}

export interface WorkImportItemRow {
  id: string;
  batch_id: string;
  item_kind: WorkImportItemKind;
  source_cell: string | null;
  source_row: number | null;
  group_label: string | null;
  subsection_label: string | null;
  url_index: number | null;
  parsed: Record<string, unknown>;
  mapping: Record<string, unknown>;
  issues: string[];
  sort_order: number;
}

export interface WorkRevisionRow {
  id: string;
  work_id: string;
  revision_no: number;
  state: WorkRevisionState;
  content: Record<string, unknown> | null;
  content_sha256: string | null;
  created_by: string | null;
  submitted_by: string | null;
  submitted_at: Date | null;
  review_started_by: string | null;
  review_started_at: Date | null;
  decided_by: string | null;
  decided_at: Date | null;
  decision_reason: string | null;
  published_by: string | null;
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface WorkRevisionEventRow {
  id: string;
  revision_id: string;
  from_state: WorkRevisionState | null;
  to_state: WorkRevisionState;
  actor_user_id: string | null;
  reason: string | null;
  created_at: Date;
}

export interface WorkSearchDocumentRow {
  work_id: string;
  village_id: string;
  revision_id: string;
  title: string;
  title_norm: string;
  body_norm: string;
  work_type: string | null;
  tsv: string;
  updated_at: Date;
}
