import type { Writable } from 'node:stream';
import ExcelJS from 'exceljs';
import type { Pool } from 'pg';
import {
  buildAttributeColumnSpecs,
  RESOURCE_GROUP_LABELS,
  type ImportColumnSpec,
} from '../resourceImport/fieldSpec.js';
import { colNumberToLetter } from '../resourceImport/templateWorkbook.js';
import {
  buildResourceListQuery,
  deriveNature,
  ENTITY_JOINS_SQL,
  extractLinkedEntity,
  fetchCategoriesForResources,
  fetchCountsForResources,
  RESOURCE_SELECT_COLUMNS,
  type BuiltResourceListQuery,
  type JoinedResourceRow,
  type ListResourcesFilters,
} from '../resources/resourceService.js';
import type {
  LinkedEntityType,
  ResourceSourceType,
  ResourceStatus,
} from '../resources/resourceTypes.js';
import { loadResourceCategoryLookup } from '../survey/resourceCategories.js';
import { SurveyHttpError } from '../survey/surveyCommon.js';

export const DEFAULT_MAX_EXPORT_ROWS = 5_000;
const EXPORT_CHUNK_SIZE = 1_000;
export const VIETNAM_UTC_OFFSET_MS = 7 * 60 * 60 * 1000; // Asia/Ho_Chi_Minh (UTC+7, no DST)
export const VIETNAM_TIMEZONE_LABEL = 'Giờ Việt Nam (UTC+7)';

export const EXPORT_SHEET_NAMES = {
  RESOURCES: 'Tài nguyên',
  CONDITIONS: 'Điều kiện xuất',
  CATEGORIES: 'Danh mục',
} as const;

export const RESOURCE_STATUS_LABELS: Readonly<Record<ResourceStatus, string>> = {
  draft: 'Hồ sơ mới',
  pending_review: 'Chờ kiểm tra',
  verified: 'Đã xác minh',
  archived: 'Lưu trữ',
};

export const RESOURCE_SOURCE_TYPE_LABELS: Readonly<Record<ResourceSourceType, string>> = {
  manual: 'Tạo thủ công',
  linked_entity: 'Liên kết dữ liệu có sẵn',
  import: 'Nhập từ tệp',
};

export const LINKED_ENTITY_TYPE_LABELS: Readonly<Record<LinkedEntityType, string>> = {
  site: 'Điểm bản đồ',
  heritage_building: 'Công trình di sản',
  decorative_art: 'Mỹ thuật & hiện vật',
  intangible: 'Di sản phi vật thể',
  craft_product: 'Sản phẩm làng nghề',
};

const SORT_LABELS: Readonly<Record<'name' | 'updated_at' | 'code', string>> = {
  name: 'Tên tài nguyên',
  updated_at: 'Thời điểm cập nhật',
  code: 'Mã tài nguyên',
};

const FORMULA_INJECTION_REGEX = /^[=+\-@\t\r]/;

/**
 * Prevents spreadsheet formula injection (CSV/Excel injection):
 * any string cell starting with =, +, -, @, \t, or \r is prefixed with a single quote (').
 */
export function guardFormulaCell(value: string | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (FORMULA_INJECTION_REGEX.test(value)) {
    return `'${value}`;
  }
  return value;
}

/**
 * Converts a UTC instant into a Date whose UTC wall-clock fields match Vietnam local time
 * (Asia/Ho_Chi_Minh, UTC+7, no DST). Excel has no timezone concept and ExcelJS serializes
 * Date values using their UTC timestamp, so shifting by +7h ensures Vietnamese readers see
 * exact Vietnam wall-clock time (e.g. 2026-11-27T10:29:12Z -> 27/11/2026 17:29).
 */
export function toVietnamExcelDate(input: Date | string): Date {
  const instant = input instanceof Date ? input : new Date(input);
  return new Date(instant.getTime() + VIETNAM_UTC_OFFSET_MS);
}

export function formatExportFilename(now: Date = new Date()): string {
  const vn = toVietnamExcelDate(now);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const yyyy = vn.getUTCFullYear();
  const mm = pad2(vn.getUTCMonth() + 1);
  const dd = pad2(vn.getUTCDate());
  const hh = pad2(vn.getUTCHours());
  const min = pad2(vn.getUTCMinutes());
  return `tai-nguyen-du-lich-${yyyy}${mm}${dd}-${hh}${min}.xlsx`;
}

function formatAttributeCellValue(
  spec: ImportColumnSpec,
  rawValue: unknown,
): string | number | null {
  if (rawValue === null || rawValue === undefined || rawValue === '') {
    return null;
  }

  if (spec.type === 'boolean') {
    if (rawValue === true) return 'Có';
    if (rawValue === false) return 'Không';
    return guardFormulaCell(String(rawValue));
  }

  if (spec.type === 'integer' || spec.type === 'decimal' || spec.type === 'year') {
    if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
      return rawValue;
    }
    const parsed = Number(rawValue);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
    return guardFormulaCell(String(rawValue));
  }

  const labelByValue = new Map(spec.allowedValues.map((opt) => [opt.value, opt.label]));

  if (spec.type === 'single') {
    const str = String(rawValue);
    return guardFormulaCell(labelByValue.get(str) ?? str);
  }

  if (spec.type === 'multi') {
    if (Array.isArray(rawValue)) {
      const rendered = rawValue
        .map((item) => {
          const str = String(item);
          return labelByValue.get(str) ?? str;
        })
        .join('; ');
      return guardFormulaCell(rendered);
    }
    return guardFormulaCell(String(rawValue));
  }

  return guardFormulaCell(String(rawValue));
}

export interface PreparedResourceExport {
  query: BuiltResourceListQuery;
  total: number;
  filename: string;
  exportedAt: Date;
  attrSpecs: ImportColumnSpec[];
}

export interface ResourceExportOptions {
  maxRows?: number;
  now?: Date;
}

/**
 * Validates filters and checks total matching count BEFORE streaming HTTP headers/body.
 * Rejects with 413 `export_too_large` if total exceeds `maxRows` (default 5,000).
 */
export async function prepareResourceExport(
  pool: Pool,
  filters: ListResourcesFilters,
  options?: ResourceExportOptions,
): Promise<PreparedResourceExport> {
  const maxRows = options?.maxRows ?? DEFAULT_MAX_EXPORT_ROWS;
  const exportedAt = options?.now ?? new Date();
  const query = await buildResourceListQuery(pool, filters);

  let total = 0;
  if (!query.empty) {
    const countFromJoins = query.needsEntityJoinsForCount ? ENTITY_JOINS_SQL : '';
    const countRes = await pool.query<{ total: number }>(
      `${query.cteSql}
       SELECT COUNT(*)::int AS total
         FROM tourism_resources r
         ${countFromJoins}
         ${query.natureJoinSql}
         ${query.whereSql}`,
      query.params,
    );
    total = countRes.rows[0]?.total ?? 0;
  }

  if (total > maxRows) {
    throw new SurveyHttpError(
      413,
      `Số lượng tài nguyên cần xuất (${total.toLocaleString('vi-VN')} dòng) vượt quá giới hạn tối đa ${maxRows.toLocaleString('vi-VN')} dòng. Vui lòng thu hẹp bộ lọc (theo làng, nhóm, danh mục hoặc khoảng ngày cập nhật) rồi thử lại.`,
      {
        code: 'export_too_large',
        details: { total, maxRows },
      },
    );
  }

  const attrSpecs = query.resolvedGroup ? buildAttributeColumnSpecs(query.resolvedGroup) : [];

  return {
    query,
    total,
    filename: formatExportFilename(exportedAt),
    exportedAt,
    attrSpecs,
  };
}

interface ExportColumnDef {
  header: string;
  width: number;
  isText?: boolean;
  isCoord?: boolean;
  isDate?: boolean;
  isWrap?: boolean;
  isInteger?: boolean;
}

const BASE_COLUMNS: readonly ExportColumnDef[] = [
  { header: 'Mã tài nguyên', width: 15, isText: true },
  { header: 'Tên tài nguyên', width: 32, isWrap: true },
  { header: 'Nhóm tài nguyên', width: 26 },
  { header: 'Văn hoá / Tự nhiên', width: 18 },
  { header: 'Làng', width: 22 },
  { header: 'Danh mục chính (mã)', width: 18, isText: true },
  { header: 'Danh mục chính (tên)', width: 30, isWrap: true },
  { header: 'Danh mục phụ', width: 32, isText: true, isWrap: true },
  { header: 'Mô tả ngắn', width: 36, isWrap: true },
  { header: 'Mô tả chi tiết', width: 44, isWrap: true },
  { header: 'Địa chỉ', width: 32, isWrap: true },
  { header: 'Vĩ độ', width: 14, isCoord: true },
  { header: 'Kinh độ', width: 14, isCoord: true },
  { header: 'Trạng thái', width: 16 },
  { header: 'Loại nguồn', width: 22 },
  { header: 'Tên nguồn', width: 26, isWrap: true },
  { header: 'Mã tham chiếu ngoài', width: 22, isText: true },
  { header: 'Liên kết dữ liệu gốc', width: 22 },
  { header: 'Số hồ sơ khảo sát liên kết', width: 16, isInteger: true },
  { header: 'Số ảnh / minh chứng', width: 16, isInteger: true },
  { header: 'Cập nhật lúc (giờ Việt Nam)', width: 26, isDate: true },
];

/**
 * Streams a 3-sheet Excel workbook (`Tài nguyên`, `Điều kiện xuất`, `Danh mục`)
 * directly into `outputStream` using ExcelJS streaming `WorkbookWriter`.
 */
export async function streamResourceExportWorkbook(
  pool: Pool,
  prepared: PreparedResourceExport,
  outputStream: Writable,
): Promise<void> {
  const catLookup = await loadResourceCategoryLookup(pool);
  const { query, total, exportedAt, attrSpecs } = prepared;

  const allColumns: ExportColumnDef[] = [
    ...BASE_COLUMNS,
    ...attrSpecs.map((spec) => ({
      header: spec.label,
      width: Math.min(Math.max(spec.label.length + 4, 18), 36),
      isWrap: spec.type === 'textarea' || spec.type === 'text' || spec.type === 'multi',
      isText: spec.type === 'text' || spec.type === 'textarea',
    })),
  ];

  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: outputStream,
    useStyles: true,
    useSharedStrings: false,
  });
  wb.creator = 'Hệ thống quản lý tài nguyên du lịch';
  wb.created = toVietnamExcelDate(exportedAt);

  // =========================================================================
  // Sheet 1: Tài nguyên
  // =========================================================================
  const dataSheet = wb.addWorksheet(EXPORT_SHEET_NAMES.RESOURCES, {
    views: [{ state: 'frozen', ySplit: 3 }],
  });

  dataSheet.columns = allColumns.map((col, idx) => ({
    key: `c${idx + 1}`,
    width: col.width,
  }));

  const lastColLetter = colNumberToLetter(allColumns.length);

  // Row 1: merged title row
  const titleText = query.resolvedGroup
    ? `DANH SÁCH TÀI NGUYÊN DU LỊCH — ${RESOURCE_GROUP_LABELS[query.resolvedGroup].toUpperCase()}`
    : 'DANH SÁCH TÀI NGUYÊN DU LỊCH';
  const row1 = dataSheet.addRow([titleText]);
  row1.height = 30;
  const titleCell = row1.getCell(1);
  titleCell.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  dataSheet.mergeCells(`A1:${lastColLetter}1`);
  row1.commit();

  // Row 2: summary subtitle
  const row2 = dataSheet.addRow([
    `Tổng số tài nguyên xuất: ${total} · Không bao gồm dữ liệu nội bộ/nhạy cảm`,
  ]);
  row2.height = 20;
  row2.getCell(1).font = { italic: true, size: 10, color: { argb: 'FF475569' } };
  dataSheet.mergeCells(`A2:${lastColLetter}2`);
  row2.commit();

  // Row 3: header row
  const headerRow = dataSheet.addRow(allColumns.map((c) => c.header));
  headerRow.height = 30;
  allColumns.forEach((_col, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
    cell.alignment = { wrapText: true, vertical: 'middle', horizontal: 'left' };
  });
  headerRow.commit();

  dataSheet.autoFilter = {
    from: { row: 3, column: 1 },
    to: { row: 3, column: allColumns.length },
  };

  // Track used categories for Sheet 3 (`Danh mục`)
  const usedPrimaryCounts = new Map<string, number>();
  const usedSecondaryCounts = new Map<string, number>();

  if (!query.empty && total > 0) {
    for (let offset = 0; offset < total; offset += EXPORT_CHUNK_SIZE) {
      const chunkParams = [...query.params, EXPORT_CHUNK_SIZE, offset];
      const rowsRes = await pool.query<JoinedResourceRow>(
        `${query.cteSql}
         SELECT ${RESOURCE_SELECT_COLUMNS}
           FROM tourism_resources r
           ${ENTITY_JOINS_SQL}
           ${query.natureJoinSql}
           ${query.whereSql}
          ORDER BY ${query.orderBySql}
          LIMIT $${chunkParams.length - 1}
         OFFSET $${chunkParams.length}`,
        chunkParams,
      );

      if (rowsRes.rows.length === 0) break;

      const ids = rowsRes.rows.map((r) => r.id);
      const [categoriesByResource, counts] = await Promise.all([
        fetchCategoriesForResources(pool, ids, catLookup),
        fetchCountsForResources(pool, ids),
      ]);

      for (const dbRow of rowsRes.rows) {
        const categories = categoriesByResource.get(dbRow.id) ?? { primary: null, secondary: [] };
        const primary = categories.primary;
        const secondary = categories.secondary;

        if (primary) {
          usedPrimaryCounts.set(primary.code, (usedPrimaryCounts.get(primary.code) ?? 0) + 1);
        }
        for (const sec of secondary) {
          usedSecondaryCounts.set(sec.code, (usedSecondaryCounts.get(sec.code) ?? 0) + 1);
        }

        const nature = deriveNature(dbRow.resource_group, primary?.code ?? null, catLookup.byCode);
        const linked = extractLinkedEntity(dbRow);
        const surveyCount = counts.surveyCounts.get(dbRow.id) ?? 0;
        const mediaCount = counts.mediaCounts.get(dbRow.id) ?? 0;

        const baseValues: Array<string | number | Date | null> = [
          guardFormulaCell(dbRow.code),
          guardFormulaCell(dbRow.effective_name ?? ''),
          RESOURCE_GROUP_LABELS[dbRow.resource_group],
          nature === 'nature' ? 'Tự nhiên' : 'Văn hoá',
          guardFormulaCell(dbRow.village_name),
          primary ? guardFormulaCell(primary.code) : '',
          primary ? guardFormulaCell(primary.name) : '',
          secondary.length > 0
            ? guardFormulaCell(secondary.map((s) => `${s.code} – ${s.name}`).join('; '))
            : '',
          guardFormulaCell(dbRow.effective_short_description),
          guardFormulaCell(dbRow.effective_description),
          guardFormulaCell(dbRow.effective_address_text),
          dbRow.effective_lat !== null ? Number(dbRow.effective_lat) : null,
          dbRow.effective_lng !== null ? Number(dbRow.effective_lng) : null,
          RESOURCE_STATUS_LABELS[dbRow.status],
          RESOURCE_SOURCE_TYPE_LABELS[dbRow.source_type],
          guardFormulaCell(dbRow.source_name),
          guardFormulaCell(dbRow.external_ref),
          linked ? LINKED_ENTITY_TYPE_LABELS[linked.type] : '',
          surveyCount,
          mediaCount,
          toVietnamExcelDate(dbRow.updated_at),
        ];

        // Only read allowed non-restricted attributes when group filter is active
        const attrs = dbRow.attributes ?? {};
        for (const spec of attrSpecs) {
          const fieldKey = spec.attrFieldKey!;
          baseValues.push(formatAttributeCellValue(spec, attrs[fieldKey]));
        }

        const excelRow = dataSheet.addRow(baseValues);
        allColumns.forEach((col, idx) => {
          const cell = excelRow.getCell(idx + 1);
          if (col.isText) {
            cell.numFmt = '@';
          } else if (col.isCoord) {
            cell.numFmt = '0.000000';
          } else if (col.isDate) {
            cell.numFmt = 'dd/mm/yyyy hh:mm';
          } else if (col.isInteger) {
            cell.numFmt = '0';
          }
          if (col.isWrap) {
            cell.alignment = { wrapText: true, vertical: 'top' };
          } else {
            cell.alignment = { vertical: 'top' };
          }
        });
        excelRow.commit();
      }
    }
  }

  dataSheet.commit();

  // =========================================================================
  // Sheet 2: Điều kiện xuất
  // =========================================================================
  const condSheet = wb.addWorksheet(EXPORT_SHEET_NAMES.CONDITIONS);
  condSheet.columns = [
    { key: 'label', width: 32 },
    { key: 'value', width: 76 },
  ];

  const condTitleRow = condSheet.addRow(['THÔNG TIN & ĐIỀU KIỆN XUẤT DỮ LIỆU']);
  condTitleRow.height = 28;
  condTitleRow.getCell(1).font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
  condTitleRow.getCell(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E3A5F' },
  };
  condTitleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  condSheet.mergeCells('A1:B1');
  condTitleRow.commit();

  const catNode = query.resolvedCategoryCode
    ? catLookup.byCode.get(query.resolvedCategoryCode)
    : undefined;
  const catLabel = query.resolvedCategoryCode
    ? catNode
      ? `${catNode.code} – ${catNode.name}`
      : query.resolvedCategoryCode
    : '(Tất cả)';

  const conditions: Array<{ label: string; value: string | number | Date; isDate?: boolean }> = [
    { label: 'Thời điểm xuất', value: toVietnamExcelDate(exportedAt), isDate: true },
    { label: 'Múi giờ', value: VIETNAM_TIMEZONE_LABEL },
    { label: 'Tổng số tài nguyên xuất', value: total },
    { label: 'Từ khoá tìm kiếm', value: query.resolvedQ ? guardFormulaCell(query.resolvedQ) : '(Tất cả)' },
    {
      label: 'Làng',
      value: query.resolvedVillage ? guardFormulaCell(query.resolvedVillage.name) : '(Tất cả)',
    },
    {
      label: 'Nhóm tài nguyên',
      value: query.resolvedGroup ? RESOURCE_GROUP_LABELS[query.resolvedGroup] : '(Tất cả)',
    },
    { label: 'Danh mục / nhánh lọc', value: guardFormulaCell(catLabel) },
    {
      label: 'Tính chất (Văn hoá / Tự nhiên)',
      value:
        query.resolvedNature === 'culture'
          ? 'Văn hoá'
          : query.resolvedNature === 'nature'
            ? 'Tự nhiên'
            : '(Tất cả)',
    },
    {
      label: 'Trạng thái',
      value: query.resolvedStatus ? RESOURCE_STATUS_LABELS[query.resolvedStatus] : '(Tất cả)',
    },
    {
      label: 'Liên kết dữ liệu gốc',
      value:
        query.resolvedLinked === true
          ? 'Có liên kết'
          : query.resolvedLinked === false
            ? 'Độc lập'
            : '(Tất cả)',
    },
    { label: 'Cập nhật từ', value: query.resolvedUpdatedFrom ?? '(Không giới hạn)' },
    { label: 'Cập nhật đến', value: query.resolvedUpdatedTo ?? '(Không giới hạn)' },
    {
      label: 'Sắp xếp',
      value: `${SORT_LABELS[query.sortKey]} (${query.orderKey === 'asc' ? 'Tăng dần' : 'Giảm dần'})`,
    },
    {
      label: 'Ghi chú bảo mật',
      value:
        'Tệp xuất không chứa dữ liệu nội bộ nhạy cảm (doanh thu nội bộ sản phẩm nghề, thông tin liên hệ người đóng góp khảo sát và các trường hạn chế).',
    },
  ];

  for (const item of conditions) {
    const r = condSheet.addRow([item.label, item.value]);
    r.getCell(1).font = { bold: true, color: { argb: 'FF1E3A5F' } };
    r.getCell(1).alignment = { vertical: 'top', wrapText: true };
    r.getCell(2).alignment = { vertical: 'top', wrapText: true };
    if (item.isDate) {
      r.getCell(2).numFmt = 'dd/mm/yyyy hh:mm';
    }
    r.commit();
  }

  condSheet.commit();

  // =========================================================================
  // Sheet 3: Danh mục (categories used in exported resources)
  // =========================================================================
  const catSheet = wb.addWorksheet(EXPORT_SHEET_NAMES.CATEGORIES, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  catSheet.columns = [
    { key: 'code', width: 16 },
    { key: 'name', width: 36 },
    { key: 'path', width: 58 },
    { key: 'primaryCount', width: 24 },
    { key: 'secondaryCount', width: 24 },
  ];

  const catHeader = catSheet.addRow([
    'Mã danh mục',
    'Tên danh mục',
    'Đường dẫn phân loại',
    'Số tài nguyên (danh mục chính)',
    'Số tài nguyên (danh mục phụ)',
  ]);
  catHeader.height = 26;
  for (let i = 1; i <= 5; i += 1) {
    const cell = catHeader.getCell(i);
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  }
  catHeader.commit();

  const usedCodes = new Set<string>([...usedPrimaryCounts.keys(), ...usedSecondaryCounts.keys()]);
  const orderedUsedCodes = Array.from(usedCodes).sort(
    (a, b) =>
      (catLookup.orderIndex.get(a) ?? Number.MAX_SAFE_INTEGER) -
      (catLookup.orderIndex.get(b) ?? Number.MAX_SAFE_INTEGER),
  );

  for (const code of orderedUsedCodes) {
    const node = catLookup.byCode.get(code);
    const r = catSheet.addRow([
      guardFormulaCell(code),
      guardFormulaCell(node?.name ?? code),
      guardFormulaCell(node ? node.path.join(' > ') : code),
      usedPrimaryCounts.get(code) ?? 0,
      usedSecondaryCounts.get(code) ?? 0,
    ]);
    r.getCell(1).numFmt = '@';
    r.getCell(4).numFmt = '0';
    r.getCell(5).numFmt = '0';
    r.alignment = { vertical: 'top', wrapText: true };
    r.commit();
  }

  catSheet.commit();

  await wb.commit();
}
