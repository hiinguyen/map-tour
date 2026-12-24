import ExcelJS from 'exceljs';
import type { Pool } from 'pg';
import { ALL_RESOURCE_GROUPS, RESOURCE_GROUP_SET, type ResourceGroup } from '../resources/resourceTypes.js';
import {
  isValidCategoryCodeFormat,
  loadResourceCategoryLookup,
  type ResourceCategoryNodeDto,
} from '../survey/resourceCategories.js';
import { SurveyHttpError } from '../survey/surveyCommon.js';
import {
  toVietnamExcelDate,
  VIETNAM_TIMEZONE_LABEL,
} from '../resourceExport/exportWorkbook.js';
import {
  buildFieldSpecsForTemplate,
  deriveGroupForCategory,
  RESOURCE_GROUP_LABELS,
  SHEET_NAMES,
  TEMPLATE_VERSION,
  type ImportColumnSpec,
} from './fieldSpec.js';

export interface TemplateVillageRow {
  id: string;
  slug: string;
  name: string;
}

export interface TemplateCatalogDto {
  templateVersion: string;
  general: {
    kind: 'general';
    name: string;
    downloadUrl: string;
    columnCount: number;
  };
  groups: Array<{
    kind: 'group';
    group: ResourceGroup;
    name: string;
    downloadUrl: string;
    columnCount: number;
    attributeColumnCount: number;
  }>;
  categories: Array<{
    kind: 'category';
    code: string;
    name: string;
    path: string[];
    derivedGroup: ResourceGroup;
    origin: 'standard' | 'admin';
    downloadUrl: string;
  }>;
}

export interface GeneratedWorkbookResult {
  buffer: Buffer;
  filename: string;
  asciiFilename: string;
}

const MAX_VALIDATION_ROW = 2002;
const MAX_SAMPLE_ROWS = 200;

export function colNumberToLetter(colNum: number): string {
  let n = colNum;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

export function buildAttachmentContentDisposition(
  asciiFilename: string,
  utf8Filename: string,
): string {
  const safeAscii = asciiFilename.replace(/[^A-Za-z0-9._-]/g, '_');
  const encoded = encodeURIComponent(utf8Filename).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${safeAscii}"; filename*=UTF-8''${encoded}`;
}

async function fetchTemplateVillages(pool: Pool): Promise<TemplateVillageRow[]> {
  const res = await pool.query<TemplateVillageRow>(
    `SELECT id, slug, name
       FROM villages
      WHERE slug IS NOT NULL AND btrim(slug) <> ''
      ORDER BY name ASC`,
  );
  return res.rows;
}

export async function listAvailableTemplates(pool: Pool): Promise<TemplateCatalogDto> {
  const lookup = await loadResourceCategoryLookup(pool);
  const selectableLeaves = lookup.ordered.filter((c) => c.selectable);
  const generalSpecs = buildFieldSpecsForTemplate('general');

  const groups = ALL_RESOURCE_GROUPS.map((group) => {
    const specs = buildFieldSpecsForTemplate('group', group);
    return {
      kind: 'group' as const,
      group,
      name: RESOURCE_GROUP_LABELS[group],
      downloadUrl: `/api/admin/resource-templates/group/${group}.xlsx`,
      columnCount: specs.length,
      attributeColumnCount: specs.filter((s) => s.isAttribute).length,
    };
  });

  const categories = selectableLeaves.map((node) => ({
    kind: 'category' as const,
    code: node.code,
    name: node.name,
    path: [...node.path],
    derivedGroup: deriveGroupForCategory(node.code, lookup.byCode),
    origin: node.origin,
    downloadUrl: `/api/admin/resource-templates/category/${node.code}.xlsx`,
  }));

  return {
    templateVersion: TEMPLATE_VERSION,
    general: {
      kind: 'general',
      name: 'Mẫu chung (mọi nhóm tài nguyên)',
      downloadUrl: '/api/admin/resource-templates/general.xlsx',
      columnCount: generalSpecs.length,
    },
    groups,
    categories,
  };
}

function buildSampleRows(
  rowCount: number,
  villages: TemplateVillageRow[],
  selectableLeaves: ResourceCategoryNodeDto[],
  byCode: ReadonlyMap<string, ResourceCategoryNodeDto>,
  fixedGroup: ResourceGroup | null,
  specs: ImportColumnSpec[],
): Array<Record<string, string | number>> {
  if (villages.length === 0 || selectableLeaves.length === 0) {
    return [];
  }

  const leavesForGroup = fixedGroup
    ? selectableLeaves.filter((leaf) => deriveGroupForCategory(leaf.code, byCode) === fixedGroup)
    : selectableLeaves;
  const candidateLeaves = leavesForGroup.length > 0 ? leavesForGroup : selectableLeaves;

  // Pick a few simple, unconditional attribute columns for synthetic demonstration values
  const demoAttrCols = specs
    .filter(
      (s) =>
        s.isAttribute &&
        s.fieldDef &&
        !s.fieldDef.visibleWhen &&
        !s.fieldDef.optionsFrom &&
        (s.type === 'boolean' || s.type === 'single' || s.type === 'text' || s.type === 'year'),
    )
    .slice(0, 3);

  const rows: Array<Record<string, string | number>> = [];
  for (let i = 0; i < rowCount; i += 1) {
    const idx = i + 1;
    const village = villages[i % villages.length];
    const leaf = candidateLeaves[i % candidateLeaves.length];
    const group = fixedGroup ?? deriveGroupForCategory(leaf.code, byCode);
    const secondLeaf =
      candidateLeaves.length > 1 ? candidateLeaves[(i + 1) % candidateLeaves.length] : null;

    // Spread coordinates ~70 m apart inside Red River Delta so synthetic sample rows do not collide
    const lat = Number((20.825 + Math.floor(i / 10) * 0.0007).toFixed(6));
    const lng = Number((105.81 + (i % 10) * 0.0007).toFixed(6));

    const row: Record<string, string | number> = {
      external_ref: `MAU-${String(idx).padStart(4, '0')}`,
      name: `[Mẫu] ${leaf.name} #${idx}`,
      village_slug: village.slug,
      resource_group: group,
      primary_category: leaf.code,
      secondary_categories: secondLeaf && secondLeaf.code !== leaf.code ? secondLeaf.code : '',
      short_description: `Dữ liệu giả lập thử nghiệm cho ${village.name} (mục ${leaf.code}).`,
      description: `Bản ghi mẫu số ${idx} phục vụ kiểm thử luồng nhập Excel tài nguyên du lịch.`,
      address_text: `Khu vực trung tâm ${village.name}, Hà Nội`,
      latitude: lat,
      longitude: lng,
      source_note: 'Dữ liệu giả lập sinh tự động để kiểm thử',
      evidence_note: 'Minh chứng mẫu không chứa thông tin cá nhân',
      evidence_urls: 'https://example.gov.vn/mau-tai-nguyen',
    };

    for (const attrCol of demoAttrCols) {
      if (attrCol.type === 'boolean') {
        row[attrCol.key] = idx % 2 === 1 ? 'Có' : 'Không';
      } else if (attrCol.type === 'single' && attrCol.allowedValues.length > 0) {
        row[attrCol.key] = attrCol.allowedValues[i % attrCol.allowedValues.length].value;
      } else if (attrCol.type === 'year') {
        row[attrCol.key] = 1920 + (i % 50);
      } else if (attrCol.type === 'text') {
        row[attrCol.key] = `Thông tin mẫu #${idx}`;
      }
    }

    rows.push(row);
  }

  return rows;
}

async function buildWorkbook(params: {
  kind: 'general' | 'group' | 'category';
  group: ResourceGroup | null;
  categoryNode: ResourceCategoryNodeDto | null;
  villages: TemplateVillageRow[];
  selectableLeaves: ResourceCategoryNodeDto[];
  byCode: ReadonlyMap<string, ResourceCategoryNodeDto>;
  sampleRows?: Array<Record<string, string | number>>;
  title: string;
}): Promise<Buffer> {
  const now = new Date();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Map Tour Resource Platform';
  wb.created = toVietnamExcelDate(now);

  const specs = buildFieldSpecsForTemplate(params.kind, params.group);

  // =========================================================================
  // Sheet 1: Hướng dẫn
  // =========================================================================
  const guideSheet = wb.addWorksheet(SHEET_NAMES.GUIDE);
  guideSheet.getColumn(1).width = 28;
  guideSheet.getColumn(2).width = 86;

  guideSheet.mergeCells('A1:B1');
  const titleCell = guideSheet.getCell('A1');
  titleCell.value = `HƯỚNG DẪN NHẬP DỮ LIỆU TÀI NGUYÊN DU LỊCH — ${params.title}`;
  titleCell.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  guideSheet.getRow(1).height = 30;

  const guideLines: Array<[string, string]> = [
    ['Phiên bản cấu trúc', TEMPLATE_VERSION],
    [
      'Mục đích',
      'Dùng để nhập hàng loạt tài nguyên du lịch vào vùng đệm xem trước, sau đó xác nhận để tạo mới tài nguyên ở trạng thái "Chờ kiểm tra".',
    ],
    ['Bước 1', 'Đọc mô tả từng cột tại sheet "Mô tả trường" và tra mã hợp lệ tại sheet "Danh mục tham chiếu".'],
    ['Bước 2', 'Nhập dữ liệu vào sheet "Dữ liệu tài nguyên", bắt đầu từ DÒNG 3.'],
    ['Bước 3', 'Không chỉnh sửa, xoá hoặc đổi vị trí DÒNG 1 (khoá máy) và không đổi tên sheet.'],
    ['Bước 4', 'Điền đủ các cột bắt buộc có dấu (*) màu đậm: Tên tài nguyên, Làng, Nhóm tài nguyên, Danh mục chính.'],
    ['Bước 5', 'Tải tệp lên mục "Nhập tài nguyên" trong khu quản trị, nhập tên nguồn dữ liệu và kiểm tra bảng xem trước theo từng dòng/cột.'],
    ['Bước 6', 'Xác nhận nhập: hệ thống chỉ tạo mới các dòng hợp lệ (dòng nghi trùng cần chọn thủ công "Vẫn tạo mới"; không ghi đè tài nguyên có sẵn).'],
    [
      'Quy tắc dữ liệu',
      'Tối đa 2.000 dòng/tệp, dung lượng ≤ 10 MB. Toạ độ dùng hệ thập phân WGS84 (Đồng bằng sông Hồng: vĩ độ 19.8..21.8, kinh độ 105.0..107.2). Nhiều giá trị (danh mục phụ, trường chọn nhiều, liên kết minh chứng) ngăn cách bằng dấu chấm phẩy ";". Trường đúng/sai điền "Có" hoặc "Không". Liên kết minh chứng chỉ nhận https:// (tối đa 5 liên kết).',
    ],
    [
      'An toàn tệp',
      'Không sử dụng công thức Excel (=SUM, =...), không đính kèm macro (.xlsm/VBA). Mọi dữ liệu được kiểm tra lại hoàn toàn trên máy chủ.',
    ],
    [
      'Lỗi thường gặp',
      '1) Sai mã làng hoặc tên làng không duy nhất; 2) Chọn danh mục cha hoặc danh mục ngừng sử dụng; 3) Nhập vĩ độ nhưng thiếu kinh độ; 4) Trùng mã tham chiếu ngoài hoặc trùng tên trong cùng tệp; 5) Ô chứa công thức Excel.',
    ],
  ];

  guideLines.forEach(([k, v], idx) => {
    const r = guideSheet.getRow(idx + 3);
    r.getCell(1).value = k;
    r.getCell(1).font = { bold: true, color: { argb: 'FF1E3A5F' } };
    r.getCell(2).value = v;
    r.getCell(2).alignment = { wrapText: true, vertical: 'top' };
    r.getCell(1).alignment = { wrapText: true, vertical: 'top' };
  });

  // =========================================================================
  // Sheet 2: Dữ liệu tài nguyên
  // =========================================================================
  const dataSheet = wb.addWorksheet(SHEET_NAMES.DATA, {
    views: [{ state: 'frozen', ySplit: 2 }],
  });

  // =========================================================================
  // Sheet 3: Danh mục tham chiếu (populate first so validation ranges are exact)
  // =========================================================================
  const refSheet = wb.addWorksheet(SHEET_NAMES.REFERENCE);
  refSheet.getRow(1).values = [
    'Mã làng',
    'Tên làng',
    'Mã nhóm',
    'Tên nhóm tài nguyên',
    'Mã danh mục',
    'Đường dẫn danh mục',
    'Giá trị đúng/sai',
  ];
  refSheet.getRow(1).font = { bold: true };

  params.villages.forEach((v, idx) => {
    const r = refSheet.getRow(idx + 2);
    r.getCell(1).value = v.slug;
    r.getCell(2).value = v.name;
  });

  const allowedGroups: ResourceGroup[] = params.group ? [params.group] : [...ALL_RESOURCE_GROUPS];
  allowedGroups.forEach((g, idx) => {
    const r = refSheet.getRow(idx + 2);
    r.getCell(3).value = g;
    r.getCell(4).value = RESOURCE_GROUP_LABELS[g];
  });

  const allowedPrimaryCategories: ResourceCategoryNodeDto[] = params.categoryNode
    ? [params.categoryNode]
    : params.selectableLeaves;
  allowedPrimaryCategories.forEach((c, idx) => {
    const r = refSheet.getRow(idx + 2);
    r.getCell(5).value = c.code;
    r.getCell(6).value = c.path.join(' > ');
  });

  refSheet.getRow(2).getCell(7).value = 'Có';
  refSheet.getRow(3).getCell(7).value = 'Không';

  // Reserve extra reference columns (H+) for single-option attribute lists
  let nextRefCol = 8;
  const attrValidationRefByKey = new Map<string, string>();
  for (const spec of specs) {
    if (spec.isAttribute && spec.type === 'single' && spec.allowedValues.length > 0) {
      const colIdx = nextRefCol;
      nextRefCol += 1;
      refSheet.getRow(1).getCell(colIdx).value = spec.label;
      spec.allowedValues.forEach((opt, idx) => {
        refSheet.getRow(idx + 2).getCell(colIdx).value = opt.value;
      });
      const colLetter = colNumberToLetter(colIdx);
      const lastRow = spec.allowedValues.length + 1;
      attrValidationRefByKey.set(
        spec.key,
        `'${SHEET_NAMES.REFERENCE}'!$${colLetter}$2:$${colLetter}$${lastRow}`,
      );
    }
  }

  refSheet.getColumn(1).width = 24;
  refSheet.getColumn(2).width = 28;
  refSheet.getColumn(3).width = 18;
  refSheet.getColumn(4).width = 34;
  refSheet.getColumn(5).width = 16;
  refSheet.getColumn(6).width = 64;
  refSheet.getColumn(7).width = 16;

  // Populate Sheet 2 Row 1 (machine keys) & Row 2 (Vietnamese labels)
  const keyRow = dataSheet.getRow(1);
  const labelRow = dataSheet.getRow(2);

  specs.forEach((spec, idx) => {
    const colNum = idx + 1;
    const keyCell = keyRow.getCell(colNum);
    keyCell.value = spec.key;
    keyCell.font = { italic: true, size: 10, color: { argb: 'FF64748B' } };
    keyCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    keyCell.protection = { locked: true };

    const labelText = spec.required ? `${spec.label} *` : spec.label;
    const labelCell = labelRow.getCell(colNum);
    labelCell.value = labelText;
    labelCell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
    labelCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: spec.required ? 'FF1E3A5F' : 'FF475569' },
    };
    labelCell.alignment = { wrapText: true, vertical: 'middle', horizontal: 'left' };

    const width = Math.min(Math.max(labelText.length + 4, spec.key.length + 4, 16), 36);
    dataSheet.getColumn(colNum).width = width;
  });

  keyRow.height = 20;
  labelRow.height = 30;

  // AutoFilter on Row 2
  dataSheet.autoFilter = {
    from: { row: 2, column: 1 },
    to: { row: 2, column: specs.length },
  };

  // List Data Validations referencing Danh mục tham chiếu ranges (compact range-level sqref)
  const dataValidations = (
    dataSheet as unknown as {
      dataValidations: { add(address: string, validation: ExcelJS.DataValidation): void };
    }
  ).dataValidations;
  const villageLastRow = Math.max(params.villages.length + 1, 2);
  const groupLastRow = Math.max(allowedGroups.length + 1, 2);
  const catLastRow = Math.max(allowedPrimaryCategories.length + 1, 2);

  specs.forEach((spec, idx) => {
    const colLetter = colNumberToLetter(idx + 1);
    const range = `${colLetter}3:${colLetter}${MAX_VALIDATION_ROW}`;

    if (spec.key === 'village_slug' && params.villages.length > 0) {
      dataValidations.add(range, {
        type: 'list',
        allowBlank: false,
        formulae: [`'${SHEET_NAMES.REFERENCE}'!$A$2:$A$${villageLastRow}`],
        showErrorMessage: true,
        errorTitle: 'Mã làng không hợp lệ',
        error: 'Vui lòng chọn slug làng từ danh sách tham chiếu.',
      });
    } else if (spec.key === 'resource_group') {
      dataValidations.add(range, {
        type: 'list',
        allowBlank: false,
        formulae: [`'${SHEET_NAMES.REFERENCE}'!$C$2:$C$${groupLastRow}`],
        showErrorMessage: true,
        errorTitle: 'Nhóm tài nguyên không hợp lệ',
        error: 'Vui lòng chọn 1 trong các nhóm tài nguyên hợp lệ.',
      });
    } else if (spec.key === 'primary_category' && allowedPrimaryCategories.length > 0) {
      dataValidations.add(range, {
        type: 'list',
        allowBlank: false,
        formulae: [`'${SHEET_NAMES.REFERENCE}'!$E$2:$E$${catLastRow}`],
        showErrorMessage: true,
        errorTitle: 'Danh mục chính không hợp lệ',
        error: 'Chỉ được chọn mục lá đang sử dụng trong danh mục tham chiếu.',
      });
    } else if (spec.isAttribute && spec.type === 'boolean') {
      dataValidations.add(range, {
        type: 'list',
        allowBlank: true,
        formulae: [`'${SHEET_NAMES.REFERENCE}'!$G$2:$G$3`],
      });
    } else if (spec.isAttribute && spec.type === 'single') {
      const refFormula = attrValidationRefByKey.get(spec.key);
      if (refFormula) {
        dataValidations.add(range, {
          type: 'list',
          allowBlank: true,
          formulae: [refFormula],
        });
      }
    }
  });

  // Populate optional synthetic sample rows starting at Row 3
  if (params.sampleRows && params.sampleRows.length > 0) {
    params.sampleRows.forEach((sampleRow, idx) => {
      const row = dataSheet.getRow(idx + 3);
      specs.forEach((spec, colIdx) => {
        const val = sampleRow[spec.key];
        if (val !== undefined && val !== '') {
          row.getCell(colIdx + 1).value = val;
        }
      });
    });
  }

  // =========================================================================
  // Sheet 4: Mô tả trường
  // =========================================================================
  const specSheet = wb.addWorksheet(SHEET_NAMES.FIELD_SPEC, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  specSheet.getRow(1).values = [
    'Khoá máy',
    'Nhãn tiếng Việt',
    'Kiểu dữ liệu',
    'Bắt buộc',
    'Giới hạn',
    'Giá trị hợp lệ',
    'Ví dụ',
    'Nguồn trường',
  ];
  specSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  specSheet.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E3A5F' },
  };

  specs.forEach((spec, idx) => {
    const row = specSheet.getRow(idx + 2);
    const allowedText =
      spec.allowedValues.length > 0
        ? spec.allowedValues
            .map((o) => (o.value === o.label ? o.value : `${o.value} (${o.label})`))
            .join('; ')
        : '';
    row.values = [
      spec.key,
      spec.label,
      spec.type,
      spec.required ? 'Có' : 'Không',
      spec.limits,
      allowedText,
      spec.example,
      spec.sourceRef,
    ];
    row.alignment = { wrapText: true, vertical: 'top' };
  });

  specSheet.getColumn(1).width = 28;
  specSheet.getColumn(2).width = 34;
  specSheet.getColumn(3).width = 16;
  specSheet.getColumn(4).width = 12;
  specSheet.getColumn(5).width = 36;
  specSheet.getColumn(6).width = 48;
  specSheet.getColumn(7).width = 28;
  specSheet.getColumn(8).width = 26;

  // =========================================================================
  // Sheet 5: Thông tin mẫu
  // =========================================================================
  const metaSheet = wb.addWorksheet(SHEET_NAMES.META);
  metaSheet.getColumn(1).width = 30;
  metaSheet.getColumn(2).width = 64;
  metaSheet.getRow(1).values = ['Thuộc tính', 'Giá trị'];
  metaSheet.getRow(1).font = { bold: true };

  const metaEntries: Array<[string, string | number | Date, boolean?]> = [
    ['template_version', TEMPLATE_VERSION],
    ['template_kind', params.kind],
    ['group', params.group ?? ''],
    ['category_code', params.categoryNode?.code ?? ''],
    ['generated_at', toVietnamExcelDate(now), true],
    ['timezone', VIETNAM_TIMEZONE_LABEL],
    ['selectable_category_count', params.selectableLeaves.length],
    ['sample_row_count', params.sampleRows?.length ?? 0],
    ['security_note', 'Máy chủ không tin thông tin này; mọi dòng dữ liệu đều được kiểm tra lại khi nhập.'],
  ];

  metaEntries.forEach(([k, v, isDate], idx) => {
    const r = metaSheet.getRow(idx + 2);
    r.getCell(1).value = k;
    r.getCell(2).value = v;
    if (isDate) {
      r.getCell(2).numFmt = 'dd/mm/yyyy hh:mm';
    }
  });

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

export async function generateGeneralTemplate(pool: Pool): Promise<GeneratedWorkbookResult> {
  const [villages, lookup] = await Promise.all([
    fetchTemplateVillages(pool),
    loadResourceCategoryLookup(pool),
  ]);
  const selectableLeaves = lookup.ordered.filter((c) => c.selectable);

  const buffer = await buildWorkbook({
    kind: 'general',
    group: null,
    categoryNode: null,
    villages,
    selectableLeaves,
    byCode: lookup.byCode,
    title: 'MẪU CHUNG',
  });

  return {
    buffer,
    filename: 'mau-tai-nguyen-chung.xlsx',
    asciiFilename: 'resource-template-general.xlsx',
  };
}

export async function generateGroupTemplate(
  pool: Pool,
  rawGroup: string,
): Promise<GeneratedWorkbookResult> {
  if (!RESOURCE_GROUP_SET.has(rawGroup as ResourceGroup)) {
    throw new SurveyHttpError(400, 'Nhóm tài nguyên không hợp lệ.', {
      code: 'invalid_resource_group',
    });
  }
  const group = rawGroup as ResourceGroup;

  const [villages, lookup] = await Promise.all([
    fetchTemplateVillages(pool),
    loadResourceCategoryLookup(pool),
  ]);
  const selectableLeaves = lookup.ordered.filter((c) => c.selectable);

  const buffer = await buildWorkbook({
    kind: 'group',
    group,
    categoryNode: null,
    villages,
    selectableLeaves,
    byCode: lookup.byCode,
    title: `NHÓM ${RESOURCE_GROUP_LABELS[group].toUpperCase()}`,
  });

  return {
    buffer,
    filename: `mau-tai-nguyen-nhom-${group}.xlsx`,
    asciiFilename: `resource-template-group-${group}.xlsx`,
  };
}

export async function generateCategoryTemplate(
  pool: Pool,
  rawCode: string,
  rawGroupOverride?: string,
): Promise<GeneratedWorkbookResult> {
  if (!isValidCategoryCodeFormat(rawCode)) {
    throw new SurveyHttpError(404, 'Không tìm thấy danh mục tài nguyên.', {
      code: 'category_not_found',
    });
  }

  let groupOverride: ResourceGroup | null = null;
  if (rawGroupOverride !== undefined && rawGroupOverride !== '') {
    if (!RESOURCE_GROUP_SET.has(rawGroupOverride as ResourceGroup)) {
      throw new SurveyHttpError(400, 'Nhóm tài nguyên ghi đè không hợp lệ.', {
        code: 'invalid_resource_group',
      });
    }
    groupOverride = rawGroupOverride as ResourceGroup;
  }

  const [villages, lookup] = await Promise.all([
    fetchTemplateVillages(pool),
    loadResourceCategoryLookup(pool),
  ]);

  const node = lookup.byCode.get(rawCode);
  if (!node) {
    throw new SurveyHttpError(404, `Không tìm thấy danh mục mã "${rawCode}".`, {
      code: 'category_not_found',
    });
  }
  if (!node.selectable) {
    throw new SurveyHttpError(
      409,
      node.isLeaf
        ? `Danh mục "${rawCode}" đã ngừng sử dụng hoặc không cho phép chọn, không thể tạo mẫu Excel.`
        : `Danh mục "${rawCode}" là mục nhóm cha; chỉ mục lá đang chọn được mới có mẫu Excel.`,
      { code: 'category_not_selectable' },
    );
  }

  const group = deriveGroupForCategory(node.code, lookup.byCode, groupOverride);
  const selectableLeaves = lookup.ordered.filter((c) => c.selectable);

  const buffer = await buildWorkbook({
    kind: 'category',
    group,
    categoryNode: node,
    villages,
    selectableLeaves,
    byCode: lookup.byCode,
    title: `DANH MỤC ${node.code} — ${node.name}`,
  });

  const safeCode = node.code.replace(/\./g, '_');
  return {
    buffer,
    filename: `mau-tai-nguyen-danh-muc-${safeCode}.xlsx`,
    asciiFilename: `resource-template-category-${safeCode}.xlsx`,
  };
}

export async function generateSampleTemplate(
  pool: Pool,
  rawRows?: string,
  rawGroup?: string,
): Promise<GeneratedWorkbookResult> {
  let rowCount = 10;
  if (rawRows !== undefined && rawRows !== '') {
    if (!/^\d+$/.test(rawRows)) {
      throw new SurveyHttpError(400, `Tham số rows phải là số nguyên từ 1 đến ${MAX_SAMPLE_ROWS}.`);
    }
    rowCount = Number.parseInt(rawRows, 10);
    if (rowCount < 1 || rowCount > MAX_SAMPLE_ROWS) {
      throw new SurveyHttpError(400, `Tham số rows phải từ 1 đến ${MAX_SAMPLE_ROWS}.`);
    }
  }

  let group: ResourceGroup | null = null;
  if (rawGroup !== undefined && rawGroup !== '') {
    if (!RESOURCE_GROUP_SET.has(rawGroup as ResourceGroup)) {
      throw new SurveyHttpError(400, 'Nhóm tài nguyên không hợp lệ.', {
        code: 'invalid_resource_group',
      });
    }
    group = rawGroup as ResourceGroup;
  }

  const [villages, lookup] = await Promise.all([
    fetchTemplateVillages(pool),
    loadResourceCategoryLookup(pool),
  ]);
  const selectableLeaves = lookup.ordered.filter((c) => c.selectable);
  const kind = group ? 'group' : 'general';
  const specs = buildFieldSpecsForTemplate(kind, group);
  const sampleRows = buildSampleRows(
    rowCount,
    villages,
    selectableLeaves,
    lookup.byCode,
    group,
    specs,
  );

  const buffer = await buildWorkbook({
    kind,
    group,
    categoryNode: null,
    villages,
    selectableLeaves,
    byCode: lookup.byCode,
    sampleRows,
    title: group
      ? `MẪU THỬ (${rowCount} DÒNG) — NHÓM ${RESOURCE_GROUP_LABELS[group].toUpperCase()}`
      : `MẪU THỬ (${rowCount} DÒNG)`,
  });

  return {
    buffer,
    filename: `mau-thu-tai-nguyen-${rowCount}-dong.xlsx`,
    asciiFilename: `resource-template-sample-${rowCount}.xlsx`,
  };
}
