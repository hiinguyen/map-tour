const API_V1_BASE = `${import.meta.env.VITE_API_URL ?? '/api'}/v1`;

export type PublicMediaType =
  | 'IMAGE'
  | 'DRAWING'
  | 'PANORAMA_360'
  | 'AUDIO'
  | 'VIDEO'
  | 'MODEL_3D';

export type PublicMediaLinkRole =
  | 'cover'
  | 'gallery'
  | 'detail'
  | 'plan'
  | 'section_drawing'
  | 'panorama'
  | 'narration_audio'
  | 'narration_video'
  | 'evidence';

export type PublicSectionType =
  | 'general_intro'
  | 'courtyard'
  | 'building'
  | 'roof'
  | 'frame'
  | 'porch'
  | 'interior'
  | 'detail'
  | 'other';

export interface PublicMediaView {
  id: string;
  code: string;
  type: PublicMediaType;
  title: string | null;
  altText: string | null;
  width: number | null;
  height: number | null;
  variants: {
    thumb: string;
    web: string;
    large: string;
  };
  creator?: string;
  rightsHolder?: string;
  license?: string;
}

export interface PublicVillageWorkCard {
  resourceId: string;
  workId: string;
  workCode: string;
  title: string;
  shortDescription: string | null;
  workType: string | null;
  cover: PublicMediaView | null;
  villageSlug: string;
}

export interface PublicVillageWorksResponse {
  items: PublicVillageWorkCard[];
  nextCursor: string | null;
}

export interface PublicHeritageResourceDetail {
  resourceId: string;
  workId: string;
  workCode: string;
  title: string;
  village: {
    id: string;
    slug: string;
    name: string;
  };
  summary: string | null;
  facts: Array<{ key: string; label: string; value: string }>;
  provenanceSummary: Array<{
    kind: 'work' | 'asset' | 'citation';
    sourceLabel?: string;
    label?: string;
    creator?: string;
    rightsHolder?: string;
    license?: string;
  }>;
  sourceLabel: string;
  revision: {
    no: number;
    publishedAt: string | null;
  };
  links: {
    sections: string;
    media: string;
    map: string;
  };
}

export interface PublicSectionNarrative {
  text: string;
  language: string;
  citation?: string;
  audio?: PublicMediaView;
  video?: PublicMediaView;
  transcript?: string;
}

export interface PublicSectionNode {
  id: string;
  code: string;
  type: PublicSectionType;
  title: string;
  order: number;
  partType?: string;
  narrative?: PublicSectionNarrative;
  children: PublicSectionNode[];
}

export interface PublicWorkSectionsResponse {
  workId: string;
  items: PublicSectionNode[];
}

export interface PublicWorkMediaItem {
  linkId: string;
  sectionId: string;
  role: PublicMediaLinkRole;
  caption: string | null;
  order: number;
  media: PublicMediaView;
}

export interface PublicWorkMediaResponse {
  items: PublicWorkMediaItem[];
}

export interface PublicGeoJsonFeature {
  type: 'Feature';
  id: string;
  geometry:
    | { type: 'Point'; coordinates: [number, number] }
    | { type: 'Polygon'; coordinates: Array<Array<[number, number]>> };
  properties: {
    sectionId: string | null;
    crs: string;
    source: string;
    precisionM: number | null;
  };
}

export interface PublicWorkMapResponse {
  type: 'FeatureCollection';
  features: PublicGeoJsonFeature[];
}

export class WorkApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;

  constructor(status: number, code: string, message: string, requestId: string | null) {
    super(message);
    this.name = 'WorkApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

async function fetchJsonV1<T>(path: string, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_V1_BASE}${path}`, { signal });
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') {
      throw err;
    }
    throw new WorkApiError(
      0,
      'network_error',
      'Không thể kết nối máy chủ. Vui lòng thử lại.',
      null,
    );
  }

  const requestId = response.headers.get('x-request-id');
  if (!response.ok) {
    let code = `http_${response.status}`;
    let message = `Không tải được dữ liệu (HTTP ${response.status}).`;
    try {
      const parsed = (await response.json()) as {
        error?: { code?: string; message?: string };
      };
      if (parsed.error?.code) code = parsed.error.code;
      if (parsed.error?.message) message = parsed.error.message;
    } catch {
      // Keep default message when body is non-JSON
    }
    throw new WorkApiError(response.status, code, message, requestId);
  }

  return (await response.json()) as T;
}

export async function fetchVillagePublishedWorks(
  villageIdOrSlug: string,
  options?: { type?: string; limit?: number; cursor?: string; signal?: AbortSignal },
): Promise<PublicVillageWorksResponse> {
  const qs = new URLSearchParams();
  if (options?.type) qs.set('type', options.type);
  if (options?.limit !== undefined) qs.set('limit', String(options.limit));
  if (options?.cursor) qs.set('cursor', options.cursor);
  const query = qs.toString();
  return fetchJsonV1<PublicVillageWorksResponse>(
    `/villages/${encodeURIComponent(villageIdOrSlug)}/heritage-works${query ? `?${query}` : ''}`,
    options?.signal,
  );
}

export async function fetchPublicHeritageResource(
  resourceId: string,
  signal?: AbortSignal,
): Promise<PublicHeritageResourceDetail> {
  return fetchJsonV1<PublicHeritageResourceDetail>(
    `/heritage-resources/${encodeURIComponent(resourceId)}`,
    signal,
  );
}

export async function fetchPublicWorkSections(
  workId: string,
  signal?: AbortSignal,
): Promise<PublicWorkSectionsResponse> {
  return fetchJsonV1<PublicWorkSectionsResponse>(
    `/works/${encodeURIComponent(workId)}/sections`,
    signal,
  );
}

export async function fetchPublicWorkMedia(
  workId: string,
  options?: { section?: string; role?: PublicMediaLinkRole; signal?: AbortSignal },
): Promise<PublicWorkMediaResponse> {
  const qs = new URLSearchParams();
  if (options?.section) qs.set('section', options.section);
  if (options?.role) qs.set('role', options.role);
  const query = qs.toString();
  return fetchJsonV1<PublicWorkMediaResponse>(
    `/works/${encodeURIComponent(workId)}/media${query ? `?${query}` : ''}`,
    options?.signal,
  );
}

export async function fetchPublicWorkMap(
  workId: string,
  signal?: AbortSignal,
): Promise<PublicWorkMapResponse> {
  return fetchJsonV1<PublicWorkMapResponse>(
    `/works/${encodeURIComponent(workId)}/map`,
    signal,
  );
}

const FILENAME_LIKE_RE = /\.(jpe?g|png|webp|gif|svg|bmp|tiff?|avif|mp3|wav|mp4|webm|pdf|xlsx?)$/i;

function isSafeAltCandidate(value: string | null | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (FILENAME_LIKE_RE.test(trimmed)) return false;
  return true;
}

/**
 * Resolves accessible alt text from `altText`, falling back to `caption` or `title` —
 * never a raw filename (MM-PUBLIC-11, 08 §1).
 */
export function resolvePublicAltText(
  media: Pick<PublicMediaView, 'altText' | 'title'>,
  caption?: string | null,
  sectionTitle?: string | null,
): string {
  if (isSafeAltCandidate(media.altText)) return media.altText.trim();
  if (isSafeAltCandidate(caption)) return caption.trim();
  if (isSafeAltCandidate(media.title)) return media.title.trim();
  if (isSafeAltCandidate(sectionTitle)) return `Hình ảnh tư liệu hạng mục ${sectionTitle.trim()}`;
  return 'Hình ảnh tư liệu di sản kiến trúc';
}

export function buildMediaSrcSet(media: PublicMediaView): string {
  return `${media.variants.thumb} 320w, ${media.variants.web} 1280w`;
}
