import { XMLParser } from 'fast-xml-parser';
import { SurveyHttpError } from '../survey/surveyCommon.js';
import {
  assertSafeTreeStructure,
  MAX_IMPORT_ROWS,
  MAX_NESTING_DEPTH,
  sanitizeImportedText,
  type ParsedImportFile,
  type PrimitiveCellValue,
  type RawRow,
  type RowIssue,
} from './detect.js';
import { COMMON_KEYS_SET } from './fieldSpec.js';

const DOCTYPE_OR_ENTITY_REGEX = /<!\s*(DOCTYPE|ENTITY)\b/i;
const SIGNED_NUMBER_KEYS = new Set(['latitude', 'longitude']);

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function parseXmlImport(buffer: Buffer): ParsedImportFile {
  const xmlText = stripBom(buffer.toString('utf-8'));

  // Security (§5): reject any DOCTYPE or ENTITY declaration BEFORE parsing (XXE / billion laughs)
  if (DOCTYPE_OR_ENTITY_REGEX.test(xmlText)) {
    throw new SurveyHttpError(
      400,
      'Tệp XML chứa khai báo DOCTYPE hoặc ENTITY không được phép (bảo vệ chống XXE).',
      { code: 'xxe_not_allowed' },
    );
  }

  const parser = new XMLParser({
    processEntities: false,
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    isArray: (tagName) => tagName === 'resource',
  });

  let parsed: unknown;
  try {
    parsed = parser.parse(xmlText);
  } catch {
    throw new SurveyHttpError(400, 'Tệp XML không hợp lệ hoặc sai cú pháp.', {
      code: 'invalid_xml',
    });
  }

  // Security (§5): enforce max nesting depth <= 10
  assertSafeTreeStructure(parsed, MAX_NESTING_DEPTH);

  if (!parsed || typeof parsed !== 'object' || !('resources' in parsed)) {
    throw new SurveyHttpError(
      400,
      'Tệp XML phải có thẻ gốc <resources> chứa các phần tử <resource>.',
      { code: 'invalid_xml_structure' },
    );
  }

  const root = (parsed as { resources: unknown }).resources;
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    throw new SurveyHttpError(400, 'Thẻ gốc <resources> trong tệp XML trống hoặc không hợp lệ.', {
      code: 'empty_sheet',
    });
  }

  const rootObj = root as Record<string, unknown>;
  const templateVersion =
    typeof rootObj['@_version'] === 'string' && rootObj['@_version'].trim() !== ''
      ? rootObj['@_version'].trim()
      : null;

  const rawItems = rootObj.resource;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new SurveyHttpError(400, 'Tệp XML không có phần tử <resource> nào để nhập.', {
      code: 'empty_sheet',
    });
  }

  if (rawItems.length > MAX_IMPORT_ROWS) {
    throw new SurveyHttpError(
      400,
      `Số phần tử <resource> vượt quá giới hạn tối đa ${MAX_IMPORT_ROWS}.`,
      { code: 'too_many_rows', details: { maxRows: MAX_IMPORT_ROWS } },
    );
  }

  const rows: RawRow[] = [];
  const fileWarnings: RowIssue[] = [];

  for (let i = 0; i < rawItems.length; i += 1) {
    const rowNo = i + 1;
    const item = rawItems[i];
    const values: Record<string, PrimitiveCellValue> = {};
    const cells: Record<string, string> = {};
    const cellErrors: RowIssue[] = [];
    const cellWarnings: RowIssue[] = [];

    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      cellErrors.push({
        column: `resource[${rowNo}]`,
        field: 'resource',
        code: 'invalid_type',
        message: `Phần tử #${rowNo}: nội dung <resource> không hợp lệ`,
      });
      rows.push({ rowNo, values, cells, cellErrors, cellWarnings });
      continue;
    }

    const obj = item as Record<string, unknown>;
    for (const [key, rawVal] of Object.entries(obj)) {
      if (key === '#text' || key.startsWith('@_')) continue;

      if (key === 'attributes') {
        if (rawVal === '' || rawVal === null || rawVal === undefined) continue;
        if (typeof rawVal !== 'object' || Array.isArray(rawVal)) {
          cellErrors.push({
            column: 'attributes',
            field: 'attributes',
            code: 'invalid_type',
            message: 'Thẻ <attributes> phải chứa các cặp khoá-giá trị thuộc tính',
          });
          continue;
        }
        for (const [attrKey, attrVal] of Object.entries(rawVal as Record<string, unknown>)) {
          if (attrKey === '#text' || attrKey.startsWith('@_')) continue;
          const fullKey = attrKey.startsWith('attr.') ? attrKey : `attr.${attrKey}`;
          cells[fullKey] = `attributes.${attrKey}`;
          if (attrVal === null || attrVal === undefined || attrVal === '') {
            values[fullKey] = null;
          } else if (typeof attrVal === 'string') {
            values[fullKey] = sanitizeImportedText(
              attrVal,
              `attributes.${attrKey}`,
              fullKey,
              cellErrors,
              cellWarnings,
              { allowSignedNumberPrefix: true },
            );
          } else if (typeof attrVal === 'number' || typeof attrVal === 'boolean') {
            values[fullKey] = attrVal;
          } else {
            cellErrors.push({
              column: `attributes.${attrKey}`,
              field: fullKey,
              code: 'invalid_type',
              message: `Thuộc tính "${attrKey}": giá trị lồng nhau không hợp lệ`,
            });
          }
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

      if (rawVal === null || rawVal === undefined || rawVal === '') {
        values[key] = null;
      } else if (typeof rawVal === 'string') {
        values[key] = sanitizeImportedText(rawVal, key, key, cellErrors, cellWarnings, {
          allowSignedNumberPrefix: SIGNED_NUMBER_KEYS.has(key) || key.startsWith('attr.'),
        });
      } else if (typeof rawVal === 'number' || typeof rawVal === 'boolean') {
        values[key] = rawVal;
      } else {
        cellErrors.push({
          column: key,
          field: key,
          code: 'invalid_type',
          message: `Trường "${key}": phải là giá trị đơn`,
        });
      }
    }

    rows.push({ rowNo, values, cells, cellErrors, cellWarnings });
  }

  return {
    format: 'xml',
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
