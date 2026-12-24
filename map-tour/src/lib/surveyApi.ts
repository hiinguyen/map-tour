import { adminFetch, buildAdminAuthHeaders } from './auth';
import { SurveyApiError, toSurveyApiError } from './surveyClient';
import type {
  FormDef,
  ResourceCategoryCatalogueDto,
  SaveSurveyDraftInput,
  SetSurveyCategoriesInput,
  SurveyLinkOptionsDto,
  SurveyRecordDto,
  SurveySummaryDto,
} from './surveyTypes';

export { SurveyApiError } from './surveyClient';

const API_BASE_URL = import.meta.env.VITE_API_URL ?? '/api';

function adminHeaders(extra?: Record<string, string>): Record<string, string> {
  return buildAdminAuthHeaders(extra);
}

export async function fetchSurveyForms(): Promise<FormDef[]> {
  const response = await adminFetch(`${API_BASE_URL}/admin/surveys/forms`, {
    headers: adminHeaders(),
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function fetchSurveys(filters?: {
  formKey?: string;
  villageId?: string;
  status?: string;
  source?: string;
  category?: string;
}): Promise<SurveySummaryDto[]> {
  const params = new URLSearchParams();
  if (filters?.formKey) params.set('formKey', filters.formKey);
  if (filters?.villageId) params.set('villageId', filters.villageId);
  if (filters?.status) params.set('status', filters.status);
  if (filters?.source) params.set('source', filters.source);
  if (filters?.category) params.set('category', filters.category);
  const query = params.toString() ? `?${params.toString()}` : '';

  const response = await adminFetch(`${API_BASE_URL}/admin/surveys${query}`, {
    headers: adminHeaders(),
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function fetchResourceCategories(): Promise<ResourceCategoryCatalogueDto> {
  const response = await adminFetch(`${API_BASE_URL}/admin/resource-categories`, {
    headers: adminHeaders(),
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function setSurveyCategories(
  id: string,
  input: SetSurveyCategoriesInput,
): Promise<SurveyRecordDto> {
  const response = await adminFetch(`${API_BASE_URL}/admin/surveys/${encodeURIComponent(id)}/categories`, {
    method: 'PUT',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function fetchSurveyRecord(id: string): Promise<SurveyRecordDto> {
  const response = await adminFetch(`${API_BASE_URL}/admin/surveys/${encodeURIComponent(id)}`, {
    headers: adminHeaders(),
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function saveSurveyDraft(id: string, input: SaveSurveyDraftInput): Promise<SurveyRecordDto> {
  const response = await adminFetch(`${API_BASE_URL}/admin/surveys/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export async function fetchSurveyLinkOptions(id: string): Promise<SurveyLinkOptionsDto> {
  const response = await adminFetch(`${API_BASE_URL}/admin/surveys/${encodeURIComponent(id)}/link-options`, {
    headers: adminHeaders(),
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

export type ReviewDecision = 'approve' | 'return' | 'reject';

export async function reviewSurveyRecord(
  id: string,
  input: { revision: number; decision: ReviewDecision; note?: string },
): Promise<SurveyRecordDto> {
  const response = await adminFetch(`${API_BASE_URL}/admin/surveys/${encodeURIComponent(id)}/review`, {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!response.ok) throw await toSurveyApiError(response);
  return response.json();
}

// Keep SurveyApiError referenced for downstream re-export clarity
void SurveyApiError;
