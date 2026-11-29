import type { Pool } from 'pg';
import { isUuid } from '../survey/surveyStorage.js';
import { insertAuditEventStrict } from './audit.js';
import { IamError } from './errors.js';
import type { RequestMeta } from './identityService.js';
import type { Principal } from './principal.js';

export interface AdminGrantDto {
  id: string;
  userId: string;
  profileCode: string;
  scopeType: 'global' | 'village';
  villageIds: string[];
  status: 'active' | 'revoked';
  reason: string | null;
  grantedBy: string | null;
  grantedAt: string;
  revokedBy: string | null;
  revokedAt: string | null;
}

export async function createAdminGrant(
  pool: Pool,
  caller: Principal,
  targetUserId: string,
  input: {
    profileCode?: unknown;
    scopeType?: unknown;
    villageIds?: unknown;
    reason?: unknown;
  },
  meta: RequestMeta,
): Promise<AdminGrantDto> {
  if (!isUuid(targetUserId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
  }

  if (caller.userId === targetUserId) {
    throw new IamError(403, 'cannot_self_grant', 'Không thể tự cấp quyền quản trị cho chính mình.');
  }

  const profileCode =
    typeof input.profileCode === 'string' ? input.profileCode.trim().toUpperCase() : '';
  if (!profileCode) {
    throw new IamError(400, 'invalid_profile', 'Vui lòng chọn hồ sơ quản trị (profileCode).');
  }

  const scopeType = input.scopeType;
  if (scopeType !== 'global' && scopeType !== 'village') {
    throw new IamError(400, 'invalid_scope', 'scopeType phải là "global" hoặc "village".');
  }

  if (profileCode === 'OWNER' && scopeType !== 'global') {
    throw new IamError(
      400,
      'owner_requires_global_scope',
      'Hồ sơ OWNER chỉ được cấp với phạm vi toàn hệ thống (global).',
    );
  }

  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length === 0 || reason.length > 500) {
    throw new IamError(400, 'reason_required', 'Vui lòng nhập lý do cấp quyền (1–500 ký tự).');
  }

  let scopeVillageIds: string[] = [];
  if (scopeType === 'village') {
    if (!Array.isArray(input.villageIds) || input.villageIds.length === 0) {
      throw new IamError(
        400,
        'invalid_villages',
        'Phạm vi theo làng yêu cầu danh sách villageIds không rỗng.',
      );
    }
    const deduped = Array.from(
      new Set(
        input.villageIds
          .filter((v): v is string => typeof v === 'string')
          .map((v) => v.trim()),
      ),
    );
    if (deduped.length === 0 || deduped.some((id) => !isUuid(id))) {
      throw new IamError(400, 'invalid_villages', 'Danh sách villageIds chứa mã không hợp lệ.');
    }
    const vRes = await pool.query<{ id: string }>(
      'SELECT id FROM villages WHERE id = ANY($1::uuid[])',
      [deduped],
    );
    if (vRes.rowCount !== deduped.length) {
      throw new IamError(400, 'invalid_villages', 'Một hoặc nhiều villageIds không tồn tại.');
    }
    scopeVillageIds = deduped.sort();
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const profileRes = await client.query<{ code: string; status: string }>(
      `SELECT code, status FROM admin_profiles WHERE code = $1`,
      [profileCode],
    );
    if (profileRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'profile_not_found', `Không tìm thấy hồ sơ "${profileCode}".`);
    }
    if (profileRes.rows[0].status !== 'active') {
      await client.query('ROLLBACK');
      throw new IamError(
        409,
        'profile_archived',
        `Hồ sơ "${profileCode}" đã bị lưu trữ và không thể cấp mới.`,
      );
    }

    const userRes = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM users WHERE id = $1 FOR UPDATE`,
      [targetUserId],
    );
    if (userRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
    }
    if (userRes.rows[0].status !== 'active') {
      await client.query('ROLLBACK');
      throw new IamError(
        409,
        'target_not_active',
        'Chỉ có thể cấp quyền quản trị cho tài khoản đang hoạt động (active).',
      );
    }

    const insertRes = await client.query<{
      id: string;
      granted_at: Date;
    }>(
      `INSERT INTO admin_grants (
         user_id, profile_code, scope_type, scope_village_ids, status, granted_by, reason
       )
       VALUES ($1, $2, $3, $4::uuid[], 'active', $5, $6)
       RETURNING id, granted_at`,
      [targetUserId, profileCode, scopeType, scopeVillageIds, caller.userId, reason],
    );
    const grantId = insertRes.rows[0].id;
    const grantedAt = new Date(insertRes.rows[0].granted_at).toISOString();

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: 'iam.grant.create',
      targetType: 'user',
      targetId: targetUserId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/users/:id/admin-grants',
      statusCode: 201,
      correlationId: meta.correlationId,
      ip: meta.ip,
      after: {
        grantId,
        profileCode,
        scopeType,
        villageIds: scopeVillageIds,
        status: 'active',
      },
      detail: { grantId, reason },
    });

    await client.query('COMMIT');

    return {
      id: grantId,
      userId: targetUserId,
      profileCode,
      scopeType,
      villageIds: scopeVillageIds,
      status: 'active',
      reason,
      grantedBy: caller.userId,
      grantedAt,
      revokedBy: null,
      revokedAt: null,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function revokeAdminGrant(
  pool: Pool,
  caller: Principal,
  targetUserId: string,
  grantId: string,
  input: { reason?: unknown },
  meta: RequestMeta,
): Promise<AdminGrantDto> {
  if (!isUuid(targetUserId) || !isUuid(grantId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy bản ghi cấp quyền quản trị.');
  }

  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length === 0 || reason.length > 500) {
    throw new IamError(400, 'reason_required', 'Vui lòng nhập lý do thu hồi quyền (1–500 ký tự).');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('iam_owner_guard'))`);

    const grantRes = await client.query<{
      id: string;
      user_id: string;
      profile_code: string;
      scope_type: 'global' | 'village';
      scope_village_ids: string[] | null;
      status: 'active' | 'revoked';
      reason: string | null;
      granted_by: string | null;
      granted_at: Date;
    }>(
      `SELECT id, user_id, profile_code, scope_type, scope_village_ids, status, reason, granted_by, granted_at
         FROM admin_grants
        WHERE id = $1 AND user_id = $2
        FOR UPDATE`,
      [grantId, targetUserId],
    );
    if (grantRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'not_found', 'Không tìm thấy bản ghi cấp quyền quản trị.');
    }

    const grant = grantRes.rows[0];
    if (grant.status === 'revoked') {
      await client.query('ROLLBACK');
      throw new IamError(409, 'already_revoked', 'Bản ghi cấp quyền này đã bị thu hồi trước đó.');
    }

    // Owner protection: never revoke the last active OWNER grant on an active user
    if (grant.profile_code === 'OWNER') {
      const remainingRes = await client.query<{ count: number }>(
        `SELECT COUNT(DISTINCT g.user_id)::int AS count
           FROM admin_grants g
           JOIN users u ON u.id = g.user_id
          WHERE g.profile_code = 'OWNER'
            AND g.status = 'active'
            AND u.status = 'active'
            AND g.id <> $1`,
        [grantId],
      );
      if ((remainingRes.rows[0]?.count ?? 0) === 0) {
        await client.query('ROLLBACK');
        throw new IamError(
          409,
          'last_owner',
          'Không thể thu hồi quyền OWNER của chủ sở hữu đang hoạt động cuối cùng.',
        );
      }
    }

    const updateRes = await client.query<{ revoked_at: Date }>(
      `UPDATE admin_grants
          SET status = 'revoked',
              revoked_by = $2,
              revoked_at = now(),
              reason = $3
        WHERE id = $1
       RETURNING revoked_at`,
      [grantId, caller.userId, reason],
    );

    const villageIds = Array.isArray(grant.scope_village_ids) ? [...grant.scope_village_ids] : [];

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: 'iam.grant.revoke',
      targetType: 'user',
      targetId: targetUserId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/users/:id/admin-grants/:grantId/revoke',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      before: {
        grantId,
        profileCode: grant.profile_code,
        scopeType: grant.scope_type,
        villageIds,
        status: 'active',
      },
      after: {
        grantId,
        profileCode: grant.profile_code,
        scopeType: grant.scope_type,
        villageIds,
        status: 'revoked',
      },
      detail: { grantId, reason },
    });

    await client.query('COMMIT');

    return {
      id: grant.id,
      userId: grant.user_id,
      profileCode: grant.profile_code,
      scopeType: grant.scope_type,
      villageIds,
      status: 'revoked',
      reason,
      grantedBy: grant.granted_by,
      grantedAt: new Date(grant.granted_at).toISOString(),
      revokedBy: caller.userId,
      revokedAt: new Date(updateRes.rows[0].revoked_at).toISOString(),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
