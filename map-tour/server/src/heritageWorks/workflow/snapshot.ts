import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { foldVietnameseDiacritics } from '../../lib/slugify.js';
import type {
  GeoJsonGeometry,
  MediaAssetType,
  WorkMediaLinkRole,
  WorkSectionType,
} from '../db/types.js';

export interface SnapshotAssetSummary {
  id: string;
  assetCode: string;
  mediaType: MediaAssetType;
  title: string | null;
  altText: string | null;
  creator: string | null;
  rightsHolder: string | null;
  license: string | null;
  currentVersion: number;
  width: number | null;
  height: number | null;
}

export interface SnapshotMediaLink {
  linkId: string;
  role: WorkMediaLinkRole;
  caption: string | null;
  sortOrder: number;
  asset: SnapshotAssetSummary;
}

export interface SnapshotNarrative {
  id: string;
  language: string;
  text: string;
  citation: string | null;
  audioAssetId: string | null;
  videoAssetId: string | null;
  transcript: string | null;
}

export interface SnapshotSectionNode {
  id: string;
  sectionCode: string;
  sectionType: WorkSectionType;
  title: string;
  sortOrder: number;
  partType: string | null;
  locationInWork: string | null;
  conditionNote: string | null;
  narratives: SnapshotNarrative[];
  media: SnapshotMediaLink[];
  children: SnapshotSectionNode[];
}

export interface SnapshotGeoFeature {
  id: string;
  sectionId: string | null;
  geometry: GeoJsonGeometry;
  crs: string;
  source: string;
  precisionM: number | null;
}

export interface SnapshotProvenanceSummaryItem {
  kind: 'asset' | 'geo' | 'citation';
  label: string;
  creator?: string | null;
  rightsHolder?: string | null;
  license?: string | null;
}

export interface WorkSnapshotContent {
  schemaVersion: 1;
  work: {
    id: string;
    workCode: string;
    resourceId: string;
    villageId: string;
    villageSlug: string;
    villageName: string;
    title: string;
    shortDescription: string | null;
    workType: string | null;
  };
  sections: SnapshotSectionNode[];
  geoFeatures: SnapshotGeoFeature[];
  provenanceSummary: SnapshotProvenanceSummaryItem[];
}

export interface BuiltWorkSnapshot {
  content: WorkSnapshotContent;
  canonicalJson: string;
  contentSha256: string;
}

const FORBIDDEN_SNAPSHOT_KEYS = new Set([
  'survey_prompt',
  'surveyPrompt',
  'original_text',
  'originalText',
  'storage_key',
  'storageKey',
  'external_ref',
  'externalRef',
  'source_cell',
  'sourceCell',
  'source_ref_id',
  'sourceRefId',
  'editor_note',
  'editorNote',
]);

function sortKeysRecursively(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(sortKeysRecursively);
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    if (FORBIDDEN_SNAPSHOT_KEYS.has(key)) {
      throw new Error(`Snapshot invariant violation: forbidden key "${key}" detected`);
    }
    const val = obj[key];
    if (val !== undefined) {
      sorted[key] = sortKeysRecursively(val);
    }
  }
  return sorted;
}

export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(sortKeysRecursively(value));
}

export function normalizeSearchText(input: string): string {
  return foldVietnameseDiacritics(input)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractSearchDocumentFields(snapshot: WorkSnapshotContent): {
  title: string;
  titleNorm: string;
  bodyNorm: string;
  workType: string | null;
} {
  const bodyParts: string[] = [];
  if (snapshot.work.shortDescription) {
    bodyParts.push(snapshot.work.shortDescription);
  }
  bodyParts.push(snapshot.work.villageName);

  const walk = (nodes: readonly SnapshotSectionNode[]): void => {
    for (const node of nodes) {
      bodyParts.push(node.title);
      if (node.partType) bodyParts.push(node.partType);
      if (node.locationInWork) bodyParts.push(node.locationInWork);
      for (const nar of node.narratives) {
        bodyParts.push(nar.text);
        if (nar.transcript) bodyParts.push(nar.transcript);
      }
      for (const link of node.media) {
        if (link.caption) bodyParts.push(link.caption);
        if (link.asset.title) bodyParts.push(link.asset.title);
      }
      walk(node.children);
    }
  };
  walk(snapshot.sections);

  const title = snapshot.work.title.trim().slice(0, 300) || snapshot.work.workCode;
  const titleNorm = normalizeSearchText(title) || snapshot.work.workCode.toLowerCase();
  const bodyNorm = normalizeSearchText(bodyParts.join(' '));

  return {
    title,
    titleNorm,
    bodyNorm,
    workType: snapshot.work.workType,
  };
}

interface WorkHeaderRow {
  work_id: string;
  work_code: string;
  resource_id: string;
  village_id: string;
  village_slug: string;
  village_name: string;
  resource_name: string | null;
  short_description: string | null;
  resource_group: string;
  attributes: Record<string, unknown> | null;
}

interface SectionRow {
  id: string;
  parent_id: string | null;
  section_code: string;
  section_type: WorkSectionType;
  title: string;
  sort_order: number;
  part_type: string | null;
  location_in_work: string | null;
  condition_note: string | null;
}

interface NarrativeRow {
  id: string;
  section_id: string;
  language: string;
  verified_text: string | null;
  citation: string | null;
  audio_asset_id: string | null;
  video_asset_id: string | null;
  transcript: string | null;
}

interface MediaLinkJoinRow {
  link_id: string;
  section_id: string;
  role: WorkMediaLinkRole;
  caption: string | null;
  sort_order: number;
  asset_id: string;
  asset_code: string;
  media_type: MediaAssetType;
  title: string | null;
  alt_text: string | null;
  creator: string | null;
  rights_holder: string | null;
  license: string | null;
  current_version: number;
  width: number | null;
  height: number | null;
}

interface GeoRow {
  id: string;
  section_id: string | null;
  geometry: GeoJsonGeometry;
  crs: string;
  source: string;
  precision_m: string | null;
}

function compareSectionRows(a: SectionRow, b: SectionRow): number {
  if (a.sort_order !== b.sort_order) {
    return a.sort_order - b.sort_order;
  }
  return a.section_code.localeCompare(b.section_code, 'en');
}

function sortSnapshotTree(nodes: SnapshotSectionNode[]): void {
  nodes.sort((a, b) =>
    a.sortOrder !== b.sortOrder
      ? a.sortOrder - b.sortOrder
      : a.sectionCode.localeCompare(b.sectionCode, 'en'),
  );
  for (const node of nodes) {
    if (node.children.length > 0) {
      sortSnapshotTree(node.children);
    }
  }
}

/**
 * Builds the canonical publication snapshot from the current working tables of a heritage work.
 * Strictly excludes `survey_prompt`, `original_text`, `editor_note`, `storage_key`, `external_ref`, and `source_cell`.
 */
export async function buildWorkSnapshot(
  db: Pool | PoolClient,
  workId: string,
): Promise<BuiltWorkSnapshot> {
  const headerRes = await db.query<WorkHeaderRow>(
    `SELECT hw.id AS work_id,
            hw.work_code,
            hw.resource_id,
            tr.village_id,
            v.slug AS village_slug,
            v.name AS village_name,
            tr.name AS resource_name,
            tr.short_description,
            tr.resource_group,
            tr.attributes
       FROM heritage_works hw
       JOIN tourism_resources tr ON tr.id = hw.resource_id
       JOIN villages v ON v.id = tr.village_id
      WHERE hw.id = $1
      LIMIT 1`,
    [workId],
  );
  if (headerRes.rowCount === 0) {
    throw new Error(`Heritage work not found: ${workId}`);
  }
  const h = headerRes.rows[0];

  const sectionsRes = await db.query<SectionRow>(
    `SELECT id, parent_id, section_code, section_type, title, sort_order,
            part_type, location_in_work, condition_note
       FROM work_sections
      WHERE work_id = $1
      ORDER BY sort_order ASC, section_code ASC`,
    [workId],
  );

  const narrativesRes = await db.query<NarrativeRow>(
    `SELECT n.id, n.section_id, n.language, n.verified_text, n.citation,
            n.audio_asset_id, n.video_asset_id, n.transcript
       FROM work_narratives n
       JOIN work_sections s ON s.id = n.section_id
      WHERE s.work_id = $1
        AND n.verified_text IS NOT NULL
        AND btrim(n.verified_text) <> ''
      ORDER BY n.language ASC, n.id ASC`,
    [workId],
  );

  const linksRes = await db.query<MediaLinkJoinRow>(
    `SELECT l.id AS link_id,
            l.section_id,
            l.role,
            l.caption,
            l.sort_order,
            a.id AS asset_id,
            a.asset_code,
            a.media_type,
            a.title,
            a.alt_text,
            a.creator,
            a.rights_holder,
            a.license,
            a.current_version,
            a.width,
            a.height
       FROM work_media_links l
       JOIN media_assets a ON a.id = l.asset_id
      WHERE l.work_id = $1
      ORDER BY l.sort_order ASC, l.id ASC`,
    [workId],
  );

  // Rule 5: only verified + public geo features enter the snapshot
  const geoRes = await db.query<GeoRow>(
    `SELECT id, section_id, geometry, crs, source, precision_m
       FROM work_geo_features
      WHERE work_id = $1
        AND verification = 'verified'
        AND display_permission = 'public'
      ORDER BY created_at ASC, id ASC`,
    [workId],
  );

  const narrativesBySection = new Map<string, SnapshotNarrative[]>();
  const citationsSeen = new Set<string>();
  const provenanceSummary: SnapshotProvenanceSummaryItem[] = [];

  for (const row of narrativesRes.rows) {
    const list = narrativesBySection.get(row.section_id) ?? [];
    list.push({
      id: row.id,
      language: row.language,
      text: row.verified_text!.trim(),
      citation: row.citation,
      audioAssetId: row.audio_asset_id,
      videoAssetId: row.video_asset_id,
      transcript: row.transcript,
    });
    narrativesBySection.set(row.section_id, list);
    if (row.citation && row.citation.trim().length > 0 && !citationsSeen.has(row.citation.trim())) {
      citationsSeen.add(row.citation.trim());
      provenanceSummary.push({
        kind: 'citation',
        label: row.citation.trim(),
      });
    }
  }

  const linksBySection = new Map<string, SnapshotMediaLink[]>();
  const assetProvSeen = new Set<string>();
  for (const row of linksRes.rows) {
    const list = linksBySection.get(row.section_id) ?? [];
    list.push({
      linkId: row.link_id,
      role: row.role,
      caption: row.caption,
      sortOrder: row.sort_order,
      asset: {
        id: row.asset_id,
        assetCode: row.asset_code,
        mediaType: row.media_type,
        title: row.title,
        altText: row.alt_text,
        creator: row.creator,
        rightsHolder: row.rights_holder,
        license: row.license,
        currentVersion: row.current_version,
        width: row.width,
        height: row.height,
      },
    });
    linksBySection.set(row.section_id, list);

    if (!assetProvSeen.has(row.asset_id) && (row.creator || row.rights_holder || row.license)) {
      assetProvSeen.add(row.asset_id);
      provenanceSummary.push({
        kind: 'asset',
        label: row.title ?? row.asset_code,
        creator: row.creator,
        rightsHolder: row.rights_holder,
        license: row.license,
      });
    }
  }

  const geoFeatures: SnapshotGeoFeature[] = [];
  const geoSourceSeen = new Set<string>();
  for (const g of geoRes.rows) {
    geoFeatures.push({
      id: g.id,
      sectionId: g.section_id,
      geometry: g.geometry,
      crs: g.crs,
      source: g.source,
      precisionM: g.precision_m !== null ? Number(g.precision_m) : null,
    });
    if (!geoSourceSeen.has(g.source)) {
      geoSourceSeen.add(g.source);
      provenanceSummary.push({
        kind: 'geo',
        label: g.source,
      });
    }
  }

  const sortedSections = [...sectionsRes.rows].sort(compareSectionRows);
  const nodeMap = new Map<string, SnapshotSectionNode>();
  for (const s of sortedSections) {
    nodeMap.set(s.id, {
      id: s.id,
      sectionCode: s.section_code,
      sectionType: s.section_type,
      title: s.title,
      sortOrder: s.sort_order,
      partType: s.part_type,
      locationInWork: s.location_in_work,
      conditionNote: s.condition_note,
      narratives: narrativesBySection.get(s.id) ?? [],
      media: linksBySection.get(s.id) ?? [],
      children: [],
    });
  }

  const roots: SnapshotSectionNode[] = [];
  for (const s of sortedSections) {
    const node = nodeMap.get(s.id)!;
    if (s.parent_id && nodeMap.has(s.parent_id)) {
      nodeMap.get(s.parent_id)!.children.push(node);
    } else {
      roots.push(node);
    }
  }
  sortSnapshotTree(roots);

  const attrs = h.attributes ?? {};
  const rawWorkType =
    typeof attrs.loai_cong_trinh === 'string' && attrs.loai_cong_trinh.trim().length > 0
      ? attrs.loai_cong_trinh.trim()
      : h.resource_group;

  const content: WorkSnapshotContent = {
    schemaVersion: 1,
    work: {
      id: h.work_id,
      workCode: h.work_code,
      resourceId: h.resource_id,
      villageId: h.village_id,
      villageSlug: h.village_slug,
      villageName: h.village_name,
      title: (h.resource_name ?? h.work_code).trim(),
      shortDescription: h.short_description,
      workType: rawWorkType,
    },
    sections: roots,
    geoFeatures,
    provenanceSummary,
  };

  const canonicalJson = canonicalJsonStringify(content);
  const contentSha256 = crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex');

  return { content, canonicalJson, contentSha256 };
}
