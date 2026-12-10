import type { Pool, PoolClient } from 'pg';
import { recordAuditEvent } from '../../iam/audit.js';
import type { RequestScope } from '../../iam/authorize.js';
import { IamError } from '../../iam/errors.js';
import { withTransaction } from '../../survey/surveyCommon.js';
import { isUuid } from '../../survey/surveyStorage.js';
import {
  createWorkRevision,
  createWorkSection,
  deleteWorkSearchDocument,
  getOpenRevisionForWork,
  getWorkSectionsTree,
  insertWorkGeoFeature,
  insertWorkMediaLink,
  setHeritageWorkPublishedRevision,
  transitionWorkRevisionState,
  upsertWorkNarrative,
  upsertWorkSearchDocument,
  type GeoDisplayPermission,
  type GeoJsonGeometry,
  type GeoVerification,
  type HeritageWorkRow,
  type WorkGeoFeatureRow,
  type WorkMediaLinkRole,
  type WorkNarrativeRow,
  type WorkRevisionEventRow,
  type WorkRevisionRow,
  type WorkRevisionState,
  type WorkSectionType,
} from '../db/index.js';
import { runPublicationChecks, type PublicationViolation } from './publicationChecks.js';
import {
  buildWorkSnapshot,
  extractSearchDocumentFields,
  type WorkSnapshotContent,
} from './snapshot.js';

export interface WorkflowActorContext {
  userId: string;
  actorLabel?: string | null;
  ip?: string | null;
  correlationId?: string | null;
  httpMethod?: string | null;
  route?: string | null;
}

export interface AdminWorkListItem {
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

export interface DraftPatchInput {
  sections?: {
    add?: Array<{
      parentId?: string | null;
      sectionCode: string;
      sectionType: WorkSectionType;
      title: string;
      sortOrder?: number;
      partType?: string | null;
      locationInWork?: string | null;
      conditionNote?: string | null;
    }>;
    update?: Array<{
      id: string;
      title?: string;
      sectionType?: WorkSectionType;
      sortOrder?: number;
      parentId?: string | null;
      partType?: string | null;
      locationInWork?: string | null;
      conditionNote?: string | null;
    }>;
    delete?: string[];
    reorder?: Array<{ id: string; sortOrder: number; parentId?: string | null }>;
  };
  narratives?: Array<{
    sectionId: string;
    language?: string;
    verifiedText?: string | null;
    citation?: string | null;
    audioAssetId?: string | null;
    videoAssetId?: string | null;
    transcript?: string | null;
    editorNote?: string | null;
  }>;
  links?: {
    add?: Array<{
      sectionId: string;
      assetId: string;
      role: WorkMediaLinkRole;
      caption?: string | null;
      sortOrder?: number;
    }>;
    update?: Array<{
      id: string;
      sectionId?: string;
      role?: WorkMediaLinkRole;
      caption?: string | null;
      sortOrder?: number;
    }>;
    remove?: string[];
    reorder?: Array<{ id: string; sortOrder: number }>;
  };
  geoFeatures?: {
    add?: Array<{
      sectionId?: string | null;
      geometry: GeoJsonGeometry;
      crs?: string;
      source: string;
      precisionM?: number | null;
      verification?: GeoVerification;
      displayPermission?: GeoDisplayPermission;
    }>;
    update?: Array<{
      id: string;
      sectionId?: string | null;
      geometry?: GeoJsonGeometry;
      source?: string;
      precisionM?: number | null;
      verification?: GeoVerification;
      displayPermission?: GeoDisplayPermission;
    }>;
    remove?: string[];
  };
}

export interface RevisionTransitionResult {
  revision: WorkRevisionRow;
  event: WorkRevisionEventRow;
  warnings?: PublicationViolation[];
}

const VALID_REVISION_STATES = new Set<WorkRevisionState>([
  'draft',
  'submitted',
  'in_review',
  'approved',
  'returned',
  'rejected',
  'published',
  'superseded',
]);

export function mapPgConstraintError(error: unknown): never {
  const pgErr = error as { code?: string; message?: string } | null;
  if (pgErr?.code === '23514') {
    if (pgErr.message?.includes('work_revisions.content')) {
      throw new IamError(
        409,
        'revision_immutable',
        'Snapshot của phiên bản đã duyệt/gửi duyệt là bất biến và không thể ghi đè.',
      );
    }
    throw new IamError(422, 'constraint_violation', pgErr.message ?? 'Dữ liệu vi phạm ràng buộc.');
  }
  if (pgErr?.code === '23505') {
    throw new IamError(409, 'conflict', pgErr.message ?? 'Dữ liệu bị trùng khoá duy nhất.');
  }
  if (pgErr?.code === '23503') {
    throw new IamError(422, 'invalid_reference', 'Tham chiếu thực thể không hợp lệ.');
  }
  throw error;
}

function validateDecisionReason(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new IamError(
      422,
      'reason_required',
      'Lý do trả lại / từ chối là bắt buộc (3–2000 ký tự).',
    );
  }
  const trimmed = raw.normalize('NFC').trim();
  if (trimmed.length < 3 || trimmed.length > 2000) {
    throw new IamError(
      422,
      'reason_required',
      'Lý do trả lại / từ chối phải có độ dài từ 3 đến 2000 ký tự.',
    );
  }
  return trimmed;
}

/**
 * Ensures a work has an initial open draft revision (called by import commit if none exists).
 */
export async function ensureInitialDraftRevision(
  client: PoolClient,
  workId: string,
  actorUserId: string | null,
): Promise<WorkRevisionRow> {
  const open = await getOpenRevisionForWork(client, workId);
  if (open) {
    return open;
  }
  const created = await createWorkRevision(client, {
    workId,
    state: 'draft',
    createdBy: actorUserId,
    reason: 'initial_import_draft',
  });
  return created.revision;
}

export async function listAdminWorks(
  pool: Pool,
  params: {
    scope: RequestScope;
    village?: string;
    state?: string;
    limit?: number;
  },
): Promise<{ items: AdminWorkListItem[] }> {
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);
  const whereClauses: string[] = [];
  const values: unknown[] = [];

  if (!params.scope.global) {
    values.push(params.scope.villageIds);
    whereClauses.push(`tr.village_id = ANY($${values.length}::uuid[])`);
  }

  if (params.village) {
    const trimmed = params.village.trim();
    if (isUuid(trimmed)) {
      values.push(trimmed);
      whereClauses.push(`v.id = $${values.length}`);
    } else {
      values.push(trimmed);
      whereClauses.push(`v.slug = $${values.length}`);
    }
  }

  if (params.state) {
    const trimmedState = params.state.trim() as WorkRevisionState;
    if (!VALID_REVISION_STATES.has(trimmedState)) {
      throw new IamError(400, 'invalid_state', 'Trạng thái lọc không hợp lệ.');
    }
    values.push(trimmedState);
    whereClauses.push(`COALESCE(open_rev.state, latest_rev.state) = $${values.length}`);
  }

  values.push(limit);
  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const res = await pool.query<{
    id: string;
    work_code: string;
    resource_id: string;
    village_id: string;
    village_slug: string;
    village_name: string;
    title: string | null;
    published_revision_id: string | null;
    published_revision_no: number | null;
    open_revision_id: string | null;
    open_revision_no: number | null;
    open_revision_state: WorkRevisionState | null;
    latest_revision_state: WorkRevisionState | null;
    updated_at: Date;
  }>(
    `SELECT hw.id,
            hw.work_code,
            hw.resource_id,
            tr.village_id,
            v.slug AS village_slug,
            v.name AS village_name,
            tr.name AS title,
            hw.published_revision_id,
            pub_rev.revision_no AS published_revision_no,
            open_rev.id AS open_revision_id,
            open_rev.revision_no AS open_revision_no,
            open_rev.state AS open_revision_state,
            latest_rev.state AS latest_revision_state,
            hw.updated_at
       FROM heritage_works hw
       JOIN tourism_resources tr ON tr.id = hw.resource_id
       JOIN villages v ON v.id = tr.village_id
       LEFT JOIN work_revisions pub_rev ON pub_rev.id = hw.published_revision_id
       LEFT JOIN work_revisions open_rev
         ON open_rev.work_id = hw.id
        AND open_rev.state IN ('draft', 'submitted', 'in_review')
       LEFT JOIN LATERAL (
         SELECT state
           FROM work_revisions r
          WHERE r.work_id = hw.id
          ORDER BY r.revision_no DESC
          LIMIT 1
       ) latest_rev ON true
       ${whereSql}
      ORDER BY hw.updated_at DESC, hw.work_code ASC
      LIMIT $${values.length}`,
    values,
  );

  return {
    items: res.rows.map((r) => ({
      id: r.id,
      workCode: r.work_code,
      resourceId: r.resource_id,
      villageId: r.village_id,
      villageSlug: r.village_slug,
      villageName: r.village_name,
      title: r.title ?? r.work_code,
      publishedRevisionId: r.published_revision_id,
      publishedRevisionNo: r.published_revision_no,
      openRevisionId: r.open_revision_id,
      openRevisionNo: r.open_revision_no,
      openRevisionState: r.open_revision_state,
      latestRevisionState: r.latest_revision_state,
      updatedAt: r.updated_at.toISOString(),
    })),
  };
}

export async function getAdminWorkDetail(pool: Pool, workId: string) {
  if (!isUuid(workId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ công trình.');
  }

  const workRes = await pool.query<{
    id: string;
    resource_id: string;
    work_code: string;
    published_revision_id: string | null;
    created_by: string | null;
    created_at: Date;
    updated_at: Date;
    village_id: string;
    village_slug: string;
    village_name: string;
    resource_name: string | null;
    short_description: string | null;
    resource_group: string;
  }>(
    `SELECT hw.id, hw.resource_id, hw.work_code, hw.published_revision_id,
            hw.created_by, hw.created_at, hw.updated_at,
            tr.village_id, v.slug AS village_slug, v.name AS village_name,
            tr.name AS resource_name, tr.short_description, tr.resource_group
       FROM heritage_works hw
       JOIN tourism_resources tr ON tr.id = hw.resource_id
       JOIN villages v ON v.id = tr.village_id
      WHERE hw.id = $1
      LIMIT 1`,
    [workId],
  );
  if (workRes.rowCount === 0) {
    throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ công trình.');
  }
  const work = workRes.rows[0];

  const [sections, narrativesRes, linksRes, geoRes, revisionsRes] = await Promise.all([
    getWorkSectionsTree(pool, workId),
    pool.query<WorkNarrativeRow>(
      `SELECT n.id, n.section_id, n.language, n.original_text, n.verified_text, n.citation,
              n.audio_asset_id, n.video_asset_id, n.transcript, n.editor_note,
              n.created_at, n.updated_at
         FROM work_narratives n
         JOIN work_sections s ON s.id = n.section_id
        WHERE s.work_id = $1
        ORDER BY s.sort_order ASC, s.section_code ASC, n.language ASC`,
      [workId],
    ),
    pool.query<{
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
      media_type: string;
      availability: string;
      rights_status: string;
      creator: string | null;
      rights_holder: string | null;
      license: string | null;
      title: string | null;
      alt_text: string | null;
      current_version: number;
    }>(
      `SELECT l.id, l.work_id, l.section_id, l.asset_id, l.role, l.caption, l.sort_order,
              l.source_ref_id, sr.source_cell, sr.source_sheet,
              a.asset_code, a.media_type, a.availability, a.rights_status,
              a.creator, a.rights_holder, a.license, a.title, a.alt_text, a.current_version
         FROM work_media_links l
         JOIN media_assets a ON a.id = l.asset_id
         LEFT JOIN source_references sr ON sr.id = l.source_ref_id
        WHERE l.work_id = $1
        ORDER BY l.sort_order ASC, l.id ASC`,
      [workId],
    ),
    pool.query<WorkGeoFeatureRow>(
      `SELECT id, work_id, section_id, geometry, crs, source, precision_m,
              verification, display_permission, created_at, updated_at
         FROM work_geo_features
        WHERE work_id = $1
        ORDER BY created_at ASC, id ASC`,
      [workId],
    ),
    pool.query<WorkRevisionRow>(
      `SELECT id, work_id, revision_no, state, content, content_sha256,
              created_by, submitted_by, submitted_at, review_started_by, review_started_at,
              decided_by, decided_at, decision_reason, published_by, published_at,
              created_at, updated_at
         FROM work_revisions
        WHERE work_id = $1
        ORDER BY revision_no DESC`,
      [workId],
    ),
  ]);

  const openRevision =
    revisionsRes.rows.find(
      (r) =>
        r.state === 'draft' ||
        r.state === 'submitted' ||
        r.state === 'in_review' ||
        r.state === 'approved',
    ) ?? null;
  const publishedRevision =
    revisionsRes.rows.find((r) => r.id === work.published_revision_id) ?? null;

  return {
    work: {
      id: work.id,
      workCode: work.work_code,
      resourceId: work.resource_id,
      title: work.resource_name ?? work.work_code,
      shortDescription: work.short_description,
      village: {
        id: work.village_id,
        slug: work.village_slug,
        name: work.village_name,
      },
      publishedRevisionId: work.published_revision_id,
      createdAt: work.created_at.toISOString(),
      updatedAt: work.updated_at.toISOString(),
    },
    sections,
    narratives: narrativesRes.rows,
    mediaLinks: linksRes.rows,
    geoFeatures: geoRes.rows,
    openRevision,
    publishedRevision,
    revisions: revisionsRes.rows,
  };
}

export async function openNewDraftRevision(
  pool: Pool,
  workId: string,
  actor: WorkflowActorContext,
): Promise<{ revision: WorkRevisionRow; event: WorkRevisionEventRow }> {
  if (!isUuid(workId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ công trình.');
  }

  const created = await withTransaction(pool, async (client) => {
    const workRes = await client.query<{ id: string }>(
      'SELECT id FROM heritage_works WHERE id = $1 FOR UPDATE',
      [workId],
    );
    if (workRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ công trình.');
    }

    const existingOpen = await getOpenRevisionForWork(client, workId);
    if (existingOpen) {
      throw new IamError(
        409,
        'open_revision_exists',
        `Công trình đã có phiên bản đang mở (#${existingOpen.revision_no}, trạng thái ${existingOpen.state}).`,
      );
    }

    try {
      return await createWorkRevision(client, {
        workId,
        state: 'draft',
        createdBy: actor.userId,
        reason: 'open_new_draft',
      });
    } catch (error) {
      mapPgConstraintError(error);
    }
  });

  await recordAuditEvent(pool, {
    actorUserId: actor.userId,
    actorKind: 'user',
    actorLabel: actor.actorLabel ?? null,
    action: 'heritage_revision.create',
    targetType: 'work_revision',
    targetId: created.revision.id,
    outcome: 'success',
    httpMethod: actor.httpMethod ?? null,
    route: actor.route ?? null,
    statusCode: 201,
    correlationId: actor.correlationId ?? null,
    ip: actor.ip ?? null,
    after: {
      workId,
      revisionId: created.revision.id,
      revisionNo: created.revision.revision_no,
      state: created.revision.state,
    },
  });

  return created;
}

export async function patchWorkDraft(
  pool: Pool,
  workId: string,
  patch: DraftPatchInput,
  actor: WorkflowActorContext,
) {
  if (!isUuid(workId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ công trình.');
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new IamError(422, 'invalid_patch', 'Nội dung cập nhật nháp phải là đối tượng JSON.');
  }

  const txResult = await withTransaction(pool, async (client) => {
    const workRes = await client.query<{ id: string }>(
      'SELECT id FROM heritage_works WHERE id = $1 FOR UPDATE',
      [workId],
    );
    if (workRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ công trình.');
    }

    const openRes = await client.query<WorkRevisionRow>(
      `SELECT id, work_id, revision_no, state, content, content_sha256,
              created_by, submitted_by, submitted_at, review_started_by, review_started_at,
              decided_by, decided_at, decision_reason, published_by, published_at,
              created_at, updated_at
         FROM work_revisions
        WHERE work_id = $1
          AND state IN ('draft', 'submitted', 'in_review')
        FOR UPDATE`,
      [workId],
    );
    if (openRes.rowCount === 0) {
      throw new IamError(
        409,
        'no_open_draft',
        'Công trình hiện chưa có bản nháp mở. Hãy mở bản nháp mới trước khi chỉnh sửa.',
      );
    }
    const openRev = openRes.rows[0];
    if (openRev.state !== 'draft') {
      throw new IamError(
        409,
        'revision_locked',
        `Phiên bản đang ở trạng thái "${openRev.state}" và đã bị khoá chỉnh sửa.`,
      );
    }

    const changeCounts = {
      sectionsAdded: 0,
      sectionsUpdated: 0,
      sectionsDeleted: 0,
      narrativesUpdated: 0,
      linksAdded: 0,
      linksUpdated: 0,
      linksRemoved: 0,
      geoAdded: 0,
      geoUpdated: 0,
      geoRemoved: 0,
    };

    try {
      // 1. Sections
      if (patch.sections?.add) {
        for (const s of patch.sections.add) {
          await createWorkSection(client, {
            workId,
            parentId: s.parentId ?? null,
            sectionCode: s.sectionCode,
            sectionType: s.sectionType,
            title: s.title,
            sortOrder: s.sortOrder ?? 0,
            partType: s.partType ?? null,
            locationInWork: s.locationInWork ?? null,
            conditionNote: s.conditionNote ?? null,
          });
          changeCounts.sectionsAdded += 1;
        }
      }

      if (patch.sections?.update) {
        for (const u of patch.sections.update) {
          if (!isUuid(u.id)) {
            throw new IamError(422, 'invalid_section', 'ID hạng mục không hợp lệ.');
          }
          const sets: string[] = [];
          const params: unknown[] = [u.id, workId];
          const add = (col: string, val: unknown) => {
            params.push(val);
            sets.push(`${col} = $${params.length}`);
          };
          if (u.title !== undefined) add('title', u.title);
          if (u.sectionType !== undefined) add('section_type', u.sectionType);
          if (u.sortOrder !== undefined) add('sort_order', u.sortOrder);
          if (u.parentId !== undefined) add('parent_id', u.parentId);
          if (u.partType !== undefined) add('part_type', u.partType);
          if (u.locationInWork !== undefined) add('location_in_work', u.locationInWork);
          if (u.conditionNote !== undefined) add('condition_note', u.conditionNote);

          if (sets.length > 0) {
            const upd = await client.query(
              `UPDATE work_sections SET ${sets.join(', ')} WHERE id = $1 AND work_id = $2`,
              params,
            );
            if (upd.rowCount === 0) {
              throw new IamError(404, 'section_not_found', 'Không tìm thấy hạng mục thuộc công trình.');
            }
            changeCounts.sectionsUpdated += 1;
          }
        }
      }

      if (patch.sections?.reorder) {
        for (const r of patch.sections.reorder) {
          if (!isUuid(r.id)) {
            throw new IamError(422, 'invalid_section', 'ID hạng mục sắp xếp không hợp lệ.');
          }
          const upd =
            r.parentId !== undefined
              ? await client.query(
                  `UPDATE work_sections SET sort_order = $3, parent_id = $4 WHERE id = $1 AND work_id = $2`,
                  [r.id, workId, r.sortOrder, r.parentId],
                )
              : await client.query(
                  `UPDATE work_sections SET sort_order = $3 WHERE id = $1 AND work_id = $2`,
                  [r.id, workId, r.sortOrder],
                );
          if (upd.rowCount === 0) {
            throw new IamError(404, 'section_not_found', 'Không tìm thấy hạng mục thuộc công trình.');
          }
          changeCounts.sectionsUpdated += 1;
        }
      }

      if (patch.sections?.delete) {
        for (const secId of patch.sections.delete) {
          if (!isUuid(secId)) {
            throw new IamError(422, 'invalid_section', 'ID hạng mục cần xoá không hợp lệ.');
          }
          const del = await client.query(
            'DELETE FROM work_sections WHERE id = $1 AND work_id = $2',
            [secId, workId],
          );
          if ((del.rowCount ?? 0) > 0) changeCounts.sectionsDeleted += 1;
        }
      }

      // 2. Narratives (verified_text / citation / audio / video / transcript / editor_note — NEVER alters original_text)
      if (patch.narratives) {
        for (const n of patch.narratives) {
          if (!isUuid(n.sectionId)) {
            throw new IamError(422, 'invalid_section', 'sectionId không hợp lệ.');
          }
          const secCheck = await client.query<{ id: string }>(
            'SELECT id FROM work_sections WHERE id = $1 AND work_id = $2 LIMIT 1',
            [n.sectionId, workId],
          );
          if (secCheck.rowCount === 0) {
            throw new IamError(404, 'section_not_found', 'Hạng mục không thuộc công trình này.');
          }
          await upsertWorkNarrative(client, {
            sectionId: n.sectionId,
            language: n.language ?? 'vi',
            originalText: null,
            verifiedText: n.verifiedText ?? null,
            citation: n.citation ?? null,
            audioAssetId: n.audioAssetId ?? null,
            videoAssetId: n.videoAssetId ?? null,
            transcript: n.transcript ?? null,
            editorNote: n.editorNote ?? null,
          });
          changeCounts.narrativesUpdated += 1;
        }
      }

      // 3. Links
      if (patch.links?.add) {
        for (const l of patch.links.add) {
          await insertWorkMediaLink(client, {
            workId,
            sectionId: l.sectionId,
            assetId: l.assetId,
            role: l.role,
            caption: l.caption ?? null,
            sortOrder: l.sortOrder ?? 0,
          });
          changeCounts.linksAdded += 1;
        }
      }

      if (patch.links?.update) {
        for (const u of patch.links.update) {
          if (!isUuid(u.id)) {
            throw new IamError(422, 'invalid_link', 'ID liên kết media không hợp lệ.');
          }
          const sets: string[] = [];
          const params: unknown[] = [u.id, workId];
          const add = (col: string, val: unknown) => {
            params.push(val);
            sets.push(`${col} = $${params.length}`);
          };
          if (u.sectionId !== undefined) add('section_id', u.sectionId);
          if (u.role !== undefined) add('role', u.role);
          if (u.caption !== undefined) add('caption', u.caption);
          if (u.sortOrder !== undefined) add('sort_order', u.sortOrder);

          if (sets.length > 0) {
            const upd = await client.query(
              `UPDATE work_media_links SET ${sets.join(', ')} WHERE id = $1 AND work_id = $2`,
              params,
            );
            if (upd.rowCount === 0) {
              throw new IamError(404, 'link_not_found', 'Không tìm thấy liên kết media.');
            }
            changeCounts.linksUpdated += 1;
          }
        }
      }

      if (patch.links?.reorder) {
        for (const r of patch.links.reorder) {
          if (!isUuid(r.id)) {
            throw new IamError(422, 'invalid_link', 'ID liên kết media không hợp lệ.');
          }
          await client.query(
            'UPDATE work_media_links SET sort_order = $3 WHERE id = $1 AND work_id = $2',
            [r.id, workId, r.sortOrder],
          );
          changeCounts.linksUpdated += 1;
        }
      }

      if (patch.links?.remove) {
        for (const linkId of patch.links.remove) {
          if (!isUuid(linkId)) {
            throw new IamError(422, 'invalid_link', 'ID liên kết media không hợp lệ.');
          }
          const del = await client.query(
            'DELETE FROM work_media_links WHERE id = $1 AND work_id = $2',
            [linkId, workId],
          );
          if ((del.rowCount ?? 0) > 0) changeCounts.linksRemoved += 1;
        }
      }

      // 4. Geo features
      if (patch.geoFeatures?.add) {
        for (const g of patch.geoFeatures.add) {
          await insertWorkGeoFeature(client, {
            workId,
            sectionId: g.sectionId ?? null,
            geometry: g.geometry,
            crs: g.crs ?? 'EPSG:4326',
            source: g.source,
            precisionM: g.precisionM ?? null,
            verification: g.verification ?? 'unverified',
            displayPermission: g.displayPermission ?? 'hidden',
          });
          changeCounts.geoAdded += 1;
        }
      }

      if (patch.geoFeatures?.update) {
        for (const u of patch.geoFeatures.update) {
          if (!isUuid(u.id)) {
            throw new IamError(422, 'invalid_geo', 'ID đối tượng không gian không hợp lệ.');
          }
          const sets: string[] = [];
          const params: unknown[] = [u.id, workId];
          const add = (col: string, val: unknown, cast = '') => {
            params.push(val);
            sets.push(`${col} = $${params.length}${cast}`);
          };
          if (u.sectionId !== undefined) add('section_id', u.sectionId);
          if (u.geometry !== undefined) add('geometry', JSON.stringify(u.geometry), '::jsonb');
          if (u.source !== undefined) add('source', u.source);
          if (u.precisionM !== undefined) add('precision_m', u.precisionM);
          if (u.verification !== undefined) add('verification', u.verification);
          if (u.displayPermission !== undefined) add('display_permission', u.displayPermission);

          if (sets.length > 0) {
            const upd = await client.query(
              `UPDATE work_geo_features SET ${sets.join(', ')} WHERE id = $1 AND work_id = $2`,
              params,
            );
            if (upd.rowCount === 0) {
              throw new IamError(404, 'geo_not_found', 'Không tìm thấy đối tượng không gian.');
            }
            changeCounts.geoUpdated += 1;
          }
        }
      }

      if (patch.geoFeatures?.remove) {
        for (const geoId of patch.geoFeatures.remove) {
          if (!isUuid(geoId)) {
            throw new IamError(422, 'invalid_geo', 'ID đối tượng không gian không hợp lệ.');
          }
          const del = await client.query(
            'DELETE FROM work_geo_features WHERE id = $1 AND work_id = $2',
            [geoId, workId],
          );
          if ((del.rowCount ?? 0) > 0) changeCounts.geoRemoved += 1;
        }
      }
    } catch (error) {
      mapPgConstraintError(error);
    }

    // Track every editor of this revision via append-only draft->draft event (for self-review check T12)
    await client.query(
      `INSERT INTO work_revision_events (revision_id, from_state, to_state, actor_user_id, reason)
       VALUES ($1, 'draft', 'draft', $2, 'draft_edit')`,
      [openRev.id, actor.userId],
    );

    return { revisionId: openRev.id, revisionNo: openRev.revision_no, changeCounts };
  });

  await recordAuditEvent(pool, {
    actorUserId: actor.userId,
    actorKind: 'user',
    actorLabel: actor.actorLabel ?? null,
    action: 'heritage_work.edit_draft',
    targetType: 'heritage_work',
    targetId: workId,
    outcome: 'success',
    httpMethod: actor.httpMethod ?? null,
    route: actor.route ?? null,
    statusCode: 200,
    correlationId: actor.correlationId ?? null,
    ip: actor.ip ?? null,
    after: txResult,
  });

  const detail = await getAdminWorkDetail(pool, workId);
  return { ...detail, changeCounts: txResult.changeCounts };
}

export async function submitRevision(
  pool: Pool,
  revisionId: string,
  actor: WorkflowActorContext,
): Promise<RevisionTransitionResult> {
  if (!isUuid(revisionId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy phiên bản.');
  }

  const txResult = await withTransaction(pool, async (client) => {
    const revRes = await client.query<WorkRevisionRow>(
      `SELECT id, work_id, revision_no, state, content, content_sha256,
              created_by, submitted_by, submitted_at, review_started_by, review_started_at,
              decided_by, decided_at, decision_reason, published_by, published_at,
              created_at, updated_at
         FROM work_revisions
        WHERE id = $1
        FOR UPDATE`,
      [revisionId],
    );
    if (revRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy phiên bản.');
    }
    const rev = revRes.rows[0];
    if (rev.state !== 'draft') {
      throw new IamError(
        409,
        'invalid_transition',
        `Chỉ được gửi duyệt phiên bản ở trạng thái "draft" (hiện tại: "${rev.state}").`,
      );
    }

    const secCountRes = await client.query<{ cnt: number }>(
      'SELECT COUNT(*)::int AS cnt FROM work_sections WHERE work_id = $1',
      [rev.work_id],
    );
    if (secCountRes.rows[0].cnt < 1) {
      throw new IamError(
        422,
        'no_sections',
        'Công trình phải có ít nhất một hạng mục (section) mới có thể gửi duyệt.',
      );
    }

    const built = await buildWorkSnapshot(client, rev.work_id);
    const now = new Date();

    // Case 1: Fresh draft (content IS NULL) or withdrawn draft with unchanged snapshot hash
    if (rev.content === null || rev.content_sha256?.trim() === built.contentSha256) {
      try {
        const transitioned = await transitionWorkRevisionState(client, {
          revisionId: rev.id,
          expectedFromState: 'draft',
          toState: 'submitted',
          actorUserId: actor.userId,
          ...(rev.content === null
            ? {
                content: built.content as unknown as Record<string, unknown>,
                contentSha256: built.contentSha256,
              }
            : {}),
          submittedBy: actor.userId,
          submittedAt: now,
        });
        return {
          beforeState: rev.state,
          revision: transitioned!.revision,
          event: transitioned!.event,
        };
      } catch (error) {
        mapPgConstraintError(error);
      }
    }

    // Case 2: Withdrawn revision whose draft content changed (migration 025 keeps non-null content immutable):
    // close old revision as 'returned' and open revision_no+1 directly in 'submitted', carrying over editor IDs.
    const priorEditorsRes = await client.query<{ actor_user_id: string }>(
      `SELECT DISTINCT actor_user_id
         FROM work_revision_events
        WHERE revision_id = $1
          AND from_state = 'draft'
          AND to_state = 'draft'
          AND actor_user_id IS NOT NULL`,
      [rev.id],
    );
    await transitionWorkRevisionState(client, {
      revisionId: rev.id,
      expectedFromState: 'draft',
      toState: 'returned',
      actorUserId: actor.userId,
      reason: 'resubmitted_as_new_revision',
    });

    const created = await createWorkRevision(client, {
      workId: rev.work_id,
      state: 'submitted',
      content: built.content as unknown as Record<string, unknown>,
      contentSha256: built.contentSha256,
      createdBy: actor.userId,
      reason: 'resubmitted_after_withdraw',
    });

    const updatedNew = await client.query<WorkRevisionRow>(
      `UPDATE work_revisions
          SET submitted_by = $2, submitted_at = $3
        WHERE id = $1
       RETURNING id, work_id, revision_no, state, content, content_sha256,
                 created_by, submitted_by, submitted_at, review_started_by, review_started_at,
                 decided_by, decided_at, decision_reason, published_by, published_at,
                 created_at, updated_at`,
      [created.revision.id, actor.userId, now],
    );

    for (const row of priorEditorsRes.rows) {
      await client.query(
        `INSERT INTO work_revision_events (revision_id, from_state, to_state, actor_user_id, reason)
         VALUES ($1, 'draft', 'draft', $2, 'carried_over_editor')`,
        [created.revision.id, row.actor_user_id],
      );
    }

    return {
      beforeState: rev.state,
      revision: updatedNew.rows[0],
      event: created.event,
    };
  });

  await recordAuditEvent(pool, {
    actorUserId: actor.userId,
    actorKind: 'user',
    actorLabel: actor.actorLabel ?? null,
    action: 'heritage_revision.submit',
    targetType: 'work_revision',
    targetId: txResult.revision.id,
    outcome: 'success',
    httpMethod: actor.httpMethod ?? null,
    route: actor.route ?? null,
    statusCode: 200,
    correlationId: actor.correlationId ?? null,
    ip: actor.ip ?? null,
    before: { state: txResult.beforeState },
    after: {
      state: txResult.revision.state,
      contentSha256: txResult.revision.content_sha256?.trim() ?? null,
    },
  });

  return { revision: txResult.revision, event: txResult.event };
}

export async function withdrawRevision(
  pool: Pool,
  revisionId: string,
  actor: WorkflowActorContext,
): Promise<RevisionTransitionResult> {
  if (!isUuid(revisionId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy phiên bản.');
  }

  const txResult = await withTransaction(pool, async (client) => {
    const revRes = await client.query<WorkRevisionRow>(
      `SELECT id, work_id, revision_no, state, submitted_by
         FROM work_revisions
        WHERE id = $1
        FOR UPDATE`,
      [revisionId],
    );
    if (revRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy phiên bản.');
    }
    const rev = revRes.rows[0];
    if (rev.state !== 'submitted') {
      throw new IamError(
        409,
        'invalid_transition',
        `Chỉ được rút lại phiên bản ở trạng thái "submitted" (hiện tại: "${rev.state}").`,
      );
    }
    if (rev.submitted_by !== actor.userId) {
      throw new IamError(
        403,
        'forbidden',
        'Chỉ người đã gửi duyệt mới có thể rút lại phiên bản.',
      );
    }

    const transitioned = await transitionWorkRevisionState(client, {
      revisionId: rev.id,
      expectedFromState: 'submitted',
      toState: 'draft',
      actorUserId: actor.userId,
      reason: 'withdrawn_by_submitter',
    });
    return transitioned!;
  });

  await recordAuditEvent(pool, {
    actorUserId: actor.userId,
    actorKind: 'user',
    actorLabel: actor.actorLabel ?? null,
    action: 'heritage_revision.withdraw',
    targetType: 'work_revision',
    targetId: txResult.revision.id,
    outcome: 'success',
    httpMethod: actor.httpMethod ?? null,
    route: actor.route ?? null,
    statusCode: 200,
    correlationId: actor.correlationId ?? null,
    ip: actor.ip ?? null,
    before: { state: 'submitted' },
    after: { state: 'draft' },
  });

  return txResult;
}

export async function startReviewRevision(
  pool: Pool,
  revisionId: string,
  actor: WorkflowActorContext,
): Promise<RevisionTransitionResult> {
  if (!isUuid(revisionId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy phiên bản.');
  }

  const txResult = await withTransaction(pool, async (client) => {
    const revRes = await client.query<WorkRevisionRow>(
      `SELECT id, work_id, revision_no, state, submitted_by
         FROM work_revisions
        WHERE id = $1
        FOR UPDATE`,
      [revisionId],
    );
    if (revRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy phiên bản.');
    }
    const rev = revRes.rows[0];
    if (rev.state !== 'submitted') {
      throw new IamError(
        409,
        'invalid_transition',
        `Chỉ được nhận duyệt phiên bản ở trạng thái "submitted" (hiện tại: "${rev.state}").`,
      );
    }

    // T12 self-review prevention: reviewer must differ from submitter AND every editor of this revision
    const editorsRes = await client.query<{ actor_user_id: string }>(
      `SELECT DISTINCT actor_user_id
         FROM work_revision_events
        WHERE revision_id = $1
          AND from_state = 'draft'
          AND to_state = 'draft'
          AND actor_user_id IS NOT NULL`,
      [rev.id],
    );
    const editors = new Set(editorsRes.rows.map((r) => r.actor_user_id));

    if (rev.submitted_by === actor.userId || editors.has(actor.userId)) {
      throw new IamError(
        403,
        'self_review_forbidden',
        'Người duyệt không được trùng với người gửi duyệt hoặc người đã chỉnh sửa phiên bản này.',
      );
    }

    const transitioned = await transitionWorkRevisionState(client, {
      revisionId: rev.id,
      expectedFromState: 'submitted',
      toState: 'in_review',
      actorUserId: actor.userId,
      reviewStartedBy: actor.userId,
      reviewStartedAt: new Date(),
    });
    return transitioned!;
  });

  await recordAuditEvent(pool, {
    actorUserId: actor.userId,
    actorKind: 'user',
    actorLabel: actor.actorLabel ?? null,
    action: 'heritage_revision.start_review',
    targetType: 'work_revision',
    targetId: txResult.revision.id,
    outcome: 'success',
    httpMethod: actor.httpMethod ?? null,
    route: actor.route ?? null,
    statusCode: 200,
    correlationId: actor.correlationId ?? null,
    ip: actor.ip ?? null,
    before: { state: 'submitted' },
    after: { state: 'in_review', reviewStartedBy: actor.userId },
  });

  return txResult;
}

export async function approveRevision(
  pool: Pool,
  revisionId: string,
  reason: string | null | undefined,
  actor: WorkflowActorContext,
): Promise<RevisionTransitionResult> {
  if (!isUuid(revisionId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy phiên bản.');
  }

  const txResult = await withTransaction(pool, async (client) => {
    const revRes = await client.query<WorkRevisionRow>(
      `SELECT id, work_id, revision_no, state, content, review_started_by
         FROM work_revisions
        WHERE id = $1
        FOR UPDATE`,
      [revisionId],
    );
    if (revRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy phiên bản.');
    }
    const rev = revRes.rows[0];
    if (rev.state !== 'in_review') {
      throw new IamError(
        409,
        'invalid_transition',
        `Chỉ được phê duyệt phiên bản ở trạng thái "in_review" (hiện tại: "${rev.state}").`,
      );
    }
    if (rev.review_started_by !== actor.userId) {
      throw new IamError(
        403,
        'forbidden',
        'Chỉ người đã nhận duyệt phiên bản này mới được phê duyệt.',
      );
    }

    // Run publication checks in warning mode (non-blocking at approve time)
    const warnings = await runPublicationChecks(
      client,
      rev.work_id,
      rev.content as unknown as WorkSnapshotContent | null,
    );

    const normalizedReason =
      typeof reason === 'string' && reason.trim().length > 0
        ? reason.normalize('NFC').trim().slice(0, 2000)
        : null;

    const transitioned = await transitionWorkRevisionState(client, {
      revisionId: rev.id,
      expectedFromState: 'in_review',
      toState: 'approved',
      actorUserId: actor.userId,
      decidedBy: actor.userId,
      decidedAt: new Date(),
      decisionReason: normalizedReason,
      reason: normalizedReason,
    });
    return { ...transitioned!, warnings };
  });

  await recordAuditEvent(pool, {
    actorUserId: actor.userId,
    actorKind: 'user',
    actorLabel: actor.actorLabel ?? null,
    action: 'heritage_revision.approve',
    targetType: 'work_revision',
    targetId: txResult.revision.id,
    outcome: 'success',
    httpMethod: actor.httpMethod ?? null,
    route: actor.route ?? null,
    statusCode: 200,
    correlationId: actor.correlationId ?? null,
    ip: actor.ip ?? null,
    before: { state: 'in_review' },
    after: {
      state: 'approved',
      decidedBy: actor.userId,
      warningCount: txResult.warnings.length,
    },
  });

  return txResult;
}

export async function decideNegativeRevision(
  pool: Pool,
  revisionId: string,
  targetState: 'returned' | 'rejected',
  rawReason: unknown,
  actor: WorkflowActorContext,
): Promise<RevisionTransitionResult> {
  if (!isUuid(revisionId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy phiên bản.');
  }
  const reason = validateDecisionReason(rawReason);

  const txResult = await withTransaction(pool, async (client) => {
    const revRes = await client.query<WorkRevisionRow>(
      `SELECT id, work_id, revision_no, state, review_started_by
         FROM work_revisions
        WHERE id = $1
        FOR UPDATE`,
      [revisionId],
    );
    if (revRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy phiên bản.');
    }
    const rev = revRes.rows[0];
    if (rev.state !== 'in_review') {
      throw new IamError(
        409,
        'invalid_transition',
        `Chỉ được chuyển sang "${targetState}" khi phiên bản ở trạng thái "in_review" (hiện tại: "${rev.state}").`,
      );
    }
    if (rev.review_started_by !== actor.userId) {
      throw new IamError(
        403,
        'forbidden',
        'Chỉ người đã nhận duyệt phiên bản này mới được trả lại hoặc từ chối.',
      );
    }

    const transitioned = await transitionWorkRevisionState(client, {
      revisionId: rev.id,
      expectedFromState: 'in_review',
      toState: targetState,
      actorUserId: actor.userId,
      decidedBy: actor.userId,
      decidedAt: new Date(),
      decisionReason: reason,
      reason,
    });
    return transitioned!;
  });

  await recordAuditEvent(pool, {
    actorUserId: actor.userId,
    actorKind: 'user',
    actorLabel: actor.actorLabel ?? null,
    action: targetState === 'returned' ? 'heritage_revision.return' : 'heritage_revision.reject',
    targetType: 'work_revision',
    targetId: txResult.revision.id,
    outcome: 'success',
    httpMethod: actor.httpMethod ?? null,
    route: actor.route ?? null,
    statusCode: 200,
    correlationId: actor.correlationId ?? null,
    ip: actor.ip ?? null,
    before: { state: 'in_review' },
    after: { state: targetState, decidedBy: actor.userId, reason },
  });

  return txResult;
}

export async function publishRevision(
  pool: Pool,
  revisionId: string,
  actor: WorkflowActorContext,
): Promise<{
  revision: WorkRevisionRow;
  event: WorkRevisionEventRow;
  work: HeritageWorkRow;
  supersededRevisionId: string | null;
}> {
  if (!isUuid(revisionId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy phiên bản.');
  }

  const txResult = await withTransaction(pool, async (client) => {
    const revRes = await client.query<WorkRevisionRow>(
      `SELECT id, work_id, revision_no, state, content, content_sha256
         FROM work_revisions
        WHERE id = $1
        FOR UPDATE`,
      [revisionId],
    );
    if (revRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy phiên bản.');
    }
    const rev = revRes.rows[0];
    if (rev.state !== 'approved') {
      throw new IamError(
        409,
        'invalid_transition',
        `Chỉ được công bố phiên bản ở trạng thái "approved" (hiện tại: "${rev.state}").`,
      );
    }
    if (!rev.content) {
      throw new IamError(422, 'publication_blocked', 'Phiên bản chưa có snapshot nội dung.');
    }

    const snapshot = rev.content as unknown as WorkSnapshotContent;

    // Strict publication checks (MM-WORKFLOW-07)
    const violations = await runPublicationChecks(client, rev.work_id, snapshot);
    if (violations.length > 0) {
      throw new IamError(
        422,
        'publication_blocked',
        'Không thể công bố công trình do còn vi phạm tiêu chí kiểm tra trước công bố.',
        { violations },
      );
    }

    // Lock heritage_works row
    const workRes = await client.query<HeritageWorkRow>(
      `SELECT id, resource_id, work_code, published_revision_id, created_by, created_at, updated_at
         FROM heritage_works
        WHERE id = $1
        FOR UPDATE`,
      [rev.work_id],
    );
    const work = workRes.rows[0];

    let supersededRevisionId: string | null = null;
    if (work.published_revision_id && work.published_revision_id !== rev.id) {
      supersededRevisionId = work.published_revision_id;
      await transitionWorkRevisionState(client, {
        revisionId: work.published_revision_id,
        expectedFromState: 'published',
        toState: 'superseded',
        actorUserId: actor.userId,
        reason: `superseded_by_revision_${rev.revision_no}`,
      });
    }

    const transitioned = await transitionWorkRevisionState(client, {
      revisionId: rev.id,
      expectedFromState: 'approved',
      toState: 'published',
      actorUserId: actor.userId,
      publishedBy: actor.userId,
      publishedAt: new Date(),
    });

    const updatedWork = await setHeritageWorkPublishedRevision(client, work.id, rev.id);

    // Upsert work_search_documents strictly inside publish transaction (MM-SEARCH-01)
    const searchFields = extractSearchDocumentFields(snapshot);
    await upsertWorkSearchDocument(client, {
      workId: work.id,
      villageId: snapshot.work.villageId,
      revisionId: rev.id,
      title: searchFields.title,
      titleNorm: searchFields.titleNorm,
      bodyNorm: searchFields.bodyNorm,
      workType: searchFields.workType,
    });

    return {
      revision: transitioned!.revision,
      event: transitioned!.event,
      work: updatedWork!,
      supersededRevisionId,
    };
  });

  await recordAuditEvent(pool, {
    actorUserId: actor.userId,
    actorKind: 'user',
    actorLabel: actor.actorLabel ?? null,
    action: 'heritage_revision.publish',
    targetType: 'work_revision',
    targetId: txResult.revision.id,
    outcome: 'success',
    httpMethod: actor.httpMethod ?? null,
    route: actor.route ?? null,
    statusCode: 200,
    correlationId: actor.correlationId ?? null,
    ip: actor.ip ?? null,
    before: {
      state: 'approved',
      publishedRevisionId: txResult.supersededRevisionId,
    },
    after: {
      state: 'published',
      workId: txResult.work.id,
      publishedRevisionId: txResult.revision.id,
      supersededRevisionId: txResult.supersededRevisionId,
    },
  });

  return txResult;
}

export async function unpublishWork(
  pool: Pool,
  workId: string,
  reason: string | null | undefined,
  actor: WorkflowActorContext,
): Promise<{
  work: HeritageWorkRow;
  supersededRevision: WorkRevisionRow;
  event: WorkRevisionEventRow;
}> {
  if (!isUuid(workId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ công trình.');
  }

  const txResult = await withTransaction(pool, async (client) => {
    const workRes = await client.query<HeritageWorkRow>(
      `SELECT id, resource_id, work_code, published_revision_id, created_by, created_at, updated_at
         FROM heritage_works
        WHERE id = $1
        FOR UPDATE`,
      [workId],
    );
    if (workRes.rowCount === 0) {
      throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ công trình.');
    }
    const work = workRes.rows[0];
    if (!work.published_revision_id) {
      throw new IamError(
        409,
        'work_not_published',
        'Công trình hiện không có phiên bản đang công bố.',
      );
    }

    const normalizedReason =
      typeof reason === 'string' && reason.trim().length > 0
        ? reason.normalize('NFC').trim().slice(0, 2000)
        : 'unpublished';

    const transitioned = await transitionWorkRevisionState(client, {
      revisionId: work.published_revision_id,
      expectedFromState: 'published',
      toState: 'superseded',
      actorUserId: actor.userId,
      reason: normalizedReason,
    });

    const updatedWork = await setHeritageWorkPublishedRevision(client, work.id, null);
    await deleteWorkSearchDocument(client, work.id);

    return {
      previousPublishedRevisionId: work.published_revision_id,
      work: updatedWork!,
      supersededRevision: transitioned!.revision,
      event: transitioned!.event,
    };
  });

  await recordAuditEvent(pool, {
    actorUserId: actor.userId,
    actorKind: 'user',
    actorLabel: actor.actorLabel ?? null,
    action: 'heritage_work.unpublish',
    targetType: 'heritage_work',
    targetId: workId,
    outcome: 'success',
    httpMethod: actor.httpMethod ?? null,
    route: actor.route ?? null,
    statusCode: 200,
    correlationId: actor.correlationId ?? null,
    ip: actor.ip ?? null,
    before: { publishedRevisionId: txResult.previousPublishedRevisionId },
    after: { publishedRevisionId: null, supersededState: txResult.supersededRevision.state },
  });

  return {
    work: txResult.work,
    supersededRevision: txResult.supersededRevision,
    event: txResult.event,
  };
}
