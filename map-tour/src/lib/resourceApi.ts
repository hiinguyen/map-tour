import { adminFetch, buildAdminAuthHeaders } from './auth';
import { SurveyApiError, toSurveyApiError } from './surveyClient';
import type { FormKey, ResourceCategoryRef } from './surveyTypes';

const API_BASE_URL = import.meta.env.VITE_API_URL ?? '/api';

export type ResourceGroup = FormKey | 'tu_nhien';

export const ALL_RESOURCE_GROUPS: readonly ResourceGroup[] = [
  'kien_truc',
  'my_thuat',
  'phi_vat_the',
  'canh_quan',
  'san_pham',
  'tu_nhien',
] as const;

export const RESOURCE_GROUP_LABELS: Readonly<Record<ResourceGroup, string>> = {
  kien_truc: 'Di sản kiến trúc',
  my_thuat: 'Mỹ thuật',
  phi_vat_the: 'Di sản phi vật thể',
  canh_quan: 'Tổ hợp cảnh quan',
  san_pham: 'Sản phẩm làng nghề',
  tu_nhien: 'Tài nguyên tự nhiên',
};

export type ResourceNature = 'culture' | 'nature';

export const RESOURCE_NATURE_LABELS: Readonly<Record<ResourceNature, string>> = {
  culture: 'Văn hoá',
  nature: 'Tự nhiên',
};

export type ResourceStatus = 'draft' | 'pending_review' | 'verified' | 'archived';

export const ALL_RESOURCE_STATUSES: readonly ResourceStatus[] = [
  'draft',
  'pending_review',
  'verified',
  'archived',
] as const;

export const RESOURCE_STATUS_LABELS: Readonly<Record<ResourceStatus, string>> = {
  draft: 'Hồ sơ mới',
  pending_review: 'Chờ kiểm tra',
  verified: 'Đã xác minh',
  archived: 'Lưu trữ',
};

export type ResourceStatusAction = 'submit' | 'return' | 'verify' | 'archive' | 'restore';

export type ResourceSourceType = 'manual' | 'linked_entity' | 'import';

export const RESOURCE_SOURCE_TYPE_LABELS: Readonly<Record<ResourceSourceType, string>> = {
  manual: 'Tạo thủ công',
  linked_entity: 'Liên kết dữ liệu có sẵn',
  import: 'Nhập từ tệp',
};

export type LinkedEntityType =
  | 'site'
  | 'heritage_building'
  | 'decorative_art'
  | 'intangible'
  | 'craft_product';

export const ALL_LINKED_ENTITY_TYPES: readonly LinkedEntityType[] = [
  'site',
  'heritage_building',
  'decorative_art',
  'intangible',
  'craft_product',
] as const;

export const LINKED_ENTITY_TYPE_LABELS: Readonly<Record<LinkedEntityType, string>> = {
  site: 'Điểm bản đồ',
  heritage_building: 'Công trình di sản',
  decorative_art: 'Mỹ thuật & hiện vật',
  intangible: 'Di sản phi vật thể',
  craft_product: 'Sản phẩm làng nghề',
};

export type ResourceEventAction =
  | 'created'
  | 'registered'
  | 'updated'
  | 'status_changed'
  | 'archived'
  | 'restored'
  | 'categorized'
  | 'survey_linked'
  | 'survey_unlinked'
  | 'media_added'
  | 'media_removed'
  | 'imported';

export const RESOURCE_EVENT_ACTION_LABELS: Readonly<Record<ResourceEventAction, string>> = {
  created: 'Tạo tài nguyên mới',
  registered: 'Đăng ký từ dữ liệu có sẵn',
  updated: 'Cập nhật thông tin',
  status_changed: 'Chuyển trạng thái',
  archived: 'Đưa vào lưu trữ',
  restored: 'Khôi phục từ lưu trữ',
  categorized: 'Cập nhật danh mục',
  survey_linked: 'Liên kết hồ sơ khảo sát',
  survey_unlinked: 'Gỡ liên kết hồ sơ khảo sát',
  media_added: 'Tải lên ảnh / minh chứng',
  media_removed: 'Gỡ ảnh / minh chứng',
  imported: 'Nhập từ tệp dữ liệu',
};

export type OverridableField =
  | 'name'
  | 'shortDescription'
  | 'description'
  | 'addressText'
  | 'position';

export interface LinkedEntitySummaryDto {
  type: LinkedEntityType;
  id: string;
  name: string;
}

export interface ResourceCategoriesDto {
  primary: ResourceCategoryRef | null;
  secondary: ResourceCategoryRef[];
}

export interface ResourceMediaDto {
  id: string;
  kind: string;
  url: string;
  caption: string | null;
  isCover: boolean;
  createdAt: string;
}

export interface EntityMediaDto {
  id: string;
  kind: string;
  url: string;
  caption: string | null;
  attribution: string | null;
  ownerEntityType: string;
  ownerEntityId: string;
  readOnly: true;
  createdAt: string;
}

export interface ResourceLinkedSurveyDto {
  id: string;
  formKey: FormKey;
  title: string;
  status: string;
  villageId: string;
  submittedAt: string | null;
  reviewedAt: string | null;
  linkedAt: string;
}

export interface DuplicateWarningDto {
  id: string;
  code: string;
  name: string;
  villageId: string;
  villageName: string;
  status: ResourceStatus;
  reasons: Array<'same_name' | 'nearby'>;
  distanceMeters: number | null;
}

export interface ResourceEventDto {
  id: string;
  resourceId: string;
  action: ResourceEventAction;
  actor: 'admin';
  actorLabel: string;
  requestId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  note: string | null;
  createdAt: string;
}

export interface ResourceSummaryDto {
  id: string;
  code: string;
  villageId: string;
  villageName: string;
  villageSlug: string | null;
  resourceGroup: ResourceGroup;
  nature: ResourceNature;
  name: string;
  shortDescription: string | null;
  addressText: string | null;
  positionLat: number | null;
  positionLng: number | null;
  coordinateWarning: boolean;
  overrides: OverridableField[];
  linkedEntity: LinkedEntitySummaryDto | null;
  status: ResourceStatus;
  archivedFromStatus: Exclude<ResourceStatus, 'archived'> | null;
  archiveReason: string | null;
  sourceType: ResourceSourceType;
  sourceName: string | null;
  externalRef: string | null;
  primaryCategory: ResourceCategoryRef | null;
  secondaryCategories: ResourceCategoryRef[];
  coverMediaId: string | null;
  coverUrl: string | null;
  surveyCount: number;
  mediaCount: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface ResourceDetailDto extends ResourceSummaryDto {
  description: string | null;
  sourceNote: string | null;
  importBatchId: string | null;
  attributes: Record<string, unknown>;
  attributesFormVersion: string | null;
  categories: ResourceCategoriesDto;
  linkedSurveys: ResourceLinkedSurveyDto[];
  media: ResourceMediaDto[];
  entityMedia: EntityMediaDto[];
  duplicateWarnings: DuplicateWarningDto[];
}

export interface ListResourcesResultDto {
  items: ResourceSummaryDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface UnregisteredEntityDto {
  entityType: LinkedEntityType;
  entityId: string;
  name: string;
  villageId: string;
  villageName: string;
  villageSlug: string | null;
  suggestedResourceGroup: ResourceGroup | null;
  detail: string | null;
}

export interface ListUnregisteredResultDto {
  items: UnregisteredEntityDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ListResourcesQuery {
  q?: string;
  village?: string;
  group?: string;
  category?: string;
  nature?: string;
  status?: string;
  linked?: string;
  updatedFrom?: string;
  updatedTo?: string;
  sort?: 'name' | 'updated_at' | 'code';
  order?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface CreateResourceInput {
  villageId: string;
  resourceGroup: ResourceGroup;
  name: string;
  shortDescription?: string | null;
  description?: string | null;
  addressText?: string | null;
  positionLat?: number | null;
  positionLng?: number | null;
  sourceName?: string | null;
  sourceNote?: string | null;
  externalRef?: string | null;
  attributes?: Record<string, unknown>;
}

export interface PatchResourceInput {
  revision: number;
  name?: string | null;
  shortDescription?: string | null;
  description?: string | null;
  addressText?: string | null;
  positionLat?: number | null;
  positionLng?: number | null;
  sourceName?: string | null;
  sourceNote?: string | null;
  externalRef?: string | null;
  attributes?: Record<string, unknown>;
  clear?: OverridableField[];
}

function adminHeaders(extra?: Record<string, string>): Record<string, string> {
  return buildAdminAuthHeaders(extra);
}

export function isUnauthorizedError(error: unknown): boolean {
  return error instanceof SurveyApiError && error.status === 401;
}

export function isRevisionConflictError(error: unknown): boolean {
  return (
    error instanceof SurveyApiError &&
    (error.code === 'revision_conflict' || error.status === 409)
  );
}

/**
 * Maps backend resource API error codes & HTTP statuses to clean Vietnamese messages
 * without exposing raw error codes, English field names, or technical jargon.
 */
export function formatResourceErrorMessage(error: unknown): string {
  if (error instanceof SurveyApiError) {
    if (error.status === 401) {
      return 'Khóa quản trị không đúng hoặc đã hết hiệu lực. Vui lòng nhập lại khóa hợp lệ.';
    }
    if (error.status === 413) {
      return 'Tệp hoặc dữ liệu tải lên vượt quá dung lượng cho phép (tối đa 10 MB).';
    }
    switch (error.code) {
      case 'revision_conflict':
        return 'Hồ sơ tài nguyên đã được cập nhật ở nơi khác. Vui lòng tải lại dữ liệu mới nhất trước khi lưu.';
      case 'resource_archived':
        return 'Tài nguyên đang ở trạng thái lưu trữ. Hãy khôi phục trước khi thực hiện chỉnh sửa.';
      case 'entity_already_registered':
        return 'Mục dữ liệu này đã được đăng ký quản lý tài nguyên trước đó.';
      case 'entity_not_found':
        return 'Không tìm thấy dữ liệu gốc tương ứng. Vui lòng tải lại danh sách.';
      case 'invalid_resource_group':
        return 'Vui lòng chọn nhóm tài nguyên du lịch hợp lệ.';
      case 'resource_group_required':
        return 'Vui lòng chọn nhóm tài nguyên trước khi đăng ký mục này.';
      case 'invalid_entity_type':
        return 'Loại dữ liệu cần đăng ký không hợp lệ.';
      case 'invalid_coordinates':
        return 'Toạ độ không hợp lệ. Vui lòng nhập đồng thời cả vĩ độ (-90..90) và kinh độ (-180..180).';
      case 'attribute_not_allowed':
        return 'Có trường thông tin chuyên ngành không áp dụng cho nhóm tài nguyên này.';
      case 'invalid_attributes':
        if (error.errors && error.errors.length > 0) {
          return error.errors.map((e) => e.message).join(' ');
        }
        return 'Giá trị thông tin chuyên ngành chưa hợp lệ. Vui lòng kiểm tra lại các trường đã nhập.';
      case 'category_not_selectable':
        return 'Danh mục đã ngừng sử dụng hoặc không phải mục lá đang cho phép chọn.';
      case 'category_required':
        return 'Cần chọn danh mục tài nguyên chính trước khi xác minh hoặc lưu.';
      case 'cannot_clear_unlinked':
        return 'Chỉ tài nguyên liên kết dữ liệu gốc mới có thể dùng lại giá trị gốc.';
      case 'survey_not_linkable':
        return 'Chỉ được liên kết hồ sơ khảo sát đã được duyệt và thuộc cùng làng với tài nguyên.';
      case 'survey_not_found':
        return 'Không tìm thấy hồ sơ khảo sát cần liên kết.';
      case 'survey_already_linked':
        return 'Hồ sơ khảo sát này đã được liên kết với tài nguyên.';
      case 'entity_media_readonly':
        return 'Ảnh thuộc dữ liệu gốc chỉ cho phép xem, không thể xoá tại đây.';
      case 'invalid_cover_media':
        return 'Chỉ có thể chọn tệp ảnh (JPG, PNG, WEBP) làm ảnh đại diện.';
      case 'invalid_status_transition':
        return 'Không thể chuyển sang trạng thái này từ trạng thái hiện tại.';
      case 'archive_reason_required':
        return 'Vui lòng nhập lý do trước khi chuyển tài nguyên vào lưu trữ.';
      case 'verify_requirements_not_met':
        return 'Để xác minh, tài nguyên cần có đầy đủ tên, làng và danh mục tài nguyên chính.';
      case 'duplicate_external_ref':
        return 'Mã tham chiếu ngoài đã tồn tại trong cùng nguồn dữ liệu. Vui lòng kiểm tra lại.';
      case 'invalid_file_type':
        return 'Định dạng tệp không được hỗ trợ. Chỉ chấp nhận ảnh JPG, PNG, WEBP hoặc tài liệu PDF.';
      case 'file_too_large':
        return 'Tệp tải lên vượt quá dung lượng tối đa 10 MB.';
      default: {
        if (error.errors && error.errors.length > 0) {
          return error.errors.map((e) => e.message).join(' ');
        }
        const cleaned = (error.message ?? '').replace(/\s*\([^)]*status\s*=[^)]*\)/gi, '').trim();
        return cleaned || 'Không thể thực hiện thao tác. Vui lòng thử lại.';
      }
    }
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'Đã xảy ra lỗi không xác định. Vui lòng thử lại.';
}

export async function listResources(query: ListResourcesQuery): Promise<ListResourcesResultDto> {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.village) params.set('village', query.village);
  if (query.group) params.set('group', query.group);
  if (query.category) params.set('category', query.category);
  if (query.nature) params.set('nature', query.nature);
  if (query.status) params.set('status', query.status);
  if (query.linked) params.set('linked', query.linked);
  if (query.updatedFrom) params.set('updatedFrom', query.updatedFrom);
  if (query.updatedTo) params.set('updatedTo', query.updatedTo);
  if (query.sort) params.set('sort', query.sort);
  if (query.order) params.set('order', query.order);
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(query.pageSize));

  const qs = params.toString() ? `?${params.toString()}` : '';
  const res = await adminFetch(`${API_BASE_URL}/admin/resources${qs}`, {
    headers: adminHeaders(),
  });
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

export async function getResource(id: string): Promise<ResourceDetailDto> {
  const res = await adminFetch(`${API_BASE_URL}/admin/resources/${encodeURIComponent(id)}`, {
    headers: adminHeaders(),
  });
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

export async function createResource(input: CreateResourceInput): Promise<ResourceDetailDto> {
  const res = await adminFetch(`${API_BASE_URL}/admin/resources`, {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

export async function registerEntityAsResource(input: {
  entityType: LinkedEntityType;
  entityId: string;
  resourceGroup?: ResourceGroup;
}): Promise<ResourceDetailDto> {
  const res = await adminFetch(`${API_BASE_URL}/admin/resources/register`, {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

export async function listUnregisteredEntities(filters: {
  village?: string;
  entityType?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}): Promise<ListUnregisteredResultDto> {
  const params = new URLSearchParams();
  if (filters.village) params.set('village', filters.village);
  if (filters.entityType) params.set('entityType', filters.entityType);
  if (filters.q) params.set('q', filters.q);
  if (filters.page) params.set('page', String(filters.page));
  if (filters.pageSize) params.set('pageSize', String(filters.pageSize));

  const qs = params.toString() ? `?${params.toString()}` : '';
  const res = await adminFetch(`${API_BASE_URL}/admin/resources/unregistered${qs}`, {
    headers: adminHeaders(),
  });
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

export async function patchResource(
  id: string,
  input: PatchResourceInput,
): Promise<ResourceDetailDto> {
  const res = await adminFetch(`${API_BASE_URL}/admin/resources/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

export async function transitionResourceStatus(
  id: string,
  input: { action: ResourceStatusAction; reason?: string; revision: number },
): Promise<ResourceDetailDto> {
  const res = await adminFetch(`${API_BASE_URL}/admin/resources/${encodeURIComponent(id)}/status`, {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

export async function setResourceCategories(
  id: string,
  input: { primary: string | null; secondary: string[]; revision: number },
): Promise<ResourceDetailDto> {
  const res = await adminFetch(`${API_BASE_URL}/admin/resources/${encodeURIComponent(id)}/categories`, {
    method: 'PUT',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

export async function linkSurveyToResource(
  id: string,
  input: { surveyRecordId: string; revision: number },
): Promise<ResourceDetailDto> {
  const res = await adminFetch(`${API_BASE_URL}/admin/resources/${encodeURIComponent(id)}/surveys`, {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

export async function unlinkSurveyFromResource(
  id: string,
  surveyId: string,
  revision: number,
): Promise<ResourceDetailDto> {
  const res = await adminFetch(
    `${API_BASE_URL}/admin/resources/${encodeURIComponent(id)}/surveys/${encodeURIComponent(surveyId)}?revision=${revision}`,
    {
      method: 'DELETE',
      headers: adminHeaders(),
    },
  );
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

export async function uploadResourceMedia(
  id: string,
  file: File,
  options: { caption?: string; revision: number },
): Promise<{ media: ResourceMediaDto; revision: number }> {
  const formData = new FormData();
  formData.append('file', file);
  if (options.caption && options.caption.trim()) {
    formData.append('caption', options.caption.trim());
  }
  formData.append('revision', String(options.revision));

  const res = await adminFetch(`${API_BASE_URL}/admin/resources/${encodeURIComponent(id)}/media`, {
    method: 'POST',
    headers: adminHeaders(),
    body: formData,
  });
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

export async function deleteResourceMedia(
  id: string,
  mediaId: string,
  revision: number,
): Promise<{ revision: number }> {
  const res = await adminFetch(
    `${API_BASE_URL}/admin/resources/${encodeURIComponent(id)}/media/${encodeURIComponent(mediaId)}?revision=${revision}`,
    {
      method: 'DELETE',
      headers: adminHeaders(),
    },
  );
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

export async function setResourceCover(
  id: string,
  mediaId: string | null,
  revision: number,
): Promise<ResourceDetailDto> {
  const res = await adminFetch(`${API_BASE_URL}/admin/resources/${encodeURIComponent(id)}/cover`, {
    method: 'PUT',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ mediaId, revision }),
  });
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

/**
 * Fetches a private resource media file with authenticated admin headers as a Blob for
 * preview/display via `URL.createObjectURL()`.
 */
export async function fetchResourceMediaBlob(
  resourceId: string,
  mediaId: string,
): Promise<Blob> {
  const res = await adminFetch(
    `${API_BASE_URL}/admin/resources/${encodeURIComponent(resourceId)}/media/${encodeURIComponent(mediaId)}/file`,
    {
      headers: adminHeaders(),
    },
  );
  if (!res.ok) throw await toSurveyApiError(res);
  return res.blob();
}

export async function listResourceEvents(id: string): Promise<ResourceEventDto[]> {
  const res = await adminFetch(`${API_BASE_URL}/admin/resources/${encodeURIComponent(id)}/events`, {
    headers: adminHeaders(),
  });
  if (!res.ok) throw await toSurveyApiError(res);
  const body = (await res.json()) as { events?: ResourceEventDto[] };
  return Array.isArray(body.events) ? body.events : [];
}

export async function findDuplicateResources(params: {
  name?: string;
  village?: string;
  lat?: number | null;
  lng?: number | null;
  excludeId?: string;
}): Promise<DuplicateWarningDto[]> {
  const qs = new URLSearchParams();
  if (params.name && params.name.trim()) qs.set('name', params.name.trim());
  if (params.village) qs.set('village', params.village);
  if (params.lat !== undefined && params.lat !== null && params.lng !== undefined && params.lng !== null) {
    qs.set('lat', String(params.lat));
    qs.set('lng', String(params.lng));
  }
  if (params.excludeId) qs.set('excludeId', params.excludeId);
  if (!qs.toString()) return [];

  const res = await adminFetch(`${API_BASE_URL}/admin/resources/duplicates?${qs.toString()}`, {
    headers: adminHeaders(),
  });
  if (!res.ok) throw await toSurveyApiError(res);
  const body = (await res.json()) as { items?: DuplicateWarningDto[] };
  return Array.isArray(body.items) ? body.items : [];
}
