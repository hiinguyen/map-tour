import type { Pool } from 'pg';
import { recordAuditEvent } from '../../iam/audit.js';
import { IamError } from '../../iam/errors.js';
import { isUuid } from '../../survey/surveyStorage.js';
import type {
  MediaAvailability,
  MediaRightsStatus,
  SourceLinkOrigin,
  WorkMediaLinkRole,
} from '../db/types.js';
import type { WorkflowActorContext } from '../workflow/service.js';

export type ProvenanceEntityType = 'section' | 'narrative' | 'link' | 'asset';

export interface ProvenanceExportRow {
  entity_type: ProvenanceEntityType;
  entity_id: string;
  section_code: string | null;
  section_title: string | null;
  language: string | null;
  link_role: WorkMediaLinkRole | null;
  source_file_name: string | null;
  source_sheet: string | null;
  source_cell: string | null;
  url_index: number | null;
  cell_ref: string | null;
  link_origin: SourceLinkOrigin | null;
  batch_id: string | null;
  asset_code: string | null;
  availability: MediaAvailability | null;
  rights_status: MediaRightsStatus | null;
}

export interface ProvenanceExportResult {
  workId: string;
  workCode: string;
  exportedAt: string;
  rows: ProvenanceExportRow[];
}

export const PROVENANCE_CSV_COLUMNS: ReadonlyArray<keyof ProvenanceExportRow> = [
  'entity_type',
  'entity_id',
  'section_code',
  'section_title',
  'language',
  'link_role',
  'source_file_name',
  'source_sheet',
  'source_cell',
  'url_index',
  'cell_ref',
  'link_origin',
  'batch_id',
  'asset_code',
  'availability',
  'rights_status',
];

function formatCellRef(sourceCell: string | null, urlIndex: number | null): string | null {
  if (!sourceCell) return null;
  return urlIndex !== null && urlIndex !== undefined ? `${sourceCell}#${urlIndex}` : sourceCell;
}

/**
 * Neutralizes spreadsheet formula injection (CSV/Excel): prefixes cells whose first
 * non-control character (or raw start) is `=`, `+`, `-`, `@`, `\t`, or `\r` with `'`.
 */
export function guardCsvFormulaCell(raw: string): string {
  if (raw.length === 0) return raw;
  const first = raw[0];
  if (
    first === '=' ||
    first === '+' ||
    first === '-' ||
    first === '@' ||
    first === '\t' ||
    first === '\r'
  ) {
    return `'${raw}`;
  }
  const trimmedStart = raw.replace(/^[\s]+/, '');
  if (trimmedStart.length > 0 && /^[=+\-@]/.test(trimmedStart)) {
    return `'${raw}`;
  }
  return raw;
}

function escapeCsvField(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const safe = guardCsvFormulaCell(String(value));
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function serializeProvenanceCsv(rows: readonly ProvenanceExportRow[]): string {
  const headerLine = PROVENANCE_CSV_COLUMNS.join(',');
  const dataLines = rows.map((row) =>
    PROVENANCE_CSV_COLUMNS.map((col) => escapeCsvField(row[col])).join(','),
  );
  return `\uFEFF${[headerLine, ...dataLines].join('\r\n')}\r\n`;
}

export async function exportWorkProvenance(
  pool: Pool,
  params: {
    workId: string;
    format: 'csv' | 'json';
    actor: WorkflowActorContext;
  },
): Promise<ProvenanceExportResult> {
  if (!isUuid(params.workId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ công trình.');
  }

  const workRes = await pool.query<{ id: string; work_code: string }>(
    'SELECT id, work_code FROM heritage_works WHERE id = $1 LIMIT 1',
    [params.workId],
  );
  if (workRes.rowCount === 0) {
    throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ công trình.');
  }
  const work = workRes.rows[0];

  const [sectionsRes, narrativesRes, linksRes, narrativeSourceRes] = await Promise.all([
    // 1. Sections
    pool.query<{
      entity_id: string;
      section_code: string;
      section_title: string;
      source_file_name: string | null;
      source_sheet: string | null;
      source_cell: string | null;
      url_index: number | null;
      link_origin: SourceLinkOrigin | null;
      batch_id: string | null;
    }>(
      `SELECT s.id AS entity_id,
              s.section_code,
              s.title AS section_title,
              sr.source_file_name,
              sr.source_sheet,
              sr.source_cell,
              sr.url_index,
              sr.link_origin,
              sr.batch_id
         FROM work_sections s
         LEFT JOIN source_references sr ON sr.id = s.source_ref_id
        WHERE s.work_id = $1
        ORDER BY s.sort_order ASC, s.section_code ASC`,
      [work.id],
    ),
    // 2. Narratives
    pool.query<{
      entity_id: string;
      section_id: string;
      section_code: string;
      section_title: string;
      language: string;
      fallback_file_name: string | null;
      fallback_sheet: string | null;
      fallback_cell: string | null;
      fallback_url_index: number | null;
      fallback_link_origin: SourceLinkOrigin | null;
      fallback_batch_id: string | null;
    }>(
      `SELECT n.id AS entity_id,
              s.id AS section_id,
              s.section_code,
              s.title AS section_title,
              n.language,
              sr.source_file_name AS fallback_file_name,
              sr.source_sheet AS fallback_sheet,
              sr.source_cell AS fallback_cell,
              sr.url_index AS fallback_url_index,
              sr.link_origin AS fallback_link_origin,
              sr.batch_id AS fallback_batch_id
         FROM work_narratives n
         JOIN work_sections s ON s.id = n.section_id
         LEFT JOIN source_references sr ON sr.id = s.source_ref_id
        WHERE s.work_id = $1
        ORDER BY s.sort_order ASC, s.section_code ASC, n.language ASC`,
      [work.id],
    ),
    // 3. Media links + assets
    pool.query<{
      link_id: string;
      section_code: string;
      section_title: string;
      role: WorkMediaLinkRole;
      asset_id: string;
      asset_code: string;
      availability: MediaAvailability;
      rights_status: MediaRightsStatus;
      source_file_name: string | null;
      source_sheet: string | null;
      source_cell: string | null;
      url_index: number | null;
      link_origin: SourceLinkOrigin | null;
      batch_id: string | null;
    }>(
      `SELECT l.id AS link_id,
              s.section_code,
              s.title AS section_title,
              l.role,
              a.id AS asset_id,
              a.asset_code,
              a.availability,
              a.rights_status,
              sr.source_file_name,
              sr.source_sheet,
              sr.source_cell,
              sr.url_index,
              sr.link_origin,
              sr.batch_id
         FROM work_media_links l
         JOIN work_sections s ON s.id = l.section_id
         JOIN media_assets a ON a.id = l.asset_id
         LEFT JOIN source_references sr ON sr.id = l.source_ref_id
        WHERE l.work_id = $1
        ORDER BY s.sort_order ASC, l.sort_order ASC, sr.source_cell ASC NULLS LAST, sr.url_index ASC NULLS LAST, l.id ASC`,
      [work.id],
    ),
    // Narrative-level source_references matched via committed work_import_items
    pool.query<{
      section_code: string;
      language: string;
      source_file_name: string;
      source_sheet: string;
      source_cell: string;
      url_index: number | null;
      link_origin: SourceLinkOrigin | null;
      batch_id: string;
    }>(
      `SELECT DISTINCT ON (COALESCE(i.mapping->>'section_code', i.parsed->>'section_code'), COALESCE(i.parsed->>'language', 'vi'))
              COALESCE(i.mapping->>'section_code', i.parsed->>'section_code') AS section_code,
              COALESCE(i.parsed->>'language', 'vi') AS language,
              sr.source_file_name,
              sr.source_sheet,
              sr.source_cell,
              sr.url_index,
              sr.link_origin,
              b.id AS batch_id
         FROM work_import_batches b
         JOIN work_import_items i ON i.batch_id = b.id
         JOIN source_references sr
           ON sr.batch_id = b.id
          AND sr.source_cell = i.source_cell
          AND sr.url_index IS NOT DISTINCT FROM i.url_index
        WHERE b.work_id = $1
          AND b.status = 'committed'
          AND i.item_kind = 'narrative'
          AND COALESCE((i.mapping->>'skip')::boolean, false) = false
        ORDER BY COALESCE(i.mapping->>'section_code', i.parsed->>'section_code'),
                 COALESCE(i.parsed->>'language', 'vi'),
                 b.committed_at ASC NULLS LAST,
                 i.sort_order ASC`,
      [work.id],
    ),
  ]);

  const narrativeSourceMap = new Map(
    narrativeSourceRes.rows.map((r) => [`${r.section_code}::${r.language}`, r]),
  );

  const rows: ProvenanceExportRow[] = [];

  for (const s of sectionsRes.rows) {
    rows.push({
      entity_type: 'section',
      entity_id: s.entity_id,
      section_code: s.section_code,
      section_title: s.section_title,
      language: null,
      link_role: null,
      source_file_name: s.source_file_name,
      source_sheet: s.source_sheet,
      source_cell: s.source_cell,
      url_index: s.url_index,
      cell_ref: formatCellRef(s.source_cell, s.url_index),
      link_origin: s.link_origin,
      batch_id: s.batch_id,
      asset_code: null,
      availability: null,
      rights_status: null,
    });
  }

  for (const n of narrativesRes.rows) {
    const exactSrc = narrativeSourceMap.get(`${n.section_code}::${n.language}`);
    const sourceCell = exactSrc?.source_cell ?? n.fallback_cell;
    const urlIndex = exactSrc ? exactSrc.url_index : n.fallback_url_index;
    rows.push({
      entity_type: 'narrative',
      entity_id: n.entity_id,
      section_code: n.section_code,
      section_title: n.section_title,
      language: n.language,
      link_role: null,
      source_file_name: exactSrc?.source_file_name ?? n.fallback_file_name,
      source_sheet: exactSrc?.source_sheet ?? n.fallback_sheet,
      source_cell: sourceCell,
      url_index: urlIndex,
      cell_ref: formatCellRef(sourceCell, urlIndex),
      link_origin: exactSrc?.link_origin ?? n.fallback_link_origin,
      batch_id: exactSrc?.batch_id ?? n.fallback_batch_id,
      asset_code: null,
      availability: null,
      rights_status: null,
    });
  }

  const seenAssets = new Map<
    string,
    {
      assetId: string;
      assetCode: string;
      availability: MediaAvailability;
      rightsStatus: MediaRightsStatus;
      sectionCode: string;
      sectionTitle: string;
      sourceFileName: string | null;
      sourceSheet: string | null;
      sourceCell: string | null;
      urlIndex: number | null;
      linkOrigin: SourceLinkOrigin | null;
      batchId: string | null;
    }
  >();

  for (const l of linksRes.rows) {
    rows.push({
      entity_type: 'link',
      entity_id: l.link_id,
      section_code: l.section_code,
      section_title: l.section_title,
      language: null,
      link_role: l.role,
      source_file_name: l.source_file_name,
      source_sheet: l.source_sheet,
      source_cell: l.source_cell,
      url_index: l.url_index,
      cell_ref: formatCellRef(l.source_cell, l.url_index),
      link_origin: l.link_origin,
      batch_id: l.batch_id,
      asset_code: l.asset_code,
      availability: l.availability,
      rights_status: l.rights_status,
    });

    if (!seenAssets.has(l.asset_id)) {
      seenAssets.set(l.asset_id, {
        assetId: l.asset_id,
        assetCode: l.asset_code,
        availability: l.availability,
        rightsStatus: l.rights_status,
        sectionCode: l.section_code,
        sectionTitle: l.section_title,
        sourceFileName: l.source_file_name,
        sourceSheet: l.source_sheet,
        sourceCell: l.source_cell,
        urlIndex: l.url_index,
        linkOrigin: l.link_origin,
        batchId: l.batch_id,
      });
    }
  }

  for (const a of seenAssets.values()) {
    rows.push({
      entity_type: 'asset',
      entity_id: a.assetId,
      section_code: a.sectionCode,
      section_title: a.sectionTitle,
      language: null,
      link_role: null,
      source_file_name: a.sourceFileName,
      source_sheet: a.sourceSheet,
      source_cell: a.sourceCell,
      url_index: a.urlIndex,
      cell_ref: formatCellRef(a.sourceCell, a.urlIndex),
      link_origin: a.linkOrigin,
      batch_id: a.batchId,
      asset_code: a.assetCode,
      availability: a.availability,
      rights_status: a.rightsStatus,
    });
  }

  await recordAuditEvent(pool, {
    actorUserId: params.actor.userId,
    actorKind: 'user',
    actorLabel: params.actor.actorLabel ?? null,
    action: 'heritage_work.provenance_export',
    targetType: 'heritage_work',
    targetId: work.id,
    outcome: 'success',
    httpMethod: params.actor.httpMethod ?? null,
    route: params.actor.route ?? null,
    statusCode: 200,
    correlationId: params.actor.correlationId ?? null,
    ip: params.actor.ip ?? null,
    detail: {
      workCode: work.work_code,
      format: params.format,
      rowCount: rows.length,
    },
  });

  return {
    workId: work.id,
    workCode: work.work_code,
    exportedAt: new Date().toISOString(),
    rows,
  };
}
