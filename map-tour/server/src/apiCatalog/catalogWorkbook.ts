import ExcelJS from 'exceljs';
import {
  guardFormulaCell,
  toVietnamExcelDate,
  VIETNAM_TIMEZONE_LABEL,
} from '../resourceExport/exportWorkbook.js';
import {
  API_CATALOG_ENTRIES,
  API_CATALOG_SCOPE_STATEMENT,
  API_CATALOG_VERSION,
  countApiCatalogByReadiness,
  READINESS_LABELS_VI,
  type ApiCatalogEntry,
  type ApiReadiness,
} from './registry.js';

export const CATALOG_FILENAME = 'MAP_TOUR_API_CATALOG.xlsx';

export const CATALOG_SHEET_NAMES = {
  CATALOG: 'Danh mục API',
  GUIDE: 'Hướng dẫn',
  INFO: 'Thông tin',
} as const;

/** Exact 17 Vietnamese column headers required by specification. */
export const CATALOG_17_HEADERS: readonly string[] = [
  'STT',
  'Mã API',
  'Nhóm chức năng',
  'Tên API',
  'Mục đích sử dụng',
  'HTTP Method',
  'Endpoint',
  'Đối tượng sử dụng',
  'Yêu cầu xác thực',
  'Tham số đầu vào',
  'Dữ liệu trả về',
  'Mã phản hồi HTTP',
  'Điều kiện lọc/phân trang',
  'Ví dụ request',
  'Ví dụ response hoặc liên kết tài liệu',
  'Mức độ sẵn sàng',
  'Ghi chú',
] as const;

const COLUMN_WIDTHS: readonly number[] = [
  7,  // STT
  14, // Mã API
  28, // Nhóm chức năng
  32, // Tên API
  42, // Mục đích sử dụng
  13, // HTTP Method
  40, // Endpoint
  26, // Đối tượng sử dụng
  28, // Yêu cầu xác thực
  42, // Tham số đầu vào
  42, // Dữ liệu trả về
  20, // Mã phản hồi HTTP
  34, // Điều kiện lọc/phân trang
  46, // Ví dụ request
  46, // Ví dụ response hoặc liên kết tài liệu
  18, // Mức độ sẵn sàng
  44, // Ghi chú
];

const READINESS_STYLES: Readonly<
  Record<ApiReadiness, { fill: string; font: string }>
> = {
  LIVE: { fill: 'FFDCEFE3', font: 'FF14532D' },
  PARTIAL: { fill: 'FFFEF3C7', font: 'FF92400E' },
  PLANNED: { fill: 'FFDBEAFE', font: 'FF1E40AF' },
  BLOCKED: { fill: 'FFFEE2E2', font: 'FF991B1B' },
};

export interface BuildCatalogWorkbookOptions {
  entries?: readonly ApiCatalogEntry[];
  generatedAt?: string;
}

export async function buildApiCatalogWorkbookBuffer(
  options?: BuildCatalogWorkbookOptions,
): Promise<Buffer> {
  const entries = options?.entries ?? API_CATALOG_ENTRIES;
  const generatedAt = options?.generatedAt ?? new Date().toISOString();
  const counts = countApiCatalogByReadiness(entries);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Hệ thống quản lý tài nguyên du lịch';
  wb.created = toVietnamExcelDate(generatedAt);

  // =========================================================================
  // Sheet 1: Danh mục API (exact 17 Vietnamese headers)
  // =========================================================================
  const catalogSheet = wb.addWorksheet(CATALOG_SHEET_NAMES.CATALOG, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  const headerRow = catalogSheet.getRow(1);
  headerRow.values = [...CATALOG_17_HEADERS];
  headerRow.height = 30;
  CATALOG_17_HEADERS.forEach((_h, idx) => {
    const colNum = idx + 1;
    const cell = headerRow.getCell(colNum);
    cell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    catalogSheet.getColumn(colNum).width = COLUMN_WIDTHS[idx] ?? 24;
  });

  catalogSheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: CATALOG_17_HEADERS.length },
  };

  entries.forEach((entry, idx) => {
    const row = catalogSheet.getRow(idx + 2);
    row.values = [
      idx + 1,
      guardFormulaCell(entry.id),
      guardFormulaCell(entry.group),
      guardFormulaCell(entry.name),
      guardFormulaCell(entry.purpose),
      entry.method,
      guardFormulaCell(entry.path),
      guardFormulaCell(entry.audience),
      guardFormulaCell(entry.auth),
      guardFormulaCell(entry.params),
      guardFormulaCell(entry.returns),
      guardFormulaCell(entry.statusCodes),
      guardFormulaCell(entry.paging),
      guardFormulaCell(entry.exampleRequest),
      guardFormulaCell(entry.exampleResponse),
      entry.readiness,
      guardFormulaCell(entry.notes),
    ];

    for (let c = 1; c <= CATALOG_17_HEADERS.length; c += 1) {
      const cell = row.getCell(c);
      cell.alignment = {
        vertical: 'top',
        horizontal: c === 1 || c === 6 || c === 16 ? 'center' : 'left',
        wrapText: true,
      };
      if (c === 2 || c === 7) {
        cell.numFmt = '@';
      }
      if (c === 6) {
        cell.font = { bold: true };
      }
      if (c === 16) {
        const style = READINESS_STYLES[entry.readiness];
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: style.fill } };
        cell.font = { bold: true, color: { argb: style.font } };
      }
    }
  });

  // =========================================================================
  // Sheet 2: Hướng dẫn
  // =========================================================================
  const guideSheet = wb.addWorksheet(CATALOG_SHEET_NAMES.GUIDE);
  guideSheet.getColumn(1).width = 30;
  guideSheet.getColumn(2).width = 88;

  guideSheet.mergeCells('A1:B1');
  const guideTitle = guideSheet.getCell('A1');
  guideTitle.value = 'HƯỚNG DẪN SỬ DỤNG DANH MỤC API';
  guideTitle.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  guideTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  guideTitle.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  guideSheet.getRow(1).height = 30;

  const guideRows: Array<[string, string]> = [
    ['Phạm vi tài liệu', API_CATALOG_SCOPE_STATEMENT],
    [
      'Cách đọc bảng danh mục',
      'Sheet "Danh mục API" liệt kê từng endpoint kèm phương thức HTTP, đường dẫn, đối tượng sử dụng, cơ chế xác thực, tham số, cấu trúc phản hồi, ví dụ và mức độ sẵn sàng. Dùng bộ lọc ở dòng 1 để lọc theo Nhóm chức năng hoặc Mức độ sẵn sàng.',
    ],
    [
      'Xác thực — API công khai',
      'Các endpoint dưới /api/v1/*, /api/villages* và /api/health không yêu cầu khoá xác thực, chỉ hỗ trợ phương thức GET (chỉ đọc), bật CORS (*) không kèm credentials và áp dụng giới hạn 120 yêu cầu/phút/IP trên /api/v1/*.',
    ],
    [
      'Xác thực — Khu quản trị',
      'Các endpoint dưới /api/admin/* bắt buộc gửi header "x-admin-key: <ADMIN_KEY>". Không chia sẻ khoá quản trị chung cho hệ thống đối tác bên ngoài.',
    ],
    [
      'Xác thực — Đóng góp khảo sát',
      'Các thao tác đọc/sửa/gửi bản đóng góp công cộng (/api/public/surveys/:id*) yêu cầu header "x-survey-token: <SURVEY_TOKEN>" được cấp khi khởi tạo phiên đóng góp.',
    ],
    ['Chú giải mức độ sẵn sàng — LIVE', READINESS_LABELS_VI.LIVE],
    ['Chú giải mức độ sẵn sàng — PARTIAL', READINESS_LABELS_VI.PARTIAL],
    ['Chú giải mức độ sẵn sàng — PLANNED', READINESS_LABELS_VI.PLANNED],
    ['Chú giải mức độ sẵn sàng — BLOCKED', READINESS_LABELS_VI.BLOCKED],
    [
      'Tài liệu bổ sung',
      'Xem kèm tệp đặc tả OpenAPI 3.0.3 (openapi.json hoặc GET /api/admin/openapi.json) và tài liệu hướng dẫn tích hợp API_GUIDE.md.',
    ],
  ];

  guideRows.forEach(([label, desc], idx) => {
    const r = guideSheet.getRow(idx + 3);
    r.getCell(1).value = label;
    r.getCell(1).font = { bold: true, color: { argb: 'FF1E3A5F' } };
    r.getCell(1).alignment = { vertical: 'top', wrapText: true };
    r.getCell(2).value = desc;
    r.getCell(2).alignment = { vertical: 'top', wrapText: true };

    if (label.endsWith('LIVE')) {
      r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: READINESS_STYLES.LIVE.fill } };
      r.getCell(1).font = { bold: true, color: { argb: READINESS_STYLES.LIVE.font } };
    } else if (label.endsWith('PARTIAL')) {
      r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: READINESS_STYLES.PARTIAL.fill } };
      r.getCell(1).font = { bold: true, color: { argb: READINESS_STYLES.PARTIAL.font } };
    } else if (label.endsWith('PLANNED')) {
      r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: READINESS_STYLES.PLANNED.fill } };
      r.getCell(1).font = { bold: true, color: { argb: READINESS_STYLES.PLANNED.font } };
    } else if (label.endsWith('BLOCKED')) {
      r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: READINESS_STYLES.BLOCKED.fill } };
      r.getCell(1).font = { bold: true, color: { argb: READINESS_STYLES.BLOCKED.font } };
    }
  });

  // =========================================================================
  // Sheet 3: Thông tin
  // =========================================================================
  const infoSheet = wb.addWorksheet(CATALOG_SHEET_NAMES.INFO);
  infoSheet.getColumn(1).width = 34;
  infoSheet.getColumn(2).width = 68;

  infoSheet.mergeCells('A1:B1');
  const infoTitle = infoSheet.getCell('A1');
  infoTitle.value = 'THÔNG TIN PHIÊN BẢN DANH MỤC API';
  infoTitle.font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
  infoTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  infoTitle.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  infoSheet.getRow(1).height = 28;

  const infoRows: Array<[string, string | number | Date, boolean?]> = [
    ['Thời điểm sinh', toVietnamExcelDate(generatedAt), true],
    ['Múi giờ', VIETNAM_TIMEZONE_LABEL],
    ['Phiên bản danh mục', API_CATALOG_VERSION],
    ['Phiên bản đặc tả OpenAPI', '3.0.3'],
    ['Tổng số mục API', entries.length],
    ['Số API sẵn sàng (LIVE)', counts.LIVE],
    ['Số API một phần (PARTIAL)', counts.PARTIAL],
    ['Số API dự kiến (PLANNED)', counts.PLANNED],
    ['Số API đang tạm chặn (BLOCKED)', counts.BLOCKED],
    ['Phạm vi', API_CATALOG_SCOPE_STATEMENT],
  ];

  infoRows.forEach(([k, v, isDate], idx) => {
    const r = infoSheet.getRow(idx + 3);
    r.getCell(1).value = k;
    r.getCell(1).font = { bold: true, color: { argb: 'FF1E3A5F' } };
    r.getCell(1).alignment = { vertical: 'top', wrapText: true };
    r.getCell(2).value = v;
    r.getCell(2).alignment = { vertical: 'top', wrapText: true };
    if (isDate) {
      r.getCell(2).numFmt = 'dd/mm/yyyy hh:mm';
    }
  });

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
