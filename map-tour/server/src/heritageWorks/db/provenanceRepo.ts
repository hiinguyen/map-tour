import type { Queryable, SourceLinkOrigin, SourceReferenceRow } from './types.js';

export interface InsertSourceReferenceInput {
  batchId?: string | null;
  sourceFileName: string;
  sourceSheet: string;
  sourceCell: string;
  sourceRow: number;
  sourceColumn: string;
  urlIndex?: number | null;
  rawValue?: string | null;
  linkOrigin?: SourceLinkOrigin | null;
}

const SOURCE_REFERENCE_COLS = `
  id, batch_id, source_file_name, source_sheet, source_cell, source_row,
  source_column, url_index, raw_value, link_origin, created_at
`;

export async function insertSourceReference(
  db: Queryable,
  input: InsertSourceReferenceInput,
): Promise<SourceReferenceRow> {
  const result = await db.query<SourceReferenceRow>(
    `INSERT INTO source_references (
       batch_id, source_file_name, source_sheet, source_cell, source_row,
       source_column, url_index, raw_value, link_origin
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING ${SOURCE_REFERENCE_COLS}`,
    [
      input.batchId ?? null,
      input.sourceFileName,
      input.sourceSheet,
      input.sourceCell,
      input.sourceRow,
      input.sourceColumn,
      input.urlIndex ?? null,
      input.rawValue ?? null,
      input.linkOrigin ?? null,
    ],
  );
  return result.rows[0];
}

export async function getSourceReferenceById(
  db: Queryable,
  id: string,
): Promise<SourceReferenceRow | null> {
  const result = await db.query<SourceReferenceRow>(
    `SELECT ${SOURCE_REFERENCE_COLS}
       FROM source_references
      WHERE id = $1`,
    [id],
  );
  return result.rows[0] ?? null;
}

export async function listSourceReferencesByBatch(
  db: Queryable,
  batchId: string,
): Promise<SourceReferenceRow[]> {
  const result = await db.query<SourceReferenceRow>(
    `SELECT ${SOURCE_REFERENCE_COLS}
       FROM source_references
      WHERE batch_id = $1
      ORDER BY source_row ASC, source_column ASC, url_index ASC NULLS FIRST, created_at ASC`,
    [batchId],
  );
  return result.rows;
}
