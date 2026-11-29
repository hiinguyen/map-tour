import { createContext, createElement, useContext, type ReactNode } from 'react';
import { adminFetch, buildAdminAuthHeaders, getAccessToken } from './auth';
import type {
  CommonSurveyRecord,
  ContributionRecordDto,
  CreateContributionInput,
  CreateContributionResult,
  DeleteSurveyMediaResult,
  FieldError,
  FormDef,
  SaveContributionInput,
  SaveSurveyDraftInput,
  SurveyRecordDto,
  UploadSurveyMediaResult,
} from './surveyTypes';

const API_BASE_URL = import.meta.env.VITE_API_URL ?? '/api';

export class SurveyApiError extends Error {
  readonly status: number;
  readonly errors?: FieldError[];
  readonly code?: string;
  readonly usageCount?: number;
  readonly fields?: string[];

  constructor(
    status: number,
    message: string,
    options?: { errors?: FieldError[]; code?: string; usageCount?: number; fields?: string[] },
  ) {
    super(message);
    this.name = 'SurveyApiError';
    this.status = status;
    this.errors = options?.errors;
    this.code = options?.code;
    this.usageCount = options?.usageCount;
    this.fields = options?.fields;
  }
}

export async function toSurveyApiError(response: Response): Promise<SurveyApiError> {
  try {
    const body = (await response.json()) as {
      error?: string | { code?: string; message?: string };
      code?: string;
      errors?: FieldError[];
      usageCount?: number;
      count?: number;
      fields?: string[];
    };
    const fallback =
      response.status === 413
        ? 'Hồ sơ quá lớn để lưu một lần — hãy rút gọn nội dung dài.'
        : response.status === 429
          ? 'Bạn thao tác quá nhanh, vui lòng thử lại sau.'
          : response.status === 403
            ? 'Bạn không có quyền thực hiện thao tác này.'
            : 'Không thể hoàn thành yêu cầu. Vui lòng thử lại.';
    const message =
      typeof body.error === 'string'
        ? body.error
        : typeof body.error === 'object' && body.error !== null && typeof body.error.message === 'string'
          ? body.error.message
          : fallback;
    const code =
      typeof body.code === 'string'
        ? body.code
        : typeof body.error === 'object' && body.error !== null && typeof body.error.code === 'string'
          ? body.error.code
          : undefined;
    return new SurveyApiError(response.status, message, {
      code,
      errors: Array.isArray(body.errors) ? body.errors : undefined,
      usageCount:
        typeof body.usageCount === 'number'
          ? body.usageCount
          : typeof body.count === 'number'
            ? body.count
            : undefined,
      fields: Array.isArray(body.fields) ? body.fields : undefined,
    });
  } catch {
    if (response.status === 413) {
      return new SurveyApiError(413, 'Hồ sơ quá lớn để lưu một lần — hãy rút gọn nội dung dài.');
    }
    if (response.status === 429) {
      return new SurveyApiError(429, 'Bạn thao tác quá nhanh, vui lòng thử lại sau.');
    }
    return new SurveyApiError(response.status, 'Không thể hoàn thành yêu cầu. Vui lòng thử lại.');
  }
}

export interface SurveyClient {
  readonly mode: 'admin' | 'public';
  fetchForms(): Promise<FormDef[]>;
  getRecord(id: string): Promise<CommonSurveyRecord>;
  save(id: string, input: SaveSurveyDraftInput | SaveContributionInput): Promise<CommonSurveyRecord>;
  submit?(id: string, revision: number): Promise<ContributionRecordDto>;
  uploadMedia(id: string, fieldKey: string, file: File): Promise<UploadSurveyMediaResult>;
  deleteMedia(id: string, mediaId: string): Promise<DeleteSurveyMediaResult>;
  fetchMediaBlob(id: string, mediaId: string): Promise<Blob>;
}

export function createAdminSurveyClient(): SurveyClient {
  function headers(extra?: Record<string, string>): Record<string, string> {
    return buildAdminAuthHeaders(extra);
  }

  return {
    mode: 'admin',
    async fetchForms(): Promise<FormDef[]> {
      const res = await adminFetch(`${API_BASE_URL}/admin/surveys/forms`, { headers: headers() });
      if (!res.ok) throw await toSurveyApiError(res);
      return res.json();
    },
    async getRecord(id: string): Promise<SurveyRecordDto> {
      const res = await adminFetch(`${API_BASE_URL}/admin/surveys/${encodeURIComponent(id)}`, {
        headers: headers(),
      });
      if (!res.ok) throw await toSurveyApiError(res);
      return res.json();
    },
    async save(id: string, input: SaveSurveyDraftInput): Promise<SurveyRecordDto> {
      const res = await adminFetch(`${API_BASE_URL}/admin/surveys/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(input),
      });
      if (!res.ok) throw await toSurveyApiError(res);
      return res.json();
    },
    async uploadMedia(id: string, fieldKey: string, file: File): Promise<UploadSurveyMediaResult> {
      const formData = new FormData();
      formData.append('file', file);
      const res = await adminFetch(
        `${API_BASE_URL}/admin/surveys/${encodeURIComponent(id)}/media?field=${encodeURIComponent(fieldKey)}`,
        {
          method: 'POST',
          headers: headers(),
          body: formData,
        },
      );
      if (!res.ok) throw await toSurveyApiError(res);
      return res.json();
    },
    async deleteMedia(id: string, mediaId: string): Promise<DeleteSurveyMediaResult> {
      const res = await adminFetch(
        `${API_BASE_URL}/admin/surveys/${encodeURIComponent(id)}/media/${encodeURIComponent(mediaId)}`,
        {
          method: 'DELETE',
          headers: headers(),
        },
      );
      if (!res.ok) throw await toSurveyApiError(res);
      return res.json();
    },
    async fetchMediaBlob(id: string, mediaId: string): Promise<Blob> {
      const res = await adminFetch(
        `${API_BASE_URL}/admin/surveys/${encodeURIComponent(id)}/media/${encodeURIComponent(mediaId)}/file`,
        {
          headers: headers(),
        },
      );
      if (!res.ok) throw await toSurveyApiError(res);
      return res.blob();
    },
  };
}

export function createPublicSurveyClient(token: string): SurveyClient {
  // Token is sent strictly in the `x-survey-token` header — never in URLs or query strings.
  function headers(extra?: Record<string, string>): Record<string, string> {
    return { 'x-survey-token': token, ...extra };
  }

  return {
    mode: 'public',
    async fetchForms(): Promise<FormDef[]> {
      return fetchPublicSurveyForms();
    },
    async getRecord(id: string): Promise<ContributionRecordDto> {
      const res = await fetch(`${API_BASE_URL}/public/surveys/${encodeURIComponent(id)}`, {
        headers: headers(),
      });
      if (!res.ok) throw await toSurveyApiError(res);
      return res.json();
    },
    async save(id: string, input: SaveContributionInput): Promise<ContributionRecordDto> {
      const payload: SaveContributionInput = {
        revision: input.revision,
        title: input.title,
        answers: input.answers,
        restrictedAnswers: input.restrictedAnswers,
      };
      const res = await fetch(`${API_BASE_URL}/public/surveys/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw await toSurveyApiError(res);
      return res.json();
    },
    async submit(id: string, revision: number): Promise<ContributionRecordDto> {
      const res = await fetch(`${API_BASE_URL}/public/surveys/${encodeURIComponent(id)}/submit`, {
        method: 'POST',
        headers: headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ revision }),
      });
      if (!res.ok) throw await toSurveyApiError(res);
      return res.json();
    },
    async uploadMedia(id: string, fieldKey: string, file: File): Promise<UploadSurveyMediaResult> {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch(
        `${API_BASE_URL}/public/surveys/${encodeURIComponent(id)}/media?field=${encodeURIComponent(fieldKey)}`,
        {
          method: 'POST',
          headers: headers(),
          body: formData,
        },
      );
      if (!res.ok) throw await toSurveyApiError(res);
      return res.json();
    },
    async deleteMedia(id: string, mediaId: string): Promise<DeleteSurveyMediaResult> {
      const res = await fetch(
        `${API_BASE_URL}/public/surveys/${encodeURIComponent(id)}/media/${encodeURIComponent(mediaId)}`,
        {
          method: 'DELETE',
          headers: headers(),
        },
      );
      if (!res.ok) throw await toSurveyApiError(res);
      return res.json();
    },
    async fetchMediaBlob(id: string, mediaId: string): Promise<Blob> {
      const res = await fetch(
        `${API_BASE_URL}/public/surveys/${encodeURIComponent(id)}/media/${encodeURIComponent(mediaId)}/file`,
        {
          headers: headers(),
        },
      );
      if (!res.ok) throw await toSurveyApiError(res);
      return res.blob();
    },
  };
}

export async function fetchPublicSurveyForms(): Promise<FormDef[]> {
  const res = await fetch(`${API_BASE_URL}/public/surveys/forms`);
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

export async function createPublicContribution(
  input: CreateContributionInput,
): Promise<CreateContributionResult> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getAccessToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${API_BASE_URL}/public/surveys`, {
    method: 'POST',
    headers,
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await toSurveyApiError(res);
  return res.json();
}

const SurveyClientContext = createContext<SurveyClient | null>(null);

export function SurveyClientProvider({
  client,
  children,
}: {
  client: SurveyClient;
  children: ReactNode;
}) {
  return createElement(SurveyClientContext.Provider, { value: client }, children);
}

export function useSurveyClient(): SurveyClient {
  const client = useContext(SurveyClientContext);
  if (!client) {
    throw new Error('useSurveyClient must be used inside a SurveyClientProvider');
  }
  return client;
}
