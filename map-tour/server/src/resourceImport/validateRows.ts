import type { Pool, PoolClient } from 'pg';
import { foldVietnameseDiacritics, normalizeNameKey } from '../lib/slugify.js';
import { validateResourceAttributes } from '../resources/resourceAttributes.js';
import { findDuplicateResourcesOnClient } from '../resources/resourceService.js';
import {
  isOutsideRedRiverDelta,
  RESOURCE_GROUP_SET,
  type ResourceGroup,
} from '../resources/resourceTypes.js';
import { getSurveyForm } from '../survey/forms/index.js';
import { getOptionDisplayLabel, type FieldDef } from '../survey/formTypes.js';
import {
  loadResourceCategoryLookup,
  validateCategoryAssignmentSelection,
} from '../survey/resourceCategories.js';
import { isPlainObject, SurveyHttpError } from '../survey/surveyCommon.js';
import type {
  ImportRowOutcome,
  ParsedImportFile,
  PrimitiveCellValue,
  RowIssue,
} from './detect.js';

const MAX_NAME_LENGTH = 300;
const MAX_SHORT_DESCRIPTION_LENGTH = 500;
const MAX_DESCRIPTION_LENGTH = 20_000;
const MAX_ADDRESS_LENGTH = 500;
const MAX_SOURCE_NOTE_LENGTH = 2000;
const MAX_EXTERNAL_REF_LENGTH = 200;
const MAX_EVIDENCE_NOTE_LENGTH = 2000;
const MAX_EVIDENCE_URLS = 5;
const MAX_EVIDENCE_URL_LENGTH = 500;

export interface NormalizedImportRowData {
  externalRef: string | null;
  name: string;
  nameKey: string;
  villageId: string;
  villageSlug: string;
  villageName: string;
  resourceGroup: ResourceGroup;
  primaryCategory: string;
  secondaryCategories: string[];
  shortDescription: string | null;
  description: string | null;
  addressText: string | null;
  positionLat: number | null;
  positionLng: number | null;
  sourceNote: string | null;
  evidenceNote: string | null;
  evidenceUrls: string[];
  attributes: Record<string, unknown>;
  attributesFormVersion: string | null;
}

export interface ValidatedImportRow {
  rowNo: number;
  externalRef: string | null;
  normalized: Partial<NormalizedImportRowData>;
  errors: RowIssue[];
  warnings: RowIssue[];
  outcome: ImportRowOutcome;
  duplicateOf: string[] | null;
}

interface VillageLookupRow {
  id: string;
  slug: string | null;
  name: string;
}

function asTrimmedString(val: PrimitiveCellValue | undefined): string | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  return null;
}

function parseSingleLineField(
  val: PrimitiveCellValue | undefined,
  col: string,
  field: string,
  label: string,
  maxLen: number,
  required: boolean,
  errors: RowIssue[],
): string | null {
  const s = asTrimmedString(val);
  if (s === null) {
    if (required) {
      errors.push({ column: col, field, code: 'required', message: `${label}: không được để trống` });
    }
    return null;
  }
  const singleLine = s.replace(/[\n\t]/g, ' ').replace(/\s+/g, ' ').trim();
  if (singleLine.length > maxLen) {
    errors.push({
      column: col,
      field,
      code: 'too_long',
      message: `${label}: không được vượt quá ${maxLen} ký tự`,
    });
    return null;
  }
  return singleLine;
}

function parseMultilineField(
  val: PrimitiveCellValue | undefined,
  col: string,
  field: string,
  label: string,
  maxLen: number,
  errors: RowIssue[],
): string | null {
  const s = asTrimmedString(val);
  if (s === null) return null;
  if (s.length > maxLen) {
    errors.push({
      column: col,
      field,
      code: 'too_long',
      message: `${label}: không được vượt quá ${maxLen} ký tự`,
    });
    return null;
  }
  return s;
}

function parseNumberValue(val: PrimitiveCellValue | undefined): number | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : Number.NaN;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : Number.NaN;
  }
  return Number.NaN;
}

function parseBooleanCell(raw: PrimitiveCellValue): boolean | null {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') {
    if (raw === 1) return true;
    if (raw === 0) return false;
    return null;
  }
  if (typeof raw === 'string') {
    const norm = foldVietnameseDiacritics(raw).trim();
    if (norm === 'co' || norm === 'true' || norm === '1' || norm === 'yes') return true;
    if (norm === 'khong' || norm === 'false' || norm === '0' || norm === 'no') return false;
  }
  return null;
}

function resolveOptionValue(field: FieldDef, rawToken: string): string | null {
  const trimmed = rawToken.trim();
  if (!trimmed) return null;
  const options = field.options ?? [];
  const exactVal = options.find((o) => o.value === trimmed);
  if (exactVal) return exactVal.value;

  const normToken = normalizeNameKey(trimmed);
  for (const opt of options) {
    if (normalizeNameKey(opt.value) === normToken) return opt.value;
    if (normalizeNameKey(opt.label) === normToken) return opt.value;
    if (normalizeNameKey(getOptionDisplayLabel(opt)) === normToken) return opt.value;
  }
  return null;
}

function coerceAttributeValue(
  field: FieldDef,
  raw: PrimitiveCellValue,
  col: string,
  fieldKey: string,
  errors: RowIssue[],
): unknown {
  switch (field.type) {
    case 'text':
    case 'textarea': {
      const s = asTrimmedString(raw);
      return s;
    }
    case 'integer':
    case 'year': {
      const n = parseNumberValue(raw);
      if (n === null) return null;
      if (!Number.isFinite(n) || !Number.isInteger(n)) {
        errors.push({
          column: col,
          field: fieldKey,
          code: 'invalid_type',
          message: `Cột ${col}: phải là số nguyên hợp lệ`,
        });
        return undefined;
      }
      return n;
    }
    case 'decimal': {
      const n = parseNumberValue(raw);
      if (n === null) return null;
      if (!Number.isFinite(n)) {
        errors.push({
          column: col,
          field: fieldKey,
          code: 'invalid_type',
          message: `Cột ${col}: phải là số hợp lệ`,
        });
        return undefined;
      }
      return n;
    }
    case 'boolean': {
      const b = parseBooleanCell(raw);
      if (b === null) {
        errors.push({
          column: col,
          field: fieldKey,
          code: 'invalid_type',
          message: `Cột ${col}: chỉ chấp nhận "Có" hoặc "Không"`,
        });
        return undefined;
      }
      return b;
    }
    case 'single': {
      if (isPlainObject(raw) && typeof raw.value === 'string') {
        const resolved = resolveOptionValue(field, raw.value) ?? raw.value;
        return typeof raw.detail === 'string' ? { value: resolved, detail: raw.detail } : { value: resolved };
      }
      const s = asTrimmedString(raw);
      if (!s) return null;
      const resolved = resolveOptionValue(field, s);
      if (!resolved) {
        errors.push({
          column: col,
          field: fieldKey,
          code: 'invalid_option',
          message: `Cột ${col}: giá trị "${s}" không nằm trong danh sách lựa chọn hợp lệ`,
        });
        return undefined;
      }
      return { value: resolved };
    }
    case 'multi': {
      if (isPlainObject(raw) && Array.isArray(raw.values)) {
        const mapped = (raw.values as unknown[])
          .filter((v): v is string => typeof v === 'string')
          .map((v) => resolveOptionValue(field, v) ?? v);
        return typeof raw.detail === 'string' ? { values: mapped, detail: raw.detail } : { values: mapped };
      }
      const tokens: string[] = Array.isArray(raw)
        ? raw.map((v) => String(v).trim()).filter(Boolean)
        : (asTrimmedString(raw) ?? '')
            .split(';')
            .map((t) => t.trim())
            .filter(Boolean);
      if (tokens.length === 0) return null;
      const mapped: string[] = [];
      for (const tok of tokens) {
        const resolved = resolveOptionValue(field, tok);
        if (!resolved) {
          errors.push({
            column: col,
            field: fieldKey,
            code: 'invalid_option',
            message: `Cột ${col}: giá trị "${tok}" không nằm trong danh sách lựa chọn hợp lệ`,
          });
          return undefined;
        }
        mapped.push(resolved);
      }
      return { values: mapped };
    }
    default:
      return raw;
  }
}

export async function validateImportRows(
  client: Pool | PoolClient,
  parsed: ParsedImportFile,
  sourceName: string,
): Promise<ValidatedImportRow[]> {
  const [villagesRes, catLookup] = await Promise.all([
    client.query<VillageLookupRow>('SELECT id, slug, name FROM villages'),
    loadResourceCategoryLookup(client),
  ]);

  const villageBySlug = new Map<string, VillageLookupRow>();
  const villagesByNormName = new Map<string, VillageLookupRow[]>();
  for (const v of villagesRes.rows) {
    if (v.slug) {
      villageBySlug.set(v.slug.trim().toLowerCase(), v);
    }
    const nk = normalizeNameKey(v.name);
    const list = villagesByNormName.get(nk) ?? [];
    list.push(v);
    villagesByNormName.set(nk, list);
  }

  // Preload existing (source_name, external_ref) mappings in one query
  const candidateExtRefs = parsed.rows
    .map((r) => asTrimmedString(r.values.external_ref))
    .filter((v): v is string => v !== null);
  const existingByExtRef = new Map<string, string>();
  if (candidateExtRefs.length > 0) {
    const extRes = await client.query<{ id: string; external_ref: string }>(
      `SELECT id, external_ref
         FROM tourism_resources
        WHERE source_name = $1 AND external_ref = ANY($2::text[])`,
      [sourceName, candidateExtRefs],
    );
    for (const row of extRes.rows) {
      existingByExtRef.set(row.external_ref, row.id);
    }
  }

  const seenExtRefs = new Map<string, number>();
  const seenVillageNameKeys = new Map<string, number>();
  const emptyAssigned = new Set<string>();

  const results: ValidatedImportRow[] = [];

  for (const rawRow of parsed.rows) {
    const errors: RowIssue[] = [...rawRow.cellErrors];
    const warnings: RowIssue[] = [...rawRow.cellWarnings];
    const colOf = (field: string) => rawRow.cells[field] ?? field;

    // 1. Common fields
    const externalRef = parseSingleLineField(
      rawRow.values.external_ref,
      colOf('external_ref'),
      'external_ref',
      'Mã tham chiếu ngoài',
      MAX_EXTERNAL_REF_LENGTH,
      false,
      errors,
    );

    const name = parseSingleLineField(
      rawRow.values.name,
      colOf('name'),
      'name',
      'Tên tài nguyên',
      MAX_NAME_LENGTH,
      true,
      errors,
    );
    const nameKey = name ? normalizeNameKey(name) : '';

    // 2. Village lookup (slug or unique name)
    let village: VillageLookupRow | null = null;
    const rawVillage = asTrimmedString(rawRow.values.village_slug);
    if (!rawVillage) {
      errors.push({
        column: colOf('village_slug'),
        field: 'village_slug',
        code: 'required',
        message: 'Làng: không được để trống',
      });
    } else {
      const bySlug = villageBySlug.get(rawVillage.toLowerCase());
      if (bySlug) {
        village = bySlug;
      } else {
        const matches = villagesByNormName.get(normalizeNameKey(rawVillage)) ?? [];
        if (matches.length === 1) {
          village = matches[0];
        } else if (matches.length > 1) {
          errors.push({
            column: colOf('village_slug'),
            field: 'village_slug',
            code: 'village_ambiguous',
            message: `Làng "${rawVillage}" khớp nhiều làng; vui lòng dùng slug chính xác`,
          });
        } else {
          errors.push({
            column: colOf('village_slug'),
            field: 'village_slug',
            code: 'village_not_found',
            message: `Không tìm thấy làng "${rawVillage}" trong hệ thống`,
          });
        }
      }
    }

    // 3. Resource group
    let resourceGroup: ResourceGroup | null = null;
    const rawGroup = asTrimmedString(rawRow.values.resource_group);
    if (!rawGroup) {
      errors.push({
        column: colOf('resource_group'),
        field: 'resource_group',
        code: 'required',
        message: 'Nhóm tài nguyên: không được để trống',
      });
    } else {
      const lowerGroup = rawGroup.toLowerCase();
      if (RESOURCE_GROUP_SET.has(lowerGroup as ResourceGroup)) {
        resourceGroup = lowerGroup as ResourceGroup;
      } else {
        errors.push({
          column: colOf('resource_group'),
          field: 'resource_group',
          code: 'invalid_resource_group',
          message: `Nhóm tài nguyên "${rawGroup}" không hợp lệ`,
        });
      }
    }

    // 4. Primary & secondary categories (reusing Module 4.3/4.4 recursive selectable validation!)
    const rawPrimary = asTrimmedString(rawRow.values.primary_category);
    const rawSecondaryStr = asTrimmedString(rawRow.values.secondary_categories);
    const rawSecondaryList = rawSecondaryStr
      ? rawSecondaryStr
          .split(';')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    let primaryCategory: string | null = null;
    let secondaryCategories: string[] = [];

    if (!rawPrimary) {
      errors.push({
        column: colOf('primary_category'),
        field: 'primary_category',
        code: 'required',
        message: 'Danh mục chính: không được để trống',
      });
    } else {
      const catCheck = validateCategoryAssignmentSelection(
        catLookup,
        { primary: rawPrimary, secondary: rawSecondaryList },
        emptyAssigned,
        {
          requirePrimary: true,
          requirePrimaryFieldMessage: 'Danh mục chính: không được để trống',
        },
      );
      if (catCheck.ok && catCheck.primary) {
        primaryCategory = catCheck.primary;
        secondaryCategories = catCheck.secondary;
      } else if (!catCheck.ok) {
        for (const err of catCheck.errors) {
          const isSec = err.field === 'secondary';
          const fieldName = isSec ? 'secondary_categories' : 'primary_category';
          errors.push({
            column: colOf(fieldName),
            field: fieldName,
            code: err.code,
            message: err.message,
          });
        }
      }
    }

    // 5. Optional text fields
    const shortDescription = parseMultilineField(
      rawRow.values.short_description,
      colOf('short_description'),
      'short_description',
      'Mô tả ngắn',
      MAX_SHORT_DESCRIPTION_LENGTH,
      errors,
    );
    const description = parseMultilineField(
      rawRow.values.description,
      colOf('description'),
      'description',
      'Mô tả chi tiết',
      MAX_DESCRIPTION_LENGTH,
      errors,
    );
    const addressText = parseSingleLineField(
      rawRow.values.address_text,
      colOf('address_text'),
      'address_text',
      'Địa chỉ',
      MAX_ADDRESS_LENGTH,
      false,
      errors,
    );
    const sourceNote = parseMultilineField(
      rawRow.values.source_note,
      colOf('source_note'),
      'source_note',
      'Ghi chú nguồn',
      MAX_SOURCE_NOTE_LENGTH,
      errors,
    );
    const evidenceNote = parseMultilineField(
      rawRow.values.evidence_note,
      colOf('evidence_note'),
      'evidence_note',
      'Mô tả minh chứng',
      MAX_EVIDENCE_NOTE_LENGTH,
      errors,
    );

    // 6. Evidence URLs: https:// only, <= 5, each <= 500 chars, never fetched (§5)
    const evidenceUrls: string[] = [];
    const rawUrlsStr = asTrimmedString(rawRow.values.evidence_urls);
    if (rawUrlsStr) {
      const urlParts = rawUrlsStr
        .split(';')
        .map((u) => u.trim())
        .filter(Boolean);
      if (urlParts.length > MAX_EVIDENCE_URLS) {
        errors.push({
          column: colOf('evidence_urls'),
          field: 'evidence_urls',
          code: 'too_many_urls',
          message: `Liên kết minh chứng: chỉ chấp nhận tối đa ${MAX_EVIDENCE_URLS} URL`,
        });
      }
      for (const candidate of urlParts) {
        if (candidate.length > MAX_EVIDENCE_URL_LENGTH) {
          errors.push({
            column: colOf('evidence_urls'),
            field: 'evidence_urls',
            code: 'url_too_long',
            message: `Liên kết minh chứng: URL vượt quá ${MAX_EVIDENCE_URL_LENGTH} ký tự`,
          });
          continue;
        }
        let parsedUrl: URL | null = null;
        try {
          parsedUrl = new URL(candidate);
        } catch {
          parsedUrl = null;
        }
        if (!parsedUrl || parsedUrl.protocol !== 'https:') {
          errors.push({
            column: colOf('evidence_urls'),
            field: 'evidence_urls',
            code: 'invalid_url',
            message: `Liên kết minh chứng: chỉ chấp nhận URL bắt đầu bằng https:// ("${candidate}")`,
          });
          continue;
        }
        evidenceUrls.push(candidate);
      }
    }

    // 7. Coordinates WGS84 + Red River Delta bbox warning -> needs_review (A-11, §5)
    const rawLat = parseNumberValue(rawRow.values.latitude);
    const rawLng = parseNumberValue(rawRow.values.longitude);
    let positionLat: number | null = null;
    let positionLng: number | null = null;
    let needsReview = false;

    if (rawLat !== null || rawLng !== null) {
      if (rawLat === null || rawLng === null) {
        const missingField = rawLat === null ? 'latitude' : 'longitude';
        errors.push({
          column: colOf(missingField),
          field: missingField,
          code: 'incomplete_coordinates',
          message: 'Toạ độ: phải nhập đầy đủ cả vĩ độ và kinh độ',
        });
      } else if (
        !Number.isFinite(rawLat) ||
        !Number.isFinite(rawLng) ||
        rawLat < -90 ||
        rawLat > 90 ||
        rawLng < -180 ||
        rawLng > 180
      ) {
        errors.push({
          column: colOf('latitude'),
          field: 'latitude',
          code: 'invalid_coordinates',
          message: 'Toạ độ nằm ngoài phạm vi WGS84 hợp lệ (vĩ độ -90..90, kinh độ -180..180)',
        });
      } else {
        positionLat = rawLat === 0 ? 0 : rawLat;
        positionLng = rawLng === 0 ? 0 : rawLng;
        if (isOutsideRedRiverDelta(positionLat, positionLng)) {
          needsReview = true;
          warnings.push({
            column: colOf('latitude'),
            field: 'latitude',
            code: 'outside_drh_bounds',
            message:
              'Toạ độ nằm ngoài khung đồng bằng sông Hồng (vĩ độ 19.8..21.8, kinh độ 105.0..107.2) — cần rà soát trước khi nhập',
          });
        }
      }
    }

    // 8. Specialized `attr.*` columns (A-4 validation via AT-44-01's validateResourceAttributes!)
    let validatedAttributes: Record<string, unknown> = {};
    let attributesFormVersion: string | null = null;

    const attrEntries = Object.entries(rawRow.values).filter(
      ([k, v]) => k.startsWith('attr.') && v !== null && v !== undefined && v !== '',
    );

    if (resourceGroup && attrEntries.length > 0) {
      const form = resourceGroup === 'tu_nhien' ? undefined : getSurveyForm(resourceGroup);
      const fieldsByKey = new Map<string, FieldDef>();
      if (form) {
        for (const section of form.sections) {
          for (const field of section.fields) {
            fieldsByKey.set(field.key, field);
          }
        }
      }

      const coercedAttrs: Record<string, unknown> = {};
      let attrCoercionFailed = false;

      for (const [fullKey, rawAttrVal] of attrEntries) {
        const attrKey = fullKey.slice('attr.'.length);
        const def = fieldsByKey.get(attrKey);
        if (!def) {
          // Pass through to validateResourceAttributes so it reports canonical attribute_not_allowed
          coercedAttrs[attrKey] = rawAttrVal;
          continue;
        }
        if (def.restricted || def.type === 'images' || def.type === 'documents' || def.type === 'geo_point' || def.type === 'geo_points') {
          coercedAttrs[attrKey] = rawAttrVal;
          continue;
        }
        const coerced = coerceAttributeValue(def, rawAttrVal, colOf(fullKey), fullKey, errors);
        if (coerced === undefined) {
          attrCoercionFailed = true;
        } else if (coerced !== null) {
          coercedAttrs[attrKey] = coerced;
        }
      }

      if (!attrCoercionFailed && Object.keys(coercedAttrs).length > 0) {
        try {
          const checked = validateResourceAttributes(resourceGroup, coercedAttrs);
          validatedAttributes = checked.attributes;
          attributesFormVersion = checked.attributesFormVersion;
        } catch (err) {
          if (err instanceof SurveyHttpError && err.errors && err.errors.length > 0) {
            for (const fErr of err.errors) {
              const attrColKey = fErr.field.startsWith('attributes.')
                ? `attr.${fErr.field.slice('attributes.'.length)}`
                : fErr.field;
              errors.push({
                column: colOf(attrColKey),
                field: attrColKey,
                code: err.code === 'attribute_not_allowed' ? 'attribute_not_allowed' : fErr.code,
                message: fErr.message,
              });
            }
          } else {
            errors.push({
              column: 'attributes',
              field: 'attributes',
              code: err instanceof SurveyHttpError && err.code ? err.code : 'invalid_attributes',
              message: err instanceof Error ? err.message : 'Thuộc tính chuyên ngành không hợp lệ',
            });
          }
        }
      }
    } else if (resourceGroup && resourceGroup !== 'tu_nhien') {
      attributesFormVersion = getSurveyForm(resourceGroup)?.version ?? null;
    }

    // 9. In-file duplicate checks (§5: later row gets error `duplicate_in_file`)
    if (externalRef !== null) {
      const firstRowNo = seenExtRefs.get(externalRef);
      if (firstRowNo !== undefined) {
        errors.push({
          column: colOf('external_ref'),
          field: 'external_ref',
          code: 'duplicate_in_file',
          message: `Mã tham chiếu ngoài "${externalRef}" trùng với dòng ${firstRowNo} trong cùng tệp`,
        });
      } else {
        seenExtRefs.set(externalRef, rawRow.rowNo);
      }
    }

    if (village && nameKey) {
      const compositeKey = `${village.id}::${nameKey}`;
      const firstRowNo = seenVillageNameKeys.get(compositeKey);
      if (firstRowNo !== undefined) {
        errors.push({
          column: colOf('name'),
          field: 'name',
          code: 'duplicate_in_file',
          message: `Tên tài nguyên "${name}" trùng với dòng ${firstRowNo} trong cùng làng của tệp này`,
        });
      } else {
        seenVillageNameKeys.set(compositeKey, rawRow.rowNo);
      }
    }

    // 10. Determine outcome against live DB (already_imported / duplicate_suspect / needs_review / new / error)
    let outcome: ImportRowOutcome;
    let duplicateOf: string[] | null = null;

    if (errors.length > 0) {
      outcome = 'error';
    } else if (externalRef !== null && existingByExtRef.has(externalRef)) {
      outcome = 'already_imported';
      duplicateOf = [existingByExtRef.get(externalRef)!];
    } else {
      const dbDuplicates = await findDuplicateResourcesOnClient(client, {
        name: name!,
        villageId: village!.id,
        lat: positionLat,
        lng: positionLng,
      });

      if (dbDuplicates.length > 0) {
        outcome = 'duplicate_suspect';
        duplicateOf = dbDuplicates.map((d) => d.id);
      } else if (needsReview) {
        outcome = 'needs_review';
      } else {
        outcome = 'new';
      }
    }

    const normalized: Partial<NormalizedImportRowData> = {
      externalRef,
      name: name ?? undefined,
      nameKey: nameKey || undefined,
      villageId: village?.id,
      villageSlug: village?.slug ?? undefined,
      villageName: village?.name,
      resourceGroup: resourceGroup ?? undefined,
      primaryCategory: primaryCategory ?? undefined,
      secondaryCategories,
      shortDescription,
      description,
      addressText,
      positionLat,
      positionLng,
      sourceNote,
      evidenceNote,
      evidenceUrls,
      attributes: validatedAttributes,
      attributesFormVersion,
    };

    results.push({
      rowNo: rawRow.rowNo,
      externalRef,
      normalized,
      errors,
      warnings,
      outcome,
      duplicateOf,
    });
  }

  return results;
}
