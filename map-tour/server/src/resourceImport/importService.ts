import crypto from 'node:crypto';
import type { Pool } from 'pg';
import {
  findDuplicateResourcesOnClient,
  insertResourceEvent,
} from '../resources/resourceService.js';
import type { ResourceGroup } from '../resources/resourceTypes.js';
import {
  loadResourceCategoryLookup,
  validateCategoryAssignmentSelection,
} from '../survey/resourceCategories.js';
import { ADMIN_ACTOR_LABEL } from '../survey/resourceCategoryAdmin.js';
import { isPlainObject, SurveyHttpError, withTransaction } from '../survey/surveyCommon.js';
import { isUuid, sanitizeOriginalName } from '../survey/surveyStorage.js';
import {
  detectImportFormat,
  type ImportBatchStatus,
  type ImportFormat,
  type ImportRowOutcome,
  type ImportTemplateKind,
  type ParsedImportFile,
  type RowIssue,
} from './detect.js';
import { parseJsonImport } from './parseJson.js';
import { parseXlsxImport } from './parseXlsx.js';
import { parseXmlImport } from './parseXml.js';
import { validateImportRows, type NormalizedImportRowData } from './validateRows.js';

const BATCH_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours per §2.2
const MAX_SOURCE_NAME_LENGTH = 200;
const MAX_SOURCE_NOTE_LENGTH = 2000;
const STRICT_CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;

export interface ImportBatchDto {
  id: string;
  format: ImportFormat;
  fileName: string;
  fileSha256: string;
  fileSize: number;
  templateKind: ImportTemplateKind | null;
  templateGroup: ResourceGroup | null;
  templateCategoryCode: string | null;
  templateVersion: string | null;
  sourceName: string;
  status: ImportBatchStatus;
  rowCount: number;
  counts: Record<string, number>;
  actor: 'admin';
  actorLabel: string;
  requestId: string | null;
  createdAt: string;
  committedAt: string | null;
}

export interface ImportRowDto {
  rowNo: number;
  externalRef: string | null;
  normalized: Partial<NormalizedImportRowData>;
  errors: RowIssue[];
  warnings: RowIssue[];
  outcome: ImportRowOutcome;
  duplicateOf: string[] | null;
  resourceId: string | null;
}

export interface PreviewImportResultDto {
  batch: ImportBatchDto;
  rows: ImportRowDto[];
  fileWarnings: RowIssue[];
}

export interface CommitImportResultDto {
  batch: ImportBatchDto;
  rows: ImportRowDto[];
  summary: {
    total: number;
    imported: number;
    skipped: number;
  };
}

interface BatchDbRow {
  id: string;
  format: ImportFormat;
  file_name: string;
  file_sha256: string;
  file_size: number;
  template_kind: ImportTemplateKind | null;
  template_group: ResourceGroup | null;
  template_category_code: string | null;
  template_version: string | null;
  source_name: string;
  status: ImportBatchStatus;
  row_count: number;
  counts: Record<string, number>;
  actor: 'admin';
  request_id: string | null;
  created_at: Date;
  committed_at: Date | null;
}

interface ImportRowDbRow {
  batch_id: string;
  row_no: number;
  external_ref: string | null;
  normalized: Partial<NormalizedImportRowData>;
  errors: RowIssue[];
  warnings: RowIssue[];
  outcome: ImportRowOutcome;
  duplicate_of: string[] | null;
  resource_id: string | null;
}

function toBatchDto(row: BatchDbRow): ImportBatchDto {
  return {
    id: row.id,
    format: row.format,
    fileName: row.file_name,
    fileSha256: row.file_sha256.trim(),
    fileSize: row.file_size,
    templateKind: row.template_kind,
    templateGroup: row.template_group,
    templateCategoryCode: row.template_category_code,
    templateVersion: row.template_version,
    sourceName: row.source_name,
    status: row.status,
    rowCount: row.row_count,
    counts: row.counts ?? {},
    actor: row.actor,
    actorLabel: ADMIN_ACTOR_LABEL,
    requestId: row.request_id,
    createdAt: row.created_at.toISOString(),
    committedAt: row.committed_at ? row.committed_at.toISOString() : null,
  };
}

function toRowDto(row: ImportRowDbRow): ImportRowDto {
  return {
    rowNo: row.row_no,
    externalRef: row.external_ref,
    normalized: row.normalized ?? {},
    errors: Array.isArray(row.errors) ? row.errors : [],
    warnings: Array.isArray(row.warnings) ? row.warnings : [],
    outcome: row.outcome,
    duplicateOf: row.duplicate_of,
    resourceId: row.resource_id,
  };
}

function countOutcomes(outcomes: Iterable<ImportRowOutcome>): Record<string, number> {
  const counts: Record<string, number> = {
    new: 0,
    duplicate_suspect: 0,
    already_imported: 0,
    error: 0,
    needs_review: 0,
    imported: 0,
    skipped: 0,
  };
  for (const o of outcomes) {
    counts[o] = (counts[o] ?? 0) + 1;
  }
  return counts;
}

function validateSourceName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new SurveyHttpError(400, 'Vui lòng nhập tên nguồn dữ liệu (sourceName).', {
      code: 'source_name_required',
    });
  }
  if (STRICT_CONTROL_CHAR_REGEX.test(raw)) {
    throw new SurveyHttpError(400, 'Tên nguồn dữ liệu chứa ký tự điều khiển không hợp lệ.');
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SOURCE_NAME_LENGTH) {
    throw new SurveyHttpError(
      400,
      `Tên nguồn dữ liệu phải dài từ 1 đến ${MAX_SOURCE_NAME_LENGTH} ký tự.`,
      { code: 'invalid_source_name' },
    );
  }
  return trimmed;
}

function parseRowNoSet(raw: unknown, fieldName: string): Set<number> {
  const result = new Set<number>();
  if (raw === undefined || raw === null) return result;
  if (!Array.isArray(raw)) {
    throw new SurveyHttpError(400, `Trường ${fieldName} phải là danh sách số dòng (mảng số nguyên).`);
  }
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 1) {
      throw new SurveyHttpError(400, `Trường ${fieldName} chứa số dòng không hợp lệ.`);
    }
    result.add(item);
  }
  return result;
}

function composeStoredSourceNote(norm: Partial<NormalizedImportRowData>): string | null {
  const parts: string[] = [];
  if (norm.sourceNote) parts.push(norm.sourceNote);
  if (norm.evidenceNote) parts.push(`Minh chứng: ${norm.evidenceNote}`);
  if (Array.isArray(norm.evidenceUrls) && norm.evidenceUrls.length > 0) {
    parts.push(`Liên kết minh chứng: ${norm.evidenceUrls.join('; ')}`);
  }
  if (parts.length === 0) return null;
  const combined = parts.join('\n');
  return combined.length > MAX_SOURCE_NOTE_LENGTH
    ? combined.slice(0, MAX_SOURCE_NOTE_LENGTH)
    : combined;
}

export async function parseImportBuffer(buffer: Buffer): Promise<ParsedImportFile> {
  const format = detectImportFormat(buffer);
  if (format === 'xlsx') {
    return parseXlsxImport(buffer);
  }
  if (format === 'xml') {
    return parseXmlImport(buffer);
  }
  return parseJsonImport(buffer);
}

/**
 * Parses, validates, and stores an import batch in `previewed` status.
 * Never persists the raw uploaded file — only SHA-256 checksum, sanitized filename, and normalized rows.
 */
export async function previewResourceImport(
  pool: Pool,
  params: {
    buffer: Buffer;
    originalName: string;
    sourceName: unknown;
    requestId: string;
  },
): Promise<PreviewImportResultDto> {
  const sourceName = validateSourceName(params.sourceName);
  const fileName = sanitizeOriginalName(params.originalName).slice(0, 255);
  const fileSha256 = crypto.createHash('sha256').update(params.buffer).digest('hex');
  const fileSize = params.buffer.length;

  const parsed = await parseImportBuffer(params.buffer);

  return withTransaction(pool, async (client) => {
    const validatedRows = await validateImportRows(client, parsed, sourceName);
    const counts = countOutcomes(validatedRows.map((r) => r.outcome));

    const batchRes = await client.query<BatchDbRow>(
      `INSERT INTO resource_import_batches (
         format, file_name, file_sha256, file_size,
         template_kind, template_group, template_category_code, template_version,
         source_name, status, row_count, counts, actor, request_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'previewed', $10, $11::jsonb, 'admin', $12)
       RETURNING *`,
      [
        parsed.format,
        fileName,
        fileSha256,
        fileSize,
        parsed.templateMeta.templateKind,
        parsed.templateMeta.templateGroup,
        parsed.templateMeta.templateCategoryCode,
        parsed.templateMeta.templateVersion,
        sourceName,
        validatedRows.length,
        JSON.stringify(counts),
        params.requestId,
      ],
    );
    const batch = batchRes.rows[0];

    const insertedRows: ImportRowDto[] = [];
    for (const row of validatedRows) {
      const rRes = await client.query<ImportRowDbRow>(
        `INSERT INTO resource_import_rows (
           batch_id, row_no, external_ref, normalized, errors, warnings, outcome, duplicate_of
         )
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8::uuid[])
         RETURNING *`,
        [
          batch.id,
          row.rowNo,
          row.externalRef,
          JSON.stringify(row.normalized),
          JSON.stringify(row.errors),
          JSON.stringify(row.warnings),
          row.outcome,
          row.duplicateOf,
        ],
      );
      insertedRows.push(toRowDto(rRes.rows[0]));
    }

    return {
      batch: toBatchDto(batch),
      rows: insertedRows,
      fileWarnings: parsed.fileWarnings,
    };
  });
}

export async function listImportBatches(
  pool: Pool,
  params: { page?: string; pageSize?: string },
): Promise<{ items: ImportBatchDto[]; total: number; page: number; pageSize: number }> {
  let page = 1;
  if (params.page !== undefined && params.page !== '') {
    if (!/^\d+$/.test(params.page) || Number.parseInt(params.page, 10) < 1) {
      throw new SurveyHttpError(400, 'Tham số page phải là số nguyên >= 1.');
    }
    page = Number.parseInt(params.page, 10);
  }
  let pageSize = 20;
  if (params.pageSize !== undefined && params.pageSize !== '') {
    if (!/^\d+$/.test(params.pageSize)) {
      throw new SurveyHttpError(400, 'Tham số pageSize phải là số nguyên từ 1 đến 100.');
    }
    pageSize = Number.parseInt(params.pageSize, 10);
    if (pageSize < 1 || pageSize > 100) {
      throw new SurveyHttpError(400, 'Tham số pageSize phải từ 1 đến 100.');
    }
  }
  const offset = (page - 1) * pageSize;

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: number }>('SELECT COUNT(*)::int AS total FROM resource_import_batches'),
    pool.query<BatchDbRow>(
      `SELECT *
         FROM resource_import_batches
        ORDER BY created_at DESC
        LIMIT $1 OFFSET $2`,
      [pageSize, offset],
    ),
  ]);

  return {
    items: rowsRes.rows.map(toBatchDto),
    total: countRes.rows[0]?.total ?? 0,
    page,
    pageSize,
  };
}

export async function getImportBatch(
  pool: Pool,
  id: string,
): Promise<{ batch: ImportBatchDto; rows: ImportRowDto[] }> {
  if (!isUuid(id)) {
    throw new SurveyHttpError(404, 'Không tìm thấy lô nhập tài nguyên.');
  }

  const batchRes = await pool.query<BatchDbRow>(
    'SELECT * FROM resource_import_batches WHERE id = $1',
    [id],
  );
  const batch = batchRes.rows[0];
  if (!batch) {
    throw new SurveyHttpError(404, 'Không tìm thấy lô nhập tài nguyên.');
  }

  const rowsRes = await pool.query<ImportRowDbRow>(
    `SELECT *
       FROM resource_import_rows
      WHERE batch_id = $1
      ORDER BY row_no ASC`,
    [id],
  );

  return {
    batch: toBatchDto(batch),
    rows: rowsRes.rows.map(toRowDto),
  };
}

export interface CommitImportHooks {
  /** Optional internal hook for atomicity testing; never exposed on HTTP routes. */
  afterRowInserted?: (rowNo: number) => void | Promise<void>;
}

/**
 * Commits a `previewed` import batch inside ONE transaction (all-or-nothing):
 * - Rejects expired batches (> 24h) with 409 `batch_expired`
 * - Rejects non-previewed batches with 409 `batch_not_previewable`
 * - Re-validates categories + duplicates against live DB at commit time (§5)
 * - Creates NEW `tourism_resources` rows (`status = 'pending_review'`, `source_type = 'import'`)
 *   plus category assignments and `'imported'` events; NEVER updates existing resources.
 */
export async function commitImportBatch(
  pool: Pool,
  id: string,
  rawBody: unknown,
  requestId: string,
  hooks?: CommitImportHooks,
): Promise<CommitImportResultDto> {
  if (!isUuid(id)) {
    throw new SurveyHttpError(404, 'Không tìm thấy lô nhập tài nguyên.');
  }
  if (rawBody !== undefined && rawBody !== null && !isPlainObject(rawBody)) {
    throw new SurveyHttpError(400, 'Dữ liệu xác nhận nhập không hợp lệ.');
  }
  const body = isPlainObject(rawBody) ? rawBody : {};
  const acceptDuplicates = parseRowNoSet(body.acceptDuplicates, 'acceptDuplicates');
  const acceptReview = parseRowNoSet(body.acceptReview, 'acceptReview');

  // Check expiry outside rolled-back transaction so expired status can be persisted cleanly
  const preCheck = await pool.query<{ status: ImportBatchStatus; created_at: Date }>(
    'SELECT status, created_at FROM resource_import_batches WHERE id = $1',
    [id],
  );
  const preRow = preCheck.rows[0];
  if (!preRow) {
    throw new SurveyHttpError(404, 'Không tìm thấy lô nhập tài nguyên.');
  }
  if (preRow.status === 'expired') {
    throw new SurveyHttpError(
      409,
      'Lô nhập đã quá hạn 24 giờ và không thể xác nhận. Vui lòng tải tệp lên lại.',
      { code: 'batch_expired' },
    );
  }
  if (preRow.status !== 'previewed') {
    throw new SurveyHttpError(
      409,
      `Lô nhập đang ở trạng thái "${preRow.status}", không thể xác nhận lại.`,
      { code: 'batch_not_previewable' },
    );
  }
  if (Date.now() - preRow.created_at.getTime() > BATCH_EXPIRY_MS) {
    await pool.query(
      `UPDATE resource_import_batches
          SET status = 'expired'
        WHERE id = $1 AND status = 'previewed'`,
      [id],
    );
    throw new SurveyHttpError(
      409,
      'Lô nhập đã quá hạn 24 giờ và không thể xác nhận. Vui lòng tải tệp lên lại.',
      { code: 'batch_expired' },
    );
  }

  return withTransaction(pool, async (client) => {
    const batchRes = await client.query<BatchDbRow>(
      'SELECT * FROM resource_import_batches WHERE id = $1 FOR UPDATE',
      [id],
    );
    const batch = batchRes.rows[0];
    if (!batch) {
      throw new SurveyHttpError(404, 'Không tìm thấy lô nhập tài nguyên.');
    }
    if (batch.status !== 'previewed') {
      throw new SurveyHttpError(
        409,
        `Lô nhập đang ở trạng thái "${batch.status}", không thể xác nhận lại.`,
        { code: 'batch_not_previewable' },
      );
    }
    if (Date.now() - batch.created_at.getTime() > BATCH_EXPIRY_MS) {
      throw new SurveyHttpError(
        409,
        'Lô nhập đã quá hạn 24 giờ và không thể xác nhận. Vui lòng tải tệp lên lại.',
        { code: 'batch_expired' },
      );
    }

    const rowsRes = await client.query<ImportRowDbRow>(
      `SELECT *
         FROM resource_import_rows
        WHERE batch_id = $1
        ORDER BY row_no ASC
          FOR UPDATE`,
      [batch.id],
    );

    // Fresh category lookup at commit time (§5: re-validate categories & duplicates right at commit)
    const catLookup = await loadResourceCategoryLookup(client);
    const emptyAssigned = new Set<string>();

    let importedCount = 0;
    let skippedCount = 0;
    const updatedRows: ImportRowDto[] = [];

    for (const row of rowsRes.rows) {
      const norm = row.normalized ?? {};
      const nextErrors: RowIssue[] = Array.isArray(row.errors) ? [...row.errors] : [];
      const nextWarnings: RowIssue[] = Array.isArray(row.warnings) ? [...row.warnings] : [];
      let nextDuplicateOf: string[] | null = row.duplicate_of;
      let shouldSkip = false;

      if (row.outcome === 'error' || row.outcome === 'already_imported') {
        shouldSkip = true;
      } else if (
        !norm.villageId ||
        !norm.resourceGroup ||
        !norm.name ||
        !norm.nameKey ||
        !norm.primaryCategory
      ) {
        shouldSkip = true;
      } else {
        // 1. Re-check (source_name, external_ref) right at commit time
        if (norm.externalRef) {
          const extCheck = await client.query<{ id: string }>(
            `SELECT id
               FROM tourism_resources
              WHERE source_name = $1 AND external_ref = $2`,
            [batch.source_name, norm.externalRef],
          );
          if (extCheck.rows[0]) {
            shouldSkip = true;
            nextDuplicateOf = [extCheck.rows[0].id];
            nextWarnings.push({
              column: 'external_ref',
              field: 'external_ref',
              code: 'already_imported_at_commit',
              message: 'Mã tham chiếu ngoài đã được nhập trước thời điểm xác nhận — dòng này bị bỏ qua',
            });
          }
        }

        // 2. Re-validate categories right at commit time
        if (!shouldSkip) {
          const catCheck = validateCategoryAssignmentSelection(
            catLookup,
            {
              primary: norm.primaryCategory,
              secondary: norm.secondaryCategories ?? [],
            },
            emptyAssigned,
            { requirePrimary: true },
          );
          if (!catCheck.ok) {
            shouldSkip = true;
            for (const err of catCheck.errors) {
              nextErrors.push({
                column: err.field === 'secondary' ? 'secondary_categories' : 'primary_category',
                field: err.field === 'secondary' ? 'secondary_categories' : 'primary_category',
                code: err.code,
                message: `${err.message} (thay đổi trước thời điểm xác nhận)`,
              });
            }
          }
        }

        // 3. Re-check DB duplicates right at commit time
        if (!shouldSkip) {
          const liveDuplicates = await findDuplicateResourcesOnClient(client, {
            name: norm.name,
            villageId: norm.villageId,
            lat: norm.positionLat ?? null,
            lng: norm.positionLng ?? null,
          });
          if (liveDuplicates.length > 0) {
            nextDuplicateOf = liveDuplicates.map((d) => d.id);
            if (!acceptDuplicates.has(row.row_no)) {
              shouldSkip = true;
            }
          }
        }

        // 4. Respect needs_review gate (`acceptReview`)
        if (!shouldSkip && row.outcome === 'needs_review' && !acceptReview.has(row.row_no)) {
          shouldSkip = true;
        }
      }

      if (shouldSkip) {
        skippedCount += 1;
        const updRow = await client.query<ImportRowDbRow>(
          `UPDATE resource_import_rows
              SET outcome = 'skipped',
                  errors = $3::jsonb,
                  warnings = $4::jsonb,
                  duplicate_of = $5::uuid[]
            WHERE batch_id = $1 AND row_no = $2
           RETURNING *`,
          [
            batch.id,
            row.row_no,
            JSON.stringify(nextErrors),
            JSON.stringify(nextWarnings),
            nextDuplicateOf,
          ],
        );
        updatedRows.push(toRowDto(updRow.rows[0]));
        continue;
      }

      // Create NEW tourism_resources row (never update an existing resource!)
      const storedSourceNote = composeStoredSourceNote(norm);
      const inserted = await client.query<{ id: string; code: string }>(
        `INSERT INTO tourism_resources (
           village_id, resource_group, name, name_key,
           short_description, description, address_text,
           position_lat, position_lng,
           status, source_type, source_name, source_note, external_ref,
           import_batch_id, attributes, attributes_form_version
         )
         VALUES (
           $1, $2, $3, $4,
           $5, $6, $7,
           $8, $9,
           'pending_review', 'import', $10, $11, $12,
           $13, $14::jsonb, $15
         )
         RETURNING id, code`,
        [
          norm.villageId!,
          norm.resourceGroup!,
          norm.name!,
          norm.nameKey!,
          norm.shortDescription ?? null,
          norm.description ?? null,
          norm.addressText ?? null,
          norm.positionLat ?? null,
          norm.positionLng ?? null,
          batch.source_name,
          storedSourceNote,
          norm.externalRef ?? null,
          batch.id,
          JSON.stringify(norm.attributes ?? {}),
          norm.attributesFormVersion ?? null,
        ],
      );
      const newResourceId = inserted.rows[0].id;
      const newResourceCode = inserted.rows[0].code;

      await client.query(
        `INSERT INTO tourism_resource_category_assignments (resource_id, category_code, is_primary)
         VALUES ($1, $2, true)`,
        [newResourceId, norm.primaryCategory!],
      );

      for (const secCode of norm.secondaryCategories ?? []) {
        await client.query(
          `INSERT INTO tourism_resource_category_assignments (resource_id, category_code, is_primary)
           VALUES ($1, $2, false)`,
          [newResourceId, secCode],
        );
      }

      await insertResourceEvent(client, {
        resourceId: newResourceId,
        action: 'imported',
        requestId,
        before: null,
        after: {
          code: newResourceCode,
          batchId: batch.id,
          rowNo: row.row_no,
          sourceName: batch.source_name,
          externalRef: norm.externalRef ?? null,
          primaryCategory: norm.primaryCategory,
          secondaryCategories: norm.secondaryCategories ?? [],
          status: 'pending_review',
        },
        note: `Nhập từ tệp "${batch.file_name}" (dòng ${row.row_no}, nguồn: ${batch.source_name})`,
      });

      const updRow = await client.query<ImportRowDbRow>(
        `UPDATE resource_import_rows
            SET outcome = 'imported',
                resource_id = $3,
                errors = $4::jsonb,
                warnings = $5::jsonb,
                duplicate_of = $6::uuid[]
          WHERE batch_id = $1 AND row_no = $2
         RETURNING *`,
        [
          batch.id,
          row.row_no,
          newResourceId,
          JSON.stringify(nextErrors),
          JSON.stringify(nextWarnings),
          nextDuplicateOf,
        ],
      );
      updatedRows.push(toRowDto(updRow.rows[0]));
      importedCount += 1;

      if (hooks?.afterRowInserted) {
        await hooks.afterRowInserted(row.row_no);
      }
    }

    const finalCounts = countOutcomes(updatedRows.map((r) => r.outcome));
    const committedBatchRes = await client.query<BatchDbRow>(
      `UPDATE resource_import_batches
          SET status = 'committed',
              committed_at = now(),
              counts = $2::jsonb
        WHERE id = $1
       RETURNING *`,
      [batch.id, JSON.stringify(finalCounts)],
    );

    return {
      batch: toBatchDto(committedBatchRes.rows[0]),
      rows: updatedRows,
      summary: {
        total: updatedRows.length,
        imported: importedCount,
        skipped: skippedCount,
      },
    };
  });
}

export async function cancelImportBatch(
  pool: Pool,
  id: string,
): Promise<{ batch: ImportBatchDto }> {
  if (!isUuid(id)) {
    throw new SurveyHttpError(404, 'Không tìm thấy lô nhập tài nguyên.');
  }

  return withTransaction(pool, async (client) => {
    const batchRes = await client.query<BatchDbRow>(
      'SELECT * FROM resource_import_batches WHERE id = $1 FOR UPDATE',
      [id],
    );
    const batch = batchRes.rows[0];
    if (!batch) {
      throw new SurveyHttpError(404, 'Không tìm thấy lô nhập tài nguyên.');
    }
    if (batch.status !== 'previewed') {
      throw new SurveyHttpError(
        409,
        `Lô nhập đang ở trạng thái "${batch.status}", không thể huỷ.`,
        { code: 'batch_not_previewable' },
      );
    }

    const updated = await client.query<BatchDbRow>(
      `UPDATE resource_import_batches
          SET status = 'cancelled'
        WHERE id = $1
       RETURNING *`,
      [id],
    );
    return { batch: toBatchDto(updated.rows[0]) };
  });
}
