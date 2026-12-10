import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type { Pool } from 'pg';
import sharp, { type Metadata } from 'sharp';
import { env } from '../../env.js';
import { recordAuditEvent } from '../../iam/audit.js';
import { IamError } from '../../iam/errors.js';
import { withTransaction } from '../../survey/surveyCommon.js';
import { isUuid } from '../../survey/surveyStorage.js';
import {
  insertMediaAssetVersion,
  insertMediaDerivative,
  type MediaAssetRow,
  type MediaAssetVersionRow,
  type MediaDerivativeRow,
  type MediaDerivativeVariant,
  type MediaRightsStatus,
} from '../db/index.js';
import {
  validateUploadedMediaSignature,
  type MalwareScanner,
} from './fileSignature.js';
import {
  isValidSignedVariant,
  signMediaToken,
  verifySignedMediaToken,
  type SignedMediaTokenResult,
  type SigningKeyProvider,
} from './signing.js';
import {
  buildMediaStorageKey,
  movePrivateTempFileAtomic,
  resolvePrivateMediaPath,
  writePrivateBufferAtomic,
  type MediaVariantOrMaster,
} from './storage.js';

const DERIVATIVE_SPECS: ReadonlyArray<{
  variant: MediaDerivativeVariant;
  maxDimension: number;
  quality: number;
}> = [
  { variant: 'thumb', maxDimension: 320, quality: 78 },
  { variant: 'web', maxDimension: 1280, quality: 82 },
  { variant: 'large', maxDimension: 2560, quality: 86 },
];

const VALID_RIGHTS_STATUSES: ReadonlySet<MediaRightsStatus> = new Set([
  'pending',
  'granted',
  'restricted',
  'denied',
]);

const METADATA_PATCH_KEYS = new Set([
  'title',
  'alt_text',
  'creator',
  'rights_holder',
  'license',
  'captured_at_text',
]);

export interface MediaActorContext {
  userId: string;
  actorLabel?: string | null;
  ip?: string | null;
  correlationId?: string | null;
  httpMethod?: string | null;
  route?: string | null;
}

export type UploadedMediaPayload =
  | {
      kind: 'buffer';
      buffer: Buffer;
      originalName: string;
      declaredMime: string;
      byteSize: number;
    }
  | {
      kind: 'tempFile';
      tempFilePath: string;
      header: Buffer;
      sha256: string;
      originalName: string;
      declaredMime: string;
      byteSize: number;
    };

/**
 * Sanitized API representation of `media_assets` — NEVER includes `storage_key` or filesystem paths.
 */
export interface PublicSafeMediaAssetDto {
  id: string;
  assetCode: string;
  villageId: string;
  mediaType: MediaAssetRow['media_type'];
  availability: MediaAssetRow['availability'];
  rightsStatus: MediaAssetRow['rights_status'];
  rightsHolder: string | null;
  license: string | null;
  creator: string | null;
  capturedAtText: string | null;
  title: string | null;
  altText: string | null;
  currentVersion: number;
  mime: string | null;
  byteSize: number | null;
  sha256: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface MediaVersionDto {
  id: string;
  assetId: string;
  version: number;
  sha256: string;
  mime: string;
  byteSize: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  reason: string | null;
  createdAt: string;
}

export interface MediaDerivativeDto {
  id: string;
  assetId: string;
  assetVersion: number;
  variant: MediaDerivativeVariant;
  mime: string;
  width: number;
  height: number;
  byteSize: number;
  sha256: string;
}

export interface UploadVersionResult {
  asset: PublicSafeMediaAssetDto;
  version: MediaVersionDto;
  derivatives: MediaDerivativeDto[];
}

export interface UpdateMediaMetadataPatch {
  title?: string | null;
  alt_text?: string | null;
  creator?: string | null;
  rights_holder?: string | null;
  license?: string | null;
  captured_at_text?: string | null;
  rights_status?: MediaRightsStatus;
}

export interface FixityCheckResult {
  assetId: string;
  assetCode: string;
  version: number;
  ok: boolean;
  expectedSha256: string | null;
  actualSha256: string | null;
  availability: MediaAssetRow['availability'];
  reason?: 'no_master' | 'file_missing' | 'checksum_mismatch';
}

export interface ResolvedSignedMediaFile {
  absolutePath: string;
  mime: string;
  sha256: string;
  byteSize: number;
  remainingTtlSeconds: number;
}

const MEDIA_ASSET_COLS = `
  id, asset_code, village_id, media_type, availability, rights_status,
  rights_holder, license, creator, captured_at_text, title, alt_text,
  external_ref, external_kind, external_key, current_version,
  mime, byte_size, sha256, width, height, duration_ms, storage_key,
  legacy_media_id, created_by, created_at, updated_at
`;

export function toSafeMediaAssetDto(row: MediaAssetRow): PublicSafeMediaAssetDto {
  return {
    id: row.id,
    assetCode: row.asset_code,
    villageId: row.village_id,
    mediaType: row.media_type,
    availability: row.availability,
    rightsStatus: row.rights_status,
    rightsHolder: row.rights_holder,
    license: row.license,
    creator: row.creator,
    capturedAtText: row.captured_at_text,
    title: row.title,
    altText: row.alt_text,
    currentVersion: row.current_version,
    mime: row.mime,
    byteSize: row.byte_size !== null ? Number(row.byte_size) : null,
    sha256: row.sha256 ? row.sha256.trim() : null,
    width: row.width,
    height: row.height,
    durationMs: row.duration_ms,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function toSafeVersionDto(row: MediaAssetVersionRow): MediaVersionDto {
  return {
    id: row.id,
    assetId: row.asset_id,
    version: row.version,
    sha256: row.sha256.trim(),
    mime: row.mime,
    byteSize: Number(row.byte_size),
    width: row.width,
    height: row.height,
    durationMs: row.duration_ms,
    reason: row.reason,
    createdAt: row.created_at.toISOString(),
  };
}

function toSafeDerivativeDto(row: MediaDerivativeRow): MediaDerivativeDto {
  return {
    id: row.id,
    assetId: row.asset_id,
    assetVersion: row.asset_version,
    variant: row.variant,
    mime: row.mime,
    width: row.width,
    height: row.height,
    byteSize: Number(row.byte_size),
    sha256: row.sha256.trim(),
  };
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256FileStream(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function extractWavDurationMs(header: Buffer): number | null {
  if (
    header.length < 44 ||
    header.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    header.subarray(8, 12).toString('ascii') !== 'WAVE'
  ) {
    return null;
  }
  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (offset + 8 <= header.length) {
    const chunkId = header.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = header.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ' && offset + 24 <= header.length) {
      byteRate = header.readUInt32LE(offset + 16);
    } else if (chunkId === 'data') {
      dataSize = chunkSize;
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  if (byteRate > 0 && dataSize > 0) {
    return Math.round((dataSize / byteRate) * 1000);
  }
  return null;
}

interface GeneratedDerivativeFile {
  variant: MediaDerivativeVariant;
  buffer: Buffer;
  width: number;
  height: number;
  byteSize: number;
  sha256: string;
  mime: 'image/webp';
}

async function inspectImageAndGenerateDerivatives(
  buffer: Buffer,
  assetMediaType: MediaAssetRow['media_type'],
): Promise<{
  width: number;
  height: number;
  derivatives: GeneratedDerivativeFile[];
}> {
  let meta: Metadata;
  try {
    meta = await sharp(buffer, { failOn: 'error' }).metadata();
  } catch {
    throw new IamError(
      422,
      'file_signature_mismatch',
      'Tệp ảnh bị hỏng hoặc không giải mã được bằng bộ xử lý ảnh.',
    );
  }

  if (!meta.width || !meta.height || meta.width <= 0 || meta.height <= 0) {
    throw new IamError(422, 'file_signature_mismatch', 'Không đọc được kích thước hợp lệ của ảnh.');
  }

  // Account for EXIF orientations 5..8 which transpose width and height upon display
  const transposed = typeof meta.orientation === 'number' && meta.orientation >= 5 && meta.orientation <= 8;
  const effectiveWidth = transposed ? meta.height : meta.width;
  const effectiveHeight = transposed ? meta.width : meta.height;

  // MM-MEDIA-07: PANORAMA_360 must have 2:1 equirectangular aspect ratio (±1 px)
  if (assetMediaType === 'PANORAMA_360' && Math.abs(effectiveWidth - 2 * effectiveHeight) > 1) {
    throw new IamError(
      422,
      'panorama_aspect_invalid',
      `Ảnh panorama 360° bắt buộc có tỉ lệ 2:1 (±1 px); nhận được ${effectiveWidth}×${effectiveHeight}.`,
      { width: effectiveWidth, height: effectiveHeight },
    );
  }

  const derivatives: GeneratedDerivativeFile[] = [];
  for (const spec of DERIVATIVE_SPECS) {
    // `.rotate()` applies EXIF orientation; omitting `.withMetadata()` strips EXIF/GPS/IPTC/XMP
    const rendered = await sharp(buffer, { failOn: 'error' })
      .rotate()
      .resize({
        width: spec.maxDimension,
        height: spec.maxDimension,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: spec.quality })
      .toBuffer({ resolveWithObject: true });

    derivatives.push({
      variant: spec.variant,
      buffer: rendered.data,
      width: rendered.info.width,
      height: rendered.info.height,
      byteSize: rendered.data.byteLength,
      sha256: sha256Buffer(rendered.data),
      mime: 'image/webp',
    });
  }

  return {
    width: effectiveWidth,
    height: effectiveHeight,
    derivatives,
  };
}

export async function uploadMediaVersion(
  pool: Pool,
  input: {
    assetId: string;
    file: UploadedMediaPayload;
    reason?: string | null;
    actor: MediaActorContext;
    uploadsDir?: string;
    malwareScanner?: MalwareScanner;
  },
): Promise<UploadVersionResult> {
  if (!isUuid(input.assetId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài sản media.');
  }

  const uploadsDir = input.uploadsDir ?? env.resourceUploadsDir;
  const writtenFiles: string[] = [];

  try {
    const result = await withTransaction(pool, async (client) => {
      const assetRes = await client.query<MediaAssetRow>(
        `SELECT ${MEDIA_ASSET_COLS} FROM media_assets WHERE id = $1 FOR UPDATE`,
        [input.assetId],
      );
      if (assetRes.rowCount === 0) {
        throw new IamError(404, 'not_found', 'Không tìm thấy tài sản media.');
      }
      const asset = assetRes.rows[0];

      const header =
        input.file.kind === 'buffer'
          ? input.file.buffer.subarray(0, 64)
          : input.file.header;

      const sniffed = validateUploadedMediaSignature({
        header,
        declaredMime: input.file.declaredMime,
        originalName: input.file.originalName,
        byteSize: input.file.byteSize,
        assetMediaType: asset.media_type,
      });

      const nextVersion = asset.current_version + 1;
      const sha256 =
        input.file.kind === 'buffer'
          ? sha256Buffer(input.file.buffer)
          : input.file.sha256;

      let width: number | null = null;
      let height: number | null = null;
      let durationMs: number | null = null;
      let generatedDerivatives: GeneratedDerivativeFile[] = [];

      if (
        sniffed.family === 'image' &&
        (asset.media_type === 'IMAGE' ||
          asset.media_type === 'DRAWING' ||
          asset.media_type === 'PANORAMA_360')
      ) {
        const imageBuffer =
          input.file.kind === 'buffer'
            ? input.file.buffer
            : await fsp.readFile(input.file.tempFilePath);
        const inspected = await inspectImageAndGenerateDerivatives(imageBuffer, asset.media_type);
        width = inspected.width;
        height = inspected.height;
        generatedDerivatives = inspected.derivatives;
      } else if (sniffed.mime === 'audio/wav') {
        durationMs = extractWavDurationMs(header);
      }

      const masterStorageKey = buildMediaStorageKey({
        assetCode: asset.asset_code,
        version: nextVersion,
        variant: 'master',
        extension: sniffed.canonicalExt,
      });

      // Write master file atomically (old version directories are NEVER modified or removed — T26)
      let masterAbsPath: string;
      if (input.file.kind === 'buffer') {
        masterAbsPath = await writePrivateBufferAtomic(
          uploadsDir,
          masterStorageKey,
          input.file.buffer,
        );
      } else {
        masterAbsPath = await movePrivateTempFileAtomic(
          uploadsDir,
          input.file.tempFilePath,
          masterStorageKey,
        );
      }
      writtenFiles.push(masterAbsPath);

      if (input.malwareScanner) {
        const scan = await input.malwareScanner.scanFile(masterAbsPath);
        if (!scan.clean) {
          throw new IamError(
            422,
            'malware_detected',
            'Tệp không vượt qua kiểm tra an toàn mã độc.',
          );
        }
      }

      const reason =
        typeof input.reason === 'string' && input.reason.trim().length > 0
          ? input.reason.trim().slice(0, 500)
          : null;

      const versionRow = await insertMediaAssetVersion(client, {
        assetId: asset.id,
        version: nextVersion,
        storageKey: masterStorageKey,
        sha256,
        mime: sniffed.mime,
        byteSize: input.file.byteSize,
        width,
        height,
        durationMs,
        reason,
        createdBy: input.actor.userId,
      });

      const updatedAssetRes = await client.query<MediaAssetRow>(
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
          asset.id,
          nextVersion,
          masterStorageKey,
          sha256,
          sniffed.mime,
          input.file.byteSize,
          width,
          height,
          durationMs,
        ],
      );
      const updatedAsset = updatedAssetRes.rows[0];

      const derivativeRows: MediaDerivativeRow[] = [];
      for (const deriv of generatedDerivatives) {
        const derivStorageKey = buildMediaStorageKey({
          assetCode: asset.asset_code,
          version: nextVersion,
          variant: deriv.variant,
          extension: '.webp',
        });
        const derivAbsPath = await writePrivateBufferAtomic(
          uploadsDir,
          derivStorageKey,
          deriv.buffer,
        );
        writtenFiles.push(derivAbsPath);

        const derivRow = await insertMediaDerivative(client, {
          assetId: asset.id,
          assetVersion: nextVersion,
          variant: deriv.variant,
          mime: deriv.mime,
          width: deriv.width,
          height: deriv.height,
          byteSize: deriv.byteSize,
          sha256: deriv.sha256,
          storageKey: derivStorageKey,
        });
        derivativeRows.push(derivRow);
      }

      return {
        beforeVersion: asset.current_version,
        beforeAvailability: asset.availability,
        asset: updatedAsset,
        version: versionRow,
        derivatives: derivativeRows,
      };
    });

    await recordAuditEvent(pool, {
      actorUserId: input.actor.userId,
      actorKind: 'user',
      actorLabel: input.actor.actorLabel ?? null,
      action: 'heritage_media.upload_version',
      targetType: 'media_asset',
      targetId: result.asset.id,
      outcome: 'success',
      httpMethod: input.actor.httpMethod ?? null,
      route: input.actor.route ?? null,
      statusCode: 201,
      correlationId: input.actor.correlationId ?? null,
      ip: input.actor.ip ?? null,
      before: {
        currentVersion: result.beforeVersion,
        availability: result.beforeAvailability,
      },
      after: {
        assetCode: result.asset.asset_code,
        currentVersion: result.asset.current_version,
        availability: result.asset.availability,
        mime: result.asset.mime,
        sha256: result.asset.sha256?.trim() ?? null,
        byteSize: result.asset.byte_size !== null ? Number(result.asset.byte_size) : null,
        derivativeCount: result.derivatives.length,
      },
    });

    return {
      asset: toSafeMediaAssetDto(result.asset),
      version: toSafeVersionDto(result.version),
      derivatives: result.derivatives.map(toSafeDerivativeDto),
    };
  } catch (error) {
    // Roll back any newly written files on disk if transaction/processing failed
    for (const filePath of writtenFiles) {
      await fsp.unlink(filePath).catch(() => undefined);
    }
    if (input.file.kind === 'tempFile') {
      await fsp.unlink(input.file.tempFilePath).catch(() => undefined);
    }
    throw error;
  }
}

export async function updateMediaMetadata(
  pool: Pool,
  input: {
    assetId: string;
    patch: Record<string, unknown>;
    canUpdateMetadata: boolean;
    canApproveRights: boolean;
    actor: MediaActorContext;
  },
): Promise<PublicSafeMediaAssetDto> {
  if (!isUuid(input.assetId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài sản media.');
  }
  if (!input.patch || typeof input.patch !== 'object' || Array.isArray(input.patch)) {
    throw new IamError(422, 'invalid_patch', 'Dữ liệu cập nhật phải là đối tượng JSON.');
  }

  const keys = Object.keys(input.patch);
  if (keys.length === 0) {
    throw new IamError(422, 'invalid_patch', 'Cần cung cấp ít nhất một trường để cập nhật.');
  }

  const touchesRights = 'rights_status' in input.patch;
  const touchesMetadata = keys.some((k) => METADATA_PATCH_KEYS.has(k));

  for (const key of keys) {
    if (key !== 'rights_status' && !METADATA_PATCH_KEYS.has(key)) {
      throw new IamError(422, 'invalid_patch', `Trường không được phép cập nhật: "${key}".`);
    }
  }

  if (touchesRights && !input.canApproveRights) {
    throw new IamError(
      403,
      'forbidden',
      'Thay đổi trạng thái quyền khai thác (rights_status) yêu cầu quyền media.A.',
    );
  }
  if (touchesMetadata && !input.canUpdateMetadata) {
    throw new IamError(
      403,
      'forbidden',
      'Cập nhật siêu dữ liệu tài sản media yêu cầu quyền media.U.',
    );
  }

  const setClauses: string[] = [];
  const params: unknown[] = [input.assetId];

  for (const key of METADATA_PATCH_KEYS) {
    if (!(key in input.patch)) continue;
    const raw = input.patch[key];
    if (raw === null) {
      params.push(null);
      setClauses.push(`${key} = $${params.length}`);
    } else if (typeof raw === 'string') {
      const normalized = raw.normalize('NFC').trim();
      if (normalized.length > 500) {
        throw new IamError(422, 'invalid_patch', `Trường ${key} vượt quá 500 ký tự.`);
      }
      params.push(normalized.length > 0 ? normalized : null);
      setClauses.push(`${key} = $${params.length}`);
    } else {
      throw new IamError(422, 'invalid_patch', `Trường ${key} phải là chuỗi hoặc null.`);
    }
  }

  if (touchesRights) {
    const rawRights = input.patch.rights_status;
    if (typeof rawRights !== 'string' || !VALID_RIGHTS_STATUSES.has(rawRights as MediaRightsStatus)) {
      throw new IamError(
        422,
        'invalid_rights_status',
        'rights_status phải thuộc pending, granted, restricted hoặc denied.',
      );
    }
    params.push(rawRights);
    setClauses.push(`rights_status = $${params.length}`);
  }

  const { beforeRow, afterRow } = await withTransaction(pool, async (client) => {
    const existingRes = await client.query<MediaAssetRow>(
      `SELECT ${MEDIA_ASSET_COLS} FROM media_assets WHERE id = $1 FOR UPDATE`,
      [input.assetId],
    );
    if (existingRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy tài sản media.');
    }

    const updatedRes = await client.query<MediaAssetRow>(
      `UPDATE media_assets
          SET ${setClauses.join(', ')}
        WHERE id = $1
       RETURNING ${MEDIA_ASSET_COLS}`,
      params,
    );
    return { beforeRow: existingRes.rows[0], afterRow: updatedRes.rows[0] };
  });

  const beforeDto = toSafeMediaAssetDto(beforeRow);
  const afterDto = toSafeMediaAssetDto(afterRow);

  await recordAuditEvent(pool, {
    actorUserId: input.actor.userId,
    actorKind: 'user',
    actorLabel: input.actor.actorLabel ?? null,
    action: touchesRights ? 'heritage_media.update_rights' : 'heritage_media.update_metadata',
    targetType: 'media_asset',
    targetId: afterRow.id,
    outcome: 'success',
    httpMethod: input.actor.httpMethod ?? null,
    route: input.actor.route ?? null,
    statusCode: 200,
    correlationId: input.actor.correlationId ?? null,
    ip: input.actor.ip ?? null,
    before: {
      rightsStatus: beforeDto.rightsStatus,
      title: beforeDto.title,
      altText: beforeDto.altText,
      creator: beforeDto.creator,
      rightsHolder: beforeDto.rightsHolder,
      license: beforeDto.license,
      capturedAtText: beforeDto.capturedAtText,
    },
    after: {
      rightsStatus: afterDto.rightsStatus,
      title: afterDto.title,
      altText: afterDto.altText,
      creator: afterDto.creator,
      rightsHolder: afterDto.rightsHolder,
      license: afterDto.license,
      capturedAtText: afterDto.capturedAtText,
    },
  });

  return afterDto;
}

export async function verifyMediaFixity(
  pool: Pool,
  input: {
    assetId: string;
    actor: MediaActorContext;
    uploadsDir?: string;
  },
): Promise<FixityCheckResult> {
  if (!isUuid(input.assetId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài sản media.');
  }

  const uploadsDir = input.uploadsDir ?? env.resourceUploadsDir;

  const outcome = await withTransaction(pool, async (client) => {
    const assetRes = await client.query<MediaAssetRow>(
      `SELECT ${MEDIA_ASSET_COLS} FROM media_assets WHERE id = $1 FOR UPDATE`,
      [input.assetId],
    );
    if (assetRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy tài sản media.');
    }
    const asset = assetRes.rows[0];
    const expectedSha = asset.sha256 ? asset.sha256.trim() : null;

    if (!asset.storage_key || !expectedSha) {
      return {
        beforeAvailability: asset.availability,
        result: {
          assetId: asset.id,
          assetCode: asset.asset_code,
          version: asset.current_version,
          ok: false,
          expectedSha256: expectedSha,
          actualSha256: null,
          availability: asset.availability,
          reason: 'no_master' as const,
        },
      };
    }

    const masterPath = resolvePrivateMediaPath(uploadsDir, asset.storage_key);
    let actualSha: string | null = null;
    let fileMissing = false;
    try {
      actualSha = await sha256FileStream(masterPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        fileMissing = true;
      } else {
        throw err;
      }
    }

    if (fileMissing || actualSha !== expectedSha) {
      const updated = await client.query<{ availability: MediaAssetRow['availability'] }>(
        `UPDATE media_assets
            SET availability = 'broken'
          WHERE id = $1
         RETURNING availability`,
        [asset.id],
      );
      return {
        beforeAvailability: asset.availability,
        result: {
          assetId: asset.id,
          assetCode: asset.asset_code,
          version: asset.current_version,
          ok: false,
          expectedSha256: expectedSha,
          actualSha256: actualSha,
          availability: updated.rows[0].availability,
          reason: fileMissing ? ('file_missing' as const) : ('checksum_mismatch' as const),
        },
      };
    }

    return {
      beforeAvailability: asset.availability,
      result: {
        assetId: asset.id,
        assetCode: asset.asset_code,
        version: asset.current_version,
        ok: true,
        expectedSha256: expectedSha,
        actualSha256: actualSha,
        availability: asset.availability,
      },
    };
  });

  await recordAuditEvent(pool, {
    actorUserId: input.actor.userId,
    actorKind: 'user',
    actorLabel: input.actor.actorLabel ?? null,
    action: 'heritage_media.fixity_check',
    targetType: 'media_asset',
    targetId: outcome.result.assetId,
    outcome: outcome.result.ok ? 'success' : 'failed',
    httpMethod: input.actor.httpMethod ?? null,
    route: input.actor.route ?? null,
    statusCode: 200,
    correlationId: input.actor.correlationId ?? null,
    ip: input.actor.ip ?? null,
    before: { availability: outcome.beforeAvailability },
    after: {
      availability: outcome.result.availability,
      ok: outcome.result.ok,
      reason: outcome.result.reason ?? null,
    },
  });

  return outcome.result;
}

export async function createSignedMediaUrl(
  pool: Pool,
  input: {
    assetId: string;
    variant: string;
    ttlSeconds?: number;
    actor: MediaActorContext;
    nowMs?: number;
    signingKeyProvider?: SigningKeyProvider;
  },
): Promise<SignedMediaTokenResult> {
  if (!isUuid(input.assetId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài sản media.');
  }
  if (!isValidSignedVariant(input.variant)) {
    throw new IamError(
      400,
      'invalid_variant',
      'Tham số variant phải thuộc master, large, web hoặc thumb.',
    );
  }
  const variant: MediaVariantOrMaster = input.variant;

  const assetRes = await pool.query<MediaAssetRow>(
    `SELECT ${MEDIA_ASSET_COLS} FROM media_assets WHERE id = $1 LIMIT 1`,
    [input.assetId],
  );
  if (assetRes.rowCount === 0) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài sản media.');
  }
  const asset = assetRes.rows[0];
  if (asset.current_version < 1 || asset.availability !== 'available') {
    throw new IamError(
      409,
      'media_not_available',
      'Tài sản media chưa có tệp gốc khả dụng để cấp URL ký.',
    );
  }

  if (variant !== 'master') {
    const derivRes = await pool.query<{ id: string }>(
      `SELECT id
         FROM media_derivatives
        WHERE asset_id = $1 AND asset_version = $2 AND variant = $3
        LIMIT 1`,
      [asset.id, asset.current_version, variant],
    );
    if (derivRes.rowCount === 0) {
      throw new IamError(
        404,
        'variant_not_found',
        `Không có bản dẫn xuất "${variant}" cho phiên bản hiện tại của tài sản media.`,
      );
    }
  }

  const signed = signMediaToken({
    assetId: asset.id,
    variant,
    version: asset.current_version,
    ttlSeconds: input.ttlSeconds,
    nowMs: input.nowMs,
    signingKeyProvider: input.signingKeyProvider,
  });

  await recordAuditEvent(pool, {
    actorUserId: input.actor.userId,
    actorKind: 'user',
    actorLabel: input.actor.actorLabel ?? null,
    action: 'heritage_media.signed_url',
    targetType: 'media_asset',
    targetId: asset.id,
    outcome: 'success',
    httpMethod: input.actor.httpMethod ?? null,
    route: input.actor.route ?? null,
    statusCode: 200,
    correlationId: input.actor.correlationId ?? null,
    ip: input.actor.ip ?? null,
    detail: {
      assetCode: asset.asset_code,
      variant,
      version: asset.current_version,
      ttlSeconds: signed.ttlSeconds,
    },
  });

  return signed;
}

export async function resolveSignedMediaDelivery(
  pool: Pool,
  input: {
    token: string;
    expectedVariant?: MediaVariantOrMaster;
    uploadsDir?: string;
    nowMs?: number;
    signingKeyProvider?: SigningKeyProvider;
  },
): Promise<ResolvedSignedMediaFile> {
  const verified = verifySignedMediaToken(input.token, {
    nowMs: input.nowMs,
    expectedVariant: input.expectedVariant,
    signingKeyProvider: input.signingKeyProvider,
  });

  const uploadsDir = input.uploadsDir ?? env.resourceUploadsDir;

  let storageKey: string;
  let mime: string;
  let sha256: string;
  let byteSize: number;

  if (verified.variant === 'master') {
    const verRes = await pool.query<{
      storage_key: string;
      mime: string;
      sha256: string;
      byte_size: string;
    }>(
      `SELECT storage_key, mime, sha256, byte_size
         FROM media_asset_versions
        WHERE asset_id = $1 AND version = $2
        LIMIT 1`,
      [verified.assetId, verified.version],
    );
    if (verRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy tệp media.');
    }
    const row = verRes.rows[0];
    storageKey = row.storage_key;
    mime = row.mime;
    sha256 = row.sha256.trim();
    byteSize = Number(row.byte_size);
  } else {
    const derivRes = await pool.query<{
      storage_key: string;
      mime: string;
      sha256: string;
      byte_size: string;
    }>(
      `SELECT storage_key, mime, sha256, byte_size
         FROM media_derivatives
        WHERE asset_id = $1 AND asset_version = $2 AND variant = $3
        LIMIT 1`,
      [verified.assetId, verified.version, verified.variant],
    );
    if (derivRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy tệp media.');
    }
    const row = derivRes.rows[0];
    storageKey = row.storage_key;
    mime = row.mime;
    sha256 = row.sha256.trim();
    byteSize = Number(row.byte_size);
  }

  const absolutePath = resolvePrivateMediaPath(uploadsDir, storageKey);
  try {
    await fsp.access(absolutePath, fs.constants.R_OK);
  } catch {
    throw new IamError(404, 'not_found', 'Không tìm thấy tệp media.');
  }

  return {
    absolutePath,
    mime,
    sha256,
    byteSize,
    remainingTtlSeconds: verified.remainingTtlSeconds,
  };
}
