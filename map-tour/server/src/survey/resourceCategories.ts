import type { Pool, PoolClient } from 'pg';
import type { FieldError, FormKey } from './formTypes.js';

export const MAX_SECONDARY_CATEGORIES = 3;
export const MAX_CATEGORY_DEPTH = 6;

export const CATEGORY_CODE_REGEX = /^[1-9](\.[1-9][0-9]?)*$/;

export type ResourceCategoryOrigin = 'standard' | 'admin';

/**
 * Form-key -> suggested leaf category codes (CR-02 §4).
 * Advisory only: admins may pick any effective-selectable leaf in the catalogue.
 */
export const RESOURCE_CATEGORY_SUGGESTIONS: Readonly<Record<FormKey, readonly string[]>> = {
  kien_truc: ['1.1.1.1', '1.1.1.2', '1.1.1.3', '1.1.1.4'],
  my_thuat: ['1.1.2.1', '1.1.2.2', '1.1.2.3', '1.1.2.4', '1.1.2.5', '1.1.2.6'],
  phi_vat_the: [
    '1.2.1.1',
    '1.2.1.2',
    '1.2.1.3',
    '1.2.1.4',
    '1.2.1.5',
    '1.2.1.6',
    '1.2.2.1',
    '1.2.2.2',
    '1.2.2.3',
    '1.2.2.4',
    '1.2.2.5',
    '1.2.2.6',
    '1.2.3.1',
    '1.2.3.2',
    '1.2.4.1',
    '1.2.4.2',
    '1.2.4.3',
    '1.2.4.4',
    '1.2.5.1',
    '1.2.6.1',
  ],
  canh_quan: ['1.1.1.5', '2.1', '2.2', '2.3.1', '2.3.2', '2.3.3'],
  san_pham: ['1.2.3.2', '1.2.4.1'],
};

export interface ResourceCategoryRefDto {
  code: string;
  name: string;
  path: string[];
}

export interface ResourceCategoryNodeDto {
  code: string;
  parentCode: string | null;
  level: number;
  name: string;
  examples: string | null;
  sortOrder: number;
  isLeaf: boolean;
  isActive: boolean;
  isSelectable: boolean;
  selectable: boolean;
  origin: ResourceCategoryOrigin;
  usageCount: number;
  branchUsageCount: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
  path: string[];
}

export interface SurveyCategoriesDto {
  primary: ResourceCategoryRefDto | null;
  secondary: ResourceCategoryRefDto[];
}

interface ResourceCategoryRow {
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
  created_at: Date;
  updated_at: Date;
  usage_count: number;
  branch_usage_count: number;
}

interface RecordCategoryRow {
  record_id: string;
  category_code: string;
  role: 'primary' | 'secondary';
}

export function isValidCategoryCodeFormat(value: unknown): value is string {
  return typeof value === 'string' && CATEGORY_CODE_REGEX.test(value);
}

export function escapeLikePrefix(prefix: string): string {
  return prefix.replace(/[\\%_]/g, '\\$&');
}

export function getSuggestedCategoryCodes(
  formKey: FormKey,
  byCode?: ReadonlyMap<string, ResourceCategoryNodeDto>,
): string[] {
  const base = RESOURCE_CATEGORY_SUGGESTIONS[formKey];
  if (!byCode) {
    return [...base];
  }
  return base.filter((code) => byCode.get(code)?.selectable === true);
}

export function buildSelectableSuggestions(
  byCode: ReadonlyMap<string, ResourceCategoryNodeDto>,
): Record<FormKey, string[]> {
  return {
    kien_truc: getSuggestedCategoryCodes('kien_truc', byCode),
    my_thuat: getSuggestedCategoryCodes('my_thuat', byCode),
    phi_vat_the: getSuggestedCategoryCodes('phi_vat_the', byCode),
    canh_quan: getSuggestedCategoryCodes('canh_quan', byCode),
    san_pham: getSuggestedCategoryCodes('san_pham', byCode),
  };
}

export function toCategoryRef(node: ResourceCategoryNodeDto): ResourceCategoryRefDto {
  return {
    code: node.code,
    name: node.name,
    path: [...node.path],
  };
}

/**
 * Returns the full tourism resource category tree as a flat list in pre-order
 * (parents before children, siblings ordered by sort_order), with full ancestor path names,
 * effective selectability (leaf && active && selectable && all ancestors active),
 * direct usageCount, and recursive branchUsageCount (distinct records in subtree).
 */
export async function listResourceCategories(client: Pool | PoolClient): Promise<ResourceCategoryNodeDto[]> {
  const res = await client.query<ResourceCategoryRow>(
    `WITH RECURSIVE tree AS (
       SELECT code AS root_code, code AS descendant_code
         FROM tourism_resource_categories
       UNION ALL
       SELECT t.root_code, c.code AS descendant_code
         FROM tree t
         JOIN tourism_resource_categories c ON c.parent_code = t.descendant_code
     ),
     branch_counts AS (
       SELECT t.root_code AS code, COUNT(DISTINCT src.record_id)::int AS branch_usage_count
         FROM tree t
         LEFT JOIN survey_record_categories src ON src.category_code = t.descendant_code
        GROUP BY t.root_code
     ),
     direct_counts AS (
       SELECT category_code AS code, COUNT(*)::int AS usage_count
         FROM survey_record_categories
        GROUP BY category_code
     )
     SELECT c.code, c.parent_code, c.level, c.name, c.examples, c.sort_order, c.is_leaf,
            c.is_active, c.is_selectable, c.origin, c.revision, c.created_at, c.updated_at,
            COALESCE(dc.usage_count, 0)::int AS usage_count,
            COALESCE(bc.branch_usage_count, 0)::int AS branch_usage_count
       FROM tourism_resource_categories c
       LEFT JOIN direct_counts dc ON dc.code = c.code
       LEFT JOIN branch_counts bc ON bc.code = c.code
      ORDER BY c.level ASC, c.sort_order ASC, c.code ASC`,
  );

  const childrenByParent = new Map<string | null, ResourceCategoryRow[]>();
  for (const row of res.rows) {
    const list = childrenByParent.get(row.parent_code) ?? [];
    list.push(row);
    childrenByParent.set(row.parent_code, list);
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.sort_order - b.sort_order || a.code.localeCompare(b.code));
  }

  const ordered: ResourceCategoryNodeDto[] = [];
  const visit = (parentCode: string | null, ancestorPath: string[], ancestorsActive: boolean): void => {
    const children = childrenByParent.get(parentCode);
    if (!children) return;
    for (const child of children) {
      const nextPath = [...ancestorPath, child.name];
      const effectiveActive = ancestorsActive && child.is_active;
      const selectable = child.is_leaf && child.is_selectable && effectiveActive;
      ordered.push({
        code: child.code,
        parentCode: child.parent_code,
        level: child.level,
        name: child.name,
        examples: child.examples,
        sortOrder: child.sort_order,
        isLeaf: child.is_leaf,
        isActive: child.is_active,
        isSelectable: child.is_selectable,
        selectable,
        origin: child.origin,
        usageCount: child.usage_count,
        branchUsageCount: child.branch_usage_count,
        revision: child.revision,
        createdAt: child.created_at.toISOString(),
        updatedAt: child.updated_at.toISOString(),
        path: nextPath,
      });
      visit(child.code, nextPath, effectiveActive);
    }
  };

  visit(null, [], true);
  return ordered;
}

export async function loadResourceCategoryLookup(
  client: Pool | PoolClient,
): Promise<{
  ordered: ResourceCategoryNodeDto[];
  byCode: Map<string, ResourceCategoryNodeDto>;
  orderIndex: Map<string, number>;
}> {
  const ordered = await listResourceCategories(client);
  const byCode = new Map<string, ResourceCategoryNodeDto>();
  const orderIndex = new Map<string, number>();
  ordered.forEach((node, idx) => {
    byCode.set(node.code, node);
    orderIndex.set(node.code, idx);
  });
  return { ordered, byCode, orderIndex };
}

export function buildCategoryRef(
  byCode: ReadonlyMap<string, ResourceCategoryNodeDto>,
  code: string,
): ResourceCategoryRefDto | null {
  const node = byCode.get(code);
  return node ? toCategoryRef(node) : null;
}

export async function fetchRecordCategories(
  client: Pool | PoolClient,
  recordId: string,
  preloaded?: {
    byCode: Map<string, ResourceCategoryNodeDto>;
    orderIndex: Map<string, number>;
  },
): Promise<SurveyCategoriesDto> {
  const lookup = preloaded ?? (await loadResourceCategoryLookup(client));
  const rowsRes = await client.query<Pick<RecordCategoryRow, 'category_code' | 'role'>>(
    `SELECT category_code, role
       FROM survey_record_categories
      WHERE record_id = $1`,
    [recordId],
  );

  let primary: ResourceCategoryRefDto | null = null;
  const secondaryCodes: string[] = [];

  for (const row of rowsRes.rows) {
    if (row.role === 'primary') {
      primary = buildCategoryRef(lookup.byCode, row.category_code);
    } else {
      secondaryCodes.push(row.category_code);
    }
  }

  secondaryCodes.sort(
    (a, b) => (lookup.orderIndex.get(a) ?? Number.MAX_SAFE_INTEGER) - (lookup.orderIndex.get(b) ?? Number.MAX_SAFE_INTEGER),
  );

  const secondary: ResourceCategoryRefDto[] = [];
  for (const code of secondaryCodes) {
    const ref = buildCategoryRef(lookup.byCode, code);
    if (ref) secondary.push(ref);
  }

  return { primary, secondary };
}

export async function fetchPrimaryCategoriesForRecords(
  client: Pool | PoolClient,
  recordIds: readonly string[],
): Promise<Map<string, ResourceCategoryRefDto>> {
  const result = new Map<string, ResourceCategoryRefDto>();
  if (recordIds.length === 0) return result;

  const lookup = await loadResourceCategoryLookup(client);
  const rowsRes = await client.query<Pick<RecordCategoryRow, 'record_id' | 'category_code'>>(
    `SELECT record_id, category_code
       FROM survey_record_categories
      WHERE record_id = ANY($1::uuid[]) AND role = 'primary'`,
    [[...recordIds]],
  );

  for (const row of rowsRes.rows) {
    const ref = buildCategoryRef(lookup.byCode, row.category_code);
    if (ref) {
      result.set(row.record_id, ref);
    }
  }

  return result;
}

/**
 * Formats a concise Vietnamese summary for `survey_record_events.note` when action = 'categorized'.
 * Admin UI renders category change history from `event.note` (the raw `snapshot` column is never exposed in events[]).
 */
export function formatCategoryChangeNote(
  primary: ResourceCategoryRefDto | null,
  secondary: readonly ResourceCategoryRefDto[],
): string {
  if (!primary && secondary.length === 0) {
    return 'Đã gỡ danh mục tài nguyên';
  }
  const parts: string[] = [];
  if (primary) {
    parts.push(`Chính: ${primary.code} – ${primary.name}`);
  }
  if (secondary.length > 0) {
    parts.push(`Phụ: ${secondary.map((s) => `${s.code} – ${s.name}`).join(', ')}`);
  }
  return parts.join('; ');
}

/**
 * Walks parentCode links up to the level-1 root category code (e.g. '1' or '2').
 * Uses tree structure rather than code prefix so it stays accurate after category moves.
 */
export function getCategoryRootCode(
  byCode: ReadonlyMap<string, ResourceCategoryNodeDto>,
  code: string,
): string | null {
  let current = byCode.get(code);
  if (!current) return null;
  const visited = new Set<string>();
  while (current.parentCode !== null) {
    if (visited.has(current.code)) break;
    visited.add(current.code);
    const parent = byCode.get(current.parentCode);
    if (!parent) break;
    current = parent;
  }
  return current.code;
}

export interface CategoryAssignmentValidationResult {
  ok: true;
  primary: string | null;
  secondary: string[];
}

export interface CategoryAssignmentValidationFailure {
  ok: false;
  errorCode?: string;
  message: string;
  errors: FieldError[];
}

/**
 * Shared validation for assigning 1 primary + up to 3 secondary leaf categories
 * (used by Module 4.1 survey categories and Module 4.4 tourism resources).
 * Relies on `catLookup.byCode.get(code).selectable` (computed recursively with
 * active-ancestor checks in `listResourceCategories`). Already-assigned codes
 * may be kept even if no longer selectable; newly assigned codes must be selectable.
 */
export function validateCategoryAssignmentSelection(
  catLookup: {
    byCode: ReadonlyMap<string, ResourceCategoryNodeDto>;
    orderIndex: ReadonlyMap<string, number>;
  },
  input: { primary: unknown; secondary: unknown },
  currentAssignedCodes: ReadonlySet<string>,
  options?: {
    requirePrimary?: boolean;
    requirePrimaryFieldMessage?: string;
    requirePrimarySummaryMessage?: string;
  },
): CategoryAssignmentValidationResult | CategoryAssignmentValidationFailure {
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
    if (code === '') {
      primaryWasOmittedOrNull = true;
      normalizedPrimary = null;
    } else {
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

  if (primaryWasOmittedOrNull && options?.requirePrimary) {
    errorCode = 'category_required';
    errors.push({
      field: 'primary',
      code: 'required',
      message:
        options.requirePrimaryFieldMessage ??
        'Danh mục chính: không được bỏ trống danh mục tài nguyên chính',
    });
  } else if (!errorCode && hasNotSelectableError) {
    errorCode = 'category_not_selectable';
  }

  if (errors.length > 0) {
    return {
      ok: false,
      errorCode,
      message:
        errorCode === 'category_required'
          ? (options?.requirePrimarySummaryMessage ??
            'Không được bỏ trống danh mục tài nguyên chính.')
          : errorCode === 'category_not_selectable'
            ? 'Danh mục tài nguyên đã ngừng sử dụng hoặc không được phép chọn cho lần gán mới.'
            : 'Dữ liệu danh mục tài nguyên không hợp lệ.',
      errors,
    };
  }

  const orderedSecondary = [...validSecondary].sort(
    (a, b) =>
      (catLookup.orderIndex.get(a) ?? Number.MAX_SAFE_INTEGER) -
      (catLookup.orderIndex.get(b) ?? Number.MAX_SAFE_INTEGER),
  );

  return { ok: true, primary: normalizedPrimary, secondary: orderedSecondary };
}
