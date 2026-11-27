import { foldVietnameseDiacritics } from '../lib/slugify.js';
import { getAllowedAttributeFields } from '../resources/resourceAttributes.js';
import { ALL_RESOURCE_GROUPS, type ResourceGroup } from '../resources/resourceTypes.js';
import {
  getFieldDisplayLabel,
  getOptionDisplayLabel,
  type FieldDef,
  type FormKey,
} from '../survey/formTypes.js';
import {
  RESOURCE_CATEGORY_SUGGESTIONS,
  type ResourceCategoryNodeDto,
} from '../survey/resourceCategories.js';

export const TEMPLATE_VERSION = 'TR-1';

export const SHEET_NAMES = {
  GUIDE: 'Hướng dẫn',
  DATA: 'Dữ liệu tài nguyên',
  REFERENCE: 'Danh mục tham chiếu',
  FIELD_SPEC: 'Mô tả trường',
  META: 'Thông tin mẫu',
} as const;

export const RESOURCE_GROUP_LABELS: Readonly<Record<ResourceGroup, string>> = {
  kien_truc: 'Di sản kiến trúc',
  my_thuat: 'Mỹ thuật trang trí & hiện vật',
  phi_vat_the: 'Di sản văn hóa phi vật thể',
  canh_quan: 'Cảnh quan văn hóa – kiến trúc',
  san_pham: 'Sản phẩm làng nghề truyền thống',
  tu_nhien: 'Tài nguyên du lịch tự nhiên',
};

export type ImportColumnType =
  | 'text'
  | 'textarea'
  | 'village'
  | 'group'
  | 'category'
  | 'categories_multi'
  | 'latitude'
  | 'longitude'
  | 'urls'
  | 'integer'
  | 'decimal'
  | 'year'
  | 'boolean'
  | 'single'
  | 'multi';

export interface ImportOptionSpec {
  value: string;
  label: string;
}

export interface ImportColumnSpec {
  key: string;
  label: string;
  type: ImportColumnType;
  required: boolean;
  limits: string;
  allowedValues: ImportOptionSpec[];
  example: string;
  sourceRef: string;
  isAttribute: boolean;
  attrFieldKey?: string;
  fieldDef?: FieldDef;
}

export const COMMON_COLUMN_SPECS: readonly ImportColumnSpec[] = [
  {
    key: 'external_ref',
    label: 'Mã tham chiếu ngoài',
    type: 'text',
    required: false,
    limits: 'Tối đa 200 ký tự; duy nhất theo nguồn dữ liệu',
    allowedValues: [],
    example: 'SVH-2026-001',
    sourceRef: 'Thông tin chung',
    isAttribute: false,
  },
  {
    key: 'name',
    label: 'Tên tài nguyên',
    type: 'text',
    required: true,
    limits: 'Bắt buộc, 1–300 ký tự',
    allowedValues: [],
    example: 'Đình làng Ước Lễ',
    sourceRef: 'Thông tin chung',
    isAttribute: false,
  },
  {
    key: 'village_slug',
    label: 'Làng (slug hoặc tên)',
    type: 'village',
    required: true,
    limits: 'Bắt buộc; chọn theo slug hoặc tên làng duy nhất trong hệ thống',
    allowedValues: [],
    example: 'lang-uoc-le',
    sourceRef: 'Thông tin chung',
    isAttribute: false,
  },
  {
    key: 'resource_group',
    label: 'Nhóm tài nguyên',
    type: 'group',
    required: true,
    limits: 'Bắt buộc; 1 trong 6 nhóm chuẩn',
    allowedValues: ALL_RESOURCE_GROUPS.map((g) => ({
      value: g,
      label: RESOURCE_GROUP_LABELS[g],
    })),
    example: 'kien_truc',
    sourceRef: 'Thông tin chung',
    isAttribute: false,
  },
  {
    key: 'primary_category',
    label: 'Danh mục chính',
    type: 'category',
    required: true,
    limits: 'Bắt buộc; chỉ chọn mã mục lá đang sử dụng',
    allowedValues: [],
    example: '1.1.1.1',
    sourceRef: 'Danh mục tài nguyên',
    isAttribute: false,
  },
  {
    key: 'secondary_categories',
    label: 'Danh mục phụ',
    type: 'categories_multi',
    required: false,
    limits: 'Tối đa 3 mã mục lá, cách nhau bằng dấu ";"',
    allowedValues: [],
    example: '1.1.1.3; 1.1.1.5',
    sourceRef: 'Danh mục tài nguyên',
    isAttribute: false,
  },
  {
    key: 'short_description',
    label: 'Mô tả ngắn',
    type: 'text',
    required: false,
    limits: 'Tối đa 500 ký tự',
    allowedValues: [],
    example: 'Công trình tín ngưỡng truyền thống tiêu biểu của làng.',
    sourceRef: 'Thông tin chung',
    isAttribute: false,
  },
  {
    key: 'description',
    label: 'Mô tả chi tiết',
    type: 'textarea',
    required: false,
    limits: 'Tối đa 20.000 ký tự',
    allowedValues: [],
    example: 'Giới thiệu lịch sử hình thành, kiến trúc và giá trị văn hóa của tài nguyên.',
    sourceRef: 'Thông tin chung',
    isAttribute: false,
  },
  {
    key: 'address_text',
    label: 'Địa chỉ',
    type: 'text',
    required: false,
    limits: 'Tối đa 500 ký tự',
    allowedValues: [],
    example: 'Thôn Ước Lễ, xã Dân Hòa, huyện Thanh Oai, Hà Nội',
    sourceRef: 'Thông tin chung',
    isAttribute: false,
  },
  {
    key: 'latitude',
    label: 'Vĩ độ (WGS84)',
    type: 'latitude',
    required: false,
    limits: 'Số thập phân -90..90; đi kèm kinh độ (Đồng bằng sông Hồng: 19.8..21.8)',
    allowedValues: [],
    example: '20.827225',
    sourceRef: 'Thông tin chung',
    isAttribute: false,
  },
  {
    key: 'longitude',
    label: 'Kinh độ (WGS84)',
    type: 'longitude',
    required: false,
    limits: 'Số thập phân -180..180; đi kèm vĩ độ (Đồng bằng sông Hồng: 105.0..107.2)',
    allowedValues: [],
    example: '105.810244',
    sourceRef: 'Thông tin chung',
    isAttribute: false,
  },
  {
    key: 'source_note',
    label: 'Ghi chú nguồn',
    type: 'text',
    required: false,
    limits: 'Tối đa 2.000 ký tự',
    allowedValues: [],
    example: 'Tổng hợp từ hồ sơ kiểm kê năm 2026',
    sourceRef: 'Thông tin chung',
    isAttribute: false,
  },
  {
    key: 'evidence_note',
    label: 'Mô tả minh chứng',
    type: 'textarea',
    required: false,
    limits: 'Tối đa 2.000 ký tự (mô tả bằng chữ)',
    allowedValues: [],
    example: 'Quyết định xếp hạng di tích số 123/QĐ-BVHTTDL',
    sourceRef: 'Thông tin chung',
    isAttribute: false,
  },
  {
    key: 'evidence_urls',
    label: 'Liên kết minh chứng (HTTPS)',
    type: 'urls',
    required: false,
    limits: 'Tối đa 5 URL https://, mỗi URL ≤ 500 ký tự, cách nhau bằng ";"',
    allowedValues: [],
    example: 'https://example.gov.vn/ho-so/dinh-uoc-le',
    sourceRef: 'Thông tin chung',
    isAttribute: false,
  },
];

export const REQUIRED_COMMON_KEYS: readonly string[] = [
  'name',
  'village_slug',
  'resource_group',
  'primary_category',
];

export const COMMON_KEYS_SET: ReadonlySet<string> = new Set(COMMON_COLUMN_SPECS.map((c) => c.key));

function describeFieldLimits(field: FieldDef): string {
  const parts: string[] = [];
  if (field.maxLength !== undefined) parts.push(`Tối đa ${field.maxLength} ký tự`);
  if (field.maxWords !== undefined) parts.push(`Tối đa ${field.maxWords} từ`);
  if (field.min !== undefined && field.max !== undefined) {
    parts.push(`Từ ${field.min} đến ${field.max}`);
  } else if (field.min !== undefined) {
    parts.push(`>= ${field.min}`);
  } else if (field.max !== undefined) {
    parts.push(`<= ${field.max}`);
  }
  if (field.maxItems !== undefined) parts.push(`Tối đa ${field.maxItems} lựa chọn`);
  if (field.unit) parts.push(`Đơn vị: ${field.unit}`);
  if (field.type === 'multi') parts.push('Nhiều giá trị cách nhau bằng ";"');
  if (field.type === 'boolean') parts.push('Có / Không');
  return parts.length > 0 ? parts.join('; ') : 'Tuỳ chọn';
}

function exampleForField(field: FieldDef): string {
  switch (field.type) {
    case 'boolean':
      return 'Có';
    case 'year':
      return '1890';
    case 'integer':
      return String(field.min !== undefined ? Math.max(field.min, 1) : 5);
    case 'decimal':
      return String(field.min !== undefined ? Math.max(field.min, 10) : 120.5);
    case 'single':
      return field.options?.[0]?.value ?? '';
    case 'multi':
      return (field.options ?? [])
        .slice(0, 2)
        .map((o) => o.value)
        .join('; ');
    case 'textarea':
      return 'Mô tả chi tiết theo phiếu khảo sát';
    case 'text':
    default:
      return 'Thông tin mẫu';
  }
}

export function buildAttributeColumnSpecs(resourceGroup: ResourceGroup): ImportColumnSpec[] {
  const { form, fields } = getAllowedAttributeFields(resourceGroup);
  if (!form || fields.length === 0) {
    return [];
  }

  return fields.map((field) => {
    const fieldLabel = getFieldDisplayLabel(field);
    const allowedValues: ImportOptionSpec[] =
      field.type === 'boolean'
        ? [
            { value: 'Có', label: 'Có' },
            { value: 'Không', label: 'Không' },
          ]
        : field.options
          ? field.options.map((opt) => ({
              value: opt.value,
              label: getOptionDisplayLabel(opt),
            }))
          : [];

    return {
      key: `attr.${field.key}`,
      label: fieldLabel,
      type: field.type as ImportColumnType,
      required: false,
      limits: describeFieldLimits(field),
      allowedValues,
      example: exampleForField(field),
      sourceRef: `Biểu mẫu ${form.code} – ${fieldLabel}`,
      isAttribute: true,
      attrFieldKey: field.key,
      fieldDef: field,
    };
  });
}

export function buildFieldSpecsForTemplate(
  kind: 'general' | 'group' | 'category',
  group?: ResourceGroup | null,
): ImportColumnSpec[] {
  if (kind === 'general' || !group) {
    return [...COMMON_COLUMN_SPECS];
  }
  return [...COMMON_COLUMN_SPECS, ...buildAttributeColumnSpecs(group)];
}

/**
 * Category -> resource_group derivation strictly following §4:
 * 1. If explicit overrideGroup is passed (`?group=`), use it.
 * 2. If category is under root branch '2' AND not in `canh_quan` suggestions -> 'tu_nhien'.
 * 3. First form whose 4.1 suggestion list contains `code`, checked in exact order:
 *    kien_truc, my_thuat, canh_quan, san_pham, phi_vat_the.
 * 4. For admin-added leaves (or unmapped nodes), inspect ancestor chain (including self):
 *    1.1.1.5 -> canh_quan; 1.1.1 -> kien_truc; 1.1.2 -> my_thuat; 1.2 -> phi_vat_the; 2 -> tu_nhien.
 */
export function deriveGroupForCategory(
  code: string,
  byCode: ReadonlyMap<string, ResourceCategoryNodeDto>,
  overrideGroup?: ResourceGroup | null,
): ResourceGroup {
  if (overrideGroup) {
    return overrideGroup;
  }

  // Collect ancestor codes (self -> ... -> root) safely with cycle guard
  const ancestors: string[] = [];
  const seen = new Set<string>();
  let cur = byCode.get(code);
  while (cur && !seen.has(cur.code)) {
    ancestors.push(cur.code);
    seen.add(cur.code);
    cur = cur.parentCode !== null ? byCode.get(cur.parentCode) : undefined;
  }
  const ancestorSet = new Set(ancestors);
  const rootCode = ancestors.length > 0 ? ancestors[ancestors.length - 1] : null;

  const canhQuanSet = new Set(RESOURCE_CATEGORY_SUGGESTIONS.canh_quan);
  if (rootCode === '2' && !canhQuanSet.has(code)) {
    return 'tu_nhien';
  }

  const suggestionOrder: readonly FormKey[] = [
    'kien_truc',
    'my_thuat',
    'canh_quan',
    'san_pham',
    'phi_vat_the',
  ];
  for (const formKey of suggestionOrder) {
    if (RESOURCE_CATEGORY_SUGGESTIONS[formKey].includes(code)) {
      return formKey;
    }
  }

  if (ancestorSet.has('1.1.1.5')) return 'canh_quan';
  if (ancestorSet.has('1.1.1')) return 'kien_truc';
  if (ancestorSet.has('1.1.2')) return 'my_thuat';
  if (ancestorSet.has('1.2')) return 'phi_vat_the';
  if (ancestorSet.has('2')) return 'tu_nhien';

  return 'kien_truc';
}

export function normalizeHeaderLabel(raw: string): string {
  return foldVietnameseDiacritics(raw)
    .replace(/\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Builds lookup maps from machine keys and normalized Vietnamese labels to canonical column keys
 * across common columns + all 5 form attribute columns (for label-only header fallback in §5).
 */
export function buildAllKnownColumnLookup(): {
  knownKeys: Set<string>;
  labelToKey: Map<string, string>;
} {
  const knownKeys = new Set<string>();
  const labelToKey = new Map<string, string>();

  const register = (spec: ImportColumnSpec) => {
    knownKeys.add(spec.key);
    const normLabel = normalizeHeaderLabel(spec.label);
    if (normLabel && !labelToKey.has(normLabel)) {
      labelToKey.set(normLabel, spec.key);
    }
  };

  for (const col of COMMON_COLUMN_SPECS) {
    register(col);
  }
  // Helpful common Vietnamese label aliases
  labelToKey.set(normalizeHeaderLabel('Mã ngoài'), 'external_ref');
  labelToKey.set(normalizeHeaderLabel('Tên'), 'name');
  labelToKey.set(normalizeHeaderLabel('Làng'), 'village_slug');
  labelToKey.set(normalizeHeaderLabel('Nhóm'), 'resource_group');
  labelToKey.set(normalizeHeaderLabel('Vĩ độ'), 'latitude');
  labelToKey.set(normalizeHeaderLabel('Kinh độ'), 'longitude');
  labelToKey.set(normalizeHeaderLabel('Liên kết minh chứng'), 'evidence_urls');

  for (const group of ALL_RESOURCE_GROUPS) {
    for (const col of buildAttributeColumnSpecs(group)) {
      register(col);
    }
  }

  return { knownKeys, labelToKey };
}
