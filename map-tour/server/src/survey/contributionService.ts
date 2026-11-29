import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { FieldError, FormDef, FormKey } from './formTypes.js';
import {
  addMediaOnLockedRecord,
  extractMediaState,
  fetchRecordMedia,
  insertRecordEvent,
  mapMediaRowsToDto,
  parseRevision,
  readVerifiedMediaFile,
  removeMediaOnLockedRecord,
  requireForm,
  SURVEY_RECORD_COLUMNS,
  SurveyHttpError,
  unlinkQuiet,
  validateTitleValue,
  withTransaction,
  type LockedMediaRecord,
  type MediaRow,
  type SurveyMediaItemDto,
  type SurveyRecordRow,
  type SurveyStatus,
} from './surveyCommon.js';
import { buildEvidenceFilePath, isUuid, readMagicHeader, type SniffedMime } from './surveyStorage.js';
import { validateSurveyAnswers } from './validateSurvey.js';

export const PUBLIC_NOT_FOUND_MESSAGE = 'Không tìm thấy hồ sơ hoặc phiên đóng góp đã kết thúc.';

const CONTRIBUTOR_EDITABLE_STATUSES: readonly SurveyStatus[] = ['draft', 'returned'];
const SAVED_EVENT_COALESCE_MINUTES = 10;

export interface ContributionRecordDto {
  id: string;
  formKey: FormKey;
  formCode: FormDef['code'];
  formVersion: string;
  title: string;
  villageId: string;
  villageName: string;
  status: SurveyStatus;
  revision: number;
  contributorName: string | null;
  contributorContact: string | null;
  consentAt: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  answers: Record<string, unknown>;
  restrictedAnswers: Record<string, unknown>;
  media: SurveyMediaItemDto[];
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
}

export function generateResumeToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashResumeToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function normalizeToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 256 || trimmed.includes('\u0000')) {
    return null;
  }
  return trimmed;
}

function hashesEqualTimingSafe(expectedHex: string, storedHex: string | null | undefined): boolean {
  if (!storedHex) return false;
  const a = Buffer.from(expectedHex, 'utf8');
  const b = Buffer.from(storedHex, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function validateContributorName(raw: unknown): { ok: true; value: string } | { ok: false; error: FieldError } {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      error: {
        field: 'contributorName',
        code: 'invalid_type',
        message: 'Tên người cung cấp thông tin: phải là chuỗi văn bản',
      },
    };
  }
  if (raw.includes('\u0000')) {
    return {
      ok: false,
      error: {
        field: 'contributorName',
        code: 'invalid_type',
        message: 'Tên người cung cấp thông tin: chứa ký tự không hợp lệ',
      },
    };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: {
        field: 'contributorName',
        code: 'required',
        message: 'Tên người cung cấp thông tin: không được để trống',
      },
    };
  }
  if (trimmed.length > 120) {
    return {
      ok: false,
      error: {
        field: 'contributorName',
        code: 'too_long',
        message: 'Tên người cung cấp thông tin: không được vượt quá 120 ký tự',
      },
    };
  }
  return { ok: true, value: trimmed };
}

function validateContributorContact(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false; error: FieldError } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') {
    return {
      ok: false,
      error: {
        field: 'contributorContact',
        code: 'invalid_type',
        message: 'Thông tin liên hệ: phải là chuỗi văn bản',
      },
    };
  }
  if (raw.includes('\u0000')) {
    return {
      ok: false,
      error: {
        field: 'contributorContact',
        code: 'invalid_type',
        message: 'Thông tin liên hệ: chứa ký tự không hợp lệ',
      },
    };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (trimmed.length > 200) {
    return {
      ok: false,
      error: {
        field: 'contributorContact',
        code: 'too_long',
        message: 'Thông tin liên hệ: không được vượt quá 200 ký tự',
      },
    };
  }
  return { ok: true, value: trimmed };
}

function toContributionDto(
  row: SurveyRecordRow,
  form: FormDef,
  mediaRows: MediaRow[],
): ContributionRecordDto {
  const showReviewNote = row.status === 'returned' || row.status === 'rejected';
  return {
    id: row.id,
    formKey: row.form_key,
    formCode: form.code,
    formVersion: row.form_version,
    title: row.title,
    villageId: row.village_id,
    villageName: row.village_name,
    status: row.status,
    revision: row.revision,
    contributorName: row.contributor_name,
    contributorContact: row.contributor_contact,
    consentAt: row.consent_at ? row.consent_at.toISOString() : null,
    reviewNote: showReviewNote ? row.review_note : null,
    reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    answers: row.answers ?? {},
    restrictedAnswers: row.restricted_answers ?? {},
    media: mapMediaRowsToDto(
      row.id,
      form,
      row.answers ?? {},
      row.restricted_answers ?? {},
      mediaRows,
      '/api/public/surveys',
    ),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    submittedAt: row.submitted_at ? row.submitted_at.toISOString() : null,
  };
}

interface LockedContributionRow extends Omit<SurveyRecordRow, 'village_name'> {
  access_token_hash: string | null;
}

async function lockContributionByToken(
  client: PoolClient,
  id: string,
  rawToken: unknown,
): Promise<Omit<SurveyRecordRow, 'village_name'>> {
  const token = normalizeToken(rawToken);
  if (!isUuid(id) || !token) {
    throw new SurveyHttpError(404, PUBLIC_NOT_FOUND_MESSAGE);
  }
  const candidateHash = hashResumeToken(token);
  const res = await client.query<LockedContributionRow>(
    `SELECT ${SURVEY_RECORD_COLUMNS}, access_token_hash
       FROM survey_records
      WHERE access_token_hash = $1 AND id = $2 AND source = 'public'
      FOR UPDATE`,
    [candidateHash, id],
  );
  const row = res.rows[0];
  if (!row || !hashesEqualTimingSafe(candidateHash, row.access_token_hash)) {
    throw new SurveyHttpError(404, PUBLIC_NOT_FOUND_MESSAGE);
  }
  // Strip access_token_hash immediately so it never propagates
  const { access_token_hash: _hash, ...safeRow } = row;
  return safeRow;
}

async function maybeInsertCoalescedSavedEvent(client: PoolClient, recordId: string): Promise<void> {
  // Coalesce only consecutive 'saved' events within 10 minutes so autosave doesn't flood the log
  // while preserving distinct lifecycle stages (e.g. saved -> submitted -> returned -> saved).
  const latestRes = await client.query<{ action: string; within_window: boolean }>(
    `SELECT action, (created_at > now() - ($2 * interval '1 minute')) AS within_window
       FROM survey_record_events
      WHERE record_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    [recordId, SAVED_EVENT_COALESCE_MINUTES],
  );
  const latest = latestRes.rows[0];
  if (latest && latest.action === 'saved' && latest.within_window) {
    return;
  }
  await insertRecordEvent(client, {
    recordId,
    action: 'saved',
    actor: 'contributor',
  });
}

export async function createContribution(
  pool: Pool,
  input: {
    formKey: unknown;
    villageId: unknown;
    title: unknown;
    contributorName: unknown;
    contributorContact?: unknown;
    consent: unknown;
    honeypot?: unknown;
    /** Verified IAM user id from req.principal (NEVER from client body/headers). */
    contributorUserId?: string | null;
  },
): Promise<{ record: ContributionRecordDto; token: string }> {
  // Honeypot field (`website`): must be absent, null, or empty string
  if (input.honeypot !== undefined && input.honeypot !== null && input.honeypot !== '') {
    throw new SurveyHttpError(400, 'Yêu cầu không hợp lệ.');
  }

  if (typeof input.formKey !== 'string') {
    throw new SurveyHttpError(400, 'Thiếu hoặc sai nhóm biểu mẫu khảo sát.');
  }
  const form = requireForm(input.formKey);

  const errors: FieldError[] = [];

  const titleCheck = validateTitleValue(input.title);
  if (!titleCheck.ok) {
    errors.push(titleCheck.error);
  }

  const nameCheck = validateContributorName(input.contributorName);
  if (!nameCheck.ok) {
    errors.push(nameCheck.error);
  }

  const contactCheck = validateContributorContact(input.contributorContact);
  if (!contactCheck.ok) {
    errors.push(contactCheck.error);
  }

  if (input.consent !== true) {
    errors.push({
      field: 'consent',
      code: 'required',
      message: 'Bạn cần đồng ý cho Ban quản lý sử dụng thông tin cung cấp.',
    });
  }

  if (!isUuid(input.villageId)) {
    errors.push({
      field: 'villageId',
      code: 'invalid_type',
      message: 'Thông tin làng không hợp lệ.',
    });
  }

  if (errors.length > 0) {
    throw new SurveyHttpError(400, errors[0].message, { errors });
  }

  const villageId = input.villageId as string;
  const title = (titleCheck as { ok: true; value: string }).value;
  const contributorName = (nameCheck as { ok: true; value: string }).value;
  const contributorContact = (contactCheck as { ok: true; value: string | null }).value;

  return withTransaction(pool, async (client) => {
    const villageRes = await client.query<{ id: string; name: string }>(
      'SELECT id, name FROM villages WHERE id = $1',
      [villageId],
    );
    const village = villageRes.rows[0];
    if (!village) {
      throw new SurveyHttpError(404, 'Không tìm thấy làng.');
    }

    const token = generateResumeToken();
    const tokenHash = hashResumeToken(token);

    const contributorUserId =
      typeof input.contributorUserId === 'string' && isUuid(input.contributorUserId)
        ? input.contributorUserId
        : null;

    const inserted = await client.query<Omit<SurveyRecordRow, 'village_name'>>(
      `INSERT INTO survey_records (
         form_key, form_version, village_id, title,
         source, contributor_name, contributor_contact, consent_at, access_token_hash, contributor_user_id
       )
       VALUES ($1, $2, $3, $4, 'public', $5, $6, now(), $7, $8)
       RETURNING ${SURVEY_RECORD_COLUMNS}`,
      [
        form.key,
        form.version,
        village.id,
        title,
        contributorName,
        contributorContact,
        tokenHash,
        contributorUserId,
      ],
    );

    const createdRow = inserted.rows[0];
    await insertRecordEvent(client, {
      recordId: createdRow.id,
      action: 'created',
      actor: 'contributor',
    });

    const record = toContributionDto({ ...createdRow, village_name: village.name }, form, []);
    return { record, token };
  });
}

export async function getContribution(
  pool: Pool,
  id: string,
  rawToken: unknown,
): Promise<ContributionRecordDto> {
  const token = normalizeToken(rawToken);
  if (!isUuid(id) || !token) {
    throw new SurveyHttpError(404, PUBLIC_NOT_FOUND_MESSAGE);
  }
  const candidateHash = hashResumeToken(token);
  const res = await pool.query<SurveyRecordRow & { access_token_hash: string | null }>(
    `SELECT sr.id, sr.form_key, sr.form_version, sr.village_id, v.name AS village_name,
            sr.title, sr.source, sr.status,
            sr.contributor_name, sr.contributor_contact, sr.consent_at, sr.review_note, sr.reviewed_at,
            sr.answers, sr.restricted_answers,
            sr.linked_heritage_building_id, sr.linked_site_id,
            sr.linked_intangible_heritage_item_id, sr.linked_craft_product_id,
            sr.revision, sr.submitted_at, sr.created_at, sr.updated_at,
            sr.access_token_hash
       FROM survey_records sr
       JOIN villages v ON v.id = sr.village_id
      WHERE sr.access_token_hash = $1 AND sr.id = $2 AND sr.source = 'public'`,
    [candidateHash, id],
  );
  const row = res.rows[0];
  if (!row || !hashesEqualTimingSafe(candidateHash, row.access_token_hash)) {
    throw new SurveyHttpError(404, PUBLIC_NOT_FOUND_MESSAGE);
  }

  const form = requireForm(row.form_key);
  const mediaRows = await fetchRecordMedia(pool, row.id);
  return toContributionDto(row, form, mediaRows);
}

export async function saveContribution(
  pool: Pool,
  id: string,
  rawToken: unknown,
  input: {
    revision: unknown;
    title?: unknown;
    answers?: unknown;
    restrictedAnswers?: unknown;
  },
): Promise<ContributionRecordDto> {
  const token = normalizeToken(rawToken);
  if (!isUuid(id) || !token) {
    throw new SurveyHttpError(404, PUBLIC_NOT_FOUND_MESSAGE);
  }

  return withTransaction(pool, async (client) => {
    const existing = await lockContributionByToken(client, id, token);
    const expectedRevision = parseRevision(input.revision);

    if (!CONTRIBUTOR_EDITABLE_STATUSES.includes(existing.status)) {
      throw new SurveyHttpError(409, 'Hồ sơ hiện không thể chỉnh sửa.', { code: 'not_editable' });
    }
    if (existing.revision !== expectedRevision) {
      throw new SurveyHttpError(
        409,
        'Hồ sơ đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }

    const form = requireForm(existing.form_key);
    const errors: FieldError[] = [];

    const rawTitle = input.title !== undefined ? input.title : existing.title;
    const titleCheck = validateTitleValue(rawTitle);
    const nextTitle = titleCheck.ok ? titleCheck.value : existing.title;
    if (!titleCheck.ok) {
      errors.push(titleCheck.error);
    }

    const currentMedia = extractMediaState(form, existing.answers ?? {}, existing.restricted_answers ?? {});
    const validation = validateSurveyAnswers(
      form,
      {
        answers: input.answers !== undefined ? input.answers : existing.answers ?? {},
        restrictedAnswers:
          input.restrictedAnswers !== undefined ? input.restrictedAnswers : existing.restricted_answers ?? {},
      },
      { mode: 'draft', currentMedia },
    );
    errors.push(...validation.errors);

    if (errors.length > 0) {
      throw new SurveyHttpError(400, 'Dữ liệu hồ sơ khảo sát không hợp lệ.', { errors });
    }

    const updatedRes = await client.query<Omit<SurveyRecordRow, 'village_name'>>(
      `UPDATE survey_records
          SET title = $3,
              answers = $4::jsonb,
              restricted_answers = $5::jsonb,
              revision = revision + 1
        WHERE id = $1 AND revision = $2 AND status IN ('draft', 'returned')
       RETURNING ${SURVEY_RECORD_COLUMNS}`,
      [
        id,
        expectedRevision,
        nextTitle,
        JSON.stringify(validation.answers),
        JSON.stringify(validation.restrictedAnswers),
      ],
    );
    const updated = updatedRes.rows[0];
    if (!updated) {
      throw new SurveyHttpError(409, 'Xung đột phiên bản khi lưu hồ sơ.', { code: 'revision_conflict' });
    }

    await maybeInsertCoalescedSavedEvent(client, updated.id);

    const villageRes = await client.query<{ name: string }>('SELECT name FROM villages WHERE id = $1', [
      updated.village_id,
    ]);
    const mediaRows = await fetchRecordMedia(client, updated.id);
    return toContributionDto({ ...updated, village_name: villageRes.rows[0]?.name ?? '' }, form, mediaRows);
  });
}

export async function submitContribution(
  pool: Pool,
  id: string,
  rawToken: unknown,
  input: { revision: unknown },
): Promise<ContributionRecordDto> {
  const token = normalizeToken(rawToken);
  if (!isUuid(id) || !token) {
    throw new SurveyHttpError(404, PUBLIC_NOT_FOUND_MESSAGE);
  }

  return withTransaction(pool, async (client) => {
    const existing = await lockContributionByToken(client, id, token);
    const expectedRevision = parseRevision(input.revision);

    if (!CONTRIBUTOR_EDITABLE_STATUSES.includes(existing.status)) {
      throw new SurveyHttpError(409, 'Hồ sơ hiện không thể gửi.', { code: 'not_editable' });
    }
    if (existing.revision !== expectedRevision) {
      throw new SurveyHttpError(
        409,
        'Hồ sơ đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }

    const form = requireForm(existing.form_key);
    const errors: FieldError[] = [];

    const titleCheck = validateTitleValue(existing.title);
    if (!titleCheck.ok) {
      errors.push(titleCheck.error);
    }

    const currentMedia = extractMediaState(form, existing.answers ?? {}, existing.restricted_answers ?? {});
    const validation = validateSurveyAnswers(
      form,
      {
        answers: existing.answers ?? {},
        restrictedAnswers: existing.restricted_answers ?? {},
      },
      { mode: 'submit', currentMedia },
    );
    errors.push(...validation.errors);

    if (errors.length > 0) {
      throw new SurveyHttpError(422, 'Hồ sơ chưa đủ thông tin bắt buộc hoặc còn dữ liệu chưa hợp lệ.', { errors });
    }

    const updatedRes = await client.query<Omit<SurveyRecordRow, 'village_name'>>(
      `UPDATE survey_records
          SET status = 'submitted',
              submitted_at = now(),
              answers = $3::jsonb,
              restricted_answers = $4::jsonb,
              revision = revision + 1
        WHERE id = $1 AND revision = $2 AND status IN ('draft', 'returned')
       RETURNING ${SURVEY_RECORD_COLUMNS}`,
      [
        id,
        expectedRevision,
        JSON.stringify(validation.answers),
        JSON.stringify(validation.restrictedAnswers),
      ],
    );
    const updated = updatedRes.rows[0];
    if (!updated) {
      throw new SurveyHttpError(409, 'Xung đột phiên bản khi gửi hồ sơ.', { code: 'revision_conflict' });
    }

    await insertRecordEvent(client, {
      recordId: updated.id,
      action: 'submitted',
      actor: 'contributor',
      snapshot: {
        title: updated.title,
        answers: validation.answers,
        restricted_answers: validation.restrictedAnswers,
      },
    });

    const villageRes = await client.query<{ name: string }>('SELECT name FROM villages WHERE id = $1', [
      updated.village_id,
    ]);
    const mediaRows = await fetchRecordMedia(client, updated.id);
    return toContributionDto({ ...updated, village_name: villageRes.rows[0]?.name ?? '' }, form, mediaRows);
  });
}

export async function addContributionMedia(
  pool: Pool,
  surveyUploadsDir: string,
  params: {
    recordId: string;
    token: unknown;
    fieldKey: string;
    tempFilePath: string;
    originalName: string;
    declaredMime: string;
    sizeBytes: number;
  },
): Promise<{ media: SurveyMediaItemDto; revision: number }> {
  let finalPath: string | null = null;

  try {
    const token = normalizeToken(params.token);
    if (!isUuid(params.recordId) || !token) {
      throw new SurveyHttpError(404, PUBLIC_NOT_FOUND_MESSAGE);
    }

    const headerBytes = await readMagicHeader(params.tempFilePath);

    return await withTransaction(pool, async (client) => {
      const existing = await lockContributionByToken(client, params.recordId, token);

      if (!params.fieldKey) {
        throw new SurveyHttpError(400, 'Thiếu thông tin mục đính kèm.');
      }
      if (!CONTRIBUTOR_EDITABLE_STATUSES.includes(existing.status)) {
        throw new SurveyHttpError(409, 'Hồ sơ hiện không thể thêm tệp minh chứng.', { code: 'not_editable' });
      }

      const locked: LockedMediaRecord = {
        id: existing.id,
        form_key: existing.form_key,
        status: existing.status,
        revision: existing.revision,
        answers: existing.answers,
        restricted_answers: existing.restricted_answers,
      };

      return addMediaOnLockedRecord(client, surveyUploadsDir, locked, {
        fieldKey: params.fieldKey,
        tempFilePath: params.tempFilePath,
        originalName: params.originalName,
        declaredMime: params.declaredMime,
        sizeBytes: params.sizeBytes,
        headerBytes,
        allowedStatuses: CONTRIBUTOR_EDITABLE_STATUSES,
        actor: 'contributor',
        urlPrefix: '/api/public/surveys',
        onFinalPath: (p) => {
          finalPath = p;
        },
      });
    });
  } catch (error) {
    await unlinkQuiet(finalPath);
    await unlinkQuiet(params.tempFilePath);
    throw error;
  }
}

export async function removeContributionMedia(
  pool: Pool,
  surveyUploadsDir: string,
  params: { recordId: string; token: unknown; mediaId: string },
): Promise<{ ok: true; revision: number }> {
  const token = normalizeToken(params.token);
  if (!isUuid(params.recordId) || !token) {
    throw new SurveyHttpError(404, PUBLIC_NOT_FOUND_MESSAGE);
  }

  const revision = await withTransaction(pool, async (client) => {
    const existing = await lockContributionByToken(client, params.recordId, token);

    if (!isUuid(params.mediaId)) {
      throw new SurveyHttpError(404, 'Không tìm thấy tệp minh chứng.');
    }
    if (!CONTRIBUTOR_EDITABLE_STATUSES.includes(existing.status)) {
      throw new SurveyHttpError(409, 'Hồ sơ hiện không thể gỡ tệp minh chứng.', { code: 'not_editable' });
    }

    return removeMediaOnLockedRecord(client, existing, {
      mediaId: params.mediaId,
      allowedStatuses: CONTRIBUTOR_EDITABLE_STATUSES,
      actor: 'contributor',
    });
  });

  const storedPath = buildEvidenceFilePath(surveyUploadsDir, params.recordId, params.mediaId);
  await unlinkQuiet(storedPath);
  return { ok: true, revision };
}

export async function verifyContributionToken(
  pool: Pool,
  id: string,
  rawToken: unknown,
): Promise<void> {
  const token = normalizeToken(rawToken);
  if (!isUuid(id) || !token) {
    throw new SurveyHttpError(404, PUBLIC_NOT_FOUND_MESSAGE);
  }
  const candidateHash = hashResumeToken(token);
  const authRes = await pool.query<{ id: string; access_token_hash: string | null }>(
    `SELECT id, access_token_hash
       FROM survey_records
      WHERE access_token_hash = $1 AND id = $2 AND source = 'public'`,
    [candidateHash, id],
  );
  const row = authRes.rows[0];
  if (!row || !hashesEqualTimingSafe(candidateHash, row.access_token_hash)) {
    throw new SurveyHttpError(404, PUBLIC_NOT_FOUND_MESSAGE);
  }
}

export async function getContributionMediaFile(
  pool: Pool,
  surveyUploadsDir: string,
  params: { recordId: string; token: unknown; mediaId: string },
): Promise<{ filePath: string; contentType: SniffedMime; caption: string | null }> {
  await verifyContributionToken(pool, params.recordId, params.token);

  return readVerifiedMediaFile(pool, surveyUploadsDir, {
    recordId: params.recordId,
    mediaId: params.mediaId,
  });
}
