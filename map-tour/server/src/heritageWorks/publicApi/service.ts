import type { Pool, PoolClient } from 'pg';
import { escapeLikePrefix } from '../../survey/resourceCategories.js';
import { isUuid } from '../../survey/surveyStorage.js';
import type { GeoJsonGeometry, WorkMediaLinkRole, WorkSectionType } from '../db/types.js';
import {
  normalizeSearchText,
  type SnapshotAssetSummary,
  type SnapshotMediaLink,
  type SnapshotSectionNode,
  type WorkSnapshotContent,
} from '../workflow/snapshot.js';
import {
  buildPublicMediaView,
  buildPublicMediaViewFromLive,
  fetchLiveAssetStates,
  type LiveAssetPublicState,
  type PublicMediaView,
} from './mediaView.js';

export const DEFAULT_PUBLIC_LIMIT = 20;
export const MAX_PUBLIC_LIMIT = 100;
export const DEFAULT_PUBLIC_SOURCE_LABEL = 'Hồ sơ di sản đã kiểm duyệt';

export class PublicHeritageError extends Error {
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
    this.name = 'PublicHeritageError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function createUniformNotFoundError(): PublicHeritageError {
  return new PublicHeritageError(404, 'not_found', 'Không tìm thấy tài nguyên.');
}

const VALID_MEDIA_ROLES: ReadonlySet<WorkMediaLinkRole> = new Set([
  'cover',
  'gallery',
  'detail',
  'plan',
  'section_drawing',
  'panorama',
  'narration_audio',
  'narration_video',
  'evidence',
]);

export function parsePublicLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULT_PUBLIC_LIMIT;
  }
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) {
    throw new PublicHeritageError(
      400,
      'invalid_parameter',
      `Tham số limit phải là số nguyên từ 1 đến ${MAX_PUBLIC_LIMIT}.`,
      { param: 'limit' },
    );
  }
  const n = Number.parseInt(raw.trim(), 10);
  if (n < 1 || n > MAX_PUBLIC_LIMIT) {
    throw new PublicHeritageError(
      400,
      'invalid_parameter',
      `Tham số limit phải nằm trong khoảng 1 đến ${MAX_PUBLIC_LIMIT}.`,
      { param: 'limit', min: 1, max: MAX_PUBLIC_LIMIT },
    );
  }
  return n;
}

export function encodeOpaqueCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ v: 1, o: offset }), 'utf8').toString('base64url');
}

export function decodeOpaqueCursor(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    return 0;
  }
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 256) {
    throw new PublicHeritageError(400, 'invalid_parameter', 'Tham số cursor không hợp lệ.', {
      param: 'cursor',
    });
  }
  try {
    const decoded = JSON.parse(Buffer.from(raw.trim(), 'base64url').toString('utf8')) as {
      v?: unknown;
      o?: unknown;
    };
    if (
      !decoded ||
      typeof decoded !== 'object' ||
      decoded.v !== 1 ||
      typeof decoded.o !== 'number' ||
      !Number.isInteger(decoded.o) ||
      decoded.o < 0
    ) {
      throw new Error('bad cursor payload');
    }
    return decoded.o;
  } catch {
    throw new PublicHeritageError(400, 'invalid_parameter', 'Tham số cursor không hợp lệ.', {
      param: 'cursor',
    });
  }
}

interface PublishedWorkRecord {
  workId: string;
  workCode: string;
  resourceId: string;
  revisionId: string;
  revisionNo: number;
  publishedAt: string | null;
  contentSha256: string;
  snapshot: WorkSnapshotContent;
}

async function loadPublishedWork(
  db: Pool | PoolClient,
  lookupBy: 'workId' | 'resourceId',
  id: string,
): Promise<PublishedWorkRecord> {
  if (!isUuid(id)) {
    throw createUniformNotFoundError();
  }

  const col = lookupBy === 'workId' ? 'hw.id' : 'hw.resource_id';
  const res = await db.query<{
    work_id: string;
    work_code: string;
    resource_id: string;
    revision_id: string;
    revision_no: number;
    published_at: Date | null;
    content_sha256: string | null;
    content: WorkSnapshotContent | null;
  }>(
    `SELECT hw.id AS work_id,
            hw.work_code,
            hw.resource_id,
            r.id AS revision_id,
            r.revision_no,
            r.published_at,
            r.content_sha256,
            r.content
       FROM heritage_works hw
       JOIN work_revisions r
         ON r.id = hw.published_revision_id
        AND r.state = 'published'
      WHERE ${col} = $1
        AND r.content IS NOT NULL
      LIMIT 1`,
    [id],
  );

  const row = res.rows[0];
  if (!row || !row.content) {
    throw createUniformNotFoundError();
  }

  return {
    workId: row.work_id,
    workCode: row.work_code,
    resourceId: row.resource_id,
    revisionId: row.revision_id,
    revisionNo: row.revision_no,
    publishedAt: row.published_at ? row.published_at.toISOString() : null,
    contentSha256: row.content_sha256 ?? '',
    snapshot: row.content,
  };
}

function collectAllSnapshotLinks(
  nodes: readonly SnapshotSectionNode[],
  out: Array<{ sectionId: string; sectionCode: string; link: SnapshotMediaLink }>,
): void {
  for (const node of nodes) {
    for (const link of node.media) {
      out.push({ sectionId: node.id, sectionCode: node.sectionCode, link });
    }
    collectAllSnapshotLinks(node.children, out);
  }
}

function pickCoverAssetFromSnapshot(
  snapshot: WorkSnapshotContent,
  liveMap: Map<string, LiveAssetPublicState>,
): PublicMediaView | null {
  const allLinks: Array<{ sectionId: string; sectionCode: string; link: SnapshotMediaLink }> = [];
  collectAllSnapshotLinks(snapshot.sections, allLinks);

  // First preference: explicit cover role that is currently granted + available
  for (const entry of allLinks) {
    if (entry.link.role === 'cover') {
      const view = buildPublicMediaView(entry.link.asset, liveMap.get(entry.link.asset.id));
      if (view) return view;
    }
  }

  // Fallback: first eligible IMAGE or DRAWING link in section order
  for (const entry of allLinks) {
    if (entry.link.asset.mediaType === 'IMAGE' || entry.link.asset.mediaType === 'DRAWING') {
      const view = buildPublicMediaView(entry.link.asset, liveMap.get(entry.link.asset.id));
      if (view) return view;
    }
  }

  return null;
}

function countSnapshotSections(nodes: readonly SnapshotSectionNode[]): number {
  let total = 0;
  for (const n of nodes) {
    total += 1 + countSnapshotSections(n.children);
  }
  return total;
}

function stripUrlsFromLabel(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
}

export interface PublicVillageResourceCard {
  resourceId: string;
  workId: string;
  workCode: string;
  title: string;
  shortDescription: string | null;
  workType: string | null;
  cover: PublicMediaView | null;
  villageSlug: string;
}

export interface PublicVillageResourcesResult {
  items: PublicVillageResourceCard[];
  nextCursor: string | null;
}

/**
 * GET /api/v1/villages/:villageIdOrSlug/heritage-works?type=&limit=&cursor=
 */
export async function listPublicVillageResources(
  db: Pool,
  params: {
    villageIdOrSlug: string;
    type?: string;
    limit?: unknown;
    cursor?: unknown;
  },
): Promise<PublicVillageResourcesResult> {
  const rawVillage = params.villageIdOrSlug.trim();
  if (!rawVillage) {
    throw createUniformNotFoundError();
  }

  const limit = parsePublicLimit(params.limit);
  const offset = decodeOpaqueCursor(params.cursor);

  const villageRes = await db.query<{ id: string; slug: string }>(
    isUuid(rawVillage)
      ? 'SELECT id, slug FROM villages WHERE id = $1 LIMIT 1'
      : 'SELECT id, slug FROM villages WHERE slug = $1 LIMIT 1',
    [rawVillage],
  );
  if (villageRes.rowCount === 0) {
    throw createUniformNotFoundError();
  }
  const village = villageRes.rows[0];

  const rowsRes = await db.query<{
    work_id: string;
    work_code: string;
    resource_id: string;
    content: WorkSnapshotContent | null;
  }>(
    `SELECT hw.id AS work_id,
            hw.work_code,
            hw.resource_id,
            r.content
       FROM heritage_works hw
       JOIN work_revisions r
         ON r.id = hw.published_revision_id
        AND r.state = 'published'
       JOIN tourism_resources tr ON tr.id = hw.resource_id
      WHERE tr.village_id = $1
        AND r.content IS NOT NULL
      ORDER BY r.published_at DESC NULLS LAST, hw.id ASC`,
    [village.id],
  );

  const typeFilter = params.type?.trim() || undefined;
  const matched = rowsRes.rows.filter((row) => {
    if (!row.content) return false;
    if (typeFilter && row.content.work.workType !== typeFilter) return false;
    return true;
  });

  const pageSlice = matched.slice(offset, offset + limit);
  const hasMore = offset + limit < matched.length;
  const nextCursor = hasMore ? encodeOpaqueCursor(offset + limit) : null;

  // Batch check live asset rights & availability for candidate covers on this page
  const candidateAssetIds: string[] = [];
  for (const row of pageSlice) {
    const links: Array<{ sectionId: string; sectionCode: string; link: SnapshotMediaLink }> = [];
    collectAllSnapshotLinks(row.content!.sections, links);
    for (const l of links) {
      candidateAssetIds.push(l.link.asset.id);
    }
  }
  const liveMap = await fetchLiveAssetStates(db, candidateAssetIds);

  const items: PublicVillageResourceCard[] = pageSlice.map((row) => {
    const snap = row.content!;
    return {
      resourceId: row.resource_id,
      workId: row.work_id,
      workCode: row.work_code,
      title: snap.work.title,
      shortDescription: snap.work.shortDescription,
      workType: snap.work.workType,
      cover: pickCoverAssetFromSnapshot(snap, liveMap),
      villageSlug: snap.work.villageSlug || village.slug,
    };
  });

  return { items, nextCursor };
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

/**
 * GET /api/v1/heritage-resources/:resourceId
 */
export async function getPublicHeritageResource(
  db: Pool,
  resourceId: string,
): Promise<PublicHeritageResourceDetail> {
  const pub = await loadPublishedWork(db, 'resourceId', resourceId.trim());
  const snap = pub.snapshot;

  const allLinks: Array<{ sectionId: string; sectionCode: string; link: SnapshotMediaLink }> = [];
  collectAllSnapshotLinks(snap.sections, allLinks);
  const liveMap = await fetchLiveAssetStates(
    db,
    allLinks.map((e) => e.link.asset.id),
  );

  const sectionCount = countSnapshotSections(snap.sections);
  const eligibleLinksCount = allLinks.filter((e) =>
    Boolean(buildPublicMediaView(e.link.asset, liveMap.get(e.link.asset.id))),
  ).length;

  const facts: Array<{ key: string; label: string; value: string }> = [
    { key: 'workCode', label: 'Mã công trình', value: snap.work.workCode },
    {
      key: 'workType',
      label: 'Phân loại',
      value: snap.work.workType ?? 'kien_truc',
    },
    { key: 'sectionCount', label: 'Số hạng mục kiến trúc', value: String(sectionCount) },
    { key: 'mediaCount', label: 'Số tư liệu đa phương tiện', value: String(eligibleLinksCount) },
  ];

  // DR-05 default: generic work sourceLabel + per-asset creator / rightsHolder / license + clean citations;
  // never cell addresses, never internal file names, never raw URLs.
  const provenanceSummary: PublicHeritageResourceDetail['provenanceSummary'] = [
    {
      kind: 'work',
      sourceLabel: DEFAULT_PUBLIC_SOURCE_LABEL,
    },
  ];

  const seenAssetIds = new Set<string>();
  for (const entry of allLinks) {
    const assetId = entry.link.asset.id;
    if (seenAssetIds.has(assetId)) continue;
    const view = buildPublicMediaView(entry.link.asset, liveMap.get(assetId));
    if (!view) continue;
    seenAssetIds.add(assetId);
    if (view.creator || view.rightsHolder || view.license) {
      provenanceSummary.push({
        kind: 'asset',
        label: view.title ?? view.code,
        ...(view.creator ? { creator: view.creator } : {}),
        ...(view.rightsHolder ? { rightsHolder: view.rightsHolder } : {}),
        ...(view.license ? { license: view.license } : {}),
      });
    }
  }

  const seenCitations = new Set<string>();
  const collectCitations = (nodes: readonly SnapshotSectionNode[]): void => {
    for (const node of nodes) {
      for (const nar of node.narratives) {
        const cleaned = nar.citation ? stripUrlsFromLabel(nar.citation) : '';
        if (cleaned && !seenCitations.has(cleaned)) {
          seenCitations.add(cleaned);
          provenanceSummary.push({ kind: 'citation', label: cleaned });
        }
      }
      collectCitations(node.children);
    }
  };
  collectCitations(snap.sections);

  return {
    resourceId: pub.resourceId,
    workId: pub.workId,
    workCode: pub.workCode,
    title: snap.work.title,
    village: {
      id: snap.work.villageId,
      slug: snap.work.villageSlug,
      name: snap.work.villageName,
    },
    summary: snap.work.shortDescription,
    facts,
    provenanceSummary,
    sourceLabel: DEFAULT_PUBLIC_SOURCE_LABEL,
    revision: {
      no: pub.revisionNo,
      publishedAt: pub.publishedAt,
    },
    links: {
      sections: `/api/v1/works/${pub.workId}/sections`,
      media: `/api/v1/works/${pub.workId}/media`,
      map: `/api/v1/works/${pub.workId}/map`,
    },
  };
}

export interface PublicSectionNarrativeDto {
  text: string;
  language: string;
  citation?: string;
  audio?: PublicMediaView;
  video?: PublicMediaView;
  transcript?: string;
}

export interface PublicSectionNodeDto {
  id: string;
  code: string;
  type: WorkSectionType;
  title: string;
  order: number;
  partType?: string;
  narrative?: PublicSectionNarrativeDto;
  children: PublicSectionNodeDto[];
}

export interface PublicWorkSectionsResult {
  workId: string;
  items: PublicSectionNodeDto[];
}

/**
 * GET /api/v1/works/:workId/sections
 */
export async function getPublicWorkSections(
  db: Pool,
  workId: string,
): Promise<PublicWorkSectionsResult> {
  const pub = await loadPublishedWork(db, 'workId', workId.trim());
  const snap = pub.snapshot;

  const snapshotAssetById = new Map<string, SnapshotAssetSummary>();
  const narrativeMediaIds: string[] = [];

  const collectMedia = (nodes: readonly SnapshotSectionNode[]): void => {
    for (const node of nodes) {
      for (const l of node.media) {
        snapshotAssetById.set(l.asset.id, l.asset);
      }
      for (const nar of node.narratives) {
        if (nar.audioAssetId) narrativeMediaIds.push(nar.audioAssetId);
        if (nar.videoAssetId) narrativeMediaIds.push(nar.videoAssetId);
      }
      collectMedia(node.children);
    }
  };
  collectMedia(snap.sections);

  const liveMap = await fetchLiveAssetStates(db, narrativeMediaIds);

  const resolveNarrativeMedia = (assetId: string | null): PublicMediaView | undefined => {
    if (!assetId) return undefined;
    const snapAsset = snapshotAssetById.get(assetId);
    const live = liveMap.get(assetId);
    const view = snapAsset
      ? buildPublicMediaView(snapAsset, live)
      : buildPublicMediaViewFromLive(live);
    return view ?? undefined;
  };

  const mapNode = (node: SnapshotSectionNode): PublicSectionNodeDto => {
    const primaryNar =
      node.narratives.find((n) => n.language === 'vi') ?? node.narratives[0] ?? null;
    let narrativeDto: PublicSectionNarrativeDto | undefined;
    if (primaryNar && primaryNar.text.trim().length > 0) {
      const audio = resolveNarrativeMedia(primaryNar.audioAssetId);
      const video = resolveNarrativeMedia(primaryNar.videoAssetId);
      const cleanCitation = primaryNar.citation ? stripUrlsFromLabel(primaryNar.citation) : '';
      narrativeDto = {
        text: primaryNar.text,
        language: primaryNar.language,
        ...(cleanCitation ? { citation: cleanCitation } : {}),
        ...(audio ? { audio } : {}),
        ...(video ? { video } : {}),
        ...(primaryNar.transcript?.trim() ? { transcript: primaryNar.transcript.trim() } : {}),
      };
    }

    return {
      id: node.id,
      code: node.sectionCode,
      type: node.sectionType,
      title: node.title,
      order: node.sortOrder,
      ...(node.partType ? { partType: node.partType } : {}),
      ...(narrativeDto ? { narrative: narrativeDto } : {}),
      children: node.children.map(mapNode),
    };
  };

  return {
    workId: pub.workId,
    items: snap.sections.map(mapNode),
  };
}

export interface PublicWorkMediaItemDto {
  linkId: string;
  sectionId: string;
  role: WorkMediaLinkRole;
  caption: string | null;
  order: number;
  media: PublicMediaView;
}

export interface PublicWorkMediaResult {
  items: PublicWorkMediaItemDto[];
}

/**
 * GET /api/v1/works/:workId/media?section=&role=
 */
export async function getPublicWorkMedia(
  db: Pool,
  params: {
    workId: string;
    section?: string;
    role?: string;
  },
): Promise<PublicWorkMediaResult> {
  const pub = await loadPublishedWork(db, 'workId', params.workId.trim());
  const sectionFilter = params.section?.trim() || undefined;
  const roleFilter = params.role?.trim() || undefined;

  if (roleFilter && !VALID_MEDIA_ROLES.has(roleFilter as WorkMediaLinkRole)) {
    throw new PublicHeritageError(400, 'invalid_parameter', 'Tham số role không hợp lệ.', {
      param: 'role',
      value: roleFilter,
    });
  }

  const allLinks: Array<{ sectionId: string; sectionCode: string; link: SnapshotMediaLink }> = [];
  collectAllSnapshotLinks(pub.snapshot.sections, allLinks);

  const filtered = allLinks.filter((entry) => {
    if (
      sectionFilter &&
      entry.sectionId !== sectionFilter &&
      entry.sectionCode !== sectionFilter
    ) {
      return false;
    }
    if (roleFilter && entry.link.role !== roleFilter) {
      return false;
    }
    return true;
  });

  // Live rights & availability gate: non-granted or unavailable assets are silently omitted (T08)
  const liveMap = await fetchLiveAssetStates(
    db,
    filtered.map((e) => e.link.asset.id),
  );

  const items: PublicWorkMediaItemDto[] = [];
  for (const entry of filtered) {
    const view = buildPublicMediaView(entry.link.asset, liveMap.get(entry.link.asset.id));
    if (!view) continue;
    items.push({
      linkId: entry.link.linkId,
      sectionId: entry.sectionId,
      role: entry.link.role,
      caption: entry.link.caption,
      order: entry.link.sortOrder,
      media: view,
    });
  }

  return { items };
}

export interface PublicWorkMapFeatureCollection {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    id: string;
    geometry: GeoJsonGeometry;
    properties: {
      sectionId: string | null;
      crs: string;
      source: string;
      precisionM: number | null;
    };
  }>;
}

/**
 * GET /api/v1/works/:workId/map
 * Returns GeoJSON FeatureCollection strictly from snapshot geo features (verified + public).
 * Empty collection when none exist (T20 — never fabricates markers).
 */
export async function getPublicWorkMap(
  db: Pool,
  workId: string,
): Promise<PublicWorkMapFeatureCollection> {
  const pub = await loadPublishedWork(db, 'workId', workId.trim());

  return {
    type: 'FeatureCollection',
    features: pub.snapshot.geoFeatures.map((geo) => ({
      type: 'Feature',
      id: geo.id,
      geometry: geo.geometry,
      properties: {
        sectionId: geo.sectionId,
        crs: geo.crs,
        source: geo.source,
        precisionM: geo.precisionM,
      },
    })),
  };
}

export interface PublicSearchItemDto {
  resourceId: string;
  workId: string;
  workCode: string;
  title: string;
  shortDescription: string | null;
  workType: string | null;
  villageSlug: string;
  villageName: string;
  cover: PublicMediaView | null;
}

export interface PublicHeritageSearchResult {
  items: PublicSearchItemDto[];
  nextCursor: string | null;
  facets: {
    villages: Array<{ slug: string; name: string; count: number }>;
    types: Array<{ type: string; count: number }>;
  };
}

/**
 * GET /api/v1/heritage-search?q=&village=&type=&limit=&cursor=
 * Searches ONLY published works indexed in `work_search_documents`.
 */
export async function searchPublicHeritageWorks(
  db: Pool,
  params: {
    q?: string;
    village?: string;
    type?: string;
    limit?: unknown;
    cursor?: unknown;
  },
): Promise<PublicHeritageSearchResult> {
  const limit = parsePublicLimit(params.limit);
  const offset = decodeOpaqueCursor(params.cursor);
  const rawQ = params.q?.trim() ?? '';
  const qNorm = rawQ ? normalizeSearchText(rawQ) : '';
  const villageFilter = params.village?.trim() || undefined;
  const typeFilter = params.type?.trim() || undefined;

  const whereClauses: string[] = [
    `hw.published_revision_id = d.revision_id`,
    `r.state = 'published'`,
    `r.content IS NOT NULL`,
  ];
  const values: unknown[] = [];

  let qParam: string | null = null;
  if (qNorm.length > 0) {
    values.push(qNorm);
    qParam = `$${values.length}`;
    const likePattern = `%${escapeLikePrefix(qNorm)}%`;
    values.push(likePattern);
    const likeParam = `$${values.length}`;

    whereClauses.push(
      `(d.tsv @@ plainto_tsquery('simple', ${qParam}) OR d.title_norm LIKE ${likeParam} ESCAPE '\\' OR d.body_norm LIKE ${likeParam} ESCAPE '\\')`,
    );
  }

  // Facets are computed on the text-filtered published set before village/type narrowing
  const facetWhereSql = whereClauses.join(' AND ');
  const facetValues = [...values];

  const mainWhereClauses = [...whereClauses];
  const mainValues = [...values];

  let rankExpr = '0::real';
  if (qNorm.length > 0 && qParam) {
    const prefixPattern = `${escapeLikePrefix(qNorm)}%`;
    mainValues.push(prefixPattern);
    const prefixParam = `$${mainValues.length}`;
    rankExpr = `(ts_rank_cd(d.tsv, plainto_tsquery('simple', ${qParam})) + CASE WHEN d.title_norm LIKE ${prefixParam} ESCAPE '\\' THEN 2.0 ELSE 0.0 END)`;
  }

  if (villageFilter) {
    if (isUuid(villageFilter)) {
      mainValues.push(villageFilter);
      mainWhereClauses.push(`v.id = $${mainValues.length}`);
    } else {
      mainValues.push(villageFilter);
      mainWhereClauses.push(`v.slug = $${mainValues.length}`);
    }
  }

  if (typeFilter) {
    mainValues.push(typeFilter);
    mainWhereClauses.push(`d.work_type = $${mainValues.length}`);
  }

  mainValues.push(limit + 1);
  const limitParam = `$${mainValues.length}`;
  mainValues.push(offset);
  const offsetParam = `$${mainValues.length}`;

  const [rowsRes, villageFacetsRes, typeFacetsRes] = await Promise.all([
    db.query<{
      work_id: string;
      work_code: string;
      resource_id: string;
      village_slug: string;
      village_name: string;
      work_type: string | null;
      content: WorkSnapshotContent;
    }>(
      `SELECT hw.id AS work_id,
              hw.work_code,
              hw.resource_id,
              v.slug AS village_slug,
              v.name AS village_name,
              d.work_type,
              r.content
         FROM work_search_documents d
         JOIN heritage_works hw ON hw.id = d.work_id
         JOIN work_revisions r ON r.id = d.revision_id
         JOIN villages v ON v.id = d.village_id
        WHERE ${mainWhereClauses.join(' AND ')}
        ORDER BY ${rankExpr} DESC, d.updated_at DESC, d.work_id ASC
        LIMIT ${limitParam} OFFSET ${offsetParam}`,
      mainValues,
    ),
    db.query<{ slug: string; name: string; count: number }>(
      `SELECT v.slug, v.name, COUNT(*)::int AS count
         FROM work_search_documents d
         JOIN heritage_works hw ON hw.id = d.work_id
         JOIN work_revisions r ON r.id = d.revision_id
         JOIN villages v ON v.id = d.village_id
        WHERE ${facetWhereSql}
        GROUP BY v.slug, v.name
        ORDER BY count DESC, v.name ASC`,
      facetValues,
    ),
    db.query<{ work_type: string; count: number }>(
      `SELECT COALESCE(d.work_type, 'kien_truc') AS work_type, COUNT(*)::int AS count
         FROM work_search_documents d
         JOIN heritage_works hw ON hw.id = d.work_id
         JOIN work_revisions r ON r.id = d.revision_id
        WHERE ${facetWhereSql}
        GROUP BY COALESCE(d.work_type, 'kien_truc')
        ORDER BY count DESC, work_type ASC`,
      facetValues,
    ),
  ]);

  const hasMore = rowsRes.rows.length > limit;
  const pageRows = hasMore ? rowsRes.rows.slice(0, limit) : rowsRes.rows;
  const nextCursor = hasMore ? encodeOpaqueCursor(offset + limit) : null;

  const candidateAssetIds: string[] = [];
  for (const row of pageRows) {
    const links: Array<{ sectionId: string; sectionCode: string; link: SnapshotMediaLink }> = [];
    collectAllSnapshotLinks(row.content.sections, links);
    for (const l of links) {
      candidateAssetIds.push(l.link.asset.id);
    }
  }
  const liveMap = await fetchLiveAssetStates(db, candidateAssetIds);

  const items: PublicSearchItemDto[] = pageRows.map((row) => ({
    resourceId: row.resource_id,
    workId: row.work_id,
    workCode: row.work_code,
    title: row.content.work.title,
    shortDescription: row.content.work.shortDescription,
    workType: row.work_type ?? row.content.work.workType,
    villageSlug: row.village_slug,
    villageName: row.village_name,
    cover: pickCoverAssetFromSnapshot(row.content, liveMap),
  }));

  return {
    items,
    nextCursor,
    facets: {
      villages: villageFacetsRes.rows.map((r) => ({
        slug: r.slug,
        name: r.name,
        count: r.count,
      })),
      types: typeFacetsRes.rows.map((r) => ({
        type: r.work_type,
        count: r.count,
      })),
    },
  };
}
