import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { getSurveyForm } from './forms/index.js';
import { isMediaFieldType, type FieldError, type FormDef, type FormKey } from './formTypes.js';
import {
  buildEvidenceFilePath,
  isUuid,
  readMagicHeader,
  sanitizeOriginalName,
  sniffMagicBytes,
  validateUploadedEvidence,
  type SniffedMime,
} from './surveyStorage.js';
import type { MediaState } from './validateSurvey.js';

export type SurveyStatus = 'draft' | 'submitted' | 'returned' | 'approved' | 'rejected';
export type SurveySource = 'admin' | 'public';
export type SurveyEventAction =
  | 'created'
  | 'saved'
  | 'submitted'
  | 'admin_edited'
  | 'returned'
  | 'approved'
  | 'rejected'
  | 'media_added'
  | 'media_removed'
  | 'categorized';
export type SurveyEventActor = 'contributor' | 'admin';

export const ALL_SURVEY_STATUSES: ReadonlySet<SurveyStatus> = new Set([
  'draft',
  'submitted',
  'returned',
  'approved',
  'rejected',
]);

export const ALL_SURVEY_SOURCES: ReadonlySet<SurveySource> = new Set(['admin', 'public']);

export const DEFAULT_MEDIA_MAX_ITEMS = 10;
export const MAX_RECORD_MEDIA_ITEMS = 40;

export class SurveyHttpError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly errors?: FieldError[];
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    message: string,
    options?: { code?: string; errors?: FieldError[]; details?: Record<string, unknown> },
  ) {
    super(message);
    this.name = 'SurveyHttpError';
    this.status = status;
    this.code = options?.code;
    this.errors = options?.errors;
    this.details = options?.details;
  }
}

export interface SurveyLinksDto {
  heritageBuildingId: string | null;
  siteId: string | null;
  intangibleHeritageItemId: string | null;
  craftProductId: string | null;
}

export interface SurveyMediaItemDto {
  id: string;
  field: string;
  kind: string;
  caption: string | null;
  url: string;
  createdAt: string;
}

export interface SurveyEventDto {
  id: string;
  action: SurveyEventAction;
  actor: SurveyEventActor;
  note: string | null;
  createdAt: string;
}

export interface SurveySubmittedSnapshotDto {
  title: string;
  answers: Record<string, unknown>;
  restrictedAnswers: Record<string, unknown>;
  createdAt: string;
}

export interface SurveyRecordRow {
  id: string;
  form_key: FormKey;
  form_version: string;
  village_id: string;
  village_name: string;
  title: string;
  source: SurveySource;
  status: SurveyStatus;
  contributor_name: string | null;
  contributor_contact: string | null;
  consent_at: Date | null;
  review_note: string | null;
  reviewed_at: Date | null;
  answers: Record<string, unknown>;
  restricted_answers: Record<string, unknown>;
  linked_heritage_building_id: string | null;
  linked_site_id: string | null;
  linked_intangible_heritage_item_id: string | null;
  linked_craft_product_id: string | null;
  revision: number;
  submitted_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface MediaRow {
  id: string;
  kind: string;
  caption: string | null;
  url: string;
  created_at: Date;
}

export interface SurveyEventRow {
  id: string;
  action: SurveyEventAction;
  actor: SurveyEventActor;
  note: string | null;
  snapshot: Record<string, unknown> | null;
  created_at: Date;
}

export const SURVEY_RECORD_COLUMNS = `
  id, form_key, form_version, village_id, title, source, status,
  contributor_name, contributor_contact, consent_at, review_note, reviewed_at,
  answers, restricted_answers,
  linked_heritage_building_id, linked_site_id,
  linked_intangible_heritage_item_id, linked_craft_product_id,
  revision, submitted_at, created_at, updated_at
`;

export const SURVEY_RECORD_JOIN_COLUMNS = `
  sr.id, sr.form_key, sr.form_version, sr.village_id, v.name AS village_name,
  sr.title, sr.source, sr.status,
  sr.contributor_name, sr.contributor_contact, sr.consent_at, sr.review_note, sr.reviewed_at,
  sr.answers, sr.restricted_answers,
  sr.linked_heritage_building_id, sr.linked_site_id,
  sr.linked_intangible_heritage_item_id, sr.linked_craft_product_id,
  sr.revision, sr.submitted_at, sr.created_at, sr.updated_at
`;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function validateTitleValue(raw: unknown): { ok: true; value: string } | { ok: false; error: FieldError } {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      error: { field: 'title', code: 'invalid_type', message: 'Tiêu đề hồ sơ: phải là chuỗi văn bản' },
    };
  }
  if (raw.includes('\u0000')) {
    return {
      ok: false,
      error: { field: 'title', code: 'invalid_type', message: 'Tiêu đề hồ sơ: chứa ký tự không hợp lệ' },
    };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: { field: 'title', code: 'required', message: 'Tiêu đề hồ sơ: không được để trống' },
    };
  }
  if (trimmed.length > 200) {
    return {
      ok: false,
      error: { field: 'title', code: 'too_long', message: 'Tiêu đề hồ sơ: không được vượt quá 200 ký tự' },
    };
  }
  return { ok: true, value: trimmed };
}

export function parseRevision(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) {
    throw new SurveyHttpError(400, 'Thông tin phiên bản hồ sơ không hợp lệ.');
  }
  return raw;
}

export function requireForm(formKey: string): FormDef {
  const form = getSurveyForm(formKey);
  if (!form) {
    throw new SurveyHttpError(400, 'Nhóm biểu mẫu khảo sát không hợp lệ.');
  }
  return form;
}

export function extractMediaState(
  form: FormDef,
  answers: Record<string, unknown>,
  restrictedAnswers: Record<string, unknown>,
): MediaState {
  const state: MediaState = { answers: {}, restrictedAnswers: {} };
  for (const section of form.sections) {
    for (const field of section.fields) {
      if (!isMediaFieldType(field.type)) continue;
      const src = field.restricted ? restrictedAnswers : answers;
      const raw = src[field.key];
      if (Array.isArray(raw)) {
        const ids = raw.filter((item): item is string => typeof item === 'string');
        if (ids.length > 0) {
          if (field.restricted) {
            state.restrictedAnswers[field.key] = ids;
          } else {
            state.answers[field.key] = ids;
          }
        }
      }
    }
  }
  return state;
}

export function mapMediaIdToField(
  form: FormDef,
  answers: Record<string, unknown>,
  restrictedAnswers: Record<string, unknown>,
): Map<string, string> {
  const map = new Map<string, string>();
  const state = extractMediaState(form, answers, restrictedAnswers);
  for (const [fieldKey, ids] of Object.entries(state.answers)) {
    for (const id of ids) map.set(id, fieldKey);
  }
  for (const [fieldKey, ids] of Object.entries(state.restrictedAnswers)) {
    for (const id of ids) map.set(id, fieldKey);
  }
  return map;
}

export function mapMediaRowsToDto(
  recordId: string,
  form: FormDef,
  answers: Record<string, unknown>,
  restrictedAnswers: Record<string, unknown>,
  mediaRows: MediaRow[],
  urlPrefix: '/api/admin/surveys' | '/api/public/surveys',
): SurveyMediaItemDto[] {
  const fieldByMediaId = mapMediaIdToField(form, answers, restrictedAnswers);
  return mediaRows.map((m) => ({
    id: m.id,
    field: fieldByMediaId.get(m.id) ?? '',
    kind: m.kind,
    caption: m.caption,
    url: `${urlPrefix}/${recordId}/media/${m.id}/file`,
    createdAt: m.created_at.toISOString(),
  }));
}

export async function fetchRecordMedia(client: Pool | PoolClient, recordId: string): Promise<MediaRow[]> {
  const res = await client.query<MediaRow>(
    `SELECT id, kind, caption, url, created_at
       FROM media
      WHERE owner_entity_type = 'survey_records' AND owner_entity_id = $1
      ORDER BY created_at ASC`,
    [recordId],
  );
  return res.rows;
}

export async function fetchRecordEvents(
  client: Pool | PoolClient,
  recordId: string,
): Promise<{ events: SurveyEventDto[]; submittedSnapshot: SurveySubmittedSnapshotDto | null }> {
  const res = await client.query<SurveyEventRow>(
    `SELECT id, action, actor, note, snapshot, created_at
       FROM survey_record_events
      WHERE record_id = $1
      ORDER BY created_at ASC, id ASC`,
    [recordId],
  );

  const events: SurveyEventDto[] = [];
  let submittedSnapshot: SurveySubmittedSnapshotDto | null = null;

  for (const row of res.rows) {
    events.push({
      id: row.id,
      action: row.action,
      actor: row.actor,
      note: row.note,
      createdAt: row.created_at.toISOString(),
    });
    if (row.action === 'submitted' && isPlainObject(row.snapshot)) {
      const snap = row.snapshot;
      submittedSnapshot = {
        title: typeof snap.title === 'string' ? snap.title : '',
        answers: isPlainObject(snap.answers) ? snap.answers : {},
        restrictedAnswers: isPlainObject(snap.restricted_answers)
          ? snap.restricted_answers
          : isPlainObject(snap.restrictedAnswers)
            ? snap.restrictedAnswers
            : {},
        createdAt: row.created_at.toISOString(),
      };
    }
  }

  return { events, submittedSnapshot };
}

export async function insertRecordEvent(
  client: PoolClient,
  params: {
    recordId: string;
    action: SurveyEventAction;
    actor: SurveyEventActor;
    note?: string | null;
    snapshot?: Record<string, unknown> | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO survey_record_events (record_id, action, actor, note, snapshot)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [
      params.recordId,
      params.action,
      params.actor,
      params.note ?? null,
      params.snapshot ? JSON.stringify(params.snapshot) : null,
    ],
  );
}

export async function unlinkQuiet(filePath: string | null | undefined): Promise<void> {
  if (!filePath) return;
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      // Ignore cleanup errors so primary error is preserved
    }
  }
}

export async function moveFile(srcPath: string, destPath: string): Promise<void> {
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  try {
    await fs.rename(srcPath, destPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EXDEV') {
      await fs.copyFile(srcPath, destPath);
      await fs.unlink(srcPath);
      return;
    }
    throw error;
  }
}

export async function withTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export interface LockedMediaRecord {
  id: string;
  form_key: FormKey;
  status: SurveyStatus;
  revision: number;
  answers: Record<string, unknown>;
  restricted_answers: Record<string, unknown>;
}

/**
 * Shared transactional core for adding an evidence file once the caller has locked
 * and verified ownership/editability of the survey record.
 */
export async function addMediaOnLockedRecord(
  client: PoolClient,
  surveyUploadsDir: string,
  existing: LockedMediaRecord,
  params: {
    fieldKey: string;
    tempFilePath: string;
    originalName: string;
    declaredMime: string;
    sizeBytes: number;
    headerBytes: Buffer;
    allowedStatuses: readonly SurveyStatus[];
    actor: SurveyEventActor;
    urlPrefix: '/api/admin/surveys' | '/api/public/surveys';
    onFinalPath?: (destPath: string) => void;
  },
): Promise<{ media: SurveyMediaItemDto; revision: number }> {
  const form = requireForm(existing.form_key);
  const field = form.sections.flatMap((s) => s.fields).find((f) => f.key === params.fieldKey);
  if (!field || !isMediaFieldType(field.type)) {
    throw new SurveyHttpError(400, 'Trường đính kèm không tồn tại hoặc không hỗ trợ tệp ảnh/tài liệu.');
  }

  const evidenceCheck = validateUploadedEvidence({
    fieldType: field.type,
    declaredMime: params.declaredMime,
    sizeBytes: params.sizeBytes,
    headerBytes: params.headerBytes,
  });
  if (!evidenceCheck.ok) {
    throw new SurveyHttpError(evidenceCheck.status, evidenceCheck.error);
  }

  // Enforce per-record media cap (CR-01 D-2: max 40 media per record)
  const countRes = await client.query<{ total: number }>(
    `SELECT count(*)::int AS total
       FROM media
      WHERE owner_entity_type = 'survey_records' AND owner_entity_id = $1`,
    [existing.id],
  );
  if ((countRes.rows[0]?.total ?? 0) >= MAX_RECORD_MEDIA_ITEMS) {
    throw new SurveyHttpError(
      409,
      `Mỗi hồ sơ chỉ được đính kèm tối đa ${MAX_RECORD_MEDIA_ITEMS} tệp minh chứng.`,
      { code: 'media_limit_reached' },
    );
  }

  const isRestricted = Boolean(field.restricted);
  const bucketCopy: Record<string, unknown> = {
    ...(isRestricted ? existing.restricted_answers : existing.answers),
  };
  const existingIds = Array.isArray(bucketCopy[field.key])
    ? (bucketCopy[field.key] as unknown[]).filter((v): v is string => typeof v === 'string')
    : [];
  const maxItems = field.maxItems ?? DEFAULT_MEDIA_MAX_ITEMS;

  const fieldDisplayLabel = field.displayLabel ?? field.label;

  if (existingIds.length >= maxItems) {
    throw new SurveyHttpError(422, `${fieldDisplayLabel}: đã đạt giới hạn tối đa ${maxItems} tệp.`, {
      code: 'too_many_items',
      errors: [
        {
          field: field.key,
          code: 'too_many_items',
          message: `${fieldDisplayLabel}: không được vượt quá ${maxItems} tệp`,
        },
      ],
    });
  }

  const mediaId = crypto.randomUUID();
  const caption = sanitizeOriginalName(params.originalName);
  const storedUrl = `/api/admin/surveys/${existing.id}/media/${mediaId}/file`;

  const mediaInsert = await client.query<{ created_at: Date }>(
    `INSERT INTO media (id, url, kind, caption, owner_entity_type, owner_entity_id)
     VALUES ($1, $2, $3, $4, 'survey_records', $5)
     RETURNING created_at`,
    [mediaId, storedUrl, evidenceCheck.mediaKind, caption, existing.id],
  );

  bucketCopy[field.key] = [...existingIds, mediaId];
  const nextAnswers = isRestricted ? existing.answers ?? {} : bucketCopy;
  const nextRestricted = isRestricted ? bucketCopy : existing.restricted_answers ?? {};

  const updated = await client.query<{ revision: number }>(
    `UPDATE survey_records
        SET answers = $3::jsonb,
            restricted_answers = $4::jsonb,
            revision = revision + 1
      WHERE id = $1 AND revision = $2 AND status = ANY($5::text[])
     RETURNING revision`,
    [
      existing.id,
      existing.revision,
      JSON.stringify(nextAnswers),
      JSON.stringify(nextRestricted),
      [...params.allowedStatuses],
    ],
  );
  if (!updated.rows[0]) {
    throw new SurveyHttpError(409, 'Xung đột phiên bản khi thêm tệp minh chứng.', { code: 'revision_conflict' });
  }

  await insertRecordEvent(client, {
    recordId: existing.id,
    action: 'media_added',
    actor: params.actor,
    note: `${fieldDisplayLabel}: ${caption}`,
  });

  const destPath = buildEvidenceFilePath(surveyUploadsDir, existing.id, mediaId);
  await moveFile(params.tempFilePath, destPath);
  params.onFinalPath?.(destPath);

  return {
    media: {
      id: mediaId,
      field: field.key,
      kind: evidenceCheck.mediaKind,
      caption,
      url: `${params.urlPrefix}/${existing.id}/media/${mediaId}/file`,
      createdAt: mediaInsert.rows[0].created_at.toISOString(),
    },
    revision: updated.rows[0].revision,
  };
}

/**
 * Shared transactional core for removing an evidence file once the caller has locked
 * and verified ownership/editability of the survey record.
 */
export async function removeMediaOnLockedRecord(
  client: PoolClient,
  existing: Pick<LockedMediaRecord, 'id' | 'status' | 'revision' | 'answers' | 'restricted_answers'>,
  params: {
    mediaId: string;
    allowedStatuses: readonly SurveyStatus[];
    actor: SurveyEventActor;
  },
): Promise<number> {
  const delRes = await client.query<{ id: string; caption: string | null }>(
    `DELETE FROM media
      WHERE id = $1 AND owner_entity_type = 'survey_records' AND owner_entity_id = $2
     RETURNING id, caption`,
    [params.mediaId, existing.id],
  );
  const deleted = delRes.rows[0];
  if (!deleted) {
    throw new SurveyHttpError(404, 'Không tìm thấy tệp minh chứng thuộc hồ sơ này.');
  }

  const stripId = (bucket: Record<string, unknown>): Record<string, unknown> => {
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(bucket)) {
      if (Array.isArray(v) && v.includes(params.mediaId)) {
        const filtered = v.filter((item) => item !== params.mediaId);
        if (filtered.length > 0) {
          next[k] = filtered;
        }
      } else {
        next[k] = v;
      }
    }
    return next;
  };

  const nextAnswers = stripId(existing.answers ?? {});
  const nextRestricted = stripId(existing.restricted_answers ?? {});

  const updated = await client.query<{ revision: number }>(
    `UPDATE survey_records
        SET answers = $3::jsonb,
            restricted_answers = $4::jsonb,
            revision = revision + 1
      WHERE id = $1 AND revision = $2 AND status = ANY($5::text[])
     RETURNING revision`,
    [
      existing.id,
      existing.revision,
      JSON.stringify(nextAnswers),
      JSON.stringify(nextRestricted),
      [...params.allowedStatuses],
    ],
  );
  if (!updated.rows[0]) {
    throw new SurveyHttpError(409, 'Xung đột phiên bản khi gỡ tệp minh chứng.', { code: 'revision_conflict' });
  }

  await insertRecordEvent(client, {
    recordId: existing.id,
    action: 'media_removed',
    actor: params.actor,
    note: deleted.caption,
  });

  return updated.rows[0].revision;
}

export async function readVerifiedMediaFile(
  pool: Pool,
  surveyUploadsDir: string,
  params: { recordId: string; mediaId: string },
): Promise<{ filePath: string; contentType: SniffedMime; caption: string | null }> {
  if (!isUuid(params.recordId) || !isUuid(params.mediaId)) {
    throw new SurveyHttpError(404, 'Không tìm thấy tệp minh chứng.');
  }

  const res = await pool.query<{ id: string; caption: string | null }>(
    `SELECT id, caption
       FROM media
      WHERE id = $1 AND owner_entity_type = 'survey_records' AND owner_entity_id = $2`,
    [params.mediaId, params.recordId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new SurveyHttpError(404, 'Không tìm thấy tệp minh chứng.');
  }

  const filePath = buildEvidenceFilePath(surveyUploadsDir, params.recordId, params.mediaId);
  let headerBytes: Buffer;
  try {
    headerBytes = await readMagicHeader(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new SurveyHttpError(404, 'Không tìm thấy tệp minh chứng trên đĩa.');
    }
    throw error;
  }

  const contentType = sniffMagicBytes(headerBytes);
  if (!contentType) {
    throw new SurveyHttpError(500, 'Tệp minh chứng trên đĩa không hợp lệ.');
  }

  return { filePath, contentType, caption: row.caption };
}
