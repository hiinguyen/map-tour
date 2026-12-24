import ExcelJS from 'exceljs';
import { normalizeNameKey } from '../../lib/slugify.js';
import { MAX_IMPORT_FILE_BYTES, MAX_IMPORT_ROWS } from '../../resourceImport/detect.js';
import { inspectXlsxZipSafety } from '../../resourceImport/parseXlsx.js';
import { colNumberToLetter } from '../../resourceImport/templateWorkbook.js';
import { SurveyHttpError } from '../../survey/surveyCommon.js';
import type {
  MediaAssetType,
  MediaAvailability,
  MediaExternalKind,
  SourceLinkOrigin,
  WorkImportItemKind,
  WorkImportProfile,
  WorkMediaLinkRole,
  WorkSectionType,
} from '../db/types.js';

export type WorkbookParseErrorCode =
  | 'empty_file'
  | 'file_too_large'
  | 'invalid_xlsx'
  | 'sheet_not_found'
  | 'too_many_rows';

export class WorkbookParseError extends SurveyHttpError {
  override readonly code: WorkbookParseErrorCode;

  constructor(
    status: number,
    message: string,
    code: WorkbookParseErrorCode,
    details?: Record<string, unknown>,
  ) {
    super(status, message, { code, details });
    this.name = 'WorkbookParseError';
    this.code = code;
  }
}

export interface ParseWorkbookOptions {
  sheet: string;
}

export interface ParsedImportItem {
  item_kind: WorkImportItemKind;
  source_sheet: string;
  /**
   * Reference cell label. For single-ref items or the first ref in a multi-URL cell this is
   * the Excel address (e.g. `E19`); for subsequent refs in the same cell it is `E19#2`, `E19#3`, ...
   */
  source_cell: string;
  /** Pure Excel cell address matching `^[A-Z]{1,3}[0-9]{1,6}$` (e.g. `E19`). */
  cell_address: string;
  source_row: number;
  source_column: string;
  group_label: string | null;
  subsection_label: string | null;
  url_index: number | null;
  parsed: Record<string, unknown>;
  mapping: Record<string, unknown>;
  issues: string[];
  sort_order: number;
}

export interface MissingMediaReportEntry {
  source_cell: string;
  source_row: number;
  section_code: string | null;
  reason: 'flag_without_ref' | 'filename_only';
  raw_value?: string | null;
  note?: string | null;
}

export interface SurveyPromptUnansweredEntry {
  source_cell: string;
  source_row: number;
  section_code: string | null;
  prompt_text: string;
}

export interface DuplicateRefReportEntry {
  source_cell: string;
  source_row: number;
  external_key: string;
  first_source_cell: string;
}

export interface InvalidUrlReportEntry {
  source_cell: string;
  source_row: number;
  raw_value: string;
  reason: string;
}

export interface UnknownGroupReportEntry {
  source_cell: string;
  source_row: number;
  label: string;
  assigned_section_code: string;
}

export interface HyperlinkOnlyReportEntry {
  source_cell: string;
  source_row: number;
  display_text: string | null;
  hyperlink: string;
}

export interface ImportQualityReport {
  rows: number;
  sections: number;
  narratives: number;
  mediaRefs: number;
  distinctAssets: number;
  missingMedia: MissingMediaReportEntry[];
  surveyPromptsUnanswered: SurveyPromptUnansweredEntry[];
  duplicateRefs: DuplicateRefReportEntry[];
  invalidUrls: InvalidUrlReportEntry[];
  unknownGroups: UnknownGroupReportEntry[];
  hyperlinkOnly: HyperlinkOnlyReportEntry[];
}

export interface ParsedWorkbook {
  profile: WorkImportProfile;
  sheetName: string;
  items: ParsedImportItem[];
  issues: string[];
  qualityReport: ImportQualityReport;
}

export interface MergeRange {
  top: number;
  left: number;
  bottom: number;
  right: number;
  masterAddress: string;
}

export interface RawCellContent {
  text: string | null;
  hyperlink: string | null;
  address: string;
  column: string;
  row: number;
  merge: MergeRange | null;
  isMergeMaster: boolean;
}

export interface GroupMappingResult {
  sectionCode: string;
  sectionType: WorkSectionType;
  isUnknown: boolean;
  isCoverRole: boolean;
}

export interface SubsectionMappingResult {
  codeSuffix: string;
  sectionType: WorkSectionType;
  isKnown: boolean;
}

export interface ExtractedMediaRef {
  external_ref: string;
  external_kind: MediaExternalKind;
  external_key: string | null;
  availability: MediaAvailability;
  link_origin: SourceLinkOrigin;
  url_index: number;
  source_cell: string;
  cell_address: string;
}

export interface MediaCellExtraction {
  refs: ExtractedMediaRef[];
  invalidUrls: Array<{ raw_value: string; reason: string }>;
  hyperlinkOnly: Array<{ display_text: string | null; hyperlink: string }>;
}

const CELL_RANGE_REGEX = /^([A-Z]{1,3})([0-9]{1,6}):([A-Z]{1,3})([0-9]{1,6})$/;
const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F-\u009F]/;
const URL_SCHEME_REGEX = /[a-zA-Z][a-zA-Z0-9+.-]*:/;
const DRIVE_FILE_PATH_REGEX = /\/file\/d\/([A-Za-z0-9_-]{4,})(?:\/|$)/i;
const DRIVE_ID_VALUE_REGEX = /^[A-Za-z0-9_-]{4,}$/;

export function colLetterToNumber(letters: string): number {
  let num = 0;
  for (let i = 0; i < letters.length; i += 1) {
    num = num * 26 + (letters.charCodeAt(i) - 64);
  }
  return num;
}

export function normalizeCellText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .normalize('NFC')
    .trim();
}

function stripLeadingListPrefix(normLabel: string): string {
  return normLabel.replace(/^(?:[ivxlcdm]+|\d+)\s*[.):-]\s*/i, '').trim();
}

export function mapGroupLabel(
  rawLabel: string,
  unknownRegistry: Map<string, string>,
): GroupMappingResult {
  const norm = stripLeadingListPrefix(normalizeNameKey(rawLabel));

  if (norm === 'gioi thieu chung' || norm === 'gia tri van hoa lich su') {
    return {
      sectionCode: 'GT',
      sectionType: 'general_intro',
      isUnknown: false,
      isCoverRole: false,
    };
  }
  if (norm === 'anh dai dien') {
    return {
      sectionCode: 'GT',
      sectionType: 'general_intro',
      isUnknown: false,
      isCoverRole: true,
    };
  }
  if (norm === 'khuon vien cong trinh' || norm === 'khuon vien') {
    return {
      sectionCode: 'KV',
      sectionType: 'courtyard',
      isUnknown: false,
      isCoverRole: false,
    };
  }
  if (norm === 'cong trinh') {
    return {
      sectionCode: 'CT',
      sectionType: 'building',
      isUnknown: false,
      isCoverRole: false,
    };
  }
  if (norm === 'khong gian ben trong') {
    return {
      sectionCode: 'KG',
      sectionType: 'interior',
      isUnknown: false,
      isCoverRole: false,
    };
  }
  if (norm === 'chi tiet') {
    return {
      sectionCode: 'CTI',
      sectionType: 'detail',
      isUnknown: false,
      isCoverRole: false,
    };
  }

  const existingCode = unknownRegistry.get(norm);
  if (existingCode) {
    return {
      sectionCode: existingCode,
      sectionType: 'other',
      isUnknown: true,
      isCoverRole: false,
    };
  }
  const nextCode = `OTHER_${unknownRegistry.size + 1}`;
  unknownRegistry.set(norm, nextCode);
  return {
    sectionCode: nextCode,
    sectionType: 'other',
    isUnknown: true,
    isCoverRole: false,
  };
}

export function mapSubsectionLabel(rawLabel: string): SubsectionMappingResult {
  const norm = stripLeadingListPrefix(normalizeNameKey(rawLabel));
  if (norm === 'mai') {
    return { codeSuffix: 'MAI', sectionType: 'roof', isKnown: true };
  }
  if (
    norm === 'bo khung ket cau, cot' ||
    norm === 'bo khung ket cau cot' ||
    norm === 'bo khung ket cau' ||
    norm === 'bo khung, cot'
  ) {
    return { codeSuffix: 'KHUNG', sectionType: 'frame', isKnown: true };
  }
  if (norm === 'hien, tam cap' || norm === 'hien tam cap' || norm === 'hien') {
    return { codeSuffix: 'HIEN', sectionType: 'porch', isKnown: true };
  }

  const asciiSlug = norm
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase()
    .slice(0, 24);

  return {
    codeSuffix: asciiSlug || 'SUB',
    sectionType: 'other',
    isKnown: false,
  };
}

export function buildChildSectionCode(
  parentCode: string,
  suffix: string,
  usedCodes: Set<string>,
): string {
  const base = `${parentCode}_${suffix}`.slice(0, 36);
  if (!usedCodes.has(base)) {
    usedCodes.add(base);
    return base;
  }
  let idx = 2;
  while (true) {
    const candidate = `${base.slice(0, 35)}_${idx}`;
    if (!usedCodes.has(candidate)) {
      usedCodes.add(candidate);
      return candidate;
    }
    idx += 1;
  }
}

export async function loadWorksheetSafely(
  buffer: Buffer,
  options: ParseWorkbookOptions,
): Promise<ExcelJS.Worksheet> {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new WorkbookParseError(400, 'Tệp Excel (.xlsx) rỗng.', 'empty_file');
  }
  if (buffer.length > MAX_IMPORT_FILE_BYTES) {
    throw new WorkbookParseError(
      413,
      'Dung lượng tệp vượt quá giới hạn cho phép (tối đa 10 MB).',
      'file_too_large',
      { byteLength: buffer.length, maxBytes: MAX_IMPORT_FILE_BYTES },
    );
  }

  // Reuse Module 4.2 ZIP/XLSX safety inspection (entry count, traversal, macro, zip bomb, size)
  await inspectXlsxZipSafety(buffer);

  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  } catch {
    throw new WorkbookParseError(
      400,
      'Không thể đọc tệp Excel (.xlsx). Vui lòng kiểm tra lại định dạng tệp.',
      'invalid_xlsx',
    );
  }

  const requestedSheet = options.sheet.normalize('NFC');
  let worksheet = workbook.getWorksheet(requestedSheet);
  if (!worksheet) {
    // Fallback NFC match on worksheet names in case XML stored NFD
    worksheet = workbook.worksheets.find((ws) => ws.name.normalize('NFC') === requestedSheet);
  }
  if (!worksheet) {
    throw new WorkbookParseError(
      400,
      `Không tìm thấy sheet "${options.sheet}" trong workbook.`,
      'sheet_not_found',
      {
        requestedSheet: options.sheet,
        availableSheets: workbook.worksheets.map((ws) => ws.name),
      },
    );
  }

  if (worksheet.rowCount > MAX_IMPORT_ROWS) {
    throw new WorkbookParseError(
      400,
      `Số dòng trong sheet vượt quá giới hạn tối đa ${MAX_IMPORT_ROWS} dòng.`,
      'too_many_rows',
      { rowCount: worksheet.rowCount, maxRows: MAX_IMPORT_ROWS },
    );
  }

  return worksheet;
}

export function extractWorksheetMerges(worksheet: ExcelJS.Worksheet): MergeRange[] {
  const model = worksheet.model as { merges?: string[] } | undefined;
  const rawMerges = Array.isArray(model?.merges) ? model.merges : [];
  const ranges: MergeRange[] = [];

  for (const ref of rawMerges) {
    const match = CELL_RANGE_REGEX.exec(ref.trim().toUpperCase());
    if (!match) continue;
    const left = colLetterToNumber(match[1]);
    const top = Number.parseInt(match[2], 10);
    const right = colLetterToNumber(match[3]);
    const bottom = Number.parseInt(match[4], 10);
    ranges.push({
      top: Math.min(top, bottom),
      left: Math.min(left, right),
      bottom: Math.max(top, bottom),
      right: Math.max(left, right),
      masterAddress: `${match[1]}${top}`,
    });
  }

  return ranges;
}

export function findMergeRange(
  merges: readonly MergeRange[],
  row: number,
  col: number,
): MergeRange | null {
  for (const range of merges) {
    if (row >= range.top && row <= range.bottom && col >= range.left && col <= range.right) {
      return range;
    }
  }
  return null;
}

function extractTextFromUnknown(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object') {
    if ('richText' in val && Array.isArray((val as { richText: unknown[] }).richText)) {
      return (val as { richText: Array<{ text?: string }> }).richText
        .map((part) => part.text ?? '')
        .join('');
    }
    if ('text' in val) {
      return extractTextFromUnknown((val as { text?: unknown }).text);
    }
    if ('result' in val) {
      return extractTextFromUnknown((val as { result?: unknown }).result);
    }
  }
  return String(val);
}

function extractDirectCellTextAndHyperlink(cell: ExcelJS.Cell): {
  text: string | null;
  hyperlink: string | null;
} {
  const val = cell.value;
  let text: string | null = null;
  let hyperlink: string | null = null;

  if (val !== null && val !== undefined) {
    if (typeof val === 'object' && !(val instanceof Date) && 'hyperlink' in val) {
      const hlObj = val as { text?: unknown; hyperlink?: unknown };
      if (typeof hlObj.hyperlink === 'string' && hlObj.hyperlink.length > 0) {
        hyperlink = hlObj.hyperlink;
      }
      text = extractTextFromUnknown(hlObj.text);
    } else {
      text = extractTextFromUnknown(val);
    }
  }

  if (!hyperlink && typeof cell.hyperlink === 'string' && cell.hyperlink.length > 0) {
    hyperlink = cell.hyperlink;
  }

  // Decode OOXML escaped C0/DEL control chars (_x0000_ .. _x001F_, _x007F_) so control-char checks detect them
  const decodeOoxmlControlEscapes = (value: string): string =>
    value.replace(/_x00([01][0-9a-fA-F]|7[fF])_/g, (_m, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );

  if (text !== null) {
    text = decodeOoxmlControlEscapes(text);
  }
  if (hyperlink !== null) {
    hyperlink = decodeOoxmlControlEscapes(hyperlink);
  }

  return { text, hyperlink };
}

export function readMergedCell(
  worksheet: ExcelJS.Worksheet,
  merges: readonly MergeRange[],
  row: number,
  col: number,
): RawCellContent {
  const colLetter = colNumberToLetter(col);
  const merge = findMergeRange(merges, row, col);
  const targetRow = merge ? merge.top : row;
  const targetCol = merge ? merge.left : col;
  const targetCell = worksheet.getRow(targetRow).getCell(targetCol);
  const { text, hyperlink } = extractDirectCellTextAndHyperlink(targetCell);

  return {
    text,
    hyperlink,
    address: merge ? merge.masterAddress : `${colLetter}${row}`,
    column: colNumberToLetter(targetCol),
    row: targetRow,
    merge,
    isMergeMaster: !merge || (row === merge.top && col === merge.left),
  };
}

export function normalizeUrlAndDriveKey(rawUrl: string):
  | { ok: true; external_ref: string; external_kind: 'drive_url' | 'url'; external_key: string }
  | { ok: false; reason: string } {
  if (CONTROL_CHAR_REGEX.test(rawUrl)) {
    return { ok: false, reason: 'control_characters' };
  }

  const trimmed = rawUrl.normalize('NFC').trim();
  if (!trimmed) {
    return { ok: false, reason: 'empty_url' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'malformed_url' };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') {
    return { ok: false, reason: 'unsupported_scheme' };
  }
  if (!parsed.hostname) {
    return { ok: false, reason: 'missing_host' };
  }

  const host = parsed.hostname.toLowerCase();
  if (host === 'drive.google.com' || host === 'docs.google.com') {
    const pathMatch = DRIVE_FILE_PATH_REGEX.exec(parsed.pathname);
    if (pathMatch) {
      return {
        ok: true,
        external_ref: trimmed,
        external_kind: 'drive_url',
        external_key: `gdrive:${pathMatch[1]}`,
      };
    }
    const idParam = parsed.searchParams.get('id');
    if (idParam && DRIVE_ID_VALUE_REGEX.test(idParam)) {
      return {
        ok: true,
        external_ref: trimmed,
        external_kind: 'drive_url',
        external_key: `gdrive:${idParam}`,
      };
    }
    return {
      ok: true,
      external_ref: trimmed,
      external_kind: 'drive_url',
      external_key: parsed.toString(),
    };
  }

  return {
    ok: true,
    external_ref: trimmed,
    external_kind: 'url',
    external_key: parsed.toString(),
  };
}

function formatRefSourceCell(cellAddress: string, urlIndex: number): string {
  return urlIndex === 1 ? cellAddress : `${cellAddress}#${urlIndex}`;
}

export function extractMediaRefsFromCell(
  rawText: string | null,
  rawHyperlink: string | null,
  cellAddress: string,
): MediaCellExtraction {
  const refs: ExtractedMediaRef[] = [];
  const invalidUrls: Array<{ raw_value: string; reason: string }> = [];
  const hyperlinkOnly: Array<{ display_text: string | null; hyperlink: string }> = [];

  const textUrlKeys = new Set<string>();
  const textRawTokens = new Set<string>();
  let nextIndex = 1;

  if (rawText !== null) {
    const segments = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split(/[\n;]+/);
    for (const seg of segments) {
      const trimmedSeg = seg.trim();
      if (!trimmedSeg) continue;

      if (URL_SCHEME_REGEX.test(trimmedSeg)) {
        // Segment contains one or more URLs; split on spaces/tabs (preserving non-space control chars for detection)
        const tokens = trimmedSeg.split(/[ \t]+/).filter((t) => t.length > 0);
        for (const token of tokens) {
          const checked = normalizeUrlAndDriveKey(token);
          if (!checked.ok) {
            invalidUrls.push({ raw_value: token, reason: checked.reason });
            continue;
          }
          const urlIndex = nextIndex;
          nextIndex += 1;
          textUrlKeys.add(checked.external_key);
          textRawTokens.add(checked.external_ref);
          refs.push({
            external_ref: checked.external_ref,
            external_kind: checked.external_kind,
            external_key: checked.external_key,
            availability: 'external_unverified',
            link_origin: 'cell_text',
            url_index: urlIndex,
            source_cell: formatRefSourceCell(cellAddress, urlIndex),
            cell_address: cellAddress,
          });
        }
      } else {
        if (CONTROL_CHAR_REGEX.test(trimmedSeg)) {
          invalidUrls.push({ raw_value: trimmedSeg, reason: 'control_characters' });
          continue;
        }
        const normalizedFilename = trimmedSeg.normalize('NFC');
        const urlIndex = nextIndex;
        nextIndex += 1;
        textRawTokens.add(normalizedFilename);
        refs.push({
          external_ref: normalizedFilename,
          external_kind: 'filename',
          external_key: null,
          availability: 'missing',
          link_origin: 'cell_text',
          url_index: urlIndex,
          source_cell: formatRefSourceCell(cellAddress, urlIndex),
          cell_address: cellAddress,
        });
      }
    }
  }

  if (rawHyperlink !== null && rawHyperlink.trim().length > 0) {
    const checked = normalizeUrlAndDriveKey(rawHyperlink);
    if (!checked.ok) {
      invalidUrls.push({ raw_value: rawHyperlink.trim(), reason: checked.reason });
    } else {
      const alreadyInText =
        textUrlKeys.has(checked.external_key) || textRawTokens.has(checked.external_ref);
      if (!alreadyInText) {
        const urlIndex = nextIndex;
        nextIndex += 1;
        const sourceCell = formatRefSourceCell(cellAddress, urlIndex);
        refs.push({
          external_ref: checked.external_ref,
          external_kind: checked.external_kind,
          external_key: checked.external_key,
          availability: 'external_unverified',
          link_origin: 'hyperlink',
          url_index: urlIndex,
          source_cell: sourceCell,
          cell_address: cellAddress,
        });
        hyperlinkOnly.push({
          display_text: rawText !== null ? normalizeCellText(rawText) || null : null,
          hyperlink: checked.external_ref,
        });
      }
    }
  }

  return { refs, invalidUrls, hyperlinkOnly };
}

export function inferRoleAndSuggestedMediaType(
  caption: string | null,
  sectionCode: string | null,
  isCoverRole: boolean,
): {
  role: WorkMediaLinkRole;
  suggestedMediaType: MediaAssetType;
  needsTypeConfirmation: boolean;
} {
  if (isCoverRole) {
    return { role: 'cover', suggestedMediaType: 'IMAGE', needsTypeConfirmation: false };
  }
  const normCap = caption ? normalizeNameKey(caption) : '';
  if (normCap.includes('ban ve mat cat') || normCap.includes('mat cat')) {
    return { role: 'section_drawing', suggestedMediaType: 'DRAWING', needsTypeConfirmation: true };
  }
  if (normCap.includes('ban ve mat bang') || normCap.includes('ban ve')) {
    return { role: 'plan', suggestedMediaType: 'DRAWING', needsTypeConfirmation: true };
  }
  if (normCap.includes('panorama') || normCap.includes('360')) {
    return { role: 'panorama', suggestedMediaType: 'PANORAMA_360', needsTypeConfirmation: true };
  }
  if (sectionCode === 'CTI' || sectionCode?.startsWith('CTI_')) {
    return { role: 'detail', suggestedMediaType: 'IMAGE', needsTypeConfirmation: false };
  }
  return { role: 'gallery', suggestedMediaType: 'IMAGE', needsTypeConfirmation: false };
}

export function createEmptyQualityReport(): ImportQualityReport {
  return {
    rows: 0,
    sections: 0,
    narratives: 0,
    mediaRefs: 0,
    distinctAssets: 0,
    missingMedia: [],
    surveyPromptsUnanswered: [],
    duplicateRefs: [],
    invalidUrls: [],
    unknownGroups: [],
    hyperlinkOnly: [],
  };
}

export function isPhotoFlagX(rawText: string | null): boolean {
  if (!rawText) return false;
  const cleaned = normalizeCellText(rawText).toLowerCase();
  return cleaned === 'x' || cleaned === '✓' || cleaned === '✔';
}
