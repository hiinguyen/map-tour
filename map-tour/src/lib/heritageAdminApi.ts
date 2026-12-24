import { iamFetch } from './auth';

const API_V1_BASE = `${import.meta.env.VITE_API_URL ?? '/api'}/v1`;

export type WorkImportProfile = 'A' | 'B';
export type WorkRevisionState =
  | 'draft'
  | 'submitted'
  | 'in_review'
  | 'approved'
  | 'returned'
  | 'rejected'
  | 'published'
  | 'superseded';

export type MediaAvailability = 'missing' | 'external_unverified' | 'available' | 'broken';
export type MediaRightsStatus = 'pending' | 'granted' | 'restricted' | 'denied';
export type MediaAssetType =
  | 'IMAGE'
  | 'DRAWING'
  | 'PANORAMA_360'
  | 'AUDIO'
  | 'VIDEO'
  | 'MODEL_3D';

export type WorkSectionType =
  | 'general_intro'
  | 'courtyard'
  | 'building'
  | 'roof'
  | 'frame'
  | 'porch'
  | 'interior'
  | 'detail'
  | 'other';

export type WorkMediaLinkRole =
  | 'cover'
  | 'gallery'
  | 'detail'
  | 'plan'
  | 'section_drawing'
  | 'panorama'
  | 'narration_audio'
  | 'narration_video'
  | 'evidence';

export type GeoVerification = 'unverified' | 'verified';
export type GeoDisplayPermission = 'public' | 'restricted' | 'hidden';

export const REVISION_STATE_LABELS: Record<WorkRevisionState, string> = {
  draft: 'Bản nháp',
  submitted: 'Chờ duyệt',
  in_review: 'Đang kiểm duyệt',
  approved: 'Đã phê duyệt',
  returned: 'Trả lại chỉnh sửa',
  rejected: 'Từ chối',
  published: 'Đã công bố',
  superseded: 'Đã thay thế',
};

export const AVAILABILITY_LABELS: Record<MediaAvailability, string> = {
  missing: 'Thiếu tệp gốc',
  external_unverified: 'Liên kết ngoài chưa xác minh',
  available: 'Tệp gốc sẵn sàng',
  broken: 'Tệp gốc hỏng',
};

export const RIGHTS_STATUS_LABELS: Record<MediaRightsStatus, string> = {
  pending: 'Chờ duyệt quyền',
  granted: 'Đã cấp quyền công khai',
  restricted: 'Hạn chế nội bộ',
  denied: 'Từ chối cấp quyền',
};

export const SECTION_TYPE_LABELS: Record<WorkSectionType, string> = {
  general_intro: 'Giới thiệu chung',
  courtyard: 'Khuôn viên / Sân',
  building: 'Công trình chính',
  roof: 'Mái',
  frame: 'Kết cấu khung',
  porch: 'Hiên / Tiền tế',
  interior: 'Nội thất',
  detail: 'Chi tiết kiến trúc',
  other: 'Hạng mục khác',
};

export const MEDIA_ROLE_LABELS: Record<WorkMediaLinkRole, string> = {
  cover: 'Ảnh bìa',
  gallery: 'Thư viện ảnh',
  detail: 'Chi tiết',
  plan: 'Bản vẽ mặt bằng',
  section_drawing: 'Bản vẽ mặt cắt',
  panorama: 'Toàn cảnh 360°',
  narration_audio: 'Âm thanh thuyết minh',
  narration_video: 'Video thuyết minh',
  evidence: 'Tư liệu đối chiếu',
};

export interface PublicationViolationDto {
  code: string;
  sectionId?: string;
  assetId?: string;
  message: string;
}

export class HeritageAdminApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HeritageAdminApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  get violations(): PublicationViolationDto[] {
    const raw = this.details?.violations;
    return Array.isArray(raw) ? (raw as PublicationViolationDto[]) : [];
  }
}

async function parseResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let code = `http_${res.status}`;
    let message = `Yêu cầu thất bại (HTTP ${res.status}).`;
    let details: Record<string, unknown> | undefined;
    try {
      const body = (await res.json()) as {
        error?: { code?: string; message?: string; details?: Record<string, unknown> } | string;
      };
      if (body.error && typeof body.error === 'object') {
        if (body.error.code) code = body.error.code;
        if (body.error.message) message = body.error.message;
        if (body.error.details) details = body.error.details;
      } else if (typeof body.error === 'string') {
        message = body.error;
      }
    } catch {
      // Ignore JSON parse errors on non-JSON error responses
    }
    throw new HeritageAdminApiError(res.status, code, message, details);
  }
  return (await res.json()) as T;
}

export function formatAdminError(error: unknown): string {
  if (error instanceof HeritageAdminApiError) {
    if (error.code === 'revision_locked') {
      return 'Bản nháp đang bị khóa chỉnh sửa vì phiên bản đã được gửi duyệt hoặc đang kiểm duyệt. Vui lòng rút lại hoặc chờ quyết định kiểm duyệt.';
    }
    if (error.code === 'self_review_forbidden') {
      return 'Không thể tự kiểm duyệt: người duyệt phải khác người đã gửi duyệt và khác mọi người đã chỉnh sửa phiên bản này.';
    }
    if (error.code === 'reason_required') {
      return 'Vui lòng nhập lý do trả lại / từ chối (từ 3 đến 2000 ký tự).';
    }
    if (error.code === 'publication_blocked') {
      return 'Chưa đủ điều kiện công bố. Vui lòng khắc phục toàn bộ mục vi phạm bên dưới.';
    }
    return error.message;
  }
  return error instanceof Error ? error.message : 'Đã xảy ra lỗi không xác định.';
}

// =========================================================================
// Imports API
// =========================================================================

export interface ImportBatchDto {
  id: string;
  profile: WorkImportProfile;
  village_id: string;
  resource_id: string | null;
  work_id: string | null;
  source_file_name: string;
  source_sheet: string;
  sha256: string;
  byte_size: number;
  status: 'staged' | 'committed' | 'discarded' | 'failed';
  created_at: string;
  committed_at: string | null;
}

export interface ImportItemDto {
  id: string;
  batch_id: string;
  item_kind: 'section' | 'narrative' | 'media_ref' | 'survey_prompt' | 'issue';
  source_cell: string | null;
  source_row: number | null;
  group_label: string | null;
  subsection_label: string | null;
  url_index: number | null;
  parsed: Record<string, unknown>;
  mapping: {
    section_code?: string | null;
    role?: string | null;
    skip?: boolean;
  };
  issues: string[];
  sort_order: number;
}

export interface ImportQualityReportDto {
  rows: number;
  sections: number;
  narratives: number;
  mediaRefs: number;
  distinctAssets: number;
  missingMedia: Array<{ source_cell: string; source_row: number; reason: string }>;
  surveyPromptsUnanswered: Array<{
    source_cell: string;
    source_row: number;
    section_code: string | null;
    prompt_text: string;
  }>;
  duplicateRefs: Array<{
    source_cell: string;
    source_row: number;
    first_source_cell: string;
  }>;
  invalidUrls: Array<{ source_cell: string; source_row: number; reason: string }>;
  unknownGroups: Array<{ source_cell: string; label: string; assigned_section_code: string }>;
  hyperlinkOnly: Array<{ source_cell: string; display_text: string | null }>;
}

export interface StageImportResponse {
  batch: ImportBatchDto;
  items: ImportItemDto[];
  qualityReport: ImportQualityReportDto;
  reused: boolean;
}

export interface CommitImportResponse {
  batch: ImportBatchDto;
  work: { id: string; work_code: string; resource_id: string };
  summary: {
    sections: number;
    narratives: number;
    sourceReferences: number;
    assetsCreated: number;
    assetsReused: number;
    links: number;
    skipped: number;
  };
  alreadyCommitted: boolean;
}

export async function stageWorkImport(params: {
  file: File;
  profile: WorkImportProfile;
  sheet: string;
  villageId: string;
  resourceId?: string;
}): Promise<StageImportResponse> {
  const form = new FormData();
  form.append('file', params.file);
  form.append('profile', params.profile);
  form.append('sheet', params.sheet);
  form.append('villageId', params.villageId);
  if (params.resourceId?.trim()) {
    form.append('resourceId', params.resourceId.trim());
  }
  const res = await iamFetch(`${API_V1_BASE}/imports`, {
    method: 'POST',
    body: form,
  });
  return parseResponse<StageImportResponse>(res);
}

export async function getWorkImportBatch(
  batchId: string,
): Promise<Omit<StageImportResponse, 'reused'>> {
  const res = await iamFetch(`${API_V1_BASE}/imports/${encodeURIComponent(batchId)}`);
  return parseResponse(res);
}

export async function patchWorkImportItem(
  batchId: string,
  itemId: string,
  patch: { section_code?: string | null; role?: string | null; skip?: boolean },
): Promise<{ item: ImportItemDto }> {
  const res = await iamFetch(
    `${API_V1_BASE}/imports/${encodeURIComponent(batchId)}/items/${encodeURIComponent(itemId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  );
  return parseResponse(res);
}

export async function commitWorkImport(batchId: string): Promise<CommitImportResponse> {
  const res = await iamFetch(`${API_V1_BASE}/imports/${encodeURIComponent(batchId)}/commit`, {
    method: 'POST',
  });
  return parseResponse<CommitImportResponse>(res);
}

export async function discardWorkImport(batchId: string): Promise<{ batch: ImportBatchDto }> {
  const res = await iamFetch(`${API_V1_BASE}/imports/${encodeURIComponent(batchId)}/discard`, {
    method: 'POST',
  });
  return parseResponse(res);
}

// =========================================================================
// Works, Draft, Quality & Revisions API
// =========================================================================

export interface AdminWorkListItemDto {
  id: string;
  workCode: string;
  resourceId: string;
  villageId: string;
  villageSlug: string;
  villageName: string;
  title: string;
  publishedRevisionId: string | null;
  publishedRevisionNo: number | null;
  openRevisionId: string | null;
  openRevisionNo: number | null;
  openRevisionState: WorkRevisionState | null;
  latestRevisionState: WorkRevisionState | null;
  updatedAt: string;
}

export interface AdminSectionNodeDto {
  id: string;
  work_id: string;
  parent_id: string | null;
  section_code: string;
  section_type: WorkSectionType;
  title: string;
  sort_order: number;
  part_type: string | null;
  location_in_work: string | null;
  condition_note: string | null;
  survey_prompt: string | null;
  source_ref_id: string | null;
  children: AdminSectionNodeDto[];
}

export interface AdminNarrativeDto {
  id: string;
  section_id: string;
  language: string;
  original_text: string | null;
  verified_text: string | null;
  citation: string | null;
  audio_asset_id: string | null;
  video_asset_id: string | null;
  transcript: string | null;
  editor_note: string | null;
}

export interface AdminMediaLinkDto {
  id: string;
  work_id: string;
  section_id: string;
  asset_id: string;
  role: WorkMediaLinkRole;
  caption: string | null;
  sort_order: number;
  source_ref_id: string | null;
  source_cell: string | null;
  source_sheet: string | null;
  asset_code: string;
  media_type: MediaAssetType;
  availability: MediaAvailability;
  rights_status: MediaRightsStatus;
  creator: string | null;
  rights_holder: string | null;
  license: string | null;
  title: string | null;
  alt_text: string | null;
  current_version: number;
}

export interface AdminGeoFeatureDto {
  id: string;
  work_id: string;
  section_id: string | null;
  geometry:
    | { type: 'Point'; coordinates: [number, number] }
    | { type: 'Polygon'; coordinates: Array<Array<[number, number]>> };
  crs: string;
  source: string;
  precision_m: string | number | null;
  verification: GeoVerification;
  display_permission: GeoDisplayPermission;
}

export interface AdminRevisionDto {
  id: string;
  work_id: string;
  revision_no: number;
  state: WorkRevisionState;
  content: Record<string, unknown> | null;
  content_sha256: string | null;
  created_by: string | null;
  submitted_by: string | null;
  submitted_at: string | null;
  review_started_by: string | null;
  review_started_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  published_by: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminWorkDetailDto {
  work: {
    id: string;
    workCode: string;
    resourceId: string;
    title: string;
    shortDescription: string | null;
    village: { id: string; slug: string; name: string };
    publishedRevisionId: string | null;
    createdAt: string;
    updatedAt: string;
  };
  sections: AdminSectionNodeDto[];
  narratives: AdminNarrativeDto[];
  mediaLinks: AdminMediaLinkDto[];
  geoFeatures: AdminGeoFeatureDto[];
  openRevision: AdminRevisionDto | null;
  publishedRevision: AdminRevisionDto | null;
  revisions: AdminRevisionDto[];
}

export interface RatioMetricDto {
  numerator: number;
  denominator: number;
  ratio: number | null;
}

export interface AdminWorkQualityDto {
  workId: string;
  workCode: string;
  narrativesVerified: RatioMetricDto;
  linksPublishable: RatioMetricDto;
  assetsAttributed: RatioMetricDto;
  missingMediaOpen: number;
  unansweredSurveyPrompts: number;
  publicationReady: boolean;
  violations: PublicationViolationDto[];
}

export async function listAdminWorks(params?: {
  village?: string;
  state?: string;
  limit?: number;
}): Promise<{ items: AdminWorkListItemDto[] }> {
  const qs = new URLSearchParams();
  if (params?.village) qs.set('village', params.village);
  if (params?.state) qs.set('state', params.state);
  if (params?.limit) qs.set('limit', String(params.limit));
  const query = qs.toString();
  const res = await iamFetch(`${API_V1_BASE}/works${query ? `?${query}` : ''}`);
  return parseResponse(res);
}

export async function getAdminWorkDetail(workId: string): Promise<AdminWorkDetailDto> {
  const res = await iamFetch(`${API_V1_BASE}/works/${encodeURIComponent(workId)}/admin`);
  return parseResponse<AdminWorkDetailDto>(res);
}

export async function getAdminWorkQuality(workId: string): Promise<AdminWorkQualityDto> {
  const res = await iamFetch(`${API_V1_BASE}/works/${encodeURIComponent(workId)}/quality`);
  return parseResponse<AdminWorkQualityDto>(res);
}

export async function patchAdminWorkDraft(
  workId: string,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await iamFetch(`${API_V1_BASE}/works/${encodeURIComponent(workId)}/draft`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return parseResponse(res);
}

export async function openNewDraftRevision(
  workId: string,
): Promise<{ revision: AdminRevisionDto }> {
  const res = await iamFetch(`${API_V1_BASE}/works/${encodeURIComponent(workId)}/revisions`, {
    method: 'POST',
  });
  return parseResponse(res);
}

export async function unpublishAdminWork(
  workId: string,
  reason?: string,
): Promise<{ work: { id: string; published_revision_id: null } }> {
  const res = await iamFetch(`${API_V1_BASE}/works/${encodeURIComponent(workId)}/unpublish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(reason ? { reason } : {}),
  });
  return parseResponse(res);
}

export async function submitWorkRevision(
  revisionId: string,
): Promise<{ revision: AdminRevisionDto }> {
  const res = await iamFetch(`${API_V1_BASE}/revisions/${encodeURIComponent(revisionId)}/submit`, {
    method: 'POST',
  });
  return parseResponse(res);
}

export async function withdrawWorkRevision(
  revisionId: string,
): Promise<{ revision: AdminRevisionDto }> {
  const res = await iamFetch(
    `${API_V1_BASE}/revisions/${encodeURIComponent(revisionId)}/withdraw`,
    { method: 'POST' },
  );
  return parseResponse(res);
}

export async function startReviewWorkRevision(
  revisionId: string,
): Promise<{ revision: AdminRevisionDto }> {
  const res = await iamFetch(
    `${API_V1_BASE}/revisions/${encodeURIComponent(revisionId)}/start-review`,
    { method: 'POST' },
  );
  return parseResponse(res);
}

export async function approveWorkRevision(
  revisionId: string,
  reason?: string,
): Promise<{ revision: AdminRevisionDto; warnings?: PublicationViolationDto[] }> {
  const res = await iamFetch(
    `${API_V1_BASE}/revisions/${encodeURIComponent(revisionId)}/approve`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reason ? { reason } : {}),
    },
  );
  return parseResponse(res);
}

export async function returnWorkRevision(
  revisionId: string,
  reason: string,
): Promise<{ revision: AdminRevisionDto }> {
  const res = await iamFetch(
    `${API_V1_BASE}/revisions/${encodeURIComponent(revisionId)}/return`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    },
  );
  return parseResponse(res);
}

export async function rejectWorkRevision(
  revisionId: string,
  reason: string,
): Promise<{ revision: AdminRevisionDto }> {
  const res = await iamFetch(
    `${API_V1_BASE}/revisions/${encodeURIComponent(revisionId)}/reject`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    },
  );
  return parseResponse(res);
}

export async function publishWorkRevision(
  revisionId: string,
): Promise<{ revision: AdminRevisionDto; supersededRevisionId: string | null }> {
  const res = await iamFetch(
    `${API_V1_BASE}/revisions/${encodeURIComponent(revisionId)}/publish`,
    { method: 'POST' },
  );
  return parseResponse(res);
}

// =========================================================================
// Media Assets API
// =========================================================================

export async function uploadMediaAssetVersion(
  assetId: string,
  file: File,
  reason?: string,
): Promise<{ asset: Record<string, unknown>; version: { version: number } }> {
  const form = new FormData();
  form.append('file', file);
  if (reason?.trim()) form.append('reason', reason.trim());
  const res = await iamFetch(
    `${API_V1_BASE}/media-assets/${encodeURIComponent(assetId)}/versions`,
    { method: 'POST', body: form },
  );
  return parseResponse(res);
}

export async function patchMediaAsset(
  assetId: string,
  patch: {
    title?: string | null;
    alt_text?: string | null;
    creator?: string | null;
    rights_holder?: string | null;
    license?: string | null;
    rights_status?: MediaRightsStatus;
  },
): Promise<{ asset: Record<string, unknown> }> {
  const res = await iamFetch(`${API_V1_BASE}/media-assets/${encodeURIComponent(assetId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return parseResponse(res);
}

export async function getMediaAssetSignedUrl(
  assetId: string,
  variant: 'master' | 'large' | 'web' | 'thumb' = 'web',
): Promise<{ url: string; variant: string; version: number; expiresAt: string }> {
  const res = await iamFetch(
    `${API_V1_BASE}/media-assets/${encodeURIComponent(assetId)}/signed-url?variant=${encodeURIComponent(variant)}`,
  );
  return parseResponse(res);
}

export async function checkMediaAssetFixity(assetId: string): Promise<{
  assetId: string;
  assetCode: string;
  version: number;
  ok: boolean;
  availability: MediaAvailability;
  reason?: string;
}> {
  const res = await iamFetch(`${API_V1_BASE}/media-assets/${encodeURIComponent(assetId)}/fixity`);
  return parseResponse(res);
}
