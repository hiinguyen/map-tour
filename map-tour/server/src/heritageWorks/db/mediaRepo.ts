import type {
  MediaAssetRow,
  MediaAssetType,
  MediaAssetVersionRow,
  MediaAvailability,
  MediaDerivativeRow,
  MediaDerivativeVariant,
  MediaExternalKind,
  MediaRightsStatus,
  Queryable,
  WorkMediaLinkRole,
  WorkMediaLinkRow,
} from './types.js';

export interface InsertMediaAssetInput {
  assetCode: string;
  villageId: string;
  mediaType: MediaAssetType;
  availability?: MediaAvailability;
  rightsStatus?: MediaRightsStatus;
  rightsHolder?: string | null;
  license?: string | null;
  creator?: string | null;
  capturedAtText?: string | null;
  title?: string | null;
  altText?: string | null;
  externalRef?: string | null;
  externalKind?: MediaExternalKind | null;
  externalKey?: string | null;
  currentVersion?: number;
  mime?: string | null;
  byteSize?: number | null;
  sha256?: string | null;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
  storageKey?: string | null;
  legacyMediaId?: string | null;
  createdBy?: string | null;
}

export interface InsertMediaAssetVersionInput {
  assetId: string;
  version: number;
  storageKey: string;
  sha256: string;
  mime: string;
  byteSize: number;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
  reason?: string | null;
  createdBy?: string | null;
}

export interface InsertMediaDerivativeInput {
  assetId: string;
  assetVersion: number;
  variant: MediaDerivativeVariant;
  mime: string;
  width: number;
  height: number;
  byteSize: number;
  sha256: string;
  storageKey: string;
}

export interface InsertWorkMediaLinkInput {
  workId: string;
  sectionId: string;
  assetId: string;
  role: WorkMediaLinkRole;
  caption?: string | null;
  sortOrder?: number;
  sourceRefId?: string | null;
}

const MEDIA_ASSET_COLS = `
  id, asset_code, village_id, media_type, availability, rights_status,
  rights_holder, license, creator, captured_at_text, title, alt_text,
  external_ref, external_kind, external_key, current_version,
  mime, byte_size, sha256, width, height, duration_ms, storage_key,
  legacy_media_id, created_by, created_at, updated_at
`;

const MEDIA_ASSET_VERSION_COLS = `
  id, asset_id, version, storage_key, sha256, mime, byte_size,
  width, height, duration_ms, reason, created_by, created_at
`;

const MEDIA_DERIVATIVE_COLS = `
  id, asset_id, asset_version, variant, mime, width, height,
  byte_size, sha256, storage_key, created_at
`;

const WORK_MEDIA_LINK_COLS = `
  id, work_id, section_id, asset_id, role, caption, sort_order, source_ref_id, created_at
`;

export async function insertMediaAsset(
  db: Queryable,
  input: InsertMediaAssetInput,
): Promise<MediaAssetRow> {
  const result = await db.query<MediaAssetRow>(
    `INSERT INTO media_assets (
       asset_code, village_id, media_type, availability, rights_status,
       rights_holder, license, creator, captured_at_text, title, alt_text,
       external_ref, external_kind, external_key, current_version,
       mime, byte_size, sha256, width, height, duration_ms, storage_key,
       legacy_media_id, created_by
     )
     VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9, $10, $11,
       $12, $13, $14, $15,
       $16, $17, $18, $19, $20, $21, $22,
       $23, $24
     )
     RETURNING ${MEDIA_ASSET_COLS}`,
    [
      input.assetCode,
      input.villageId,
      input.mediaType,
      input.availability ?? 'missing',
      input.rightsStatus ?? 'pending',
      input.rightsHolder ?? null,
      input.license ?? null,
      input.creator ?? null,
      input.capturedAtText ?? null,
      input.title ?? null,
      input.altText ?? null,
      input.externalRef ?? null,
      input.externalKind ?? null,
      input.externalKey ?? null,
      input.currentVersion ?? 0,
      input.mime ?? null,
      input.byteSize ?? null,
      input.sha256 ?? null,
      input.width ?? null,
      input.height ?? null,
      input.durationMs ?? null,
      input.storageKey ?? null,
      input.legacyMediaId ?? null,
      input.createdBy ?? null,
    ],
  );
  return result.rows[0];
}

export async function getMediaAssetById(
  db: Queryable,
  assetId: string,
): Promise<MediaAssetRow | null> {
  const result = await db.query<MediaAssetRow>(
    `SELECT ${MEDIA_ASSET_COLS}
       FROM media_assets
      WHERE id = $1`,
    [assetId],
  );
  return result.rows[0] ?? null;
}

export async function getMediaAssetByExternalKey(
  db: Queryable,
  externalKey: string,
): Promise<MediaAssetRow | null> {
  const result = await db.query<MediaAssetRow>(
    `SELECT ${MEDIA_ASSET_COLS}
       FROM media_assets
      WHERE external_key = $1`,
    [externalKey],
  );
  return result.rows[0] ?? null;
}

export async function insertMediaAssetVersion(
  db: Queryable,
  input: InsertMediaAssetVersionInput,
): Promise<MediaAssetVersionRow> {
  const result = await db.query<MediaAssetVersionRow>(
    `INSERT INTO media_asset_versions (
       asset_id, version, storage_key, sha256, mime, byte_size,
       width, height, duration_ms, reason, created_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING ${MEDIA_ASSET_VERSION_COLS}`,
    [
      input.assetId,
      input.version,
      input.storageKey,
      input.sha256,
      input.mime,
      input.byteSize,
      input.width ?? null,
      input.height ?? null,
      input.durationMs ?? null,
      input.reason ?? null,
      input.createdBy ?? null,
    ],
  );
  return result.rows[0];
}

/**
 * Inserts a new immutable version row and updates media_assets to point to it with
 * availability = 'available'. Caller should run this inside a transaction.
 */
export async function recordMediaAssetVersion(
  db: Queryable,
  input: InsertMediaAssetVersionInput,
): Promise<{ version: MediaAssetVersionRow; asset: MediaAssetRow }> {
  const versionRow = await insertMediaAssetVersion(db, input);
  const assetRes = await db.query<MediaAssetRow>(
    `UPDATE media_assets
        SET current_version = $2,
            storage_key     = $3,
            sha256          = $4,
            mime            = $5,
            byte_size       = $6,
            width           = $7,
            height          = $8,
            duration_ms     = $9,
            availability    = 'available'
      WHERE id = $1
     RETURNING ${MEDIA_ASSET_COLS}`,
    [
      input.assetId,
      input.version,
      input.storageKey,
      input.sha256,
      input.mime,
      input.byteSize,
      input.width ?? null,
      input.height ?? null,
      input.durationMs ?? null,
    ],
  );
  return { version: versionRow, asset: assetRes.rows[0] };
}

export async function insertMediaDerivative(
  db: Queryable,
  input: InsertMediaDerivativeInput,
): Promise<MediaDerivativeRow> {
  const result = await db.query<MediaDerivativeRow>(
    `INSERT INTO media_derivatives (
       asset_id, asset_version, variant, mime, width, height, byte_size, sha256, storage_key
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING ${MEDIA_DERIVATIVE_COLS}`,
    [
      input.assetId,
      input.assetVersion,
      input.variant,
      input.mime,
      input.width,
      input.height,
      input.byteSize,
      input.sha256,
      input.storageKey,
    ],
  );
  return result.rows[0];
}

export async function insertWorkMediaLink(
  db: Queryable,
  input: InsertWorkMediaLinkInput,
): Promise<WorkMediaLinkRow> {
  const result = await db.query<WorkMediaLinkRow>(
    `INSERT INTO work_media_links (
       work_id, section_id, asset_id, role, caption, sort_order, source_ref_id
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING ${WORK_MEDIA_LINK_COLS}`,
    [
      input.workId,
      input.sectionId,
      input.assetId,
      input.role,
      input.caption ?? null,
      input.sortOrder ?? 0,
      input.sourceRefId ?? null,
    ],
  );
  return result.rows[0];
}

export async function listWorkMediaLinks(
  db: Queryable,
  workId: string,
): Promise<WorkMediaLinkRow[]> {
  const result = await db.query<WorkMediaLinkRow>(
    `SELECT ${WORK_MEDIA_LINK_COLS}
       FROM work_media_links
      WHERE work_id = $1
      ORDER BY sort_order ASC, created_at ASC, id ASC`,
    [workId],
  );
  return result.rows;
}
