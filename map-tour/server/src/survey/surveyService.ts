import type { Pool } from 'pg';
import type { FieldError, FormDef, FormKey } from './formTypes.js';
import {
  buildCategoryRef,
  fetchPrimaryCategoriesForRecords,
  fetchRecordCategories,
  formatCategoryChangeNote,
  getSuggestedCategoryCodes,
  isValidCategoryCodeFormat,
  loadResourceCategoryLookup,
  MAX_SECONDARY_CATEGORIES,
  type ResourceCategoryNodeDto,
  type ResourceCategoryRefDto,
  type SurveyCategoriesDto,
} from './resourceCategories.js';
import {
  addMediaOnLockedRecord,
  ALL_SURVEY_SOURCES,
  ALL_SURVEY_STATUSES,
  extractMediaState,
  fetchRecordEvents,
  fetchRecordMedia,
  insertRecordEvent,
  isPlainObject,
  mapMediaRowsToDto,
  parseRevision,
  readVerifiedMediaFile,
  removeMediaOnLockedRecord,
  requireForm,
  SURVEY_RECORD_COLUMNS,
  SURVEY_RECORD_JOIN_COLUMNS,
  SurveyHttpError,
  unlinkQuiet,
  validateTitleValue,
  withTransaction,
  type LockedMediaRecord,
  type MediaRow,
  type SurveyEventDto,
  type SurveyLinksDto,
  type SurveyMediaItemDto,
  type SurveyRecordRow,
  type SurveySource,
  type SurveyStatus,
  type SurveySubmittedSnapshotDto,
} from './surveyCommon.js';
import { buildEvidenceFilePath, isUuid, readMagicHeader, type SniffedMime } from './surveyStorage.js';
import { validateSurveyAnswers } from './validateSurvey.js';

export {
  SurveyHttpError,
  type SurveyEventDto,
  type SurveyLinksDto,
  type SurveyMediaItemDto,
  type SurveySource,
  type SurveyStatus,
  type SurveySubmittedSnapshotDto,
} from './surveyCommon.js';
export {
  listResourceCategories,
  RESOURCE_CATEGORY_SUGGESTIONS,
  type ResourceCategoryNodeDto,
  type ResourceCategoryRefDto,
  type SurveyCategoriesDto,
} from './resourceCategories.js';

export type ReviewDecision = 'approve' | 'return' | 'reject';

const ADMIN_EDITABLE_STATUSES: readonly SurveyStatus[] = ['submitted'];

export interface SurveySummaryDto {
  id: string;
  formKey: FormKey;
  formCode: FormDef['code'];
  title: string;
  villageId: string;
  villageName: string;
  source: SurveySource;
  status: SurveyStatus;
  contributorName: string | null;
  primaryCategory: ResourceCategoryRefDto | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  reviewedAt: string | null;
}

export interface SurveyRecordDto {
  id: string;
  formKey: FormKey;
  formCode: FormDef['code'];
  formVersion: string;
  title: string;
  villageId: string;
  villageName: string;
  source: SurveySource;
  returnAllowed: boolean;
  status: SurveyStatus;
  revision: number;
  contributorName: string | null;
  contributorContact: string | null;
  consentAt: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  answers: Record<string, unknown>;
  restrictedAnswers: Record<string, unknown>;
  links: SurveyLinksDto;
  categories: SurveyCategoriesDto;
  suggestedCategoryCodes: string[];
  media: SurveyMediaItemDto[];
  events: SurveyEventDto[];
  submittedSnapshot: SurveySubmittedSnapshotDto | null;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
}

export interface SurveyLinkOptionsDto {
  buildings: Array<{ id: string; name: string }>;
  sites: Array<{ id: string; name: string }>;
  intangibleItems: Array<{ id: string; name: string }>;
  craftProducts: Array<{ id: string; name: string }>;
}

interface SurveySummaryRow {
  id: string;
  form_key: FormKey;
  village_id: string;
  village_name: string;
  title: string;
  source: SurveySource;
  status: SurveyStatus;
  contributor_name: string | null;
  revision: number;
  submitted_at: Date | null;
  reviewed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface LinkCheckSpec {
  key: keyof SurveyLinksDto;
  table: 'heritage_buildings' | 'sites' | 'intangible_heritage_items' | 'craft_products';
  label: string;
}

const LINK_SPECS: readonly LinkCheckSpec[] = [
  { key: 'heritageBuildingId', table: 'heritage_buildings', label: 'Công trình di sản liên kết' },
  { key: 'siteId', table: 'sites', label: 'Điểm bản đồ liên kết' },
  { key: 'intangibleHeritageItemId', table: 'intangible_heritage_items', label: 'Di sản phi vật thể liên kết' },
  { key: 'craftProductId', table: 'craft_products', label: 'Sản phẩm làng nghề liên kết' },
];

function toAdminRecordDto(
  row: SurveyRecordRow,
  form: FormDef,
  mediaRows: MediaRow[],
  events: SurveyEventDto[],
  submittedSnapshot: SurveySubmittedSnapshotDto | null,
  categories: SurveyCategoriesDto,
  catByCode?: ReadonlyMap<string, ResourceCategoryNodeDto>,
): SurveyRecordDto {
  return {
    id: row.id,
    formKey: row.form_key,
    formCode: form.code,
    formVersion: row.form_version,
    title: row.title,
    villageId: row.village_id,
    villageName: row.village_name,
    source: row.source,
    returnAllowed: row.source !== 'public',
    status: row.status,
    revision: row.revision,
    contributorName: row.contributor_name,
    contributorContact: row.contributor_contact,
    consentAt: row.consent_at ? row.consent_at.toISOString() : null,
    reviewNote: row.review_note,
    reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    answers: row.answers ?? {},
    restrictedAnswers: row.restricted_answers ?? {},
    links: {
      heritageBuildingId: row.linked_heritage_building_id,
      siteId: row.linked_site_id,
      intangibleHeritageItemId: row.linked_intangible_heritage_item_id,
      craftProductId: row.linked_craft_product_id,
    },
    categories,
    suggestedCategoryCodes: getSuggestedCategoryCodes(row.form_key, catByCode),
    media: mapMediaRowsToDto(
      row.id,
      form,
      row.answers ?? {},
      row.restricted_answers ?? {},
      mediaRows,
      '/api/admin/surveys',
    ),
    events,
    submittedSnapshot,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    submittedAt: row.submitted_at ? row.submitted_at.toISOString() : null,
  };
}

export async function listSurveys(
  pool: Pool,
  filters: {
    formKey?: string;
    villageId?: string;
    status?: string;
    source?: string;
    category?: string;
    allowedVillageIds?: string[];
  },
): Promise<SurveySummaryDto[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.formKey !== undefined && filters.formKey !== '') {
    requireForm(filters.formKey);
    params.push(filters.formKey);
    clauses.push(`sr.form_key = $${params.length}`);
  }
  if (filters.status !== undefined && filters.status !== '') {
    if (!ALL_SURVEY_STATUSES.has(filters.status as SurveyStatus)) {
      throw new SurveyHttpError(400, 'Trạng thái lọc không hợp lệ.');
    }
    params.push(filters.status);
    clauses.push(`sr.status = $${params.length}`);
  }
  if (filters.source !== undefined && filters.source !== '') {
    if (!ALL_SURVEY_SOURCES.has(filters.source as SurveySource)) {
      throw new SurveyHttpError(400, 'Nguồn lọc không hợp lệ.');
    }
    params.push(filters.source);
    clauses.push(`sr.source = $${params.length}`);
  }
  if (filters.villageId !== undefined && filters.villageId !== '') {
    if (!isUuid(filters.villageId)) {
      throw new SurveyHttpError(400, 'Thông tin làng lọc không hợp lệ.');
    }
    if (
      filters.allowedVillageIds !== undefined &&
      !filters.allowedVillageIds.includes(filters.villageId)
    ) {
      return [];
    }
    params.push(filters.villageId);
    clauses.push(`sr.village_id = $${params.length}`);
  } else if (filters.allowedVillageIds !== undefined) {
    if (filters.allowedVillageIds.length === 0) {
      return [];
    }
    params.push(filters.allowedVillageIds);
    clauses.push(`sr.village_id = ANY($${params.length}::uuid[])`);
  }
  if (filters.category !== undefined && filters.category !== '') {
    if (!isValidCategoryCodeFormat(filters.category)) {
      throw new SurveyHttpError(400, 'Mã danh mục tài nguyên lọc không hợp lệ.');
    }
    params.push(filters.category);
    const rootParam = params.length;
    clauses.push(
      `EXISTS (
        WITH RECURSIVE branch AS (
          SELECT code
            FROM tourism_resource_categories
           WHERE code = $${rootParam}
          UNION ALL
          SELECT c.code
            FROM tourism_resource_categories c
            JOIN branch b ON c.parent_code = b.code
        )
        SELECT 1
          FROM survey_record_categories src
          JOIN branch b ON b.code = src.category_code
         WHERE src.record_id = sr.id
      )`,
    );
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const result = await pool.query<SurveySummaryRow>(
    `SELECT sr.id, sr.form_key, sr.village_id, v.name AS village_name,
            sr.title, sr.source, sr.status, sr.contributor_name,
            sr.revision, sr.submitted_at, sr.reviewed_at, sr.created_at, sr.updated_at
       FROM survey_records sr
       JOIN villages v ON v.id = sr.village_id
       ${whereSql}
      ORDER BY
        CASE WHEN sr.status = 'submitted' THEN 0 ELSE 1 END ASC,
        CASE WHEN sr.status = 'submitted' THEN sr.submitted_at END DESC NULLS LAST,
        sr.updated_at DESC,
        sr.created_at DESC`,
    params,
  );

  const primaryByRecordId = await fetchPrimaryCategoriesForRecords(
    pool,
    result.rows.map((r) => r.id),
  );

  return result.rows.map((row) => {
    const form = requireForm(row.form_key);
    return {
      id: row.id,
      formKey: row.form_key,
      formCode: form.code,
      title: row.title,
      villageId: row.village_id,
      villageName: row.village_name,
      source: row.source,
      status: row.status,
      contributorName: row.contributor_name,
      primaryCategory: primaryByRecordId.get(row.id) ?? null,
      revision: row.revision,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      submittedAt: row.submitted_at ? row.submitted_at.toISOString() : null,
      reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    };
  });
}

export async function getSurvey(pool: Pool, id: string): Promise<SurveyRecordDto> {
  if (!isUuid(id)) {
    throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.');
  }

  const res = await pool.query<SurveyRecordRow>(
    `SELECT ${SURVEY_RECORD_JOIN_COLUMNS}
       FROM survey_records sr
       JOIN villages v ON v.id = sr.village_id
      WHERE sr.id = $1`,
    [id],
  );
  const row = res.rows[0];
  if (!row) {
    throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.');
  }

  const form = requireForm(row.form_key);
  const catLookup = await loadResourceCategoryLookup(pool);
  const [mediaRows, eventInfo, categories] = await Promise.all([
    fetchRecordMedia(pool, row.id),
    fetchRecordEvents(pool, row.id),
    fetchRecordCategories(pool, row.id, catLookup),
  ]);
  return toAdminRecordDto(
    row,
    form,
    mediaRows,
    eventInfo.events,
    eventInfo.submittedSnapshot,
    categories,
    catLookup.byCode,
  );
}

export async function adminSaveSurvey(
  pool: Pool,
  id: string,
  input: {
    revision: unknown;
    title?: unknown;
    villageId?: unknown;
    links?: unknown;
    answers?: unknown;
    restrictedAnswers?: unknown;
  },
): Promise<SurveyRecordDto> {
  if (!isUuid(id)) {
    throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.');
  }
  const expectedRevision = parseRevision(input.revision);

  return withTransaction(pool, async (client) => {
    const lockedRes = await client.query<Omit<SurveyRecordRow, 'village_name'>>(
      `SELECT ${SURVEY_RECORD_COLUMNS}
         FROM survey_records
        WHERE id = $1
        FOR UPDATE`,
      [id],
    );
    const existing = lockedRes.rows[0];
    if (!existing) {
      throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.');
    }
    if (existing.status !== 'submitted') {
      throw new SurveyHttpError(
        409,
        'Quản trị chỉ được chỉnh sửa hồ sơ đang ở trạng thái chờ duyệt.',
        { code: 'not_submitted' },
      );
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

    const rawVillageId = input.villageId !== undefined ? input.villageId : existing.village_id;
    let nextVillageId = existing.village_id;
    let villageName = '';
    if (!isUuid(rawVillageId)) {
      errors.push({ field: 'villageId', code: 'invalid_type', message: 'Làng: mã làng không hợp lệ' });
    } else {
      const villageRes = await client.query<{ id: string; name: string }>(
        'SELECT id, name FROM villages WHERE id = $1',
        [rawVillageId],
      );
      if (!villageRes.rows[0]) {
        errors.push({ field: 'villageId', code: 'invalid_option', message: 'Làng: không tồn tại trong hệ thống' });
      } else {
        nextVillageId = villageRes.rows[0].id;
        villageName = villageRes.rows[0].name;
      }
    }

    const nextLinks: SurveyLinksDto = {
      heritageBuildingId: existing.linked_heritage_building_id,
      siteId: existing.linked_site_id,
      intangibleHeritageItemId: existing.linked_intangible_heritage_item_id,
      craftProductId: existing.linked_craft_product_id,
    };

    if (input.links !== undefined) {
      if (!isPlainObject(input.links)) {
        errors.push({ field: 'links', code: 'invalid_type', message: 'Liên kết đối tượng không hợp lệ' });
      } else {
        for (const spec of LINK_SPECS) {
          const rawLink = input.links[spec.key];
          if (rawLink === undefined || rawLink === null || rawLink === '') {
            nextLinks[spec.key] = null;
          } else if (!isUuid(rawLink)) {
            errors.push({
              field: `links.${spec.key}`,
              code: 'invalid_type',
              message: `${spec.label}: mã đối tượng không hợp lệ`,
            });
            nextLinks[spec.key] = null;
          } else {
            nextLinks[spec.key] = rawLink;
          }
        }
      }
    }

    if (villageName) {
      for (const spec of LINK_SPECS) {
        const linkId = nextLinks[spec.key];
        if (!linkId) continue;
        const checkRes = await client.query<{ id: string }>(
          `SELECT id FROM ${spec.table} WHERE id = $1 AND village_id = $2`,
          [linkId, nextVillageId],
        );
        if (!checkRes.rows[0]) {
          errors.push({
            field: `links.${spec.key}`,
            code: 'invalid_option',
            message: `${spec.label}: không tồn tại hoặc không thuộc cùng làng với hồ sơ`,
          });
        }
      }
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
              village_id = $4,
              answers = $5::jsonb,
              restricted_answers = $6::jsonb,
              linked_heritage_building_id = $7,
              linked_site_id = $8,
              linked_intangible_heritage_item_id = $9,
              linked_craft_product_id = $10,
              revision = revision + 1
        WHERE id = $1 AND revision = $2 AND status = 'submitted'
       RETURNING ${SURVEY_RECORD_COLUMNS}`,
      [
        id,
        expectedRevision,
        nextTitle,
        nextVillageId,
        JSON.stringify(validation.answers),
        JSON.stringify(validation.restrictedAnswers),
        nextLinks.heritageBuildingId,
        nextLinks.siteId,
        nextLinks.intangibleHeritageItemId,
        nextLinks.craftProductId,
      ],
    );
    const updated = updatedRes.rows[0];
    if (!updated) {
      throw new SurveyHttpError(409, 'Xung đột phiên bản khi lưu hồ sơ.', { code: 'revision_conflict' });
    }

    await insertRecordEvent(client, {
      recordId: updated.id,
      action: 'admin_edited',
      actor: 'admin',
    });

    const catLookup = await loadResourceCategoryLookup(client);
    const mediaRows = await fetchRecordMedia(client, updated.id);
    const eventInfo = await fetchRecordEvents(client, updated.id);
    const categories = await fetchRecordCategories(client, updated.id, catLookup);
    return toAdminRecordDto(
      { ...updated, village_name: villageName },
      form,
      mediaRows,
      eventInfo.events,
      eventInfo.submittedSnapshot,
      categories,
      catLookup.byCode,
    );
  });
}

export async function setSurveyCategories(
  pool: Pool,
  id: string,
  input: {
    revision: unknown;
    primary?: unknown;
    secondary?: unknown;
  },
): Promise<SurveyRecordDto> {
  if (!isUuid(id)) {
    throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.');
  }
  const expectedRevision = parseRevision(input.revision);

  return withTransaction(pool, async (client) => {
    const lockedRes = await client.query<Omit<SurveyRecordRow, 'village_name'>>(
      `SELECT ${SURVEY_RECORD_COLUMNS}
         FROM survey_records
        WHERE id = $1
        FOR UPDATE`,
      [id],
    );
    const existing = lockedRes.rows[0];
    if (!existing) {
      throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.');
    }
    if (existing.status === 'draft') {
      throw new SurveyHttpError(
        409,
        'Không thể gán danh mục tài nguyên cho hồ sơ đang ở trạng thái nháp.',
        { code: 'not_reviewable' },
      );
    }
    if (existing.revision !== expectedRevision) {
      throw new SurveyHttpError(
        409,
        'Hồ sơ đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }

    const catLookup = await loadResourceCategoryLookup(client);
    const currentCategories = await fetchRecordCategories(client, existing.id, catLookup);
    const currentPrimaryCode = currentCategories.primary?.code ?? null;
    const currentSecondaryCodes = currentCategories.secondary.map((c) => c.code);
    const currentAssignedCodes = new Set<string>(currentSecondaryCodes);
    if (currentPrimaryCode !== null) {
      currentAssignedCodes.add(currentPrimaryCode);
    }

    const errors: FieldError[] = [];
    let errorCode: string | undefined;
    let hasNotSelectableError = false;

    let normalizedPrimary: string | null = null;
    let primaryWasOmittedOrNull = false;

    if (input.primary === null || input.primary === undefined) {
      primaryWasOmittedOrNull = true;
      normalizedPrimary = null;
    } else if (typeof input.primary !== 'string') {
      errors.push({
        field: 'primary',
        code: 'invalid_type',
        message: 'Danh mục chính không hợp lệ',
      });
    } else {
      const code = input.primary.trim();
      const node = catLookup.byCode.get(code);
      if (!node) {
        errors.push({
          field: 'primary',
          code: 'invalid_option',
          message: `Danh mục chính: mã "${code}" không tồn tại trong danh mục tài nguyên`,
        });
      } else if (!node.isLeaf) {
        errors.push({
          field: 'primary',
          code: 'invalid_option',
          message: `Danh mục chính: mã "${code}" là mục nhóm, chỉ được chọn mục lá`,
        });
      } else if (!node.selectable && !currentAssignedCodes.has(code)) {
        hasNotSelectableError = true;
        errors.push({
          field: 'primary',
          code: 'category_not_selectable',
          message: `Danh mục chính: mã "${code}" hiện không còn được phép chọn cho lần gán mới`,
        });
      } else {
        normalizedPrimary = code;
      }
    }

    const validSecondary: string[] = [];
    let hasSecondaryEntries = false;

    if (input.secondary === undefined || input.secondary === null) {
      // treated as empty list
    } else if (!Array.isArray(input.secondary)) {
      errors.push({
        field: 'secondary',
        code: 'invalid_type',
        message: 'Danh mục phụ: phải là danh sách mã danh mục',
      });
    } else {
      hasSecondaryEntries = input.secondary.length > 0;
      if (input.secondary.length > MAX_SECONDARY_CATEGORIES) {
        errors.push({
          field: 'secondary',
          code: 'too_many_items',
          message: `Danh mục phụ: chỉ được chọn tối đa ${MAX_SECONDARY_CATEGORIES} danh mục phụ`,
        });
      }
      const seenSecondary = new Set<string>();
      for (const item of input.secondary) {
        if (typeof item !== 'string') {
          errors.push({
            field: 'secondary',
            code: 'invalid_type',
            message: 'Danh mục phụ: mỗi phần tử phải là chuỗi mã danh mục',
          });
          continue;
        }
        const code = item.trim();
        let isDup = false;
        if (seenSecondary.has(code)) {
          errors.push({
            field: 'secondary',
            code: 'duplicate',
            message: `Danh mục phụ: mã "${code}" bị lặp lại`,
          });
          isDup = true;
        } else {
          seenSecondary.add(code);
        }
        if (normalizedPrimary !== null && code === normalizedPrimary) {
          errors.push({
            field: 'secondary',
            code: 'duplicate',
            message: `Danh mục phụ: mã "${code}" trùng với danh mục chính`,
          });
          isDup = true;
        }
        const node = catLookup.byCode.get(code);
        if (!node) {
          errors.push({
            field: 'secondary',
            code: 'invalid_option',
            message: `Danh mục phụ: mã "${code}" không tồn tại trong danh mục tài nguyên`,
          });
        } else if (!node.isLeaf) {
          errors.push({
            field: 'secondary',
            code: 'invalid_option',
            message: `Danh mục phụ: mã "${code}" là mục nhóm, chỉ được chọn mục lá`,
          });
        } else if (!node.selectable && !currentAssignedCodes.has(code)) {
          hasNotSelectableError = true;
          errors.push({
            field: 'secondary',
            code: 'category_not_selectable',
            message: `Danh mục phụ: mã "${code}" hiện không còn được phép chọn cho lần gán mới`,
          });
        } else if (!isDup) {
          validSecondary.push(code);
        }
      }
    }

    if (primaryWasOmittedOrNull && hasSecondaryEntries) {
      errors.push({
        field: 'primary',
        code: 'required',
        message: 'Danh mục chính: cần chọn danh mục chính trước khi thêm danh mục phụ',
      });
    }

    if (primaryWasOmittedOrNull && existing.status === 'approved') {
      errorCode = 'category_required';
      errors.push({
        field: 'primary',
        code: 'required',
        message: 'Danh mục chính: hồ sơ đã duyệt không được bỏ trống danh mục tài nguyên chính',
      });
    } else if (!errorCode && hasNotSelectableError) {
      errorCode = 'category_not_selectable';
    }

    if (errors.length > 0) {
      throw new SurveyHttpError(
        400,
        errorCode === 'category_required'
          ? 'Hồ sơ đã duyệt không được bỏ trống danh mục tài nguyên chính.'
          : errorCode === 'category_not_selectable'
            ? 'Danh mục tài nguyên đã ngừng sử dụng hoặc không được phép chọn cho lần gán mới.'
            : 'Dữ liệu danh mục tài nguyên không hợp lệ.',
        { code: errorCode, errors },
      );
    }

    const orderedSecondary = [...validSecondary].sort(
      (a, b) =>
        (catLookup.orderIndex.get(a) ?? Number.MAX_SAFE_INTEGER) -
        (catLookup.orderIndex.get(b) ?? Number.MAX_SAFE_INTEGER),
    );

    const form = requireForm(existing.form_key);

    const isUnchanged =
      currentPrimaryCode === normalizedPrimary &&
      currentSecondaryCodes.length === orderedSecondary.length &&
      currentSecondaryCodes.every((code, idx) => code === orderedSecondary[idx]);

    if (isUnchanged) {
      const villageRes = await client.query<{ name: string }>('SELECT name FROM villages WHERE id = $1', [
        existing.village_id,
      ]);
      const mediaRows = await fetchRecordMedia(client, existing.id);
      const eventInfo = await fetchRecordEvents(client, existing.id);
      return toAdminRecordDto(
        { ...existing, village_name: villageRes.rows[0]?.name ?? '' },
        form,
        mediaRows,
        eventInfo.events,
        eventInfo.submittedSnapshot,
        currentCategories,
        catLookup.byCode,
      );
    }

    await client.query('DELETE FROM survey_record_categories WHERE record_id = $1', [existing.id]);

    if (normalizedPrimary !== null) {
      await client.query(
        `INSERT INTO survey_record_categories (record_id, category_code, role)
         VALUES ($1, $2, 'primary')`,
        [existing.id, normalizedPrimary],
      );
    }

    for (const secCode of orderedSecondary) {
      await client.query(
        `INSERT INTO survey_record_categories (record_id, category_code, role)
         VALUES ($1, $2, 'secondary')`,
        [existing.id, secCode],
      );
    }

    const updatedRes = await client.query<Omit<SurveyRecordRow, 'village_name'>>(
      `UPDATE survey_records
          SET revision = revision + 1,
              updated_at = now()
        WHERE id = $1 AND revision = $2 AND status <> 'draft'
       RETURNING ${SURVEY_RECORD_COLUMNS}`,
      [id, expectedRevision],
    );
    const updated = updatedRes.rows[0];
    if (!updated) {
      throw new SurveyHttpError(409, 'Xung đột phiên bản khi cập nhật danh mục tài nguyên.', {
        code: 'revision_conflict',
      });
    }

    const nextCategories: SurveyCategoriesDto = {
      primary: normalizedPrimary !== null ? buildCategoryRef(catLookup.byCode, normalizedPrimary) : null,
      secondary: orderedSecondary
        .map((code) => buildCategoryRef(catLookup.byCode, code))
        .filter((ref): ref is ResourceCategoryRefDto => ref !== null),
    };

    await insertRecordEvent(client, {
      recordId: updated.id,
      action: 'categorized',
      actor: 'admin',
      note: formatCategoryChangeNote(nextCategories.primary, nextCategories.secondary),
      snapshot: {
        primary: normalizedPrimary,
        secondary: orderedSecondary,
      },
    });

    const villageRes = await client.query<{ name: string }>('SELECT name FROM villages WHERE id = $1', [
      updated.village_id,
    ]);
    const mediaRows = await fetchRecordMedia(client, updated.id);
    const eventInfo = await fetchRecordEvents(client, updated.id);
    return toAdminRecordDto(
      { ...updated, village_name: villageRes.rows[0]?.name ?? '' },
      form,
      mediaRows,
      eventInfo.events,
      eventInfo.submittedSnapshot,
      nextCategories,
      catLookup.byCode,
    );
  });
}

export async function reviewSurvey(
  pool: Pool,
  id: string,
  input: {
    revision: unknown;
    decision: unknown;
    note?: unknown;
  },
): Promise<SurveyRecordDto> {
  if (!isUuid(id)) {
    throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.');
  }
  const expectedRevision = parseRevision(input.revision);

  if (input.decision !== 'approve' && input.decision !== 'return' && input.decision !== 'reject') {
    throw new SurveyHttpError(400, 'Quyết định duyệt không hợp lệ.');
  }
  const decision: ReviewDecision = input.decision;

  if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') {
    throw new SurveyHttpError(400, 'Ghi chú duyệt phải là chuỗi văn bản.');
  }
  if (typeof input.note === 'string' && input.note.includes('\u0000')) {
    throw new SurveyHttpError(400, 'Ghi chú duyệt chứa ký tự không hợp lệ.');
  }
  const trimmedNote = typeof input.note === 'string' ? input.note.trim() : '';
  if (trimmedNote.length > 2000) {
    throw new SurveyHttpError(400, 'Ghi chú duyệt không được vượt quá 2000 ký tự.');
  }
  if ((decision === 'return' || decision === 'reject') && trimmedNote.length === 0) {
    throw new SurveyHttpError(400, 'Vui lòng nhập lý do khi trả lại hoặc từ chối hồ sơ.', {
      code: 'note_required',
    });
  }
  const finalNote = trimmedNote.length > 0 ? trimmedNote : null;

  return withTransaction(pool, async (client) => {
    const lockedRes = await client.query<Omit<SurveyRecordRow, 'village_name'>>(
      `SELECT ${SURVEY_RECORD_COLUMNS}
         FROM survey_records
        WHERE id = $1
        FOR UPDATE`,
      [id],
    );
    const existing = lockedRes.rows[0];
    if (!existing) {
      throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.');
    }
    if (existing.status !== 'submitted') {
      throw new SurveyHttpError(
        409,
        'Chỉ có thể duyệt hồ sơ đang ở trạng thái chờ duyệt.',
        { code: 'not_submitted' },
      );
    }
    if (existing.revision !== expectedRevision) {
      throw new SurveyHttpError(
        409,
        'Hồ sơ đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }
    if (decision === 'return' && existing.source === 'public') {
      throw new SurveyHttpError(
        409,
        'Hồ sơ do người dân gửi không thể trả lại để sửa vì người gửi không còn truy cập được hồ sơ. Ban quản lý có thể tự chỉnh sửa, duyệt hoặc từ chối.',
        { code: 'return_disabled_public' },
      );
    }

    const form = requireForm(existing.form_key);

    let updated: Omit<SurveyRecordRow, 'village_name'> | undefined;

    if (decision === 'approve') {
      const primaryCatRes = await client.query<{ category_code: string }>(
        `SELECT category_code
           FROM survey_record_categories
          WHERE record_id = $1 AND role = 'primary'`,
        [id],
      );
      if (!primaryCatRes.rows[0]) {
        throw new SurveyHttpError(422, 'Cần chọn danh mục tài nguyên chính trước khi duyệt.', {
          code: 'category_required',
        });
      }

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
        { mode: 'approve', currentMedia },
      );
      errors.push(...validation.errors);

      if (errors.length > 0) {
        throw new SurveyHttpError(
          422,
          'Hồ sơ chưa đủ thông tin bắt buộc hoặc còn dữ liệu chưa hợp lệ nên chưa thể duyệt.',
          { errors },
        );
      }

      const updatedRes = await client.query<Omit<SurveyRecordRow, 'village_name'>>(
        `UPDATE survey_records
            SET status = 'approved',
                reviewed_at = now(),
                review_note = $3,
                answers = $4::jsonb,
                restricted_answers = $5::jsonb,
                revision = revision + 1
          WHERE id = $1 AND revision = $2 AND status = 'submitted'
         RETURNING ${SURVEY_RECORD_COLUMNS}`,
        [
          id,
          expectedRevision,
          finalNote,
          JSON.stringify(validation.answers),
          JSON.stringify(validation.restrictedAnswers),
        ],
      );
      updated = updatedRes.rows[0];
    } else {
      const targetStatus: SurveyStatus = decision === 'return' ? 'returned' : 'rejected';
      const updatedRes = await client.query<Omit<SurveyRecordRow, 'village_name'>>(
        `UPDATE survey_records
            SET status = $3,
                reviewed_at = now(),
                review_note = $4,
                revision = revision + 1
          WHERE id = $1 AND revision = $2 AND status = 'submitted'
         RETURNING ${SURVEY_RECORD_COLUMNS}`,
        [id, expectedRevision, targetStatus, finalNote],
      );
      updated = updatedRes.rows[0];
    }

    if (!updated) {
      throw new SurveyHttpError(409, 'Xung đột phiên bản khi duyệt hồ sơ.', { code: 'revision_conflict' });
    }

    const eventAction =
      decision === 'approve' ? 'approved' : decision === 'return' ? 'returned' : 'rejected';
    await insertRecordEvent(client, {
      recordId: updated.id,
      action: eventAction,
      actor: 'admin',
      note: finalNote,
    });

    const catLookup = await loadResourceCategoryLookup(client);
    const villageRes = await client.query<{ name: string }>('SELECT name FROM villages WHERE id = $1', [
      updated.village_id,
    ]);
    const mediaRows = await fetchRecordMedia(client, updated.id);
    const eventInfo = await fetchRecordEvents(client, updated.id);
    const categories = await fetchRecordCategories(client, updated.id, catLookup);
    return toAdminRecordDto(
      { ...updated, village_name: villageRes.rows[0]?.name ?? '' },
      form,
      mediaRows,
      eventInfo.events,
      eventInfo.submittedSnapshot,
      categories,
      catLookup.byCode,
    );
  });
}

export async function getLinkOptions(pool: Pool, id: string): Promise<SurveyLinkOptionsDto> {
  if (!isUuid(id)) {
    throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.');
  }
  const recRes = await pool.query<{ village_id: string }>('SELECT village_id FROM survey_records WHERE id = $1', [id]);
  const rec = recRes.rows[0];
  if (!rec) {
    throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.');
  }

  const [buildings, sites, intangibleItems, craftProducts] = await Promise.all([
    pool.query<{ id: string; name: string }>(
      'SELECT id, name FROM heritage_buildings WHERE village_id = $1 ORDER BY name ASC',
      [rec.village_id],
    ),
    pool.query<{ id: string; name: string }>(
      'SELECT id, name FROM sites WHERE village_id = $1 ORDER BY name ASC',
      [rec.village_id],
    ),
    pool.query<{ id: string; name: string }>(
      'SELECT id, name FROM intangible_heritage_items WHERE village_id = $1 ORDER BY name ASC',
      [rec.village_id],
    ),
    pool.query<{ id: string; name: string }>(
      'SELECT id, name FROM craft_products WHERE village_id = $1 ORDER BY name ASC',
      [rec.village_id],
    ),
  ]);

  return {
    buildings: buildings.rows,
    sites: sites.rows,
    intangibleItems: intangibleItems.rows,
    craftProducts: craftProducts.rows,
  };
}

export async function addMedia(
  pool: Pool,
  surveyUploadsDir: string,
  params: {
    recordId: string;
    fieldKey: string;
    tempFilePath: string;
    originalName: string;
    declaredMime: string;
    sizeBytes: number;
  },
): Promise<{ media: SurveyMediaItemDto; revision: number }> {
  let finalPath: string | null = null;

  try {
    if (!isUuid(params.recordId)) {
      throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.');
    }
    if (!params.fieldKey) {
      throw new SurveyHttpError(400, 'Thiếu thông tin mục đính kèm.');
    }

    const headerBytes = await readMagicHeader(params.tempFilePath);

    return await withTransaction(pool, async (client) => {
      const lockedRes = await client.query<LockedMediaRecord>(
        `SELECT id, form_key, status, revision, answers, restricted_answers
           FROM survey_records
          WHERE id = $1
          FOR UPDATE`,
        [params.recordId],
      );
      const existing = lockedRes.rows[0];
      if (!existing) {
        throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.');
      }
      if (existing.status !== 'submitted') {
        throw new SurveyHttpError(
          409,
          'Quản trị chỉ được thêm tệp minh chứng khi hồ sơ đang ở trạng thái chờ duyệt.',
          { code: 'not_submitted' },
        );
      }

      return addMediaOnLockedRecord(client, surveyUploadsDir, existing, {
        fieldKey: params.fieldKey,
        tempFilePath: params.tempFilePath,
        originalName: params.originalName,
        declaredMime: params.declaredMime,
        sizeBytes: params.sizeBytes,
        headerBytes,
        allowedStatuses: ADMIN_EDITABLE_STATUSES,
        actor: 'admin',
        urlPrefix: '/api/admin/surveys',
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

export async function removeMedia(
  pool: Pool,
  surveyUploadsDir: string,
  params: { recordId: string; mediaId: string },
): Promise<{ ok: true; revision: number }> {
  if (!isUuid(params.recordId) || !isUuid(params.mediaId)) {
    throw new SurveyHttpError(404, 'Không tìm thấy tệp minh chứng.');
  }

  const revision = await withTransaction(pool, async (client) => {
    const lockedRes = await client.query<{
      id: string;
      status: SurveyStatus;
      revision: number;
      answers: Record<string, unknown>;
      restricted_answers: Record<string, unknown>;
    }>(
      `SELECT id, status, revision, answers, restricted_answers
         FROM survey_records
        WHERE id = $1
        FOR UPDATE`,
      [params.recordId],
    );
    const existing = lockedRes.rows[0];
    if (!existing) {
      throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.');
    }
    if (existing.status !== 'submitted') {
      throw new SurveyHttpError(
        409,
        'Quản trị chỉ được gỡ tệp minh chứng khi hồ sơ đang ở trạng thái chờ duyệt.',
        { code: 'not_submitted' },
      );
    }

    return removeMediaOnLockedRecord(client, existing, {
      mediaId: params.mediaId,
      allowedStatuses: ADMIN_EDITABLE_STATUSES,
      actor: 'admin',
    });
  });

  const storedPath = buildEvidenceFilePath(surveyUploadsDir, params.recordId, params.mediaId);
  await unlinkQuiet(storedPath);
  return { ok: true, revision };
}

export async function getMediaFile(
  pool: Pool,
  surveyUploadsDir: string,
  params: { recordId: string; mediaId: string },
): Promise<{ filePath: string; contentType: SniffedMime; caption: string | null }> {
  return readVerifiedMediaFile(pool, surveyUploadsDir, params);
}
