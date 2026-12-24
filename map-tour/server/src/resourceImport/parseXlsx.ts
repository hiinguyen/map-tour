import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { RESOURCE_GROUP_SET, type ResourceGroup } from '../resources/resourceTypes.js';
import { SurveyHttpError } from '../survey/surveyCommon.js';
import {
  MAX_IMPORT_ROWS,
  MAX_ZIP_COMPRESSION_RATIO,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_UNCOMPRESSED_BYTES,
  sanitizeImportedText,
  type ImportTemplateKind,
  type ParsedImportFile,
  type PrimitiveCellValue,
  type RawRow,
  type RowIssue,
  type TemplateMetaInfo,
} from './detect.js';
import {
  buildAllKnownColumnLookup,
  normalizeHeaderLabel,
  REQUIRED_COMMON_KEYS,
  SHEET_NAMES,
} from './fieldSpec.js';
import { colNumberToLetter } from './templateWorkbook.js';

const SIGNED_NUMBER_KEYS = new Set(['latitude', 'longitude']);

interface ZipInternalEntryData {
  compressedSize?: number;
  uncompressedSize?: number;
}

export interface ZipInspectionResult {
  entryCount: number;
  totalActualBytes: number;
}

function isUnsafeZipEntryPath(rawName: string): boolean {
  if (!rawName || rawName.includes('\u0000')) return true;
  const normalized = rawName.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return true;
  const segments = normalized.split('/');
  return segments.some((seg) => seg === '..');
}

interface ZipStreamHelper {
  on(event: 'data', listener: (chunk: Uint8Array) => void): this;
  on(event: 'end', listener: () => void): this;
  on(event: 'error', listener: (error: unknown) => void): this;
  pause(): this;
  resume(): this;
}

function measureEntryActualBytes(
  entry: JSZip.JSZipObject,
  params: {
    effectiveCompressed: number;
    archiveSize: number;
    totalActualBeforeEntry: number;
  },
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const stream = (
      entry as unknown as { internalStream(type: 'uint8array'): ZipStreamHelper }
    ).internalStream('uint8array');
    let entryActual = 0;
    let settled = false;

    const failEarly = (error: SurveyHttpError) => {
      if (settled) return;
      settled = true;
      try {
        stream.pause();
      } catch {
        // Ignore pause errors during early abort
      }
      reject(error);
    };

    stream.on('data', (chunk: Uint8Array) => {
      if (settled) return;
      entryActual += chunk.byteLength;
      const totalActual = params.totalActualBeforeEntry + entryActual;

      if (
        entryActual > MAX_ZIP_UNCOMPRESSED_BYTES ||
        totalActual > MAX_ZIP_UNCOMPRESSED_BYTES
      ) {
        failEarly(
          new SurveyHttpError(
            400,
            'Dung lượng giải nén thực tế của tệp Excel vượt quá giới hạn an toàn (tối đa 50 MB).',
            {
              code: 'zip_uncompressed_too_large',
              details: {
                measuredBytes: entryActual,
                totalMeasuredBytes: totalActual,
                maxBytes: MAX_ZIP_UNCOMPRESSED_BYTES,
              },
            },
          ),
        );
        return;
      }

      const entryRatioExceeded =
        entryActual > 65_536 &&
        entryActual / Math.max(params.effectiveCompressed, 1) > MAX_ZIP_COMPRESSION_RATIO;
      const totalRatioExceeded =
        totalActual > 65_536 &&
        totalActual / Math.max(params.archiveSize, 1) > MAX_ZIP_COMPRESSION_RATIO;

      if (entryRatioExceeded || totalRatioExceeded) {
        failEarly(
          new SurveyHttpError(
            400,
            'Phát hiện tệp Excel có tỷ lệ nén thực tế vượt quá giới hạn an toàn (nghi ngờ zip bomb, vượt quá 100:1).',
            {
              code: 'zip_bomb_detected',
              details: {
                measuredBytes: entryActual,
                totalMeasuredBytes: totalActual,
                maxRatio: MAX_ZIP_COMPRESSION_RATIO,
              },
            },
          ),
        );
      }
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(entryActual);
    });

    stream.on('error', () => {
      if (settled) return;
      settled = true;
      reject(
        new SurveyHttpError(400, 'Tệp Excel (.xlsx) bị hỏng hoặc không giải nén được.', {
          code: 'invalid_xlsx',
        }),
      );
    });

    stream.resume();
  });
}

/**
 * Security pre-inspection of an `.xlsx` archive with JSZip BEFORE handing it to ExcelJS (§5):
 * - Entry count <= 200
 * - Reject path traversal / absolute / NUL entry names -> `invalid_xlsx`
 * - Reject any macro part (`vbaProject.bin`, `vbaData.xml`) -> `macro_not_allowed`
 * - Fast pre-filter on declared ZIP header sizes (total <= 50 MB, ratio <= 100:1)
 * - Streaming inflation of EVERY non-directory entry measuring ACTUAL inflated bytes with early
 *   abort on size (> 50 MB -> `zip_uncompressed_too_large`) or ratio (> 100:1 -> `zip_bomb_detected`)
 * - Reject entries whose actual inflated size differs from declared header size -> `invalid_xlsx`
 * - Must contain `[Content_Types].xml`
 */
export async function inspectXlsxZipSafety(buffer: Buffer): Promise<ZipInspectionResult> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new SurveyHttpError(400, 'Tệp Excel (.xlsx) bị hỏng hoặc không phải định dạng ZIP hợp lệ.', {
      code: 'invalid_xlsx',
    });
  }

  const entries = Object.values(zip.files);
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new SurveyHttpError(
      400,
      `Tệp Excel chứa quá nhiều thành phần nội bộ (${entries.length} > ${MAX_ZIP_ENTRIES}).`,
      { code: 'zip_too_many_entries', details: { entryCount: entries.length, max: MAX_ZIP_ENTRIES } },
    );
  }

  let hasContentTypes = false;
  let totalDeclaredUncompressed = 0;

  // Pass 1: fast structural, path-traversal, macro, and declared-size pre-filter
  const nonDirEntries: Array<{
    entry: JSZip.JSZipObject;
    hasDeclaredSize: boolean;
    declaredUncompressed: number;
    effectiveCompressed: number;
  }> = [];

  for (const entry of entries) {
    if (isUnsafeZipEntryPath(entry.name)) {
      throw new SurveyHttpError(
        400,
        'Tệp Excel chứa đường dẫn thành phần nội bộ không an toàn.',
        { code: 'invalid_xlsx' },
      );
    }

    const normalizedName = entry.name.replace(/\\/g, '/');
    if (normalizedName === '[Content_Types].xml') {
      hasContentTypes = true;
    }
    if (/(^|\/)(vbaProject\.bin|vbaData\.xml)$/i.test(normalizedName)) {
      throw new SurveyHttpError(
        400,
        'Không chấp nhận tệp Excel chứa macro (VBA). Vui lòng lưu dưới dạng .xlsx không có macro.',
        { code: 'macro_not_allowed' },
      );
    }
    if (entry.dir) continue;

    const internal = (entry as unknown as { _data?: ZipInternalEntryData })._data;
    const hasDeclaredSize = typeof internal?.uncompressedSize === 'number';
    const declaredUncompressed = Math.max(0, Number(internal?.uncompressedSize ?? 0));
    const declaredCompressed = Math.max(0, Number(internal?.compressedSize ?? 0));
    // Clamp effective compressed size to archive buffer length so forging huge compressedSize cannot bypass ratio check
    const effectiveCompressed =
      declaredCompressed > 0 ? Math.min(declaredCompressed, buffer.length) : buffer.length;

    totalDeclaredUncompressed += declaredUncompressed;
    if (totalDeclaredUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new SurveyHttpError(
        400,
        'Dung lượng giải nén của tệp Excel vượt quá giới hạn an toàn (tối đa 50 MB).',
        { code: 'zip_uncompressed_too_large' },
      );
    }

    if (
      declaredUncompressed > 65_536 &&
      declaredUncompressed / Math.max(effectiveCompressed, 1) > MAX_ZIP_COMPRESSION_RATIO
    ) {
      throw new SurveyHttpError(
        400,
        'Phát hiện tệp Excel có tỷ lệ nén bất thường (nghi ngờ zip bomb, vượt quá 100:1).',
        { code: 'zip_bomb_detected' },
      );
    }

    nonDirEntries.push({
      entry,
      hasDeclaredSize,
      declaredUncompressed,
      effectiveCompressed,
    });
  }

  if (
    totalDeclaredUncompressed > 65_536 &&
    totalDeclaredUncompressed / Math.max(buffer.length, 1) > MAX_ZIP_COMPRESSION_RATIO
  ) {
    throw new SurveyHttpError(
      400,
      'Phát hiện tệp Excel có tổng tỷ lệ nén vượt quá giới hạn an toàn (100:1).',
      { code: 'zip_bomb_detected' },
    );
  }

  if (!hasContentTypes) {
    throw new SurveyHttpError(400, 'Tệp không phải workbook Excel (.xlsx) hợp lệ.', {
      code: 'invalid_xlsx',
    });
  }

  // Pass 2: stream-decompress every entry to verify ACTUAL inflated bytes (defeats forged ZIP headers)
  let totalActualBytes = 0;
  for (const item of nonDirEntries) {
    const entryActual = await measureEntryActualBytes(item.entry, {
      effectiveCompressed: item.effectiveCompressed,
      archiveSize: buffer.length,
      totalActualBeforeEntry: totalActualBytes,
    });
    totalActualBytes += entryActual;

    if (item.hasDeclaredSize && entryActual !== item.declaredUncompressed) {
      throw new SurveyHttpError(
        400,
        'Kích thước giải nén thực tế của thành phần trong tệp Excel không khớp tiêu đề ZIP.',
        { code: 'invalid_xlsx' },
      );
    }
  }

  return { entryCount: entries.length, totalActualBytes };
}

function cellHasFormula(cell: ExcelJS.Cell): boolean {
  if (cell.formula) return true;
  if ((cell as unknown as { sharedFormula?: unknown }).sharedFormula) return true;
  const val = cell.value;
  if (val && typeof val === 'object') {
    if ('formula' in val && (val as { formula?: unknown }).formula) return true;
    if ('sharedFormula' in val && (val as { sharedFormula?: unknown }).sharedFormula) return true;
  }
  return false;
}

function extractPlainCellValue(cell: ExcelJS.Cell): string | number | boolean | null {
  const val = cell.value;
  if (val === null || val === undefined) return null;
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return val;
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  if (typeof val === 'object') {
    if ('richText' in val && Array.isArray((val as { richText: unknown[] }).richText)) {
      return (val as { richText: Array<{ text?: string }> }).richText
        .map((part) => part.text ?? '')
        .join('');
    }
    if ('text' in val && typeof (val as { text?: unknown }).text === 'string') {
      return (val as { text: string }).text;
    }
    if ('hyperlink' in val && typeof (val as { hyperlink?: unknown }).hyperlink === 'string') {
      return (val as { hyperlink: string }).hyperlink;
    }
    if ('result' in val) {
      const res = (val as { result?: unknown }).result;
      if (typeof res === 'string' || typeof res === 'number' || typeof res === 'boolean') {
        return res;
      }
    }
  }
  return String(val);
}

function readTemplateMeta(wb: ExcelJS.Workbook): TemplateMetaInfo {
  const metaSheet = wb.getWorksheet(SHEET_NAMES.META);
  const meta: TemplateMetaInfo = {
    templateVersion: null,
    templateKind: 'none',
    templateGroup: null,
    templateCategoryCode: null,
  };
  if (!metaSheet) return meta;

  const kv = new Map<string, string>();
  metaSheet.eachRow((row) => {
    const k = String(extractPlainCellValue(row.getCell(1)) ?? '').trim();
    const v = String(extractPlainCellValue(row.getCell(2)) ?? '').trim();
    if (k) kv.set(k, v);
  });

  const version = kv.get('template_version');
  if (version) meta.templateVersion = version;

  const kind = kv.get('template_kind');
  if (kind === 'general' || kind === 'group' || kind === 'category') {
    meta.templateKind = kind as ImportTemplateKind;
  }

  const group = kv.get('group');
  if (group && RESOURCE_GROUP_SET.has(group as ResourceGroup)) {
    meta.templateGroup = group as ResourceGroup;
  }

  const catCode = kv.get('category_code');
  if (catCode) meta.templateCategoryCode = catCode;

  return meta;
}

export async function parseXlsxImport(buffer: Buffer): Promise<ParsedImportFile> {
  await inspectXlsxZipSafety(buffer);

  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
  } catch {
    throw new SurveyHttpError(400, 'Không thể đọc tệp Excel (.xlsx). Vui lòng kiểm tra lại định dạng tệp.', {
      code: 'invalid_xlsx',
    });
  }

  const dataSheet = wb.getWorksheet(SHEET_NAMES.DATA);
  if (!dataSheet) {
    throw new SurveyHttpError(
      400,
      `Tệp Excel thiếu sheet bắt buộc "${SHEET_NAMES.DATA}".`,
      { code: 'sheet_missing', details: { expectedSheet: SHEET_NAMES.DATA } },
    );
  }

  const templateMeta = readTemplateMeta(wb);
  const { knownKeys, labelToKey } = buildAllKnownColumnLookup();
  const fileWarnings: RowIssue[] = [];

  // Determine header columns: Row 1 machine keys, or fallback to Vietnamese label mapping (§5)
  const row1 = dataSheet.getRow(1);
  const maxCol = Math.max(dataSheet.columnCount, row1.cellCount);
  if (maxCol === 0) {
    throw new SurveyHttpError(400, `Sheet "${SHEET_NAMES.DATA}" trống, không có dòng tiêu đề.`, {
      code: 'empty_sheet',
    });
  }

  const row1Values: Array<{ colNum: number; raw: string }> = [];
  for (let c = 1; c <= maxCol; c += 1) {
    const val = extractPlainCellValue(row1.getCell(c));
    const str = val === null ? '' : String(val).trim();
    if (str) {
      row1Values.push({ colNum: c, raw: str });
    }
  }

  const keyMatches = row1Values.filter(
    ({ raw }) => knownKeys.has(raw) || raw.startsWith('attr.'),
  );
  const useMachineKeyRow = keyMatches.length >= 2;

  const colMap = new Map<number, { key: string; colLetter: string }>();

  if (useMachineKeyRow) {
    for (const { colNum, raw } of row1Values) {
      const colLetter = colNumberToLetter(colNum);
      if (knownKeys.has(raw) || /^attr\.[a-z0-9_]+$/i.test(raw)) {
        colMap.set(colNum, { key: raw, colLetter });
      } else {
        fileWarnings.push({
          column: colLetter,
          field: raw,
          code: 'unknown_column',
          message: `Cột ${colLetter} ("${raw}") không thuộc danh sách trường hỗ trợ và sẽ được bỏ qua`,
        });
      }
    }
  } else {
    // Fallback: map Row 1 by Vietnamese label
    for (const { colNum, raw } of row1Values) {
      const colLetter = colNumberToLetter(colNum);
      const norm = normalizeHeaderLabel(raw);
      const mappedKey = labelToKey.get(norm);
      if (mappedKey) {
        colMap.set(colNum, { key: mappedKey, colLetter });
      } else {
        fileWarnings.push({
          column: colLetter,
          field: raw,
          code: 'unknown_column',
          message: `Cột ${colLetter} ("${raw}") không khớp nhãn trường nào và sẽ được bỏ qua`,
        });
      }
    }
  }

  const presentKeys = new Set(Array.from(colMap.values()).map((c) => c.key));
  const missingColumns = REQUIRED_COMMON_KEYS.filter((k) => !presentKeys.has(k));
  if (missingColumns.length > 0) {
    throw new SurveyHttpError(
      400,
      `Tệp Excel thiếu các cột bắt buộc: ${missingColumns.join(', ')}.`,
      { code: 'column_missing', details: { missingColumns } },
    );
  }

  // Decide data start row: if Row 1 is machine keys and Row 2 looks like Vietnamese label header, start at Row 3
  let dataStartRow = 2;
  if (useMachineKeyRow && dataSheet.rowCount >= 2) {
    const row2 = dataSheet.getRow(2);
    let labelHits = 0;
    for (const [colNum, info] of colMap.entries()) {
      const v = extractPlainCellValue(row2.getCell(colNum));
      if (typeof v === 'string') {
        const mapped = labelToKey.get(normalizeHeaderLabel(v));
        if (mapped === info.key || v.trim().endsWith('*')) {
          labelHits += 1;
        }
      }
    }
    if (labelHits >= 2) {
      dataStartRow = 3;
    }
  }

  const rows: RawRow[] = [];
  for (let r = dataStartRow; r <= dataSheet.rowCount; r += 1) {
    const excelRow = dataSheet.getRow(r);
    const values: Record<string, PrimitiveCellValue> = {};
    const cells: Record<string, string> = {};
    const cellErrors: RowIssue[] = [];
    const cellWarnings: RowIssue[] = [];
    let hasAnyValue = false;

    for (const [colNum, { key, colLetter }] of colMap.entries()) {
      cells[key] = colLetter;
      const cell = excelRow.getCell(colNum);

      if (cellHasFormula(cell)) {
        hasAnyValue = true;
        cellErrors.push({
          column: colLetter,
          field: key,
          code: 'formula_not_allowed',
          message: `Cột ${colLetter} (${key}): không cho phép ô chứa công thức Excel`,
        });
        values[key] = null;
        continue;
      }

      const rawVal = extractPlainCellValue(cell);
      if (rawVal === null) {
        values[key] = null;
        continue;
      }

      if (typeof rawVal === 'string') {
        // OOXML encodes NUL bytes as _x0000_; decode back to \u0000 so sanitizeImportedText flags null_character
        const decodedVal = rawVal.replace(/_x0000_/gi, '\u0000');
        if (decodedVal.trim().length === 0 && !decodedVal.includes('\u0000') && !/^[=\t\r]/.test(decodedVal)) {
          values[key] = null;
          continue;
        }
        hasAnyValue = true;
        const cleaned = sanitizeImportedText(decodedVal, colLetter, key, cellErrors, cellWarnings, {
          allowSignedNumberPrefix: SIGNED_NUMBER_KEYS.has(key) || key.startsWith('attr.'),
        });
        values[key] = cleaned;
      } else {
        hasAnyValue = true;
        values[key] = rawVal;
      }
    }

    if (!hasAnyValue) {
      continue;
    }

    rows.push({ rowNo: r, values, cells, cellErrors, cellWarnings });
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new SurveyHttpError(
        400,
        `Số dòng dữ liệu vượt quá giới hạn tối đa ${MAX_IMPORT_ROWS} dòng.`,
        { code: 'too_many_rows', details: { maxRows: MAX_IMPORT_ROWS } },
      );
    }
  }

  if (rows.length === 0) {
    throw new SurveyHttpError(400, `Sheet "${SHEET_NAMES.DATA}" không có dòng dữ liệu nào để nhập.`, {
      code: 'empty_sheet',
    });
  }

  return {
    format: 'xlsx',
    templateMeta,
    rows,
    fileWarnings,
  };
}
