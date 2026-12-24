import type {
  GeoDisplayPermission,
  GeoJsonGeometry,
  GeoVerification,
  HeritageWorkRow,
  Queryable,
  WorkGeoFeatureRow,
  WorkNarrativeRow,
  WorkSearchDocumentRow,
  WorkSectionRow,
  WorkSectionTreeNode,
  WorkSectionType,
} from './types.js';

export interface CreateHeritageWorkInput {
  resourceId: string;
  workCode: string;
  createdBy?: string | null;
}

export interface CreateWorkSectionInput {
  workId: string;
  parentId?: string | null;
  sectionCode: string;
  sectionType: WorkSectionType;
  title: string;
  sortOrder?: number;
  partType?: string | null;
  locationInWork?: string | null;
  conditionNote?: string | null;
  surveyPrompt?: string | null;
  sourceRefId?: string | null;
}

export interface UpsertWorkNarrativeInput {
  sectionId: string;
  language?: string;
  originalText?: string | null;
  verifiedText?: string | null;
  citation?: string | null;
  audioAssetId?: string | null;
  videoAssetId?: string | null;
  transcript?: string | null;
  editorNote?: string | null;
}

export interface InsertWorkGeoFeatureInput {
  workId: string;
  sectionId?: string | null;
  geometry: GeoJsonGeometry;
  crs?: string;
  source: string;
  precisionM?: number | null;
  verification?: GeoVerification;
  displayPermission?: GeoDisplayPermission;
}

export interface UpsertWorkSearchDocumentInput {
  workId: string;
  villageId: string;
  revisionId: string;
  title: string;
  titleNorm: string;
  bodyNorm: string;
  workType?: string | null;
}

const HERITAGE_WORK_COLS = `
  id, resource_id, work_code, published_revision_id, created_by, created_at, updated_at
`;

const WORK_SECTION_COLS = `
  id, work_id, parent_id, section_code, section_type, title, sort_order,
  part_type, location_in_work, condition_note, survey_prompt, source_ref_id,
  created_at, updated_at
`;

const WORK_NARRATIVE_COLS = `
  id, section_id, language, original_text, verified_text, citation,
  audio_asset_id, video_asset_id, transcript, editor_note, created_at, updated_at
`;

const WORK_GEO_FEATURE_COLS = `
  id, work_id, section_id, geometry, crs, source, precision_m,
  verification, display_permission, created_at, updated_at
`;

const WORK_SEARCH_DOC_COLS = `
  work_id, village_id, revision_id, title, title_norm, body_norm, work_type, tsv, updated_at
`;

export async function createHeritageWork(
  db: Queryable,
  input: CreateHeritageWorkInput,
): Promise<HeritageWorkRow> {
  const result = await db.query<HeritageWorkRow>(
    `INSERT INTO heritage_works (resource_id, work_code, created_by)
     VALUES ($1, $2, $3)
     RETURNING ${HERITAGE_WORK_COLS}`,
    [input.resourceId, input.workCode, input.createdBy ?? null],
  );
  return result.rows[0];
}

export async function getHeritageWorkById(
  db: Queryable,
  workId: string,
): Promise<HeritageWorkRow | null> {
  const result = await db.query<HeritageWorkRow>(
    `SELECT ${HERITAGE_WORK_COLS}
       FROM heritage_works
      WHERE id = $1`,
    [workId],
  );
  return result.rows[0] ?? null;
}

export async function getHeritageWorkByCode(
  db: Queryable,
  workCode: string,
): Promise<HeritageWorkRow | null> {
  const result = await db.query<HeritageWorkRow>(
    `SELECT ${HERITAGE_WORK_COLS}
       FROM heritage_works
      WHERE work_code = $1`,
    [workCode],
  );
  return result.rows[0] ?? null;
}

export async function getHeritageWorkByResourceId(
  db: Queryable,
  resourceId: string,
): Promise<HeritageWorkRow | null> {
  const result = await db.query<HeritageWorkRow>(
    `SELECT ${HERITAGE_WORK_COLS}
       FROM heritage_works
      WHERE resource_id = $1`,
    [resourceId],
  );
  return result.rows[0] ?? null;
}

export async function setHeritageWorkPublishedRevision(
  db: Queryable,
  workId: string,
  revisionId: string | null,
): Promise<HeritageWorkRow | null> {
  const result = await db.query<HeritageWorkRow>(
    `UPDATE heritage_works
        SET published_revision_id = $2
      WHERE id = $1
     RETURNING ${HERITAGE_WORK_COLS}`,
    [workId, revisionId],
  );
  return result.rows[0] ?? null;
}

export async function createWorkSection(
  db: Queryable,
  input: CreateWorkSectionInput,
): Promise<WorkSectionRow> {
  const result = await db.query<WorkSectionRow>(
    `INSERT INTO work_sections (
       work_id, parent_id, section_code, section_type, title, sort_order,
       part_type, location_in_work, condition_note, survey_prompt, source_ref_id
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING ${WORK_SECTION_COLS}`,
    [
      input.workId,
      input.parentId ?? null,
      input.sectionCode,
      input.sectionType,
      input.title,
      input.sortOrder ?? 0,
      input.partType ?? null,
      input.locationInWork ?? null,
      input.conditionNote ?? null,
      input.surveyPrompt ?? null,
      input.sourceRefId ?? null,
    ],
  );
  return result.rows[0];
}

export async function listWorkSectionsFlat(
  db: Queryable,
  workId: string,
): Promise<WorkSectionRow[]> {
  const result = await db.query<WorkSectionRow>(
    `SELECT ${WORK_SECTION_COLS}
       FROM work_sections
      WHERE work_id = $1
      ORDER BY sort_order ASC, section_code ASC`,
    [workId],
  );
  return result.rows;
}

function compareSectionNodes(a: WorkSectionRow, b: WorkSectionRow): number {
  if (a.sort_order !== b.sort_order) {
    return a.sort_order - b.sort_order;
  }
  return a.section_code.localeCompare(b.section_code, 'en');
}

function sortTreeRecursively(nodes: WorkSectionTreeNode[]): void {
  nodes.sort(compareSectionNodes);
  for (const node of nodes) {
    if (node.children.length > 0) {
      sortTreeRecursively(node.children);
    }
  }
}

export function buildSectionTree(sections: readonly WorkSectionRow[]): WorkSectionTreeNode[] {
  const nodeMap = new Map<string, WorkSectionTreeNode>();
  for (const section of sections) {
    nodeMap.set(section.id, { ...section, children: [] });
  }

  const roots: WorkSectionTreeNode[] = [];
  for (const section of sections) {
    const node = nodeMap.get(section.id)!;
    if (section.parent_id && nodeMap.has(section.parent_id)) {
      nodeMap.get(section.parent_id)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  sortTreeRecursively(roots);
  return roots;
}

export async function getWorkSectionsTree(
  db: Queryable,
  workId: string,
): Promise<WorkSectionTreeNode[]> {
  const flat = await listWorkSectionsFlat(db, workId);
  return buildSectionTree(flat);
}

export async function upsertWorkNarrative(
  db: Queryable,
  input: UpsertWorkNarrativeInput,
): Promise<WorkNarrativeRow> {
  const language = input.language ?? 'vi';
  const result = await db.query<WorkNarrativeRow>(
    `INSERT INTO work_narratives (
       section_id, language, original_text, verified_text, citation,
       audio_asset_id, video_asset_id, transcript, editor_note
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (section_id, language) DO UPDATE
       SET original_text  = COALESCE(work_narratives.original_text, EXCLUDED.original_text),
           verified_text  = EXCLUDED.verified_text,
           citation       = EXCLUDED.citation,
           audio_asset_id = EXCLUDED.audio_asset_id,
           video_asset_id = EXCLUDED.video_asset_id,
           transcript     = EXCLUDED.transcript,
           editor_note    = EXCLUDED.editor_note
     RETURNING ${WORK_NARRATIVE_COLS}`,
    [
      input.sectionId,
      language,
      input.originalText ?? null,
      input.verifiedText ?? null,
      input.citation ?? null,
      input.audioAssetId ?? null,
      input.videoAssetId ?? null,
      input.transcript ?? null,
      input.editorNote ?? null,
    ],
  );
  return result.rows[0];
}

export async function listWorkNarratives(
  db: Queryable,
  workId: string,
): Promise<WorkNarrativeRow[]> {
  const result = await db.query<WorkNarrativeRow>(
    `SELECT n.id, n.section_id, n.language, n.original_text, n.verified_text, n.citation,
            n.audio_asset_id, n.video_asset_id, n.transcript, n.editor_note,
            n.created_at, n.updated_at
       FROM work_narratives n
       JOIN work_sections s ON s.id = n.section_id
      WHERE s.work_id = $1
      ORDER BY s.sort_order ASC, s.section_code ASC, n.language ASC`,
    [workId],
  );
  return result.rows;
}

export async function insertWorkGeoFeature(
  db: Queryable,
  input: InsertWorkGeoFeatureInput,
): Promise<WorkGeoFeatureRow> {
  const result = await db.query<WorkGeoFeatureRow>(
    `INSERT INTO work_geo_features (
       work_id, section_id, geometry, crs, source, precision_m, verification, display_permission
     )
     VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8)
     RETURNING ${WORK_GEO_FEATURE_COLS}`,
    [
      input.workId,
      input.sectionId ?? null,
      JSON.stringify(input.geometry),
      input.crs ?? 'EPSG:4326',
      input.source,
      input.precisionM ?? null,
      input.verification ?? 'unverified',
      input.displayPermission ?? 'hidden',
    ],
  );
  return result.rows[0];
}

export async function listWorkGeoFeatures(
  db: Queryable,
  workId: string,
): Promise<WorkGeoFeatureRow[]> {
  const result = await db.query<WorkGeoFeatureRow>(
    `SELECT ${WORK_GEO_FEATURE_COLS}
       FROM work_geo_features
      WHERE work_id = $1
      ORDER BY created_at ASC, id ASC`,
    [workId],
  );
  return result.rows;
}

export async function upsertWorkSearchDocument(
  db: Queryable,
  input: UpsertWorkSearchDocumentInput,
): Promise<WorkSearchDocumentRow> {
  const result = await db.query<WorkSearchDocumentRow>(
    `INSERT INTO work_search_documents (
       work_id, village_id, revision_id, title, title_norm, body_norm, work_type
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (work_id) DO UPDATE
       SET village_id  = EXCLUDED.village_id,
           revision_id = EXCLUDED.revision_id,
           title       = EXCLUDED.title,
           title_norm  = EXCLUDED.title_norm,
           body_norm   = EXCLUDED.body_norm,
           work_type   = EXCLUDED.work_type
     RETURNING ${WORK_SEARCH_DOC_COLS}`,
    [
      input.workId,
      input.villageId,
      input.revisionId,
      input.title,
      input.titleNorm,
      input.bodyNorm,
      input.workType ?? null,
    ],
  );
  return result.rows[0];
}

export async function deleteWorkSearchDocument(
  db: Queryable,
  workId: string,
): Promise<boolean> {
  const result = await db.query(
    `DELETE FROM work_search_documents WHERE work_id = $1`,
    [workId],
  );
  return (result.rowCount ?? 0) > 0;
}
