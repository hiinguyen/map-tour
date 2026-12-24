import type { Pool, PoolClient } from 'pg';
import type { FormKey } from './formTypes.js';

export const MAX_SECONDARY_CATEGORIES = 3;

export const CATEGORY_CODE_REGEX = /^[1-9](\.[1-9][0-9]?)*$/;

/**
 * Form-key -> suggested leaf category codes (CR-02 §4).
 * Advisory only: admins may pick any leaf in the catalogue.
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

export function getSuggestedCategoryCodes(formKey: FormKey): string[] {
  return [...RESOURCE_CATEGORY_SUGGESTIONS[formKey]];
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
 * (parents before children, siblings ordered by sort_order), with full ancestor path names.
 */
export async function listResourceCategories(client: Pool | PoolClient): Promise<ResourceCategoryNodeDto[]> {
  const res = await client.query<ResourceCategoryRow>(
    `SELECT code, parent_code, level, name, examples, sort_order, is_leaf
       FROM tourism_resource_categories
      ORDER BY level ASC, sort_order ASC, code ASC`,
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
  const visit = (parentCode: string | null, ancestorPath: string[]): void => {
    const children = childrenByParent.get(parentCode);
    if (!children) return;
    for (const child of children) {
      const nextPath = [...ancestorPath, child.name];
      ordered.push({
        code: child.code,
        parentCode: child.parent_code,
        level: child.level,
        name: child.name,
        examples: child.examples,
        sortOrder: child.sort_order,
        isLeaf: child.is_leaf,
        path: nextPath,
      });
      visit(child.code, nextPath);
    }
  };

  visit(null, []);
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
