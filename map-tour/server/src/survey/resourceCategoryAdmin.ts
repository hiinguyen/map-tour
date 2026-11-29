import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { FieldError, FormKey } from './formTypes.js';
import {
  buildSelectableSuggestions,
  isValidCategoryCodeFormat,
  loadResourceCategoryLookup,
  MAX_CATEGORY_DEPTH,
  type ResourceCategoryNodeDto,
  type ResourceCategoryOrigin,
} from './resourceCategories.js';
import { isPlainObject, parseRevision, SurveyHttpError, withTransaction } from './surveyCommon.js';

export type ResourceCategoryEventAction = 'created' | 'updated' | 'moved' | 'deactivated' | 'reactivated';

export const ADMIN_ACTOR_LABEL = 'Quản trị (khoá chung)';
export const STANDARD_LEAF_LOCKED_MESSAGE =
  'Không thể thêm danh mục con vào mục chuẩn có thể chọn. Hãy chọn một nhóm danh mục làm danh mục cha.';

const MAX_NAME_LENGTH = 200;
const MAX_EXAMPLES_LENGTH = 1000;
const MAX_NOTE_LENGTH = 500;
const MAX_REQUEST_ID_LENGTH = 128;

// Reject any C0 control char (including \n, \r, \t, \0) and DEL in single-line fields like name & request_id
const STRICT_CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;
// Allow \n, \r, \t in multi-line descriptions/examples/notes, reject other control chars
const MULTILINE_CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export interface ResourceCategoryCatalogueDto {
  categories: ResourceCategoryNodeDto[];
  suggestions: Record<FormKey, string[]>;
}

export interface ResourceCategoryToggleResultDto {
  category: ResourceCategoryNodeDto;
  affectedRecordCount: number;
  affectedBranchRecordCount: number;
  descendantCount: number;
}

export interface ResourceCategoryImpactDto {
  code: string;
  name: string;
  origin: ResourceCategoryOrigin;
  isActive: boolean;
  isLeaf: boolean;
  usageCount: number;
  branchUsageCount: number;
  descendantCount: number;
  currentParentCode: string | null;
  currentPath: string[];
  targetParentCode: string | null;
  targetPath: string[] | null;
  moveAllowed: boolean | null;
  moveBlockCode: string | null;
  moveBlockReason: string | null;
}

export interface ResourceCategoryEventDto {
  id: string;
  categoryCode: string;
  action: ResourceCategoryEventAction;
  actor: 'admin';
  actorLabel: string;
  requestId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  note: string | null;
  createdAt: string;
}

interface LockedCategoryRow {
  code: string;
  parent_code: string | null;
  level: number;
  name: string;
  examples: string | null;
  sort_order: number;
  is_leaf: boolean;
  is_active: boolean;
  is_selectable: boolean;
  origin: ResourceCategoryOrigin;
  revision: number;
}

interface CategoryEventRow {
  id: string;
  category_code: string;
  action: ResourceCategoryEventAction;
  actor: 'admin';
  request_id: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  note: string | null;
  created_at: Date;
}

export function extractRequestId(
  headerValue: string | string[] | undefined,
  fallback?: string,
): string {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (
      trimmed.length > 0 &&
      trimmed.length <= MAX_REQUEST_ID_LENGTH &&
      !STRICT_CONTROL_CHAR_REGEX.test(trimmed)
    ) {
      return trimmed;
    }
  }
  return fallback && fallback.trim().length > 0 ? fallback.trim() : crypto.randomUUID();
}

function validateCategoryName(
  raw: unknown,
): { ok: true; value: string } | { ok: false; error: FieldError } {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      error: { field: 'name', code: 'invalid_type', message: 'Tên danh mục phải là chuỗi văn bản.' },
    };
  }
  if (STRICT_CONTROL_CHAR_REGEX.test(raw)) {
    return {
      ok: false,
      error: { field: 'name', code: 'invalid_format', message: 'Tên danh mục chứa ký tự điều khiển không hợp lệ.' },
    };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: { field: 'name', code: 'required', message: 'Tên danh mục không được để trống.' },
    };
  }
  if (trimmed.length > MAX_NAME_LENGTH) {
    return {
      ok: false,
      error: {
        field: 'name',
        code: 'too_long',
        message: `Tên danh mục không được vượt quá ${MAX_NAME_LENGTH} ký tự.`,
      },
    };
  }
  return { ok: true, value: trimmed };
}

function validateCategoryExamples(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false; error: FieldError } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') {
    return {
      ok: false,
      error: { field: 'examples', code: 'invalid_type', message: 'Mô tả / ví dụ phải là chuỗi văn bản.' },
    };
  }
  if (MULTILINE_CONTROL_CHAR_REGEX.test(raw)) {
    return {
      ok: false,
      error: { field: 'examples', code: 'invalid_format', message: 'Mô tả / ví dụ chứa ký tự điều khiển không hợp lệ.' },
    };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (trimmed.length > MAX_EXAMPLES_LENGTH) {
    return {
      ok: false,
      error: {
        field: 'examples',
        code: 'too_long',
        message: `Mô tả / ví dụ không được vượt quá ${MAX_EXAMPLES_LENGTH} ký tự.`,
      },
    };
  }
  return { ok: true, value: trimmed };
}

function validateOptionalNote(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false; error: FieldError } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') {
    return {
      ok: false,
      error: { field: 'note', code: 'invalid_type', message: 'Ghi chú phải là chuỗi văn bản.' },
    };
  }
  if (MULTILINE_CONTROL_CHAR_REGEX.test(raw)) {
    return {
      ok: false,
      error: { field: 'note', code: 'invalid_format', message: 'Ghi chú chứa ký tự không hợp lệ.' },
    };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (trimmed.length > MAX_NOTE_LENGTH) {
    return {
      ok: false,
      error: { field: 'note', code: 'too_long', message: `Ghi chú không được vượt quá ${MAX_NOTE_LENGTH} ký tự.` },
    };
  }
  return { ok: true, value: trimmed };
}

function validateSortOrder(
  raw: unknown,
): { ok: true; value: number } | { ok: false; error: FieldError } {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 999_999) {
    return {
      ok: false,
      error: { field: 'sortOrder', code: 'out_of_range', message: 'Thứ tự hiển thị phải là số nguyên dương (>= 1).' },
    };
  }
  return { ok: true, value: raw };
}

async function lockAllCategories(client: PoolClient): Promise<{
  rows: LockedCategoryRow[];
  byCode: Map<string, LockedCategoryRow>;
}> {
  const res = await client.query<LockedCategoryRow>(
    `SELECT code, parent_code, level, name, examples, sort_order, is_leaf,
            is_active, is_selectable, origin, revision
       FROM tourism_resource_categories
      ORDER BY code ASC
        FOR UPDATE`,
  );
  const byCode = new Map<string, LockedCategoryRow>();
  for (const row of res.rows) {
    byCode.set(row.code, row);
  }
  return { rows: res.rows, byCode };
}

function collectDescendants(
  rows: ReadonlyArray<{ code: string; parent_code?: string | null; parentCode?: string | null; level: number }>,
  rootCode: string,
): { codes: Set<string>; maxDepthOffset: number } {
  const childrenByParent = new Map<string, Array<{ code: string; level: number }>>();
  let rootLevel = 1;
  for (const row of rows) {
    const parent = 'parent_code' in row ? row.parent_code : row.parentCode;
    if (row.code === rootCode) {
      rootLevel = row.level;
    }
    if (parent !== null && parent !== undefined) {
      const list = childrenByParent.get(parent) ?? [];
      list.push({ code: row.code, level: row.level });
      childrenByParent.set(parent, list);
    }
  }

  const codes = new Set<string>();
  let maxLevel = rootLevel;
  const stack = [...(childrenByParent.get(rootCode) ?? [])];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (codes.has(cur.code)) continue;
    codes.add(cur.code);
    if (cur.level > maxLevel) {
      maxLevel = cur.level;
    }
    const kids = childrenByParent.get(cur.code);
    if (kids) {
      for (const kid of kids) {
        stack.push(kid);
      }
    }
  }
  return { codes, maxDepthOffset: maxLevel - rootLevel };
}

function suggestNextFreeCode(
  existingCodes: Readonly<{ has(code: string): boolean }>,
  parentCode: string | null,
): string | null {
  if (parentCode === null) {
    for (let n = 1; n <= 9; n += 1) {
      const candidate = String(n);
      if (!existingCodes.has(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  for (let n = 1; n <= 99; n += 1) {
    const candidate = `${parentCode}.${n}`;
    if (!existingCodes.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function insertCategoryEvent(
  client: PoolClient,
  params: {
    categoryCode: string;
    action: ResourceCategoryEventAction;
    requestId: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    note?: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO tourism_resource_category_events
       (category_code, action, actor, request_id, before, after, note)
     VALUES ($1, $2, 'admin', $3, $4::jsonb, $5::jsonb, $6)`,
    [
      params.categoryCode,
      params.action,
      params.requestId,
      params.before ? JSON.stringify(params.before) : null,
      params.after ? JSON.stringify(params.after) : null,
      params.note ?? null,
    ],
  );
}

export async function listResourceCategoryCatalogue(pool: Pool): Promise<ResourceCategoryCatalogueDto> {
  const lookup = await loadResourceCategoryLookup(pool);
  return {
    categories: lookup.ordered,
    suggestions: buildSelectableSuggestions(lookup.byCode),
  };
}

export async function createResourceCategory(
  pool: Pool,
  rawInput: unknown,
  requestId: string,
): Promise<ResourceCategoryNodeDto> {
  if (!isPlainObject(rawInput)) {
    throw new SurveyHttpError(400, 'Dữ liệu tạo danh mục không hợp lệ.');
  }

  const errors: FieldError[] = [];

  const nameCheck = validateCategoryName(rawInput.name);
  if (!nameCheck.ok) errors.push(nameCheck.error);

  const examplesCheck = validateCategoryExamples(rawInput.examples);
  if (!examplesCheck.ok) errors.push(examplesCheck.error);

  const noteCheck = validateOptionalNote(rawInput.note);
  if (!noteCheck.ok) errors.push(noteCheck.error);

  let explicitCode: string | null = null;
  if (rawInput.code !== undefined && rawInput.code !== null) {
    if (typeof rawInput.code !== 'string') {
      errors.push({ field: 'code', code: 'invalid_type', message: 'Mã danh mục phải là chuỗi.' });
    } else {
      const trimmedCode = rawInput.code.trim();
      if (!isValidCategoryCodeFormat(trimmedCode)) {
        errors.push({
          field: 'code',
          code: 'invalid_format',
          message: 'Mã danh mục không đúng định dạng (ví dụ: 1.2.3.3).',
        });
      } else {
        explicitCode = trimmedCode;
      }
    }
  }

  let parentCode: string | null = null;
  if (rawInput.parentCode !== undefined && rawInput.parentCode !== null) {
    if (typeof rawInput.parentCode !== 'string') {
      errors.push({ field: 'parentCode', code: 'invalid_type', message: 'Mã danh mục cha không hợp lệ.' });
    } else {
      const trimmedParent = rawInput.parentCode.trim();
      if (!isValidCategoryCodeFormat(trimmedParent)) {
        errors.push({ field: 'parentCode', code: 'invalid_format', message: 'Mã danh mục cha không đúng định dạng.' });
      } else {
        parentCode = trimmedParent;
      }
    }
  }

  let explicitSortOrder: number | null = null;
  if (rawInput.sortOrder !== undefined && rawInput.sortOrder !== null) {
    const sortCheck = validateSortOrder(rawInput.sortOrder);
    if (!sortCheck.ok) {
      errors.push(sortCheck.error);
    } else {
      explicitSortOrder = sortCheck.value;
    }
  }

  let isActive = true;
  if (rawInput.isActive !== undefined) {
    if (typeof rawInput.isActive !== 'boolean') {
      errors.push({ field: 'isActive', code: 'invalid_type', message: 'Trạng thái hoạt động phải là kiểu đúng/sai.' });
    } else {
      isActive = rawInput.isActive;
    }
  }

  let isSelectable = true;
  if (rawInput.isSelectable !== undefined) {
    if (typeof rawInput.isSelectable !== 'boolean') {
      errors.push({
        field: 'isSelectable',
        code: 'invalid_type',
        message: 'Cờ cho phép chọn phải là kiểu đúng/sai.',
      });
    } else {
      isSelectable = rawInput.isSelectable;
    }
  }

  if (errors.length > 0 || !nameCheck.ok || !examplesCheck.ok || !noteCheck.ok) {
    throw new SurveyHttpError(400, 'Dữ liệu tạo danh mục không hợp lệ.', { errors });
  }

  const finalName = nameCheck.value;
  const finalExamples = examplesCheck.value;
  const finalNote = noteCheck.value;

  return withTransaction(pool, async (client) => {
    const locked = await lockAllCategories(client);

    let parent: LockedCategoryRow | null = null;
    if (parentCode !== null) {
      parent = locked.byCode.get(parentCode) ?? null;
      if (!parent) {
        throw new SurveyHttpError(400, 'Danh mục cha không tồn tại.', {
          code: 'parent_not_found',
          errors: [
            {
              field: 'parentCode',
              code: 'invalid_option',
              message: `Danh mục cha "${parentCode}" không tồn tại.`,
            },
          ],
        });
      }
      // D-5: A standard leaf can never become a group (takes precedence over parent_in_use)
      if (parent.origin === 'standard' && parent.is_leaf) {
        throw new SurveyHttpError(409, STANDARD_LEAF_LOCKED_MESSAGE, {
          code: 'standard_leaf_locked',
        });
      }
    }

    const level = parent ? parent.level + 1 : 1;
    if (level > MAX_CATEGORY_DEPTH) {
      throw new SurveyHttpError(400, `Độ sâu danh mục không được vượt quá ${MAX_CATEGORY_DEPTH} cấp.`, {
        code: 'max_depth_exceeded',
        errors: [
          {
            field: 'parentCode',
            code: 'max_depth_exceeded',
            message: `Không thể thêm mục con ở cấp ${level} (tối đa ${MAX_CATEGORY_DEPTH} cấp).`,
          },
        ],
      });
    }

    let finalCode: string;
    if (explicitCode !== null) {
      if (locked.byCode.has(explicitCode)) {
        throw new SurveyHttpError(409, `Mã danh mục "${explicitCode}" đã tồn tại.`, {
          code: 'code_already_exists',
        });
      }
      finalCode = explicitCode;
    } else {
      const suggested = suggestNextFreeCode(locked.byCode, parentCode);
      if (!suggested) {
        throw new SurveyHttpError(
          409,
          'Không thể tự động sinh mã mới dưới danh mục cha này. Vui lòng nhập mã thủ công.',
          { code: 'code_exhausted' },
        );
      }
      finalCode = suggested;
    }

    // If parent is currently a leaf, check for existing survey assignments before converting to group
    if (parent && parent.is_leaf) {
      const usageRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
           FROM survey_record_categories
          WHERE category_code = $1`,
        [parent.code],
      );
      const usageCount = usageRes.rows[0]?.cnt ?? 0;
      if (usageCount > 0) {
        throw new SurveyHttpError(
          409,
          `Không thể thêm mục con vì danh mục "${parent.name}" đang được gán cho ${usageCount} hồ sơ khảo sát.`,
          {
            code: 'parent_in_use',
            details: { usageCount, count: usageCount },
          },
        );
      }
    }

    let finalSortOrder = explicitSortOrder;
    if (finalSortOrder === null) {
      let maxSiblingOrder = 0;
      for (const row of locked.rows) {
        if (row.parent_code === parentCode && row.sort_order > maxSiblingOrder) {
          maxSiblingOrder = row.sort_order;
        }
      }
      finalSortOrder = maxSiblingOrder + 1;
    }

    if (parent && parent.is_leaf) {
      await client.query(
        `UPDATE tourism_resource_categories
            SET is_leaf = false
          WHERE code = $1`,
        [parent.code],
      );
    }

    await client.query(
      `INSERT INTO tourism_resource_categories
         (code, parent_code, level, name, examples, sort_order, is_leaf, is_active, is_selectable, origin, revision)
       VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8, 'admin', 1)`,
      [finalCode, parentCode, level, finalName, finalExamples, finalSortOrder, isActive, isSelectable],
    );

    await insertCategoryEvent(client, {
      categoryCode: finalCode,
      action: 'created',
      requestId,
      before: null,
      after: {
        code: finalCode,
        parentCode,
        level,
        name: finalName,
        examples: finalExamples,
        sortOrder: finalSortOrder,
        isLeaf: true,
        isActive,
        isSelectable,
        origin: 'admin',
      },
      note: finalNote,
    });

    const lookup = await loadResourceCategoryLookup(client);
    const created = lookup.byCode.get(finalCode);
    if (!created) {
      throw new SurveyHttpError(500, 'Không đọc lại được danh mục vừa tạo.');
    }
    return created;
  });
}

export async function updateResourceCategory(
  pool: Pool,
  code: string,
  rawInput: unknown,
  requestId: string,
): Promise<ResourceCategoryNodeDto> {
  if (!isValidCategoryCodeFormat(code)) {
    throw new SurveyHttpError(404, 'Không tìm thấy danh mục tài nguyên.');
  }
  if (!isPlainObject(rawInput)) {
    throw new SurveyHttpError(400, 'Dữ liệu cập nhật danh mục không hợp lệ.');
  }

  const expectedRevision = parseRevision(rawInput.revision);
  const noteCheck = validateOptionalNote(rawInput.note);
  if (!noteCheck.ok) {
    throw new SurveyHttpError(400, 'Ghi chú không hợp lệ.', { errors: [noteCheck.error] });
  }
  const finalNote = noteCheck.value;

  return withTransaction(pool, async (client) => {
    const locked = await lockAllCategories(client);
    const existing = locked.byCode.get(code);
    if (!existing) {
      throw new SurveyHttpError(404, 'Không tìm thấy danh mục tài nguyên.');
    }
    if (existing.revision !== expectedRevision) {
      throw new SurveyHttpError(
        409,
        'Danh mục đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }

    // Check locked fields per §4.2
    const lockedFields: string[] = [];
    if (rawInput.code !== undefined) {
      lockedFields.push('code');
    }
    if (existing.origin === 'standard') {
      if (rawInput.name !== undefined) {
        lockedFields.push('name');
      }
      if (rawInput.parentCode !== undefined) {
        lockedFields.push('parentCode');
      }
    }
    if (lockedFields.length > 0) {
      throw new SurveyHttpError(
        409,
        lockedFields.includes('code')
          ? 'Mã danh mục không thể thay đổi sau khi tạo.'
          : 'Không thể thay đổi tên hoặc danh mục cha của mục chuẩn.',
        { code: 'field_locked', details: { fields: lockedFields } },
      );
    }

    const errors: FieldError[] = [];

    let nextName = existing.name;
    if (rawInput.name !== undefined) {
      const nameCheck = validateCategoryName(rawInput.name);
      if (!nameCheck.ok) {
        errors.push(nameCheck.error);
      } else {
        nextName = nameCheck.value;
      }
    }

    let nextExamples = existing.examples;
    if (rawInput.examples !== undefined) {
      const examplesCheck = validateCategoryExamples(rawInput.examples);
      if (!examplesCheck.ok) {
        errors.push(examplesCheck.error);
      } else {
        nextExamples = examplesCheck.value;
      }
    }

    let nextSortOrder = existing.sort_order;
    if (rawInput.sortOrder !== undefined) {
      const sortCheck = validateSortOrder(rawInput.sortOrder);
      if (!sortCheck.ok) {
        errors.push(sortCheck.error);
      } else {
        nextSortOrder = sortCheck.value;
      }
    }

    let nextIsSelectable = existing.is_selectable;
    if (rawInput.isSelectable !== undefined) {
      if (typeof rawInput.isSelectable !== 'boolean') {
        errors.push({
          field: 'isSelectable',
          code: 'invalid_type',
          message: 'Cờ cho phép chọn phải là kiểu đúng/sai.',
        });
      } else if (!existing.is_leaf) {
        throw new SurveyHttpError(
          409,
          'Thuộc tính "Cho phép chọn" chỉ áp dụng cho mục lá.',
          { code: 'field_locked', details: { fields: ['isSelectable'] } },
        );
      } else {
        nextIsSelectable = rawInput.isSelectable;
      }
    }

    let nextParentCode = existing.parent_code;
    if (rawInput.parentCode !== undefined) {
      if (rawInput.parentCode === null) {
        nextParentCode = null;
      } else if (typeof rawInput.parentCode !== 'string') {
        errors.push({ field: 'parentCode', code: 'invalid_type', message: 'Mã danh mục cha không hợp lệ.' });
      } else {
        const trimmedParent = rawInput.parentCode.trim();
        if (!isValidCategoryCodeFormat(trimmedParent)) {
          errors.push({
            field: 'parentCode',
            code: 'invalid_format',
            message: 'Mã danh mục cha không đúng định dạng.',
          });
        } else {
          nextParentCode = trimmedParent;
        }
      }
    }

    if (errors.length > 0) {
      throw new SurveyHttpError(400, 'Dữ liệu cập nhật danh mục không hợp lệ.', { errors });
    }

    const parentChanged = nextParentCode !== existing.parent_code;
    let nextLevel = existing.level;
    let nextParent: LockedCategoryRow | null = null;

    if (parentChanged) {
      if (nextParentCode !== null) {
        nextParent = locked.byCode.get(nextParentCode) ?? null;
        if (!nextParent) {
          throw new SurveyHttpError(400, 'Danh mục cha đích không tồn tại.', {
            code: 'parent_not_found',
            errors: [
              {
                field: 'parentCode',
                code: 'invalid_option',
                message: `Danh mục cha "${nextParentCode}" không tồn tại.`,
              },
            ],
          });
        }
      }

      // Cycle detection: cannot move onto itself or any of its descendants
      const descendants = collectDescendants(locked.rows, existing.code);
      if (nextParentCode === existing.code || (nextParentCode !== null && descendants.codes.has(nextParentCode))) {
        throw new SurveyHttpError(
          409,
          'Không thể chuyển danh mục vào chính nó hoặc vào mục con cháu của nó (tạo chu trình).',
          { code: 'cycle' },
        );
      }

      // D-5: A standard leaf can never become a group (takes precedence over parent_in_use)
      if (nextParent && nextParent.origin === 'standard' && nextParent.is_leaf) {
        throw new SurveyHttpError(409, STANDARD_LEAF_LOCKED_MESSAGE, {
          code: 'standard_leaf_locked',
        });
      }

      // Subtree depth limit check
      nextLevel = nextParent ? nextParent.level + 1 : 1;
      if (nextLevel + descendants.maxDepthOffset > MAX_CATEGORY_DEPTH) {
        throw new SurveyHttpError(
          400,
          `Chuyển danh mục này sẽ làm nhánh vượt quá giới hạn ${MAX_CATEGORY_DEPTH} cấp.`,
          {
            code: 'max_depth_exceeded',
            errors: [
              {
                field: 'parentCode',
                code: 'max_depth_exceeded',
                message: `Cấp lớn nhất sau khi chuyển là ${nextLevel + descendants.maxDepthOffset} (tối đa ${MAX_CATEGORY_DEPTH}).`,
              },
            ],
          },
        );
      }

      // New parent leaf-in-use check
      if (nextParent && nextParent.is_leaf) {
        const usageRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
             FROM survey_record_categories
            WHERE category_code = $1`,
          [nextParent.code],
        );
        const usageCount = usageRes.rows[0]?.cnt ?? 0;
        if (usageCount > 0) {
          throw new SurveyHttpError(
            409,
            `Không thể chuyển vào "${nextParent.name}" vì danh mục này đang được gán cho ${usageCount} hồ sơ khảo sát.`,
            {
              code: 'parent_in_use',
              details: { usageCount, count: usageCount },
            },
          );
        }
      }
    }

    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};

    if (nextName !== existing.name) {
      before.name = existing.name;
      after.name = nextName;
    }
    if (nextExamples !== existing.examples) {
      before.examples = existing.examples;
      after.examples = nextExamples;
    }
    if (nextSortOrder !== existing.sort_order) {
      before.sortOrder = existing.sort_order;
      after.sortOrder = nextSortOrder;
    }
    if (nextIsSelectable !== existing.is_selectable) {
      before.isSelectable = existing.is_selectable;
      after.isSelectable = nextIsSelectable;
    }
    if (parentChanged) {
      before.parentCode = existing.parent_code;
      after.parentCode = nextParentCode;
      if (nextLevel !== existing.level) {
        before.level = existing.level;
        after.level = nextLevel;
      }
    }

    // No-op update: valid revision, nothing changed
    if (Object.keys(after).length === 0) {
      const lookup = await loadResourceCategoryLookup(client);
      return lookup.byCode.get(existing.code)!;
    }

    if (parentChanged && nextParent && nextParent.is_leaf) {
      await client.query(
        `UPDATE tourism_resource_categories
            SET is_leaf = false
          WHERE code = $1`,
        [nextParent.code],
      );
    }

    const updatedRes = await client.query<{ code: string }>(
      `UPDATE tourism_resource_categories
          SET name = $3,
              examples = $4,
              sort_order = $5,
              is_selectable = $6,
              parent_code = $7,
              level = $8,
              revision = revision + 1
        WHERE code = $1 AND revision = $2
       RETURNING code`,
      [
        existing.code,
        expectedRevision,
        nextName,
        nextExamples,
        nextSortOrder,
        nextIsSelectable,
        nextParentCode,
        nextLevel,
      ],
    );
    if (!updatedRes.rows[0]) {
      throw new SurveyHttpError(409, 'Xung đột phiên bản khi cập nhật danh mục.', { code: 'revision_conflict' });
    }

    if (parentChanged) {
      if (nextLevel !== existing.level) {
        await client.query(
          `WITH RECURSIVE sub AS (
             SELECT code, ($2::smallint + 1)::smallint AS new_level
               FROM tourism_resource_categories
              WHERE parent_code = $1
             UNION ALL
             SELECT c.code, (s.new_level + 1)::smallint AS new_level
               FROM tourism_resource_categories c
               JOIN sub s ON c.parent_code = s.code
           )
           UPDATE tourism_resource_categories c
              SET level = sub.new_level
             FROM sub
            WHERE c.code = sub.code`,
          [existing.code, nextLevel],
        );
      }

      if (existing.parent_code !== null) {
        const remainingRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
             FROM tourism_resource_categories
            WHERE parent_code = $1`,
          [existing.parent_code],
        );
        if ((remainingRes.rows[0]?.cnt ?? 0) === 0) {
          await client.query(
            `UPDATE tourism_resource_categories
                SET is_leaf = true
              WHERE code = $1`,
            [existing.parent_code],
          );
        }
      }
    }

    await insertCategoryEvent(client, {
      categoryCode: existing.code,
      action: parentChanged ? 'moved' : 'updated',
      requestId,
      before,
      after,
      note: finalNote,
    });

    const lookup = await loadResourceCategoryLookup(client);
    return lookup.byCode.get(existing.code)!;
  });
}

export async function setResourceCategoryActive(
  pool: Pool,
  code: string,
  targetActive: boolean,
  rawInput: unknown,
  requestId: string,
): Promise<ResourceCategoryToggleResultDto> {
  if (!isValidCategoryCodeFormat(code)) {
    throw new SurveyHttpError(404, 'Không tìm thấy danh mục tài nguyên.');
  }
  if (!isPlainObject(rawInput)) {
    throw new SurveyHttpError(400, 'Dữ liệu thay đổi trạng thái danh mục không hợp lệ.');
  }

  const expectedRevision = parseRevision(rawInput.revision);
  const noteCheck = validateOptionalNote(rawInput.note);
  if (!noteCheck.ok) {
    throw new SurveyHttpError(400, 'Ghi chú không hợp lệ.', { errors: [noteCheck.error] });
  }
  const finalNote = noteCheck.value;

  return withTransaction(pool, async (client) => {
    const locked = await lockAllCategories(client);
    const existing = locked.byCode.get(code);
    if (!existing) {
      throw new SurveyHttpError(404, 'Không tìm thấy danh mục tài nguyên.');
    }
    if (existing.revision !== expectedRevision) {
      throw new SurveyHttpError(
        409,
        'Danh mục đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }

    const descendants = collectDescendants(locked.rows, existing.code);

    if (existing.is_active !== targetActive) {
      // IMPORTANT: Only toggle this node's is_active flag; descendants' own is_active flags remain untouched.
      const updatedRes = await client.query<{ code: string }>(
        `UPDATE tourism_resource_categories
            SET is_active = $3,
                revision = revision + 1
          WHERE code = $1 AND revision = $2
         RETURNING code`,
        [existing.code, expectedRevision, targetActive],
      );
      if (!updatedRes.rows[0]) {
        throw new SurveyHttpError(409, 'Xung đột phiên bản khi cập nhật trạng thái danh mục.', {
          code: 'revision_conflict',
        });
      }

      await insertCategoryEvent(client, {
        categoryCode: existing.code,
        action: targetActive ? 'reactivated' : 'deactivated',
        requestId,
        before: { isActive: existing.is_active },
        after: { isActive: targetActive },
        note: finalNote,
      });
    }

    const lookup = await loadResourceCategoryLookup(client);
    const updatedNode = lookup.byCode.get(existing.code)!;

    return {
      category: updatedNode,
      affectedRecordCount: updatedNode.usageCount,
      affectedBranchRecordCount: updatedNode.branchUsageCount,
      descendantCount: descendants.codes.size,
    };
  });
}

export async function getResourceCategoryImpact(
  pool: Pool,
  code: string,
  rawParentCode?: string,
): Promise<ResourceCategoryImpactDto> {
  if (!isValidCategoryCodeFormat(code)) {
    throw new SurveyHttpError(404, 'Không tìm thấy danh mục tài nguyên.');
  }

  const lookup = await loadResourceCategoryLookup(pool);
  const node = lookup.byCode.get(code);
  if (!node) {
    throw new SurveyHttpError(404, 'Không tìm thấy danh mục tài nguyên.');
  }

  const descendants = collectDescendants(lookup.ordered, node.code);
  const hasTargetParam = rawParentCode !== undefined && rawParentCode !== '';

  if (!hasTargetParam) {
    return {
      code: node.code,
      name: node.name,
      origin: node.origin,
      isActive: node.isActive,
      isLeaf: node.isLeaf,
      usageCount: node.usageCount,
      branchUsageCount: node.branchUsageCount,
      descendantCount: descendants.codes.size,
      currentParentCode: node.parentCode,
      currentPath: [...node.path],
      targetParentCode: null,
      targetPath: null,
      moveAllowed: null,
      moveBlockCode: null,
      moveBlockReason: null,
    };
  }

  const isRootTarget = rawParentCode === 'null';
  let targetParent: ResourceCategoryNodeDto | null = null;
  if (!isRootTarget) {
    if (!isValidCategoryCodeFormat(rawParentCode)) {
      throw new SurveyHttpError(400, 'Mã danh mục cha đích không đúng định dạng.', {
        errors: [{ field: 'parentCode', code: 'invalid_format', message: 'Mã danh mục cha đích không đúng định dạng.' }],
      });
    }
    targetParent = lookup.byCode.get(rawParentCode) ?? null;
    if (!targetParent) {
      throw new SurveyHttpError(400, 'Danh mục cha đích không tồn tại.', {
        code: 'parent_not_found',
        errors: [{ field: 'parentCode', code: 'invalid_option', message: `Danh mục cha "${rawParentCode}" không tồn tại.` }],
      });
    }
  }

  const targetParentCode = targetParent ? targetParent.code : null;
  const targetPath = targetParent ? [...targetParent.path, node.name] : [node.name];

  let moveAllowed = true;
  let moveBlockCode: string | null = null;
  let moveBlockReason: string | null = null;

  if (node.origin === 'standard') {
    moveAllowed = false;
    moveBlockCode = 'field_locked';
    moveBlockReason = 'Không thể đổi danh mục cha của mục chuẩn.';
  } else if (targetParentCode === node.code || (targetParentCode !== null && descendants.codes.has(targetParentCode))) {
    moveAllowed = false;
    moveBlockCode = 'cycle';
    moveBlockReason = 'Không thể chuyển danh mục vào chính nó hoặc vào mục con cháu của nó.';
  } else if (targetParent && targetParent.origin === 'standard' && targetParent.isLeaf) {
    moveAllowed = false;
    moveBlockCode = 'standard_leaf_locked';
    moveBlockReason = STANDARD_LEAF_LOCKED_MESSAGE;
  } else {
    const newLevel = targetParent ? targetParent.level + 1 : 1;
    if (newLevel + descendants.maxDepthOffset > MAX_CATEGORY_DEPTH) {
      moveAllowed = false;
      moveBlockCode = 'max_depth_exceeded';
      moveBlockReason = `Chuyển danh mục này sẽ làm nhánh vượt quá giới hạn ${MAX_CATEGORY_DEPTH} cấp.`;
    } else if (targetParent && targetParent.isLeaf && targetParent.usageCount > 0) {
      moveAllowed = false;
      moveBlockCode = 'parent_in_use';
      moveBlockReason = `Danh mục đích "${targetParent.name}" đang được gán cho ${targetParent.usageCount} hồ sơ khảo sát.`;
    }
  }

  return {
    code: node.code,
    name: node.name,
    origin: node.origin,
    isActive: node.isActive,
    isLeaf: node.isLeaf,
    usageCount: node.usageCount,
    branchUsageCount: node.branchUsageCount,
    descendantCount: descendants.codes.size,
    currentParentCode: node.parentCode,
    currentPath: [...node.path],
    targetParentCode,
    targetPath,
    moveAllowed,
    moveBlockCode,
    moveBlockReason,
  };
}

export async function listResourceCategoryEvents(
  pool: Pool,
  code: string,
): Promise<ResourceCategoryEventDto[]> {
  if (!isValidCategoryCodeFormat(code)) {
    throw new SurveyHttpError(404, 'Không tìm thấy danh mục tài nguyên.');
  }

  const existsRes = await pool.query<{ code: string }>(
    'SELECT code FROM tourism_resource_categories WHERE code = $1',
    [code],
  );
  if (!existsRes.rows[0]) {
    throw new SurveyHttpError(404, 'Không tìm thấy danh mục tài nguyên.');
  }

  const res = await pool.query<CategoryEventRow>(
    `SELECT id, category_code, action, actor, request_id, before, after, note, created_at
       FROM tourism_resource_category_events
      WHERE category_code = $1
      ORDER BY created_at DESC, id DESC`,
    [code],
  );

  return res.rows.map((row) => ({
    id: row.id,
    categoryCode: row.category_code,
    action: row.action,
    actor: row.actor,
    actorLabel: ADMIN_ACTOR_LABEL,
    requestId: row.request_id,
    before: row.before,
    after: row.after,
    note: row.note,
    createdAt: row.created_at.toISOString(),
  }));
}
