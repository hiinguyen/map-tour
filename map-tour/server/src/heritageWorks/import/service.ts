import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { env } from '../../env.js';
import { recordAuditEvent } from '../../iam/audit.js';
import { IamError } from '../../iam/errors.js';
import { MAX_IMPORT_FILE_BYTES } from '../../resourceImport/detect.js';
import { withTransaction } from '../../survey/surveyCommon.js';
import { isUuid, sanitizeOriginalName } from '../../survey/surveyStorage.js';
import {
  createHeritageWork,
  createWorkSection,
  getHeritageWorkByResourceId,
  getMediaAssetByExternalKey,
  insertMediaAsset,
  insertSourceReference,
  insertWorkMediaLink,
  listWorkSectionsFlat,
  upsertWorkNarrative,
  type HeritageWorkRow,
  type MediaAssetType,
  type MediaAvailability,
  type MediaExternalKind,
  type SourceLinkOrigin,
  type WorkImportBatchRow,
  type WorkImportItemRow,
  type WorkImportProfile,
  type WorkMediaLinkRole,
  type WorkSectionType,
} from '../db/index.js';
import { parseProfileA } from './parseProfileA.js';
import { parseProfileB } from './parseProfileB.js';
import type { ImportQualityReport } from './shared.js';
import { ensureInitialDraftRevision } from '../workflow/service.js';

const SECTION_CODE_REGEX = /^[A-Z0-9_-]{1,40}$/;

const VALID_WORK_MEDIA_LINK_ROLES: ReadonlySet<WorkMediaLinkRole> = new Set([
  'cover',
  'gallery',
  'detail',
  'plan',
  'section_drawing',
  'panorama',
  'narration_audio',
  'narration_video',
  'evidence',
]);

const VALID_WORK_SECTION_TYPES: ReadonlySet<WorkSectionType> = new Set([
  'general_intro',
  'courtyard',
  'building',
  'roof',
  'frame',
  'porch',
  'interior',
  'detail',
  'other',
]);

const KNOWN_VILLAGE_PREFIXES: Readonly<Record<string, string>> = {
  'lang-chuong': 'LC',
  'lang-uoc-le': 'UL',
  'cu-da': 'CD',
  'ha-thai': 'HT',
  'lang-cuu': 'LCU',
  'phu-vinh': 'PV',
};

const MEDIA_TYPE_CODE_TAG: Readonly<Record<MediaAssetType, string>> = {
  IMAGE: 'IMG',
  DRAWING: 'DRW',
  PANORAMA_360: 'PAN',
  AUDIO: 'AUD',
  VIDEO: 'VID',
  MODEL_3D: 'M3D',
};

export interface ImportActorContext {
  userId: string;
  actorLabel?: string | null;
  ip?: string | null;
  correlationId?: string | null;
  httpMethod?: string | null;
  route?: string | null;
}

export interface StageImportInput {
  buffer: Buffer;
  fileName: string;
  profile: string;
  sheet: string;
  villageId: string;
  resourceId?: string | null;
  actor: ImportActorContext;
  uploadsDir?: string;
}

export interface StageImportResult {
  batch: WorkImportBatchRow;
  items: WorkImportItemRow[];
  qualityReport: ImportQualityReport;
  reused: boolean;
}

export interface ImportBatchDetailResult {
  batch: WorkImportBatchRow;
  items: WorkImportItemRow[];
  qualityReport: ImportQualityReport;
}

export interface UpdateItemMappingPatch {
  section_code?: string | null;
  role?: string | null;
  skip?: boolean;
}

export interface CommitImportSummary {
  sections: number;
  narratives: number;
  sourceReferences: number;
  assetsCreated: number;
  assetsReused: number;
  links: number;
  skipped: number;
}

export interface CommitImportResult {
  batch: WorkImportBatchRow;
  work: HeritageWorkRow;
  summary: CommitImportSummary;
  alreadyCommitted: boolean;
}

export interface DiscardImportResult {
  batch: WorkImportBatchRow;
}

const BATCH_COLS = `
  id, profile, village_id, resource_id, work_id, source_file_name, source_sheet,
  sha256, byte_size, storage_key, status, quality_report,
  created_by, committed_by, committed_at, created_at
`;

const ITEM_COLS = `
  id, batch_id, item_kind, source_cell, source_row, group_label,
  subsection_label, url_index, parsed, mapping, issues, sort_order
`;

function deriveVillagePrefix(slug: string): string {
  const known = KNOWN_VILLAGE_PREFIXES[slug];
  if (known) return known;
  const parts = slug
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((p) => p.length > 0);
  if (parts.length >= 2) {
    const initials = parts
      .map((p) => p[0])
      .join('')
      .toUpperCase()
      .slice(0, 6);
    if (/^[A-Z]{1,6}$/.test(initials)) return initials;
  }
  const letters = slug.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 4);
  return letters.length > 0 ? letters : 'VL';
}

function deriveSectionShortCode(sectionCode: string | null): string {
  const root = (sectionCode ?? 'GEN').split('_')[0] ?? 'GEN';
  const letters = root.replace(/[^A-Z]/g, '');
  if (letters.length >= 2) {
    return letters.slice(0, 3);
  }
  if (letters.length === 1) {
    return `${letters}X`;
  }
  return 'GEN';
}

function deriveMediaTypeForRole(
  role: WorkMediaLinkRole,
  suggested: unknown,
): MediaAssetType {
  if (role === 'panorama') return 'PANORAMA_360';
  if (role === 'plan' || role === 'section_drawing') return 'DRAWING';
  if (role === 'narration_audio') return 'AUDIO';
  if (role === 'narration_video') return 'VIDEO';
  if (
    suggested === 'IMAGE' ||
    suggested === 'DRAWING' ||
    suggested === 'PANORAMA_360' ||
    suggested === 'AUDIO' ||
    suggested === 'VIDEO' ||
    suggested === 'MODEL_3D'
  ) {
    return suggested;
  }
  return 'IMAGE';
}

function hashLockKey(text: string): number {
  const digest = crypto.createHash('sha256').update(text).digest();
  return digest.readInt32BE(0);
}

function resolvePrivateImportFilePath(uploadsDir: string, batchId: string): {
  storageKey: string;
  absolutePath: string;
} {
  if (!isUuid(batchId)) {
    throw new Error('Invalid batchId for private storage key');
  }
  const rootDir = path.resolve(uploadsDir);
  const storageKey = `works/imports/${batchId}.xlsx`;
  const absolutePath = path.resolve(rootDir, storageKey);
  const rel = path.relative(rootDir, absolutePath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Resolved import file path escapes private uploads directory');
  }
  return { storageKey, absolutePath };
}

function isZipMagic(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  );
}

async function fetchBatchItems(
  db: Pool | PoolClient,
  batchId: string,
): Promise<WorkImportItemRow[]> {
  const res = await db.query<WorkImportItemRow>(
    `SELECT ${ITEM_COLS}
       FROM work_import_items
      WHERE batch_id = $1
      ORDER BY sort_order ASC, id ASC`,
    [batchId],
  );
  return res.rows;
}

async function findExistingBatchByUniqueKey(
  db: Pool | PoolClient,
  params: {
    sha256: string;
    sourceSheet: string;
    profile: WorkImportProfile;
    villageId: string;
  },
): Promise<WorkImportBatchRow | null> {
  const res = await db.query<WorkImportBatchRow>(
    `SELECT ${BATCH_COLS}
       FROM work_import_batches
      WHERE sha256 = $1
        AND source_sheet = $2
        AND profile = $3
        AND village_id = $4
      LIMIT 1`,
    [params.sha256, params.sourceSheet, params.profile, params.villageId],
  );
  return res.rows[0] ?? null;
}

async function allocateNextWorkCode(client: PoolClient, villageSlug: string): Promise<string> {
  const prefix = deriveVillagePrefix(villageSlug);
  const codePrefix = `${prefix}-KT-`;
  await client.query('SELECT pg_advisory_xact_lock($1, $2)', [346001, hashLockKey(codePrefix)]);

  const res = await client.query<{ max_num: number | null }>(
    `SELECT MAX(CAST(substring(work_code FROM '[0-9]{3}$') AS integer)) AS max_num
       FROM heritage_works
      WHERE work_code LIKE $1`,
    [`${codePrefix}%`],
  );
  const nextNum = (res.rows[0]?.max_num ?? 0) + 1;
  if (nextNum > 999) {
    throw new IamError(
      409,
      'work_code_exhausted',
      `Đã vượt quá giới hạn mã công trình 3 chữ số cho làng (${prefix}).`,
    );
  }
  return `${codePrefix}${String(nextNum).padStart(3, '0')}`;
}

async function allocateNextAssetCode(
  client: PoolClient,
  workCode: string,
  sectionCode: string | null,
  mediaType: MediaAssetType,
): Promise<string> {
  const secTag = deriveSectionShortCode(sectionCode);
  const typeTag = MEDIA_TYPE_CODE_TAG[mediaType];
  const prefix = `${workCode}-${secTag}-${typeTag}-`;
  await client.query('SELECT pg_advisory_xact_lock($1, $2)', [346002, hashLockKey(prefix)]);

  const res = await client.query<{ max_num: number | null }>(
    `SELECT MAX(CAST(substring(asset_code FROM '[0-9]{4}$') AS integer)) AS max_num
       FROM media_assets
      WHERE asset_code LIKE $1`,
    [`${prefix}%`],
  );
  const nextNum = (res.rows[0]?.max_num ?? 0) + 1;
  if (nextNum > 9999) {
    throw new IamError(
      409,
      'asset_code_exhausted',
      `Đã vượt quá giới hạn mã media 4 chữ số cho tiền tố (${prefix}).`,
    );
  }
  return `${prefix}${String(nextNum).padStart(4, '0')}`;
}

export async function stageImport(
  pool: Pool,
  input: StageImportInput,
): Promise<StageImportResult> {
  if (input.profile !== 'A' && input.profile !== 'B') {
    throw new IamError(400, 'invalid_profile', 'Tham số profile chỉ chấp nhận "A" hoặc "B".');
  }
  const profile: WorkImportProfile = input.profile;

  const sheet = typeof input.sheet === 'string' ? input.sheet.normalize('NFC').trim() : '';
  if (!sheet || sheet.length > 255) {
    throw new IamError(400, 'invalid_sheet', 'Tên sheet không hợp lệ (1–255 ký tự).');
  }

  if (!isUuid(input.villageId)) {
    throw new IamError(400, 'invalid_village', 'Mã làng (villageId) phải là UUID hợp lệ.');
  }

  if (!Buffer.isBuffer(input.buffer) || input.buffer.length === 0) {
    throw new IamError(400, 'empty_file', 'Tệp tải lên rỗng.');
  }
  if (input.buffer.length > MAX_IMPORT_FILE_BYTES) {
    throw new IamError(
      413,
      'file_too_large',
      'Dung lượng tệp vượt quá giới hạn cho phép (tối đa 10 MB).',
    );
  }
  if (!isZipMagic(input.buffer)) {
    throw new IamError(415, 'unsupported_media', 'Chỉ chấp nhận tệp Excel định dạng .xlsx hợp lệ.');
  }

  const villageRes = await pool.query<{ id: string; slug: string }>(
    'SELECT id, slug FROM villages WHERE id = $1 LIMIT 1',
    [input.villageId],
  );
  if (villageRes.rowCount === 0) {
    throw new IamError(404, 'village_not_found', 'Không tìm thấy làng tương ứng.');
  }

  let resourceId: string | null = null;
  if (input.resourceId !== undefined && input.resourceId !== null && input.resourceId !== '') {
    if (!isUuid(input.resourceId)) {
      throw new IamError(400, 'invalid_resource', 'Mã tài nguyên (resourceId) phải là UUID hợp lệ.');
    }
    const resCheck = await pool.query<{
      id: string;
      village_id: string;
      resource_group: string;
    }>(
      'SELECT id, village_id, resource_group FROM tourism_resources WHERE id = $1 LIMIT 1',
      [input.resourceId],
    );
    if (resCheck.rowCount === 0) {
      throw new IamError(404, 'resource_not_found', 'Không tìm thấy tài nguyên du lịch.');
    }
    if (resCheck.rows[0].resource_group !== 'kien_truc') {
      throw new IamError(
        422,
        'invalid_resource_group',
        'Tài nguyên gắn với công trình kiến trúc phải thuộc nhóm "kien_truc".',
      );
    }
    if (resCheck.rows[0].village_id !== input.villageId) {
      throw new IamError(
        422,
        'resource_village_mismatch',
        'Tài nguyên du lịch không thuộc làng đã chọn.',
      );
    }
    resourceId = resCheck.rows[0].id;
  }

  const safeFileName = sanitizeOriginalName(input.fileName || 'workbook.xlsx').slice(0, 255);
  const sha256 = crypto.createHash('sha256').update(input.buffer).digest('hex');
  const byteSize = input.buffer.length;

  // T07 idempotent reuse check before parsing or writing to disk
  const existing = await findExistingBatchByUniqueKey(pool, {
    sha256,
    sourceSheet: sheet,
    profile,
    villageId: input.villageId,
  });
  if (existing) {
    const existingItems = await fetchBatchItems(pool, existing.id);
    await recordAuditEvent(pool, {
      actorUserId: input.actor.userId,
      actorKind: 'user',
      actorLabel: input.actor.actorLabel ?? null,
      action: 'heritage_import.stage',
      targetType: 'work_import_batch',
      targetId: existing.id,
      outcome: 'success',
      httpMethod: input.actor.httpMethod ?? null,
      route: input.actor.route ?? null,
      statusCode: 200,
      correlationId: input.actor.correlationId ?? null,
      ip: input.actor.ip ?? null,
      detail: {
        reused: true,
        profile,
        sourceSheet: sheet,
        villageId: input.villageId,
        sha256,
        byteSize,
      },
    });
    return {
      batch: existing,
      items: existingItems,
      qualityReport: existing.quality_report as unknown as ImportQualityReport,
      reused: true,
    };
  }

  // Pure workbook parse (includes ZIP/XLSX safety checks, zero network)
  const parsedWorkbook =
    profile === 'A'
      ? await parseProfileA(input.buffer, { sheet })
      : await parseProfileB(input.buffer, { sheet });

  const batchId = crypto.randomUUID();
  const uploadsDir = input.uploadsDir ?? env.resourceUploadsDir;
  const { storageKey, absolutePath } = resolvePrivateImportFilePath(uploadsDir, batchId);

  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await fs.writeFile(absolutePath, input.buffer, { mode: 0o600 });

  let createdBatch: WorkImportBatchRow;
  let createdItems: WorkImportItemRow[];
  try {
    const txResult = await withTransaction(pool, async (client) => {
      const batchInsert = await client.query<WorkImportBatchRow>(
        `INSERT INTO work_import_batches (
           id, profile, village_id, resource_id, source_file_name, source_sheet,
           sha256, byte_size, storage_key, status, quality_report, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'staged', $10::jsonb, $11)
         RETURNING ${BATCH_COLS}`,
        [
          batchId,
          profile,
          input.villageId,
          resourceId,
          safeFileName,
          parsedWorkbook.sheetName,
          sha256,
          byteSize,
          storageKey,
          JSON.stringify(parsedWorkbook.qualityReport),
          input.actor.userId,
        ],
      );
      const batchRow = batchInsert.rows[0];
      const insertedItems: WorkImportItemRow[] = [];

      for (const item of parsedWorkbook.items) {
        const parsedPayload: Record<string, unknown> = {
          ...item.parsed,
          source_cell_ref: item.source_cell,
          source_column: item.source_column,
        };
        const itemRes = await client.query<WorkImportItemRow>(
          `INSERT INTO work_import_items (
             batch_id, item_kind, source_cell, source_row, group_label,
             subsection_label, url_index, parsed, mapping, issues, sort_order
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::text[], $11)
           RETURNING ${ITEM_COLS}`,
          [
            batchRow.id,
            item.item_kind,
            item.cell_address,
            item.source_row,
            item.group_label,
            item.subsection_label,
            item.url_index,
            JSON.stringify(parsedPayload),
            JSON.stringify(item.mapping),
            item.issues,
            item.sort_order,
          ],
        );
        insertedItems.push(itemRes.rows[0]);
      }

      return { batchRow, insertedItems };
    });

    createdBatch = txResult.batchRow;
    createdItems = txResult.insertedItems;
  } catch (error) {
    await fs.unlink(absolutePath).catch(() => undefined);

    // Handle concurrent duplicate upload race cleanly (23505 on uq_work_import_batches_file_sheet)
    if ((error as { code?: string } | null)?.code === '23505') {
      const raced = await findExistingBatchByUniqueKey(pool, {
        sha256,
        sourceSheet: parsedWorkbook.sheetName,
        profile,
        villageId: input.villageId,
      });
      if (raced) {
        const racedItems = await fetchBatchItems(pool, raced.id);
        return {
          batch: raced,
          items: racedItems,
          qualityReport: raced.quality_report as unknown as ImportQualityReport,
          reused: true,
        };
      }
    }
    throw error;
  }

  await recordAuditEvent(pool, {
    actorUserId: input.actor.userId,
    actorKind: 'user',
    actorLabel: input.actor.actorLabel ?? null,
    action: 'heritage_import.stage',
    targetType: 'work_import_batch',
    targetId: createdBatch.id,
    outcome: 'success',
    httpMethod: input.actor.httpMethod ?? null,
    route: input.actor.route ?? null,
    statusCode: 201,
    correlationId: input.actor.correlationId ?? null,
    ip: input.actor.ip ?? null,
    after: {
      batchId: createdBatch.id,
      status: createdBatch.status,
      profile,
      sourceSheet: createdBatch.source_sheet,
      villageId: createdBatch.village_id,
      resourceId: createdBatch.resource_id,
      sha256,
      byteSize,
      itemCount: createdItems.length,
    },
  });

  return {
    batch: createdBatch,
    items: createdItems,
    qualityReport: parsedWorkbook.qualityReport,
    reused: false,
  };
}

export async function getImportBatchDetail(
  pool: Pool,
  batchId: string,
): Promise<ImportBatchDetailResult> {
  if (!isUuid(batchId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy lô nhập.');
  }
  const batchRes = await pool.query<WorkImportBatchRow>(
    `SELECT ${BATCH_COLS} FROM work_import_batches WHERE id = $1 LIMIT 1`,
    [batchId],
  );
  if (batchRes.rowCount === 0) {
    throw new IamError(404, 'not_found', 'Không tìm thấy lô nhập.');
  }
  const batch = batchRes.rows[0];
  const items = await fetchBatchItems(pool, batch.id);
  return {
    batch,
    items,
    qualityReport: batch.quality_report as unknown as ImportQualityReport,
  };
}

export async function updateItemMapping(
  pool: Pool,
  batchId: string,
  itemId: string,
  patch: UpdateItemMappingPatch,
  actor: ImportActorContext,
): Promise<WorkImportItemRow> {
  if (!isUuid(batchId) || !isUuid(itemId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy mục lô nhập.');
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new IamError(422, 'invalid_mapping', 'Dữ liệu cập nhật mapping phải là đối tượng JSON.');
  }

  const allowedKeys = new Set(['section_code', 'role', 'skip']);
  const patchRecord = patch as Record<string, unknown>;
  const keys = Object.keys(patchRecord);
  if (keys.length === 0) {
    throw new IamError(
      422,
      'invalid_mapping',
      'Cần cung cấp ít nhất một trường mapping: section_code, role hoặc skip.',
    );
  }
  for (const key of keys) {
    if (!allowedKeys.has(key)) {
      throw new IamError(422, 'invalid_mapping', `Trường mapping không được hỗ trợ: "${key}".`);
    }
  }

  const normalizedPatch: Record<string, unknown> = {};
  if ('section_code' in patchRecord) {
    const val = patchRecord.section_code;
    if (val === null) {
      normalizedPatch.section_code = null;
    } else if (typeof val === 'string' && SECTION_CODE_REGEX.test(val)) {
      normalizedPatch.section_code = val;
    } else {
      throw new IamError(
        422,
        'invalid_mapping',
        'section_code phải khớp định dạng ^[A-Z0-9_-]{1,40}$.',
      );
    }
  }

  if ('role' in patchRecord) {
    const val = patchRecord.role;
    if (val === null) {
      normalizedPatch.role = null;
    } else if (
      typeof val === 'string' &&
      VALID_WORK_MEDIA_LINK_ROLES.has(val as WorkMediaLinkRole)
    ) {
      normalizedPatch.role = val;
    } else {
      throw new IamError(422, 'invalid_mapping', 'role không thuộc danh sách vai trò media hợp lệ.');
    }
  }

  if ('skip' in patchRecord) {
    if (typeof patchRecord.skip !== 'boolean') {
      throw new IamError(422, 'invalid_mapping', 'skip phải là giá trị boolean.');
    }
    normalizedPatch.skip = patchRecord.skip;
  }

  const { updatedItem, beforeMapping } = await withTransaction(pool, async (client) => {
    const batchRes = await client.query<{ id: string; status: string }>(
      'SELECT id, status FROM work_import_batches WHERE id = $1 FOR UPDATE',
      [batchId],
    );
    if (batchRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy lô nhập.');
    }
    if (batchRes.rows[0].status !== 'staged') {
      throw new IamError(
        409,
        'batch_not_staged',
        `Chỉ được sửa mapping khi lô ở trạng thái "staged" (hiện tại: "${batchRes.rows[0].status}").`,
      );
    }

    const itemRes = await client.query<WorkImportItemRow>(
      `SELECT ${ITEM_COLS}
         FROM work_import_items
        WHERE id = $1 AND batch_id = $2
        FOR UPDATE`,
      [itemId, batchId],
    );
    if (itemRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy mục lô nhập.');
    }

    const existingMapping = itemRes.rows[0].mapping ?? {};
    const mergedMapping = { ...existingMapping, ...normalizedPatch };

    const updateRes = await client.query<WorkImportItemRow>(
      `UPDATE work_import_items
          SET mapping = $1::jsonb
        WHERE id = $2
       RETURNING ${ITEM_COLS}`,
      [JSON.stringify(mergedMapping), itemId],
    );

    return {
      updatedItem: updateRes.rows[0],
      beforeMapping: existingMapping,
    };
  });

  await recordAuditEvent(pool, {
    actorUserId: actor.userId,
    actorKind: 'user',
    actorLabel: actor.actorLabel ?? null,
    action: 'heritage_import.map',
    targetType: 'work_import_item',
    targetId: updatedItem.id,
    outcome: 'success',
    httpMethod: actor.httpMethod ?? null,
    route: actor.route ?? null,
    statusCode: 200,
    correlationId: actor.correlationId ?? null,
    ip: actor.ip ?? null,
    before: beforeMapping,
    after: updatedItem.mapping,
    detail: { batchId },
  });

  return updatedItem;
}

function extractRawValueForItem(item: WorkImportItemRow): string | null {
  const parsed = item.parsed ?? {};
  switch (item.item_kind) {
    case 'section':
      return typeof parsed.title === 'string' ? parsed.title : item.group_label;
    case 'narrative':
      return typeof parsed.original_text === 'string' ? parsed.original_text : null;
    case 'survey_prompt':
      return typeof parsed.prompt_text === 'string' ? parsed.prompt_text : null;
    case 'media_ref':
      return typeof parsed.external_ref === 'string' ? parsed.external_ref : null;
    default:
      return typeof parsed.raw_value === 'string' ? parsed.raw_value : null;
  }
}

function extractSourceColumn(item: WorkImportItemRow): string | null {
  const parsedCol = item.parsed?.source_column;
  if (typeof parsedCol === 'string' && /^[A-Z]{1,3}$/.test(parsedCol)) {
    return parsedCol;
  }
  if (item.source_cell) {
    const match = /^([A-Z]{1,3})[0-9]{1,6}$/.exec(item.source_cell);
    if (match) return match[1];
  }
  return null;
}

function extractSourceRow(item: WorkImportItemRow): number | null {
  if (typeof item.source_row === 'number' && item.source_row >= 1) {
    return item.source_row;
  }
  if (item.source_cell) {
    const match = /^[A-Z]{1,3}([0-9]{1,6})$/.exec(item.source_cell);
    if (match) return Number.parseInt(match[1], 10);
  }
  return null;
}

async function computeCommittedSummary(
  client: PoolClient,
  batch: WorkImportBatchRow,
  workId: string,
): Promise<CommitImportSummary> {
  const srcRes = await client.query<{ cnt: number }>(
    'SELECT COUNT(*)::int AS cnt FROM source_references WHERE batch_id = $1',
    [batch.id],
  );
  const secRes = await client.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt
       FROM work_sections s
       JOIN source_references sr ON sr.id = s.source_ref_id
      WHERE s.work_id = $1 AND sr.batch_id = $2`,
    [workId, batch.id],
  );
  const linkRes = await client.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt
       FROM work_media_links l
       JOIN source_references sr ON sr.id = l.source_ref_id
      WHERE l.work_id = $1 AND sr.batch_id = $2`,
    [workId, batch.id],
  );
  const items = await fetchBatchItems(client, batch.id);

  let narratives = 0;
  let skipped = 0;
  const seenKeys = new Set<string>();
  let assetsCreated = 0;
  let assetsReused = 0;

  for (const item of items) {
    if (item.mapping?.skip === true || item.item_kind === 'issue') {
      if (item.mapping?.skip === true) skipped += 1;
      continue;
    }
    if (item.item_kind === 'narrative') {
      narratives += 1;
    } else if (item.item_kind === 'media_ref') {
      const extKey =
        typeof item.parsed?.external_key === 'string' ? item.parsed.external_key : null;
      if (extKey) {
        if (seenKeys.has(extKey)) {
          assetsReused += 1;
        } else {
          seenKeys.add(extKey);
          assetsCreated += 1;
        }
      } else {
        assetsCreated += 1;
      }
    }
  }

  return {
    sections: secRes.rows[0].cnt,
    narratives,
    sourceReferences: srcRes.rows[0].cnt,
    assetsCreated,
    assetsReused,
    links: linkRes.rows[0].cnt,
    skipped,
  };
}

export async function commitImport(
  pool: Pool,
  batchId: string,
  actor: ImportActorContext,
): Promise<CommitImportResult> {
  if (!isUuid(batchId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy lô nhập.');
  }

  const txResult = await withTransaction(pool, async (client) => {
    const batchRes = await client.query<WorkImportBatchRow>(
      `SELECT ${BATCH_COLS} FROM work_import_batches WHERE id = $1 FOR UPDATE`,
      [batchId],
    );
    if (batchRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy lô nhập.');
    }
    const batch = batchRes.rows[0];

    // T07: Idempotent re-commit of an already-committed batch returns the same result without inserting new rows
    if (batch.status === 'committed') {
      if (!batch.work_id) {
        throw new IamError(500, 'inconsistent_batch', 'Lô đã commit nhưng thiếu liên kết công trình.');
      }
      const workRes = await client.query<HeritageWorkRow>(
        `SELECT id, resource_id, work_code, published_revision_id, created_by, created_at, updated_at
           FROM heritage_works
          WHERE id = $1`,
        [batch.work_id],
      );
      if (workRes.rowCount === 0) {
        throw new IamError(500, 'inconsistent_batch', 'Không tìm thấy công trình đã commit của lô.');
      }
      const summary = await computeCommittedSummary(client, batch, batch.work_id);
      return {
        batch,
        work: workRes.rows[0],
        summary,
        alreadyCommitted: true,
      };
    }

    if (batch.status !== 'staged') {
      throw new IamError(
        409,
        'batch_not_staged',
        `Chỉ có thể commit lô ở trạng thái "staged" (hiện tại: "${batch.status}").`,
      );
    }

    const villageRes = await client.query<{ id: string; slug: string; name: string }>(
      'SELECT id, slug, name FROM villages WHERE id = $1 LIMIT 1',
      [batch.village_id],
    );
    if (villageRes.rowCount === 0) {
      throw new IamError(404, 'village_not_found', 'Không tìm thấy làng của lô nhập.');
    }
    const village = villageRes.rows[0];

    // Resolve or create tourism_resources (kien_truc) + heritage_works
    let resourceId = batch.resource_id;
    if (resourceId) {
      const resRow = await client.query<{
        id: string;
        village_id: string;
        resource_group: string;
      }>(
        'SELECT id, village_id, resource_group FROM tourism_resources WHERE id = $1 FOR UPDATE',
        [resourceId],
      );
      if (resRow.rowCount === 0) {
        throw new IamError(404, 'resource_not_found', 'Không tìm thấy tài nguyên du lịch của lô.');
      }
      if (resRow.rows[0].resource_group !== 'kien_truc') {
        throw new IamError(
          422,
          'invalid_resource_group',
          'Tài nguyên phải thuộc nhóm "kien_truc" mới có thể commit thành công trình kiến trúc.',
        );
      }
      if (resRow.rows[0].village_id !== batch.village_id) {
        throw new IamError(
          422,
          'resource_village_mismatch',
          'Tài nguyên du lịch không thuộc cùng làng với lô nhập.',
        );
      }
    } else {
      const createdResource = await client.query<{ id: string }>(
        `INSERT INTO tourism_resources (
           village_id, resource_group, name, status, source_type, source_name
         )
         VALUES ($1, 'kien_truc', $2, 'draft', 'import', $3)
         RETURNING id`,
        [
          batch.village_id,
          batch.source_sheet.slice(0, 300),
          batch.source_file_name.slice(0, 200),
        ],
      );
      resourceId = createdResource.rows[0].id;
    }

    let work = await getHeritageWorkByResourceId(client, resourceId);
    if (!work) {
      const workCode = await allocateNextWorkCode(client, village.slug);
      work = await createHeritageWork(client, {
        resourceId,
        workCode,
        createdBy: actor.userId,
      });
    }

    const items = await fetchBatchItems(client, batch.id);
    const existingSections = await listWorkSectionsFlat(client, work.id);
    const sectionIdByCode = new Map<string, string>(
      existingSections.map((s) => [s.section_code, s.id]),
    );
    let nextSectionSortOrder =
      existingSections.reduce((max, s) => Math.max(max, s.sort_order), 0) + 1;

    const linkSortCounterBySection = new Map<string, number>();

    const summary: CommitImportSummary = {
      sections: 0,
      narratives: 0,
      sourceReferences: 0,
      assetsCreated: 0,
      assetsReused: 0,
      links: 0,
      skipped: 0,
    };

    // Track skipped section codes so child items referencing them are cleanly skipped too
    const skippedSectionCodes = new Set<string>();
    for (const item of items) {
      if (item.item_kind === 'section' && item.mapping?.skip === true) {
        const code =
          (typeof item.mapping?.section_code === 'string' && item.mapping.section_code) ||
          (typeof item.parsed?.section_code === 'string' && item.parsed.section_code) ||
          null;
        if (code) skippedSectionCodes.add(code);
      }
    }

    const createSourceRefForItem = async (item: WorkImportItemRow): Promise<string | null> => {
      const sourceColumn = extractSourceColumn(item);
      const sourceRow = extractSourceRow(item);
      if (!item.source_cell || !sourceColumn || sourceRow === null) {
        return null;
      }
      const linkOriginRaw = item.parsed?.link_origin;
      const linkOrigin: SourceLinkOrigin | null =
        linkOriginRaw === 'cell_text' || linkOriginRaw === 'hyperlink'
          ? linkOriginRaw
          : null;
      const srcRef = await insertSourceReference(client, {
        batchId: batch.id,
        sourceFileName: batch.source_file_name,
        sourceSheet: batch.source_sheet,
        sourceCell: item.source_cell,
        sourceRow,
        sourceColumn,
        urlIndex: item.url_index,
        rawValue: extractRawValueForItem(item),
        linkOrigin,
      });
      summary.sourceReferences += 1;
      return srcRef.id;
    };

    // Pass 1: Create all non-skipped sections first (so remapped items can target any section)
    for (const item of items) {
      if (item.item_kind !== 'section') continue;
      if (item.mapping?.skip === true) {
        summary.skipped += 1;
        continue;
      }

      const sectionCode =
        (typeof item.mapping?.section_code === 'string' && item.mapping.section_code) ||
        (typeof item.parsed?.section_code === 'string' && item.parsed.section_code) ||
        null;
      if (!sectionCode || !SECTION_CODE_REGEX.test(sectionCode)) {
        continue;
      }

      const sourceRefId = await createSourceRefForItem(item);
      if (sectionIdByCode.has(sectionCode)) {
        // Section already exists on this work (e.g. second distinct batch committed into same work)
        continue;
      }
      const parentCode =
        typeof item.parsed?.parent_section_code === 'string'
          ? item.parsed.parent_section_code
          : null;
      const parentId = parentCode ? (sectionIdByCode.get(parentCode) ?? null) : null;
      const rawType = item.parsed?.section_type;
      const sectionType: WorkSectionType =
        typeof rawType === 'string' && VALID_WORK_SECTION_TYPES.has(rawType as WorkSectionType)
          ? (rawType as WorkSectionType)
          : 'other';
      const title =
        typeof item.parsed?.title === 'string' && item.parsed.title.trim().length > 0
          ? item.parsed.title.trim().slice(0, 300)
          : sectionCode;
      const partType =
        typeof item.parsed?.part_type === 'string' ? item.parsed.part_type : null;

      const createdSec = await createWorkSection(client, {
        workId: work.id,
        parentId,
        sectionCode,
        sectionType,
        title,
        sortOrder: nextSectionSortOrder,
        partType,
        sourceRefId,
      });
      nextSectionSortOrder += 1;
      sectionIdByCode.set(sectionCode, createdSec.id);
      summary.sections += 1;
    }

    // Pass 2: Process survey_prompt, narrative, and media_ref items in sort_order
    for (const item of items) {
      if (item.item_kind === 'section') continue;
      if (item.mapping?.skip === true) {
        summary.skipped += 1;
        continue;
      }
      if (item.item_kind === 'issue') {
        continue;
      }

      const targetSectionCode =
        (typeof item.mapping?.section_code === 'string' && item.mapping.section_code) ||
        (typeof item.parsed?.section_code === 'string' && item.parsed.section_code) ||
        null;

      if (
        targetSectionCode &&
        skippedSectionCodes.has(targetSectionCode) &&
        !sectionIdByCode.has(targetSectionCode)
      ) {
        summary.skipped += 1;
        continue;
      }

      const sourceRefId = await createSourceRefForItem(item);

      if (item.item_kind === 'survey_prompt') {
        const sectionId = targetSectionCode ? sectionIdByCode.get(targetSectionCode) : undefined;
        const promptText =
          typeof item.parsed?.prompt_text === 'string' ? item.parsed.prompt_text.trim() : '';
        if (sectionId && promptText.length > 0) {
          await client.query(
            `UPDATE work_sections
                SET survey_prompt = CASE
                  WHEN survey_prompt IS NULL OR btrim(survey_prompt) = '' THEN $2
                  ELSE survey_prompt || E'\\n' || $2
                END
              WHERE id = $1`,
            [sectionId, promptText],
          );
        }
        continue;
      }

      if (item.item_kind === 'narrative') {
        const sectionId = targetSectionCode ? sectionIdByCode.get(targetSectionCode) : undefined;
        const originalText =
          typeof item.parsed?.original_text === 'string' ? item.parsed.original_text : null;
        const language =
          typeof item.parsed?.language === 'string' ? item.parsed.language : 'vi';
        if (sectionId && originalText !== null) {
          await upsertWorkNarrative(client, {
            sectionId,
            language,
            originalText,
            verifiedText: null,
          });
          summary.narratives += 1;
        }
        continue;
      }

      if (item.item_kind === 'media_ref') {
        const sectionId = targetSectionCode ? sectionIdByCode.get(targetSectionCode) : undefined;
        if (!sectionId) {
          continue;
        }

        const rawRole = item.mapping?.role;
        const role: WorkMediaLinkRole =
          typeof rawRole === 'string' && VALID_WORK_MEDIA_LINK_ROLES.has(rawRole as WorkMediaLinkRole)
            ? (rawRole as WorkMediaLinkRole)
            : 'gallery';

        const externalKey =
          typeof item.parsed?.external_key === 'string' && item.parsed.external_key.length > 0
            ? item.parsed.external_key
            : null;
        const externalRef =
          typeof item.parsed?.external_ref === 'string' ? item.parsed.external_ref : null;
        const rawExternalKind = item.parsed?.external_kind;
        const externalKind: MediaExternalKind | null =
          rawExternalKind === 'drive_url' ||
          rawExternalKind === 'url' ||
          rawExternalKind === 'filename'
            ? rawExternalKind
            : null;
        const availability: MediaAvailability =
          externalKind === 'filename' ? 'missing' : 'external_unverified';
        const mediaType = deriveMediaTypeForRole(role, item.parsed?.suggested_media_type);

        let asset = externalKey ? await getMediaAssetByExternalKey(client, externalKey) : null;
        if (asset) {
          summary.assetsReused += 1;
        } else {
          const assetCode = await allocateNextAssetCode(
            client,
            work.work_code,
            targetSectionCode,
            mediaType,
          );
          asset = await insertMediaAsset(client, {
            assetCode,
            villageId: batch.village_id,
            mediaType,
            availability,
            rightsStatus: 'pending',
            externalRef,
            externalKind,
            externalKey,
            createdBy: actor.userId,
          });
          summary.assetsCreated += 1;
        }

        // Adjust role if reusing an existing asset whose media_type conflicts with drawing/panorama trigger
        let effectiveRole = role;
        if (effectiveRole === 'panorama' && asset.media_type !== 'PANORAMA_360') {
          effectiveRole = 'gallery';
        } else if (
          (effectiveRole === 'plan' || effectiveRole === 'section_drawing') &&
          asset.media_type !== 'DRAWING'
        ) {
          effectiveRole = 'gallery';
        }

        const existingLink = await client.query<{ id: string }>(
          `SELECT id
             FROM work_media_links
            WHERE section_id = $1 AND asset_id = $2 AND role = $3
            LIMIT 1`,
          [sectionId, asset.id, effectiveRole],
        );
        if (existingLink.rowCount === 0) {
          const rawCaption =
            typeof item.parsed?.caption === 'string' ? item.parsed.caption.trim() : '';
          const caption = rawCaption.length > 0 ? rawCaption.slice(0, 300) : null;
          const linkSortOrder = (linkSortCounterBySection.get(sectionId) ?? 0) + 1;
          linkSortCounterBySection.set(sectionId, linkSortOrder);

          await insertWorkMediaLink(client, {
            workId: work.id,
            sectionId,
            assetId: asset.id,
            role: effectiveRole,
            caption,
            sortOrder: linkSortOrder,
            sourceRefId,
          });
          summary.links += 1;
        }
      }
    }

    // Ensure the committed work has an open draft revision (no-op if one already exists)
    await ensureInitialDraftRevision(client, work.id, actor.userId);

    const updatedBatchRes = await client.query<WorkImportBatchRow>(
      `UPDATE work_import_batches
          SET status = 'committed',
              resource_id = $2,
              work_id = $3,
              committed_by = $4,
              committed_at = now()
        WHERE id = $1
       RETURNING ${BATCH_COLS}`,
      [batch.id, resourceId, work.id, actor.userId],
    );

    return {
      batch: updatedBatchRes.rows[0],
      work,
      summary,
      alreadyCommitted: false,
    };
  });

  await recordAuditEvent(pool, {
    actorUserId: actor.userId,
    actorKind: 'user',
    actorLabel: actor.actorLabel ?? null,
    action: 'heritage_import.commit',
    targetType: 'work_import_batch',
    targetId: txResult.batch.id,
    outcome: 'success',
    httpMethod: actor.httpMethod ?? null,
    route: actor.route ?? null,
    statusCode: 200,
    correlationId: actor.correlationId ?? null,
    ip: actor.ip ?? null,
    after: {
      batchId: txResult.batch.id,
      status: txResult.batch.status,
      workId: txResult.work.id,
      workCode: txResult.work.work_code,
      resourceId: txResult.work.resource_id,
      alreadyCommitted: txResult.alreadyCommitted,
      summary: txResult.summary,
    },
  });

  return txResult;
}

export async function discardImport(
  pool: Pool,
  batchId: string,
  actor: ImportActorContext,
): Promise<DiscardImportResult> {
  if (!isUuid(batchId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy lô nhập.');
  }

  const updatedBatch = await withTransaction(pool, async (client) => {
    const batchRes = await client.query<{ id: string; status: string }>(
      'SELECT id, status FROM work_import_batches WHERE id = $1 FOR UPDATE',
      [batchId],
    );
    if (batchRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy lô nhập.');
    }
    if (batchRes.rows[0].status !== 'staged') {
      throw new IamError(
        409,
        'batch_not_staged',
        `Chỉ có thể hủy lô ở trạng thái "staged" (hiện tại: "${batchRes.rows[0].status}").`,
      );
    }

    const res = await client.query<WorkImportBatchRow>(
      `UPDATE work_import_batches
          SET status = 'discarded'
        WHERE id = $1
       RETURNING ${BATCH_COLS}`,
      [batchId],
    );
    return res.rows[0];
  });

  await recordAuditEvent(pool, {
    actorUserId: actor.userId,
    actorKind: 'user',
    actorLabel: actor.actorLabel ?? null,
    action: 'heritage_import.discard',
    targetType: 'work_import_batch',
    targetId: updatedBatch.id,
    outcome: 'success',
    httpMethod: actor.httpMethod ?? null,
    route: actor.route ?? null,
    statusCode: 200,
    correlationId: actor.correlationId ?? null,
    ip: actor.ip ?? null,
    before: { status: 'staged' },
    after: { status: 'discarded' },
  });

  return { batch: updatedBatch };
}
