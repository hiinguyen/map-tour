import { isPlainObject, SurveyHttpError } from '../survey/surveyCommon.js';
import {
  assertSafeTreeStructure,
  MAX_IMPORT_ROWS,
  MAX_JSON_KEYS,
  MAX_NESTING_DEPTH,
  sanitizeImportedText,
  type ParsedImportFile,
  type PrimitiveCellValue,
  type RawRow,
  type RowIssue,
} from './detect.js';
import { COMMON_KEYS_SET } from './fieldSpec.js';

const SIGNED_NUMBER_KEYS = new Set(['latitude', 'longitude']);

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function parseJsonImport(buffer: Buffer): ParsedImportFile {
  const text = stripBom(buffer.toString('utf-8'));

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SurveyHttpError(400, 'Tệp JSON không hợp lệ hoặc sai cú pháp.', {
      code: 'invalid_json',
    });
  }

  // Security (§5): depth <= 10 and total key count <= 200,000
  assertSafeTreeStructure(parsed, MAX_NESTING_DEPTH, MAX_JSON_KEYS);

  let templateVersion: string | null = null;
  let items: unknown[];

  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (isPlainObject(parsed) && Array.isArray(parsed.resources)) {
    if (typeof parsed.templateVersion === 'string' && parsed.templateVersion.trim() !== '') {
      templateVersion = parsed.templateVersion.trim();
    }
    items = parsed.resources;
  } else {
    throw new SurveyHttpError(
      400,
      'Tệp JSON phải là mảng đối tượng tài nguyên hoặc đối tượng dạng { "templateVersion": "TR-1", "resources": [...] }.',
      { code: 'invalid_json_structure' },
    );
  }

  if (items.length === 0) {
    throw new SurveyHttpError(400, 'Tệp JSON không có phần tử tài nguyên nào để nhập.', {
      code: 'empty_sheet',
    });
  }

  if (items.length > MAX_IMPORT_ROWS) {
    throw new SurveyHttpError(
      400,
      `Số phần tử tài nguyên vượt quá giới hạn tối đa ${MAX_IMPORT_ROWS}.`,
      { code: 'too_many_rows', details: { maxRows: MAX_IMPORT_ROWS } },
    );
  }

  const rows: RawRow[] = [];
  const fileWarnings: RowIssue[] = [];

  for (let i = 0; i < items.length; i += 1) {
    const rowNo = i + 1;
    const item = items[i];
    const values: Record<string, PrimitiveCellValue> = {};
    const cells: Record<string, string> = {};
    const cellErrors: RowIssue[] = [];
    const cellWarnings: RowIssue[] = [];

    if (!isPlainObject(item)) {
      cellErrors.push({
        column: `[${i}]`,
        field: 'resource',
        code: 'invalid_type',
        message: `Phần tử #${rowNo}: phải là một đối tượng JSON`,
      });
      rows.push({ rowNo, values, cells, cellErrors, cellWarnings });
      continue;
    }

    const sanitizeNestedAttrValue = (
      attrVal: unknown,
      colName: string,
      fieldName: string,
    ): PrimitiveCellValue => {
      if (attrVal === null || attrVal === undefined) return null;
      if (typeof attrVal === 'string') {
        return sanitizeImportedText(attrVal, colName, fieldName, cellErrors, cellWarnings, {
          allowSignedNumberPrefix: true,
        });
      }
      if (typeof attrVal === 'number' || typeof attrVal === 'boolean') {
        return attrVal;
      }
      if (Array.isArray(attrVal)) {
        const cleanedArr: string[] = [];
        for (const el of attrVal) {
          if (typeof el !== 'string') {
            cellErrors.push({
              column: colName,
              field: fieldName,
              code: 'invalid_type',
              message: `Trường "${colName}": mỗi phần tử mảng phải là chuỗi`,
            });
            return null;
          }
          cleanedArr.push(
            sanitizeImportedText(el, colName, fieldName, cellErrors, cellWarnings, {
              allowSignedNumberPrefix: true,
            }),
          );
        }
        return cleanedArr;
      }
      if (isPlainObject(attrVal)) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(attrVal)) {
          if (typeof v === 'string') {
            out[k] = sanitizeImportedText(v, colName, fieldName, cellErrors, cellWarnings, {
              allowSignedNumberPrefix: true,
            });
          } else if (Array.isArray(v)) {
            out[k] = v.map((el) =>
              typeof el === 'string'
                ? sanitizeImportedText(el, colName, fieldName, cellErrors, cellWarnings, {
                    allowSignedNumberPrefix: true,
                  })
                : el,
            );
          } else {
            out[k] = v;
          }
        }
        return out;
      }
      cellErrors.push({
        column: colName,
        field: fieldName,
        code: 'invalid_type',
        message: `Trường "${colName}": kiểu dữ liệu không hợp lệ`,
      });
      return null;
    };

    for (const [key, rawVal] of Object.entries(item)) {
      if (key === 'attributes') {
        if (rawVal === null || rawVal === undefined) continue;
        if (!isPlainObject(rawVal)) {
          cellErrors.push({
            column: 'attributes',
            field: 'attributes',
            code: 'invalid_type',
            message: 'Trường attributes phải là đối tượng JSON',
          });
          continue;
        }
        for (const [attrKey, attrVal] of Object.entries(rawVal)) {
          const fullKey = attrKey.startsWith('attr.') ? attrKey : `attr.${attrKey}`;
          cells[fullKey] = `attributes.${attrKey}`;
          values[fullKey] = sanitizeNestedAttrValue(attrVal, `attributes.${attrKey}`, fullKey);
        }
        continue;
      }

      cells[key] = key;
      if (!COMMON_KEYS_SET.has(key) && !key.startsWith('attr.')) {
        cellWarnings.push({
          column: key,
          field: key,
          code: 'unknown_column',
          message: `Trường "${key}" không được hỗ trợ và sẽ được bỏ qua`,
        });
        continue;
      }

      if (key.startsWith('attr.')) {
        values[key] = sanitizeNestedAttrValue(rawVal, key, key);
        continue;
      }

      if (rawVal === null || rawVal === undefined) {
        values[key] = null;
      } else if (typeof rawVal === 'string') {
        values[key] = sanitizeImportedText(rawVal, key, key, cellErrors, cellWarnings, {
          allowSignedNumberPrefix: SIGNED_NUMBER_KEYS.has(key),
        });
      } else if (typeof rawVal === 'number' || typeof rawVal === 'boolean') {
        values[key] = rawVal;
      } else if (
        Array.isArray(rawVal) &&
        (key === 'secondary_categories' || key === 'evidence_urls') &&
        rawVal.every((el) => typeof el === 'string')
      ) {
        const joined = (rawVal as string[])
          .map((el) => sanitizeImportedText(el, key, key, cellErrors, cellWarnings))
          .join('; ');
        values[key] = joined;
      } else {
        cellErrors.push({
          column: key,
          field: key,
          code: 'invalid_type',
          message: `Trường "${key}": kiểu dữ liệu không hợp lệ`,
        });
      }
    }

    rows.push({ rowNo, values, cells, cellErrors, cellWarnings });
  }

  return {
    format: 'json',
    templateMeta: {
      templateVersion,
      templateKind: 'none',
      templateGroup: null,
      templateCategoryCode: null,
    },
    rows,
    fileWarnings,
  };
}
