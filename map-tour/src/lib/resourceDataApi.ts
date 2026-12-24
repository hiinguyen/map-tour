import { adminFetch, buildAdminAuthHeaders } from './auth';
import {
  isUnauthorizedError,
  type ListResourcesQuery,
  type ResourceGroup,
} from './resourceApi';
import { SurveyApiError, toSurveyApiError } from './surveyClient';

const API_BASE_URL = import.meta.env.VITE_API_URL ?? '/api';

// =========================================================================
// Shared Types (matching backend AT-42-01 & AT-42-02 contracts)
// =========================================================================

export type ImportFormat = 'xlsx' | 'xml' | 'json';
export type ImportTemplateKind = 'general' | 'group' | 'category' | 'none';
export type ImportBatchStatus = 'previewed' | 'committed' | 'cancelled' | 'expired';
export type ImportRowOutcome =
  | 'new'
  | 'duplicate_suspect'
  | 'already_imported'
  | 'error'
  | 'needs_review'
  | 'imported'
  | 'skipped';

export interface RowIssueDto {
  column: string;
  field: string;
  code: string;
  message: string;
}

export interface NormalizedImportRowDto {
  externalRef?: string | null;
  name?: string;
  nameKey?: string;
  villageId?: string;
  villageSlug?: string;
  villageName?: string;
  resourceGroup?: ResourceGroup;
  primaryCategory?: string;
  secondaryCategories?: string[];
  shortDescription?: string | null;
  description?: string | null;
  addressText?: string | null;
  positionLat?: number | null;
  positionLng?: number | null;
  sourceNote?: string | null;
  evidenceNote?: string | null;
  evidenceUrls?: string[];
  attributes?: Record<string, unknown>;
}

export interface ImportBatchDto {
  id: string;
  format: ImportFormat;
  fileName: string;
  fileSha256: string;
  fileSize: number;
  templateKind: ImportTemplateKind | null;
  templateGroup: ResourceGroup | null;
  templateCategoryCode: string | null;
  templateVersion: string | null;
  sourceName: string;
  status: ImportBatchStatus;
  rowCount: number;
  counts: Record<string, number>;
  actor: 'admin';
  actorLabel: string;
  requestId: string | null;
  createdAt: string;
  committedAt: string | null;
}

export interface ImportRowDto {
  rowNo: number;
  externalRef: string | null;
  normalized: NormalizedImportRowDto;
  errors: RowIssueDto[];
  warnings: RowIssueDto[];
  outcome: ImportRowOutcome;
  duplicateOf: string[] | null;
  resourceId: string | null;
}

export interface PreviewImportResultDto {
  batch: ImportBatchDto;
  rows: ImportRowDto[];
  fileWarnings: RowIssueDto[];
}

export interface CommitImportResultDto {
  batch: ImportBatchDto;
  rows: ImportRowDto[];
  summary: {
    total: number;
    imported: number;
    skipped: number;
  };
}

export interface ListImportBatchesResultDto {
  items: ImportBatchDto[];
  total: number;
  page: number;
  pageSize: number;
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

export type ApiReadiness = 'LIVE' | 'PARTIAL' | 'PLANNED' | 'BLOCKED';
export type ApiHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiCatalogEntryDto {
  id: string;
  group: string;
  name: string;
  purpose: string;
  method: ApiHttpMethod;
  path: string;
  audience: string;
  auth: string;
  authKind: 'none' | 'admin_key' | 'survey_token' | 'partner_key' | 'bearer' | 'cookie_csrf';
  params: string;
  returns: string;
  statusCodes: string;
  paging: string;
  exampleRequest: string;
  exampleResponse: string;
  readiness: ApiReadiness;
  notes: string;
}

export interface ApiCatalogJsonDto {
  version: string;
  scope: string;
  counts: Record<ApiReadiness, number>;
  readinessLabels: Record<ApiReadiness, string>;
  groups: string[];
  entries: ApiCatalogEntryDto[];
}

// =========================================================================
// Vietnamese Labels & Column Mapping
// =========================================================================

export const IMPORT_OUTCOME_LABELS: Readonly<Record<ImportRowOutcome, string>> = {
  new: 'Tạo mới',
  duplicate_suspect: 'Nghi trùng',
  already_imported: 'Đã nhập trước đó',
  needs_review: 'Cần kiểm tra',
  error: 'Lỗi',
  imported: 'Đã nhập',
  skipped: 'Đã bỏ qua',
};

export const IMPORT_BATCH_STATUS_LABELS: Readonly<Record<ImportBatchStatus, string>> = {
  previewed: 'Chờ xác nhận',
  committed: 'Đã nhập',
  cancelled: 'Đã huỷ',
  expired: 'Đã hết hạn',
};

export const IMPORT_FORMAT_LABELS: Readonly<Record<ImportFormat, string>> = {
  xlsx: 'Excel (.xlsx)',
  xml: 'XML (.xml)',
  json: 'JSON (.json)',
};

export const IMPORT_COLUMN_LABELS: Readonly<Record<string, string>> = {
  external_ref: 'Mã tham chiếu ngoài',
  name: 'Tên tài nguyên',
  village_slug: 'Làng',
  resource_group: 'Nhóm tài nguyên',
  primary_category: 'Danh mục chính',
  secondary_categories: 'Danh mục phụ',
  short_description: 'Mô tả ngắn',
  description: 'Mô tả chi tiết',
  address_text: 'Địa chỉ',
  latitude: 'Vĩ độ',
  longitude: 'Kinh độ',
  source_note: 'Ghi chú nguồn',
  evidence_note: 'Ghi chú minh chứng',
  evidence_urls: 'Liên kết minh chứng',
  attributes: 'Thông tin chuyên ngành',
};

export function formatImportColumnLabel(issue: Pick<RowIssueDto, 'column' | 'field'>): string {
  const key = (issue.field || issue.column || '').trim();
  if (!key) return 'Dữ liệu dòng';
  if (IMPORT_COLUMN_LABELS[key]) return IMPORT_COLUMN_LABELS[key];
  if (key.startsWith('attr.')) {
    return `Thuộc tính chuyên ngành (${issue.column || key.slice(5)})`;
  }
  if (issue.column && IMPORT_COLUMN_LABELS[issue.column]) {
    return IMPORT_COLUMN_LABELS[issue.column];
  }
  return issue.column || key;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Formats a row-level import error or warning without duplicating the field label:
 * - Excel (column letter present, e.g. "E" or "E4"): "Cột E · Danh mục chính — <message>"
 * - XML/JSON (no column letter): "Danh mục chính — <message>"
 * Strips any leading "<label>:" or "Cột <letter>:" prefix already present in server messages.
 */
export function formatImportRowIssue(issue: Pick<RowIssueDto, 'column' | 'field' | 'message'>): string {
  const label = formatImportColumnLabel(issue);
  const rawCol = (issue.column ?? '').trim();
  const colMatch = /^([A-Z]{1,3})\d*$/.exec(rawCol);
  const columnLetter = colMatch ? colMatch[1] : null;

  let cleanedMessage = (issue.message ?? '').trim();
  // Strip leading "Cột <letter>:" if already present
  cleanedMessage = cleanedMessage.replace(/^Cột\s+[A-Z]{1,3}\d*\s*[:—–-]\s*/iu, '');
  // Strip leading "<label>:" (case/space-insensitive) to avoid "<label>: <label>:" duplication
  if (label) {
    const labelPrefixRe = new RegExp(`^${escapeRegExp(label)}\\s*[:—–-]\\s*`, 'iu');
    cleanedMessage = cleanedMessage.replace(labelPrefixRe, '');
  }
  cleanedMessage = cleanedMessage.trim();

  const prefix = columnLetter ? `Cột ${columnLetter} · ${label}` : label;
  return cleanedMessage ? `${prefix} — ${cleanedMessage}` : prefix;
}

export const READINESS_BADGE_LABELS: Readonly<Record<ApiReadiness, string>> = {
  LIVE: 'LIVE',
  PARTIAL: 'PARTIAL',
  PLANNED: 'PLANNED',
  BLOCKED: 'BLOCKED',
};

export const READINESS_VI_DESCRIPTIONS: Readonly<Record<ApiReadiness, string>> = {
  LIVE: 'Đang hoạt động đầy đủ và sẵn sàng kết nối',
  PARTIAL: 'Hoạt động một phần theo phạm vi hiện tại',
  PLANNED: 'Đã lên kế hoạch triển khai ở giai đoạn tiếp theo',
  BLOCKED: 'Đang tạm chặn chờ phê duyệt quy tắc nghiệp vụ',
};

// =========================================================================
// Vietnamese Error Mapping (zero raw codes or technical internals exposed)
// =========================================================================

const IMPORT_EXPORT_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  file_too_large: 'Dung lượng tệp vượt quá giới hạn tối đa 10 MB. Vui lòng chia nhỏ tệp và thử lại.',
  empty_file: 'Tệp tải lên đang rỗng hoặc không có nội dung.',
  file_missing: 'Vui lòng chọn tệp dữ liệu (.xlsx, .xml hoặc .json) trước khi kiểm tra.',
  unsupported_format:
    'Định dạng tệp không được hỗ trợ hoặc không khớp với nội dung thực tế. Hệ thống chỉ nhận tệp Excel (.xlsx), XML (.xml) hoặc JSON (.json) hợp lệ.',
  macro_not_allowed:
    'Tệp Excel chứa macro nên bị từ chối vì lý do an toàn. Vui lòng lưu lại dưới dạng .xlsx không có macro.',
  formula_not_allowed:
    'Tệp Excel chứa công thức tính toán. Vui lòng dán dạng giá trị thuần (Paste Values) rồi tải lên lại.',
  zip_bomb_detected:
    'Tệp Excel có cấu trúc nén bất thường hoặc vượt quá giới hạn giải nén an toàn nên bị từ chối.',
  too_many_rows:
    'Tệp vượt quá giới hạn tối đa 2.000 dòng dữ liệu mỗi lần nhập. Vui lòng tách thành nhiều tệp nhỏ hơn.',
  sheet_missing:
    'Tệp Excel thiếu trang dữ liệu "Dữ liệu tài nguyên". Vui lòng tải mẫu Excel chuẩn từ mục Mẫu Excel.',
  column_missing:
    'Tệp dữ liệu thiếu một hoặc nhiều cột bắt buộc. Vui lòng đối chiếu lại với mẫu Excel chuẩn.',
  xml_dtd_not_allowed:
    'Tệp XML chứa khai báo cấu trúc không được phép vì lý do an toàn.',
  invalid_xml: 'Tệp XML không đúng cú pháp. Vui lòng kiểm tra lại cấu trúc thẻ XML.',
  invalid_json: 'Tệp JSON không đúng cú pháp. Vui lòng kiểm tra lại định dạng tệp JSON.',
  nesting_too_deep: 'Cấu trúc tệp lồng nhau quá sâu, vượt quá giới hạn cho phép.',
  json_too_complex: 'Tệp JSON quá phức tạp hoặc có quá nhiều trường dữ liệu.',
  batch_expired:
    'Lô nhập đã quá hạn 24 giờ kể từ lúc kiểm tra và không thể xác nhận. Vui lòng tải tệp lên lại.',
  batch_not_previewable:
    'Lô nhập này đã được xử lý trước đó (đã nhập hoặc đã huỷ) nên không thể thao tác lại.',
  export_too_large:
    'Số lượng tài nguyên vượt quá giới hạn tối đa 5.000 dòng mỗi lần xuất. Vui lòng thu hẹp bộ lọc (theo làng, nhóm hoặc trạng thái) rồi thử lại.',
  category_not_selectable:
    'Danh mục này là mục cha hoặc đã ngừng sử dụng nên không thể tải mẫu Excel. Vui lòng chọn một mục lá đang hoạt động.',
};

export function formatResourceDataErrorMessage(error: unknown): string {
  if (error instanceof SurveyApiError) {
    if (error.status === 401) {
      return 'Khóa quản trị không đúng hoặc đã hết hiệu lực. Vui lòng nhập lại.';
    }
    if (error.code && IMPORT_EXPORT_ERROR_MESSAGES[error.code]) {
      // Preserve specific column/sheet Vietnamese detail when server already returned a clean message
      if (
        (error.code === 'column_missing' || error.code === 'sheet_missing') &&
        error.message &&
        !/[a-z]+_[a-z_]+/.test(error.message)
      ) {
        return error.message;
      }
      return IMPORT_EXPORT_ERROR_MESSAGES[error.code];
    }
    if (error.message && error.message.trim().length > 0 && !/^[a-z0-9_]+$/.test(error.message.trim())) {
      return error.message;
    }
    return 'Đã xảy ra lỗi khi xử lý dữ liệu. Vui lòng thử lại.';
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'Không thể kết nối đến máy chủ. Vui lòng kiểm tra mạng và thử lại.';
}

export { isUnauthorizedError };

// =========================================================================
// Authenticated HTTP & File Download Helpers
// =========================================================================

function adminHeaders(extra?: Record<string, string>): Record<string, string> {
  return buildAdminAuthHeaders(extra);
}

/**
 * Parses Content-Disposition filename following RFC 5987 (`filename*=UTF-8''...`)
 * with fallback to quoted/unquoted `filename=...`.
 */
export function parseContentDispositionFilename(
  headerValue: string | null,
  fallback: string,
): string {
  if (!headerValue) return fallback;

  const rfc5987Match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(headerValue);
  if (rfc5987Match?.[1]) {
    try {
      const decoded = decodeURIComponent(rfc5987Match[1].trim().replace(/^"|"$/g, ''));
      if (decoded) return decoded;
    } catch {
      // fall through to basic filename
    }
  }

  const basicMatch = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i.exec(headerValue);
  const raw = (basicMatch?.[1] ?? basicMatch?.[2] ?? '').trim();
  return raw || fallback;
}

export async function downloadAuthenticatedFile(
  path: string,
  fallbackFilename: string,
): Promise<{ filename: string; size: number }> {
  const response = await adminFetch(`${API_BASE_URL}${path}`, {
    method: 'GET',
    headers: adminHeaders(),
  });
  if (!response.ok) {
    throw await toSurveyApiError(response);
  }
  const filename = parseContentDispositionFilename(
    response.headers.get('content-disposition'),
    fallbackFilename,
  );
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
  }
  return { filename, size: blob.size };
}

// =========================================================================
// Templates API
// =========================================================================

export async function fetchTemplateCatalog(): Promise<TemplateCatalogDto> {
  const response = await adminFetch(`${API_BASE_URL}/admin/resource-templates`, {
    headers: adminHeaders(),
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function downloadGeneralTemplate(): Promise<{ filename: string; size: number }> {
  return downloadAuthenticatedFile(
    '/admin/resource-templates/general.xlsx',
    'mau-nhap-tai-nguyen-chung.xlsx',
  );
}

export async function downloadGroupTemplate(
  group: ResourceGroup,
): Promise<{ filename: string; size: number }> {
  return downloadAuthenticatedFile(
    `/admin/resource-templates/group/${encodeURIComponent(group)}.xlsx`,
    `mau-nhap-tai-nguyen-${group}.xlsx`,
  );
}

export async function downloadCategoryTemplate(
  code: string,
  group?: ResourceGroup,
): Promise<{ filename: string; size: number }> {
  const qs = group ? `?group=${encodeURIComponent(group)}` : '';
  return downloadAuthenticatedFile(
    `/admin/resource-templates/category/${encodeURIComponent(code)}.xlsx${qs}`,
    `mau-nhap-danh-muc-${code}.xlsx`,
  );
}

export async function downloadSampleTemplate(
  rows: number,
  group?: ResourceGroup | '',
): Promise<{ filename: string; size: number }> {
  const params = new URLSearchParams();
  params.set('rows', String(rows));
  if (group) params.set('group', group);
  return downloadAuthenticatedFile(
    `/admin/resource-templates/sample.xlsx?${params.toString()}`,
    `mau-du-lieu-thu-${rows}-dong.xlsx`,
  );
}

// =========================================================================
// Resource Imports API
// =========================================================================

export async function previewResourceImportFile(
  file: File,
  sourceName: string,
): Promise<PreviewImportResultDto> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('sourceName', sourceName.trim());

  const response = await adminFetch(`${API_BASE_URL}/admin/resource-imports`, {
    method: 'POST',
    headers: adminHeaders(),
    body: formData,
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function listImportBatches(params?: {
  page?: number;
  pageSize?: number;
}): Promise<ListImportBatchesResultDto> {
  const qs = new URLSearchParams();
  if (params?.page) qs.set('page', String(params.page));
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';

  const response = await adminFetch(`${API_BASE_URL}/admin/resource-imports${suffix}`, {
    headers: adminHeaders(),
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function getImportBatchDetail(
  batchId: string,
): Promise<{ batch: ImportBatchDto; rows: ImportRowDto[] }> {
  const response = await adminFetch(
    `${API_BASE_URL}/admin/resource-imports/${encodeURIComponent(batchId)}`,
    { headers: adminHeaders() },
  );
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function commitImportBatch(
  batchId: string,
  input: { acceptDuplicates?: number[]; acceptReview?: number[] },
): Promise<CommitImportResultDto> {
  const response = await adminFetch(
    `${API_BASE_URL}/admin/resource-imports/${encodeURIComponent(batchId)}/commit`,
    {
      method: 'POST',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        acceptDuplicates: input.acceptDuplicates ?? [],
        acceptReview: input.acceptReview ?? [],
      }),
    },
  );
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function cancelImportBatch(batchId: string): Promise<{ batch: ImportBatchDto }> {
  const response = await adminFetch(
    `${API_BASE_URL}/admin/resource-imports/${encodeURIComponent(batchId)}/cancel`,
    {
      method: 'POST',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    },
  );
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

// =========================================================================
// Resource Exports API
// =========================================================================

export function buildResourceExportQueryString(filters: ListResourcesQuery): string {
  const qs = new URLSearchParams();
  if (filters.q) qs.set('q', filters.q);
  if (filters.village) qs.set('village', filters.village);
  if (filters.group) qs.set('group', filters.group);
  if (filters.category) qs.set('category', filters.category);
  if (filters.nature) qs.set('nature', filters.nature);
  if (filters.status) qs.set('status', filters.status);
  if (filters.linked) qs.set('linked', filters.linked);
  if (filters.updatedFrom) qs.set('updatedFrom', filters.updatedFrom);
  if (filters.updatedTo) qs.set('updatedTo', filters.updatedTo);
  if (filters.sort) qs.set('sort', filters.sort);
  if (filters.order) qs.set('order', filters.order);
  return qs.toString();
}

export async function downloadResourcesExport(
  filters: ListResourcesQuery,
): Promise<{ filename: string; size: number }> {
  const qs = buildResourceExportQueryString(filters);
  const path = qs ? `/admin/resource-exports.xlsx?${qs}` : '/admin/resource-exports.xlsx';
  return downloadAuthenticatedFile(path, 'xuat-tai-nguyen-du-lich.xlsx');
}

// =========================================================================
// API Catalog API
// =========================================================================

export async function fetchApiCatalogJson(): Promise<ApiCatalogJsonDto> {
  const response = await adminFetch(`${API_BASE_URL}/admin/api-catalog.json`, {
    headers: adminHeaders(),
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function downloadApiCatalogXlsx(): Promise<{ filename: string; size: number }> {
  return downloadAuthenticatedFile('/admin/api-catalog.xlsx', 'MAP_TOUR_API_CATALOG.xlsx');
}

export async function downloadOpenApiJson(): Promise<{ filename: string; size: number }> {
  return downloadAuthenticatedFile('/admin/openapi.json', 'openapi.json');
}
