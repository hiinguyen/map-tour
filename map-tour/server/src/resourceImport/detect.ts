import type { ResourceGroup } from '../resources/resourceTypes.js';
import { SurveyHttpError } from '../survey/surveyCommon.js';

export const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_IMPORT_ROWS = 2000;
export const MAX_ZIP_ENTRIES = 200;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_ZIP_COMPRESSION_RATIO = 100;
export const MAX_NESTING_DEPTH = 10;
export const MAX_JSON_KEYS = 200_000;

export type ImportFormat = 'xlsx' | 'xml' | 'json';

export type ImportTemplateKind = 'general' | 'group' | 'category' | 'none';

export type ImportRowOutcome =
  | 'new'
  | 'duplicate_suspect'
  | 'already_imported'
  | 'error'
  | 'needs_review'
  | 'imported'
  | 'skipped';

export type ImportBatchStatus = 'previewed' | 'committed' | 'cancelled' | 'expired';

export interface RowIssue {
  column: string;
  field: string;
  code: string;
  message: string;
}

export type PrimitiveCellValue = string | number | boolean | null | Record<string, unknown> | string[];

export interface RawRow {
  rowNo: number;
  values: Record<string, PrimitiveCellValue>;
  cells: Record<string, string>;
  cellErrors: RowIssue[];
  cellWarnings: RowIssue[];
}

export interface TemplateMetaInfo {
  templateVersion: string | null;
  templateKind: ImportTemplateKind;
  templateGroup: ResourceGroup | null;
  templateCategoryCode: string | null;
}

export interface ParsedImportFile {
  format: ImportFormat;
  templateMeta: TemplateMetaInfo;
  rows: RawRow[];
  fileWarnings: RowIssue[];
}

// Strip C0/C1 control chars EXCEPT \n (0x0A), \t (0x09), \r (0x0D) — NUL (0x00) is flagged as error separately
const DISALLOWED_CONTROL_CHARS_REGEX = /[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;
const NUMERIC_LITERAL_REGEX = /^[+-]?\d+(\.\d+)?$/;

/**
 * Detects import file format strictly from leading bytes (never by filename extension):
 * - PK\x03\x04 -> xlsx
 * - First non-whitespace byte '<' (after optional UTF-8 BOM) -> xml
 * - First non-whitespace byte '{' or '[' (after optional UTF-8 BOM) -> json
 */
export function detectImportFormat(buffer: Buffer): ImportFormat {
  if (buffer.length === 0) {
    throw new SurveyHttpError(400, 'Tệp tải lên rỗng.', { code: 'empty_file' });
  }
  if (buffer.length > MAX_IMPORT_FILE_BYTES) {
    throw new SurveyHttpError(
      413,
      'Dung lượng tệp vượt quá giới hạn cho phép (tối đa 10 MB).',
      { code: 'file_too_large' },
    );
  }

  // ZIP/XLSX magic bytes: PK\x03\x04
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  ) {
    return 'xlsx';
  }

  // Skip optional UTF-8 BOM (EF BB BF) and leading ASCII whitespace
  let offset = 0;
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xef &&
    buffer[1] === 0xbb &&
    buffer[2] === 0xbf
  ) {
    offset = 3;
  }
  while (offset < buffer.length) {
    const b = buffer[offset];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
      offset += 1;
      continue;
    }
    break;
  }

  if (offset >= buffer.length) {
    throw new SurveyHttpError(400, 'Tệp tải lên không có nội dung.', { code: 'empty_file' });
  }

  const firstByte = buffer[offset];
  if (firstByte === 0x3c) {
    // '<'
    return 'xml';
  }
  if (firstByte === 0x7b || firstByte === 0x5b) {
    // '{' or '['
    return 'json';
  }

  throw new SurveyHttpError(
    400,
    'Định dạng tệp không được hỗ trợ (chỉ chấp nhận tệp .xlsx, .xml hoặc .json hợp lệ theo nội dung).',
    { code: 'unsupported_format' },
  );
}

/**
 * Sanitizes a text value per §5:
 * - Reports `null_character` error if U+0000 is present
 * - Strips disallowed control chars (keeping \n and \t), normalizes CRLF -> LF and Unicode NFC
 * - Reports `formula_prefix_text` warning if string starts with =, +, -, @, \t, or \r
 *   (skipping legitimate signed numbers on numeric/coordinate fields)
 */
export function sanitizeImportedText(
  raw: string,
  column: string,
  field: string,
  cellErrors: RowIssue[],
  cellWarnings: RowIssue[],
  options?: { allowSignedNumberPrefix?: boolean },
): string {
  if (raw.includes('\u0000')) {
    cellErrors.push({
      column,
      field,
      code: 'null_character',
      message: `Cột ${column}: chứa ký tự null (\\0) không hợp lệ`,
    });
  }

  // Check formula prefix BEFORE trimming/normalizing so leading \t / \r / = / + / - / @ are detected
  if (FORMULA_PREFIX_REGEX.test(raw)) {
    const trimmed = raw.trim();
    const isSignedNumeric =
      options?.allowSignedNumberPrefix === true && NUMERIC_LITERAL_REGEX.test(trimmed);
    if (!isSignedNumeric) {
      cellWarnings.push({
        column,
        field,
        code: 'formula_prefix_text',
        message: `Cột ${column}: giá trị bắt đầu bằng ký tự đặc biệt (=, +, -, @, tab) — chỉ cảnh báo an toàn bảng tính`,
      });
    }
  }

  return raw
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(DISALLOWED_CONTROL_CHARS_REGEX, '')
    .normalize('NFC');
}

/**
 * Checks object/array nesting depth (<= maxDepth) and total object key count (<= maxKeys).
 * Uses an explicit stack to avoid JS call-stack overflow on malicious inputs.
 */
export function assertSafeTreeStructure(
  root: unknown,
  maxDepth = MAX_NESTING_DEPTH,
  maxKeys = MAX_JSON_KEYS,
): void {
  let totalKeys = 0;
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 1 }];

  while (stack.length > 0) {
    const current = stack.pop()!;
    const { value, depth } = current;
    if (value === null || typeof value !== 'object') {
      continue;
    }

    if (depth > maxDepth) {
      throw new SurveyHttpError(
        400,
        `Cấu trúc dữ liệu lồng nhau vượt quá độ sâu tối đa (${maxDepth} cấp).`,
        { code: 'max_depth_exceeded', details: { maxDepth } },
      );
    }

    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        const item = value[i];
        if (item !== null && typeof item === 'object') {
          stack.push({ value: item, depth: depth + 1 });
        }
      }
    } else {
      const entries = Object.entries(value as Record<string, unknown>);
      totalKeys += entries.length;
      if (totalKeys > maxKeys) {
        throw new SurveyHttpError(
          400,
          `Số lượng trường dữ liệu vượt quá giới hạn tối đa (${maxKeys}).`,
          { code: 'too_many_keys', details: { maxKeys } },
        );
      }
      for (const [, child] of entries) {
        if (child !== null && typeof child === 'object') {
          stack.push({ value: child, depth: depth + 1 });
        }
      }
    }
  }
}
