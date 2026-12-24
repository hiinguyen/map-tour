import { adminFetch, buildAdminAuthHeaders } from './auth';
import { SurveyApiError, toSurveyApiError } from './surveyClient';
import type {
  CreateResourceCategoryInput,
  ResourceCategoryEventDto,
  ResourceCategoryImpactDto,
  ResourceCategoryNode,
  ResourceCategoryToggleResultDto,
  UpdateResourceCategoryInput,
} from './surveyTypes';

const API_BASE_URL = import.meta.env.VITE_API_URL ?? '/api';

function adminHeaders(extra?: Record<string, string>): Record<string, string> {
  return buildAdminAuthHeaders(extra);
}

export async function createCategory(input: CreateResourceCategoryInput): Promise<ResourceCategoryNode> {
  const response = await adminFetch(`${API_BASE_URL}/admin/resource-categories`, {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function updateCategory(
  code: string,
  input: UpdateResourceCategoryInput,
): Promise<ResourceCategoryNode> {
  const response = await adminFetch(`${API_BASE_URL}/admin/resource-categories/${encodeURIComponent(code)}`, {
    method: 'PATCH',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function deactivateCategory(
  code: string,
  input: { revision: number; note?: string },
): Promise<ResourceCategoryToggleResultDto> {
  const response = await adminFetch(
    `${API_BASE_URL}/admin/resource-categories/${encodeURIComponent(code)}/deactivate`,
    {
      method: 'POST',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(input),
    },
  );
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function reactivateCategory(
  code: string,
  input: { revision: number; note?: string },
): Promise<ResourceCategoryToggleResultDto> {
  const response = await adminFetch(
    `${API_BASE_URL}/admin/resource-categories/${encodeURIComponent(code)}/reactivate`,
    {
      method: 'POST',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(input),
    },
  );
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function getCategoryImpact(
  code: string,
  parentCode?: string | null,
): Promise<ResourceCategoryImpactDto> {
  const params = new URLSearchParams();
  if (parentCode === null) {
    params.set('parentCode', 'null');
  } else if (typeof parentCode === 'string' && parentCode.length > 0) {
    params.set('parentCode', parentCode);
  }
  const query = params.toString() ? `?${params.toString()}` : '';
  const response = await adminFetch(
    `${API_BASE_URL}/admin/resource-categories/${encodeURIComponent(code)}/impact${query}`,
    { headers: adminHeaders() },
  );
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function getCategoryEvents(code: string): Promise<ResourceCategoryEventDto[]> {
  const response = await adminFetch(
    `${API_BASE_URL}/admin/resource-categories/${encodeURIComponent(code)}/events`,
    { headers: adminHeaders() },
  );
  if (!response.ok) throw await toSurveyApiError(response);
  const data = (await response.json()) as { events?: ResourceCategoryEventDto[] };
  return Array.isArray(data.events) ? data.events : [];
}

/**
 * Maps server error codes to clear, natural Vietnamese messages without exposing technical tokens.
 */
export function formatCategoryErrorMessage(error: unknown): string {
  if (error instanceof SurveyApiError) {
    switch (error.code) {
      case 'revision_conflict':
        return 'Danh mục đã được cập nhật ở nơi khác. Vui lòng tải lại dữ liệu trước khi tiếp tục.';
      case 'cycle':
        return 'Không thể chuyển danh mục vào chính nó hoặc vào mục con cháu của nó (tạo vòng lặp).';
      case 'field_locked':
        return error.message || 'Thuộc tính này được khoá theo tài liệu chuyên môn và không thể thay đổi.';
      case 'standard_leaf_locked':
        return (
          error.message ||
          'Không thể thêm danh mục con vào mục chuẩn có thể chọn. Hãy chọn một nhóm danh mục làm danh mục cha.'
        );
      case 'parent_in_use':
        return typeof error.usageCount === 'number'
          ? `Không thể chuyển mục này thành nhóm vì đang được gán cho ${error.usageCount} hồ sơ khảo sát.`
          : error.message || 'Danh mục cha đang được gán cho hồ sơ khảo sát nên chưa thể thêm mục con.';
      case 'category_not_selectable':
        return 'Danh mục này đã ngừng sử dụng hoặc không được phép chọn cho lần gán mới.';
      case 'code_already_exists':
        return error.message || 'Mã danh mục đã tồn tại. Vui lòng chọn mã khác.';
      case 'max_depth_exceeded':
        return 'Cây danh mục chỉ hỗ trợ tối đa 6 cấp. Vui lòng chọn danh mục cha ở cấp cao hơn.';
      case 'parent_not_found':
        return 'Danh mục cha không tồn tại hoặc đã thay đổi. Vui lòng tải lại danh sách.';
      default:
        if (error.errors && error.errors.length > 0) {
          return error.errors.map((e) => e.message).join(' ');
        }
        return error.message || 'Không thể thực hiện thao tác. Vui lòng thử lại.';
    }
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'Đã xảy ra lỗi không xác định. Vui lòng thử lại.';
}
