import type { Pool, PoolClient } from 'pg';
import { IamError } from '../../iam/errors.js';
import { isUuid } from '../../survey/surveyStorage.js';
import { runPublicationChecks, type PublicationViolation } from './publicationChecks.js';

export interface RatioMetric {
  numerator: number;
  denominator: number;
  ratio: number | null;
}

export interface WorkQualityMetrics {
  workId: string;
  workCode: string;
  narrativesVerified: RatioMetric;
  linksPublishable: RatioMetric;
  assetsAttributed: RatioMetric;
  missingMediaOpen: number;
  unansweredSurveyPrompts: number;
  publicationReady: boolean;
  violations: PublicationViolation[];
}

function makeRatio(numerator: number, denominator: number): RatioMetric {
  return {
    numerator,
    denominator,
    ratio: denominator > 0 ? Number((numerator / denominator).toFixed(4)) : null,
  };
}

export async function getWorkQualityMetrics(
  db: Pool | PoolClient,
  workId: string,
): Promise<WorkQualityMetrics> {
  if (!isUuid(workId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ công trình.');
  }

  const workRes = await db.query<{ id: string; work_code: string }>(
    'SELECT id, work_code FROM heritage_works WHERE id = $1 LIMIT 1',
    [workId],
  );
  if (workRes.rowCount === 0) {
    throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ công trình.');
  }
  const work = workRes.rows[0];

  // 1. Sections with verified_text / sections with narrative
  const narRes = await db.query<{ total_sections: number; verified_sections: number }>(
    `SELECT COUNT(DISTINCT n.section_id)::int AS total_sections,
            COUNT(DISTINCT n.section_id) FILTER (
              WHERE n.verified_text IS NOT NULL AND btrim(n.verified_text) <> ''
            )::int AS verified_sections
       FROM work_narratives n
       JOIN work_sections s ON s.id = n.section_id
      WHERE s.work_id = $1`,
    [workId],
  );

  // 2. Links with granted + available assets / total links
  const linkRes = await db.query<{ total_links: number; publishable_links: number }>(
    `SELECT COUNT(*)::int AS total_links,
            COUNT(*) FILTER (
              WHERE a.rights_status = 'granted' AND a.availability = 'available'
            )::int AS publishable_links
       FROM work_media_links l
       JOIN media_assets a ON a.id = l.asset_id
      WHERE l.work_id = $1`,
    [workId],
  );

  // 3. Distinct linked assets with (creator OR rights_holder) AND license / distinct linked assets
  const assetRes = await db.query<{
    total_assets: number;
    attributed_assets: number;
    missing_assets: number;
  }>(
    `SELECT COUNT(DISTINCT a.id)::int AS total_assets,
            COUNT(DISTINCT a.id) FILTER (
              WHERE (
                (a.creator IS NOT NULL AND btrim(a.creator) <> '')
                OR (a.rights_holder IS NOT NULL AND btrim(a.rights_holder) <> '')
              )
              AND a.license IS NOT NULL AND btrim(a.license) <> ''
            )::int AS attributed_assets,
            COUNT(DISTINCT a.id) FILTER (
              WHERE a.availability = 'missing'
            )::int AS missing_assets
       FROM work_media_links l
       JOIN media_assets a ON a.id = l.asset_id
      WHERE l.work_id = $1`,
    [workId],
  );

  // 4. Open missing-media issues from committed import batches + missing linked assets
  const batchIssueRes = await db.query<{ missing_flag_items: number }>(
    `SELECT COUNT(*)::int AS missing_flag_items
       FROM work_import_items i
       JOIN work_import_batches b ON b.id = i.batch_id
      WHERE b.work_id = $1
        AND b.status = 'committed'
        AND i.item_kind = 'issue'
        AND 'media_missing' = ANY(i.issues)
        AND COALESCE((i.mapping->>'skip')::boolean, false) = false`,
    [workId],
  );

  // 5. Unanswered survey prompts (sections with survey_prompt that still lack verified_text)
  const promptRes = await db.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt
       FROM work_sections s
      WHERE s.work_id = $1
        AND s.survey_prompt IS NOT NULL
        AND btrim(s.survey_prompt) <> ''
        AND NOT EXISTS (
          SELECT 1 FROM work_narratives n
           WHERE n.section_id = s.id
             AND n.verified_text IS NOT NULL
             AND btrim(n.verified_text) <> ''
        )`,
    [workId],
  );

  const violations = await runPublicationChecks(db, workId, null);

  return {
    workId: work.id,
    workCode: work.work_code,
    narrativesVerified: makeRatio(
      narRes.rows[0].verified_sections,
      narRes.rows[0].total_sections,
    ),
    linksPublishable: makeRatio(
      linkRes.rows[0].publishable_links,
      linkRes.rows[0].total_links,
    ),
    assetsAttributed: makeRatio(
      assetRes.rows[0].attributed_assets,
      assetRes.rows[0].total_assets,
    ),
    missingMediaOpen: assetRes.rows[0].missing_assets + batchIssueRes.rows[0].missing_flag_items,
    unansweredSurveyPrompts: promptRes.rows[0].cnt,
    publicationReady: violations.length === 0,
    violations,
  };
}
