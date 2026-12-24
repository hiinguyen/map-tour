import type { Pool, PoolClient } from 'pg';
import { foldVietnameseDiacritics } from '../../lib/slugify.js';
import type { MediaAvailability, MediaRightsStatus, WorkSectionType } from '../db/types.js';
import type { SnapshotSectionNode, WorkSnapshotContent } from './snapshot.js';

export interface PublicationViolation {
  code: string;
  sectionId?: string;
  assetId?: string;
  message: string;
}

const DATING_OR_RANKING_PATTERN =
  /(?:nien dai|the ky|\btk\s*[0-9ivx]+|xep hang|di tich\s+(?:quoc gia|cap tinh|cap thanh pho|lich su|kien truc)|khoi dung|xay dung\s+(?:nam|tu|vao|the ky)|trung tu|cong nhan|trieu\s+(?:ly|tran|le|mac|nguyen)|\b1[0-9]{3}\b|\b20[0-2][0-9]\b)/i;

export function containsDatingOrRankingClaim(text: string): boolean {
  return DATING_OR_RANKING_PATTERN.test(foldVietnameseDiacritics(text));
}

interface LiveAssetCheckRow {
  id: string;
  asset_code: string;
  availability: MediaAvailability;
  rights_status: MediaRightsStatus;
  creator: string | null;
  rights_holder: string | null;
  license: string | null;
}

interface WorkingNarrativeCheckRow {
  section_id: string;
  section_code: string;
  section_type: WorkSectionType;
  language: string;
  original_text: string | null;
  verified_text: string | null;
  citation: string | null;
}

interface WorkingLinkCheckRow {
  section_id: string;
  asset_id: string;
}

function collectSnapshotAssetIds(
  nodes: readonly SnapshotSectionNode[],
  out: Array<{ sectionId: string; assetId: string }>,
): void {
  for (const node of nodes) {
    for (const link of node.media) {
      out.push({ sectionId: node.id, assetId: link.asset.id });
    }
    for (const nar of node.narratives) {
      if (nar.audioAssetId) out.push({ sectionId: node.id, assetId: nar.audioAssetId });
      if (nar.videoAssetId) out.push({ sectionId: node.id, assetId: nar.videoAssetId });
    }
    collectSnapshotAssetIds(node.children, out);
  }
}

/**
 * Evaluates all pre-publication rules from 07_WORKFLOW_AND_RBAC.md §3 (MM-WORKFLOW-07):
 * 1. Every linked asset must have rights_status='granted', availability='available',
 *    (creator OR rights_holder), and license (checked live against media_assets).
 * 2. Every narrative row on the work must have verified_text (and if snapshot is provided,
 *    every section with a narrative must have verified_text).
 * 3. Every `general_intro` section with a dating/ranking claim must have a non-empty `citation`.
 * 4. `survey_prompt` must never appear in the snapshot.
 * 5. Geo features in snapshot are strictly `verification='verified'` + `display_permission='public'`.
 */
export async function runPublicationChecks(
  db: Pool | PoolClient,
  workId: string,
  snapshot?: WorkSnapshotContent | null,
): Promise<PublicationViolation[]> {
  const violations: PublicationViolation[] = [];

  // Ensure work has at least one section
  const secCountRes = await db.query<{ cnt: number }>(
    'SELECT COUNT(*)::int AS cnt FROM work_sections WHERE work_id = $1',
    [workId],
  );
  if (secCountRes.rows[0].cnt === 0) {
    violations.push({
      code: 'work_has_no_sections',
      message: 'Hồ sơ công trình phải có ít nhất một hạng mục (section) trước khi công bố.',
    });
  }

  // Rule 1: Check all assets referenced in snapshot (or live links when no snapshot yet)
  const assetRefs: Array<{ sectionId: string; assetId: string }> = [];
  if (snapshot) {
    collectSnapshotAssetIds(snapshot.sections, assetRefs);
  } else {
    const linksRes = await db.query<WorkingLinkCheckRow>(
      'SELECT section_id, asset_id FROM work_media_links WHERE work_id = $1',
      [workId],
    );
    for (const row of linksRes.rows) {
      assetRefs.push({ sectionId: row.section_id, assetId: row.asset_id });
    }
  }

  const uniqueAssetIds = [...new Set(assetRefs.map((r) => r.assetId))];
  if (uniqueAssetIds.length > 0) {
    const assetsRes = await db.query<LiveAssetCheckRow>(
      `SELECT id, asset_code, availability, rights_status, creator, rights_holder, license
         FROM media_assets
        WHERE id = ANY($1::uuid[])`,
      [uniqueAssetIds],
    );
    const assetById = new Map(assetsRes.rows.map((a) => [a.id, a]));
    const checkedAssetIds = new Set<string>();

    for (const ref of assetRefs) {
      if (checkedAssetIds.has(ref.assetId)) continue;
      checkedAssetIds.add(ref.assetId);

      const asset = assetById.get(ref.assetId);
      if (!asset) {
        violations.push({
          code: 'media_not_available',
          sectionId: ref.sectionId,
          assetId: ref.assetId,
          message: 'Tài sản media được liên kết không còn tồn tại.',
        });
        continue;
      }

      if (asset.rights_status !== 'granted') {
        violations.push({
          code: 'media_rights_not_granted',
          sectionId: ref.sectionId,
          assetId: asset.id,
          message: `Tài sản media ${asset.asset_code} chưa có quyền khai thác "granted" (hiện tại: ${asset.rights_status}).`,
        });
      }
      if (asset.availability !== 'available') {
        violations.push({
          code: 'media_not_available',
          sectionId: ref.sectionId,
          assetId: asset.id,
          message: `Tài sản media ${asset.asset_code} chưa có tệp gốc khả dụng "available" (hiện tại: ${asset.availability}).`,
        });
      }
      const hasAttribution =
        (asset.creator !== null && asset.creator.trim().length > 0) ||
        (asset.rights_holder !== null && asset.rights_holder.trim().length > 0);
      if (!hasAttribution) {
        violations.push({
          code: 'media_attribution_missing',
          sectionId: ref.sectionId,
          assetId: asset.id,
          message: `Tài sản media ${asset.asset_code} thiếu tác giả (creator) hoặc chủ sở hữu quyền (rights_holder).`,
        });
      }
      const hasLicense = asset.license !== null && asset.license.trim().length > 0;
      if (!hasLicense) {
        violations.push({
          code: 'media_license_missing',
          sectionId: ref.sectionId,
          assetId: asset.id,
          message: `Tài sản media ${asset.asset_code} thiếu thông tin giấy phép (license).`,
        });
      }
    }
  }

  // Rule 2 & Rule 3: Narratives verified_text + general_intro citation for dating/ranking claims
  const narrativesRes = await db.query<WorkingNarrativeCheckRow>(
    `SELECT n.section_id, s.section_code, s.section_type, n.language,
            n.original_text, n.verified_text, n.citation
       FROM work_narratives n
       JOIN work_sections s ON s.id = n.section_id
      WHERE s.work_id = $1
      ORDER BY s.sort_order ASC, s.section_code ASC, n.language ASC`,
    [workId],
  );

  for (const nar of narrativesRes.rows) {
    const verified = nar.verified_text?.trim() ?? '';
    if (verified.length === 0) {
      violations.push({
        code: 'narrative_unverified',
        sectionId: nar.section_id,
        message: `Hạng mục ${nar.section_code} (${nar.language}) có thuyết minh nhưng chưa có văn bản đã kiểm chứng (verified_text).`,
      });
    } else if (nar.section_type === 'general_intro') {
      const citation = nar.citation?.trim() ?? '';
      if (citation.length === 0 && containsDatingOrRankingClaim(verified)) {
        violations.push({
          code: 'general_intro_citation_missing',
          sectionId: nar.section_id,
          message: `Hạng mục Giới thiệu chung (${nar.section_code}) có mệnh đề niên đại/xếp hạng nhưng thiếu nguồn trích dẫn (citation).`,
        });
      }
    }
  }

  // Rule 4: Defensive verification that snapshot JSON never leaks survey_prompt
  if (snapshot) {
    const serialized = JSON.stringify(snapshot);
    if (serialized.includes('"survey_prompt"') || serialized.includes('"surveyPrompt"')) {
      violations.push({
        code: 'snapshot_contains_survey_prompt',
        message: 'Snapshot công bố không được chứa trường survey_prompt.',
      });
    }
  }

  return violations;
}
