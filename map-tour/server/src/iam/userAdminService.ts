import type { Pool, PoolClient } from 'pg';
import { normalizeNameKey } from '../lib/slugify.js';
import { isUuid } from '../survey/surveyStorage.js';
import { insertAuditEventStrict, recordAuditEvent } from './audit.js';
import { effectivePermissions } from './authorize.js';
import { IamError } from './errors.js';
import type { RequestMeta } from './identityService.js';
import { loadPrincipal, toUserDto, type Principal, type UserDto, type UserStatus } from './principal.js';
import { revokeAllUserSessions } from './sessions.js';

const VN_DIACRITIC_FROM =
  'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ';
const VN_DIACRITIC_TO =
  'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';

function sqlFold(expr: string): string {
  return `regexp_replace(btrim(translate(lower(${expr}), '${VN_DIACRITIC_FROM}', '${VN_DIACRITIC_TO}')), '\\s+', ' ', 'g')`;
}

function escapeLike(str: string): string {
  return str.replace(/[\\%_]/g, '\\$&');
}

const VALID_USER_STATUSES = new Set<UserStatus>(['active', 'locked', 'deactivated']);
const ASSIGNABLE_BUSINESS_ROLES = new Set([
  'ROLE_TOURIST',
  'ROLE_RESIDENT',
  'ROLE_GOV_OFFICER',
]);
const DERIVED_OR_ADMIN_ROLES = new Set([
  'ROLE_MERCHANT',
  'ROLE_TOUR_OPERATOR',
  'ROLE_ADMIN',
]);
const ALL_FILTERABLE_ROLES = new Set([
  ...ASSIGNABLE_BUSINESS_ROLES,
  ...DERIVED_OR_ADMIN_ROLES,
]);

export interface AdminUserListItem extends UserDto {
  statusReason: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface AdminUserDetailDto {
  user: AdminUserListItem;
  roles: Array<{
    roleCode: string;
    villageId: string | null;
    villageIds: string[];
    verification: string;
    status: string;
    grantedAt: string;
  }>;
  adminGrants: Array<{
    id: string;
    profileCode: string;
    scopeType: 'global' | 'village';
    villageIds: string[];
    status: string;
    reason: string | null;
    grantedBy: string | null;
    grantedAt: string;
    revokedAt: string | null;
  }>;
  memberships: Array<{
    tenantId: string;
    kind: string;
    name: string;
    tenantStatus: string;
    memberRole: string;
    membershipStatus: string;
    joinedAt: string;
  }>;
  sessionSummary: {
    activeCount: number;
    lastLoginAt: string | null;
  };
  recentAuditEvents: Array<{
    id: string;
    occurredAt: string;
    actorUserId: string | null;
    actorKind: string;
    actorLabel: string | null;
    action: string;
    targetType: string | null;
    targetId: string | null;
    outcome: string;
    statusCode: number | null;
    correlationId: string | null;
    detail: Record<string, unknown> | null;
  }>;
}

export function callerCanManageAdminTargets(caller: Principal): boolean {
  const perms = effectivePermissions(caller);
  return perms.get('iam_user.U_admin')?.global === true;
}

export async function assertCanManageTargetUser(
  client: Pool | PoolClient,
  caller: Principal,
  targetUserId: string,
): Promise<void> {
  if (callerCanManageAdminTargets(caller)) {
    return;
  }
  const activeGrantRes = await client.query<{ id: string }>(
    `SELECT id FROM admin_grants WHERE user_id = $1 AND status = 'active' LIMIT 1`,
    [targetUserId],
  );
  if ((activeGrantRes.rowCount ?? 0) > 0) {
    throw new IamError(
      403,
      'admin_target_requires_owner',
      'Chỉ chủ sở hữu (OWNER) mới được thay đổi trạng thái, vai trò hoặc phiên của tài khoản quản trị.',
    );
  }
}

export async function listAdminUsers(
  pool: Pool,
  filters: {
    q?: string;
    status?: string;
    role?: string;
    profile?: string;
    tenantId?: string;
    page?: string;
    pageSize?: string;
  },
): Promise<{ items: AdminUserListItem[]; total: number; page: number; pageSize: number }> {
  const page = filters.page ? Number.parseInt(filters.page, 10) : 1;
  const pageSize = filters.pageSize ? Number.parseInt(filters.pageSize, 10) : 20;
  if (!Number.isInteger(page) || page < 1) {
    throw new IamError(400, 'invalid_parameter', 'Tham số page phải là số nguyên >= 1.');
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new IamError(400, 'invalid_parameter', 'Tham số pageSize phải là số nguyên từ 1 đến 100.');
  }

  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.q && filters.q.trim().length > 0) {
    const folded = normalizeNameKey(filters.q);
    if (folded.length > 0) {
      params.push(`%${escapeLike(folded)}%`);
      const p = params.length;
      clauses.push(`(${sqlFold('u.full_name')} LIKE $${p} ESCAPE '\\' OR ${sqlFold('u.email_normalized')} LIKE $${p} ESCAPE '\\')`);
    }
  }

  if (filters.status && filters.status.trim().length > 0) {
    const status = filters.status.trim() as UserStatus;
    if (!VALID_USER_STATUSES.has(status)) {
      throw new IamError(400, 'invalid_parameter', 'Tham số status không hợp lệ.');
    }
    params.push(status);
    clauses.push(`u.status = $${params.length}`);
  }

  if (filters.role && filters.role.trim().length > 0) {
    const role = filters.role.trim();
    if (!ALL_FILTERABLE_ROLES.has(role)) {
      throw new IamError(400, 'invalid_parameter', 'Tham số role không hợp lệ.');
    }
    if (role === 'ROLE_ADMIN') {
      clauses.push(
        `EXISTS (SELECT 1 FROM admin_grants g JOIN admin_profiles ap ON ap.code = g.profile_code AND ap.status = 'active' WHERE g.user_id = u.id AND g.status = 'active')`,
      );
    } else if (role === 'ROLE_MERCHANT' || role === 'ROLE_TOUR_OPERATOR') {
      const kind = role === 'ROLE_MERCHANT' ? 'merchant' : 'tour_operator';
      params.push(kind);
      clauses.push(
        `EXISTS (SELECT 1 FROM tenant_memberships tm JOIN tenants t ON t.id = tm.tenant_id WHERE tm.user_id = u.id AND tm.status = 'active' AND t.status = 'active' AND t.kind = $${params.length})`,
      );
    } else {
      params.push(role);
      clauses.push(
        `EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.status = 'active' AND ur.role_code = $${params.length})`,
      );
    }
  }

  if (filters.profile && filters.profile.trim().length > 0) {
    params.push(filters.profile.trim().toUpperCase());
    clauses.push(
      `EXISTS (SELECT 1 FROM admin_grants g WHERE g.user_id = u.id AND g.status = 'active' AND g.profile_code = $${params.length})`,
    );
  }

  if (filters.tenantId && filters.tenantId.trim().length > 0) {
    const tenantId = filters.tenantId.trim();
    if (!isUuid(tenantId)) {
      throw new IamError(400, 'invalid_parameter', 'Tham số tenantId phải là UUID hợp lệ.');
    }
    params.push(tenantId);
    clauses.push(
      `EXISTS (SELECT 1 FROM tenant_memberships tm WHERE tm.user_id = u.id AND tm.status IN ('pending', 'active') AND tm.tenant_id = $${params.length})`,
    );
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRes = await pool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM users u ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const offset = (page - 1) * pageSize;
  const rowsRes = await pool.query<{
    id: string;
    status_reason: string | null;
    last_login_at: Date | null;
    created_at: Date;
    updated_at: Date;
    revision: number;
  }>(
    `SELECT u.id, u.status_reason, u.last_login_at, u.created_at, u.updated_at, u.revision
       FROM users u
       ${whereSql}
      ORDER BY u.created_at DESC, u.id ASC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset],
  );

  const items: AdminUserListItem[] = [];
  for (const row of rowsRes.rows) {
    const principal = await loadPrincipal(pool, row.id);
    if (!principal) continue;
    items.push({
      ...toUserDto(principal),
      statusReason: row.status_reason,
      lastLoginAt: row.last_login_at ? new Date(row.last_login_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      revision: row.revision,
    });
  }

  return { items, total, page, pageSize };
}

export async function getAdminUserDetail(
  pool: Pool,
  targetUserId: string,
): Promise<AdminUserDetailDto> {
  if (!isUuid(targetUserId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
  }

  const userRowRes = await pool.query<{
    id: string;
    status_reason: string | null;
    last_login_at: Date | null;
    created_at: Date;
    updated_at: Date;
    revision: number;
  }>(
    `SELECT id, status_reason, last_login_at, created_at, updated_at, revision
       FROM users
      WHERE id = $1`,
    [targetUserId],
  );
  if (userRowRes.rowCount === 0) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
  }
  const uRow = userRowRes.rows[0];
  const principal = await loadPrincipal(pool, targetUserId);
  if (!principal) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
  }

  const [rolesRes, grantsRes, membershipsRes, sessionsRes, auditsRes] = await Promise.all([
    pool.query<{
      role_code: string;
      village_id: string | null;
      scope_village_ids: string[] | null;
      verification: string;
      status: string;
      granted_at: Date;
    }>(
      `SELECT role_code, village_id, scope_village_ids, verification, status, granted_at
         FROM user_roles
        WHERE user_id = $1
        ORDER BY status ASC, granted_at DESC`,
      [targetUserId],
    ),
    pool.query<{
      id: string;
      profile_code: string;
      scope_type: 'global' | 'village';
      scope_village_ids: string[] | null;
      status: string;
      reason: string | null;
      granted_by: string | null;
      granted_at: Date;
      revoked_at: Date | null;
    }>(
      `SELECT id, profile_code, scope_type, scope_village_ids, status, reason, granted_by, granted_at, revoked_at
         FROM admin_grants
        WHERE user_id = $1
        ORDER BY status ASC, granted_at DESC`,
      [targetUserId],
    ),
    pool.query<{
      tenant_id: string;
      kind: string;
      name: string;
      tenant_status: string;
      member_role: string;
      membership_status: string;
      joined_at: Date;
    }>(
      `SELECT t.id AS tenant_id, t.kind, t.name, t.status AS tenant_status,
              tm.member_role, tm.status AS membership_status, tm.joined_at
         FROM tenant_memberships tm
         JOIN tenants t ON t.id = tm.tenant_id
        WHERE tm.user_id = $1
        ORDER BY tm.joined_at DESC`,
      [targetUserId],
    ),
    pool.query<{ active_count: number }>(
      `SELECT COUNT(*)::int AS active_count
         FROM auth_sessions
        WHERE user_id = $1
          AND status = 'active'
          AND idle_expires_at > now()
          AND absolute_expires_at > now()`,
      [targetUserId],
    ),
    pool.query<{
      id: string;
      occurred_at: Date;
      actor_user_id: string | null;
      actor_kind: string;
      actor_label: string | null;
      action: string;
      target_type: string | null;
      target_id: string | null;
      outcome: string;
      status_code: number | null;
      correlation_id: string | null;
      detail: Record<string, unknown> | null;
    }>(
      `SELECT id, occurred_at, actor_user_id, actor_kind, actor_label, action,
              target_type, target_id, outcome, status_code, correlation_id, detail
         FROM iam_audit_events
        WHERE actor_user_id = $1
           OR (target_type = 'user' AND target_id = $2)
        ORDER BY occurred_at DESC, id DESC
        LIMIT 20`,
      [targetUserId, targetUserId],
    ),
  ]);

  return {
    user: {
      ...toUserDto(principal),
      statusReason: uRow.status_reason,
      lastLoginAt: uRow.last_login_at ? new Date(uRow.last_login_at).toISOString() : null,
      createdAt: new Date(uRow.created_at).toISOString(),
      updatedAt: new Date(uRow.updated_at).toISOString(),
      revision: uRow.revision,
    },
    roles: rolesRes.rows.map((r) => ({
      roleCode: r.role_code,
      villageId: r.village_id,
      villageIds: Array.isArray(r.scope_village_ids) ? [...r.scope_village_ids] : [],
      verification: r.verification,
      status: r.status,
      grantedAt: new Date(r.granted_at).toISOString(),
    })),
    adminGrants: grantsRes.rows.map((g) => ({
      id: g.id,
      profileCode: g.profile_code,
      scopeType: g.scope_type,
      villageIds: Array.isArray(g.scope_village_ids) ? [...g.scope_village_ids] : [],
      status: g.status,
      reason: g.reason,
      grantedBy: g.granted_by,
      grantedAt: new Date(g.granted_at).toISOString(),
      revokedAt: g.revoked_at ? new Date(g.revoked_at).toISOString() : null,
    })),
    memberships: membershipsRes.rows.map((m) => ({
      tenantId: m.tenant_id,
      kind: m.kind,
      name: m.name,
      tenantStatus: m.tenant_status,
      memberRole: m.member_role,
      membershipStatus: m.membership_status,
      joinedAt: new Date(m.joined_at).toISOString(),
    })),
    sessionSummary: {
      activeCount: sessionsRes.rows[0]?.active_count ?? 0,
      lastLoginAt: uRow.last_login_at ? new Date(uRow.last_login_at).toISOString() : null,
    },
    recentAuditEvents: auditsRes.rows.map((a) => ({
      id: String(a.id),
      occurredAt: new Date(a.occurred_at).toISOString(),
      actorUserId: a.actor_user_id,
      actorKind: a.actor_kind,
      actorLabel: a.actor_label,
      action: a.action,
      targetType: a.target_type,
      targetId: a.target_id,
      outcome: a.outcome,
      statusCode: a.status_code,
      correlationId: a.correlation_id,
      detail: a.detail,
    })),
  };
}

export async function updateAdminUserStatus(
  pool: Pool,
  caller: Principal,
  targetUserId: string,
  input: { action?: unknown; reason?: unknown; revision?: unknown },
  meta: RequestMeta,
): Promise<AdminUserListItem> {
  if (!isUuid(targetUserId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
  }

  const action = input.action;
  if (
    action !== 'lock' &&
    action !== 'unlock' &&
    action !== 'deactivate' &&
    action !== 'reactivate'
  ) {
    throw new IamError(
      400,
      'invalid_action',
      'Hành động phải là một trong: lock, unlock, deactivate, reactivate.',
    );
  }

  const rawReason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if ((action === 'lock' || action === 'deactivate') && rawReason.length === 0) {
    throw new IamError(400, 'reason_required', 'Cần nhập lý do khi khoá hoặc vô hiệu hoá tài khoản.');
  }
  if (rawReason.length > 500) {
    throw new IamError(400, 'invalid_reason', 'Lý do không được vượt quá 500 ký tự.');
  }

  let expectedRevision: number | undefined;
  if (input.revision !== undefined) {
    if (
      typeof input.revision !== 'number' ||
      !Number.isInteger(input.revision) ||
      input.revision < 1
    ) {
      throw new IamError(400, 'invalid_revision', 'Tham số revision phải là số nguyên dương.');
    }
    expectedRevision = input.revision;
  }

  if ((action === 'lock' || action === 'deactivate') && caller.userId === targetUserId) {
    throw new IamError(
      409,
      'cannot_self_lock',
      'Không thể tự khoá hoặc tự vô hiệu hoá tài khoản của chính mình.',
    );
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('iam_owner_guard'))`);

    const userRes = await client.query<{
      id: string;
      status: UserStatus;
      status_reason: string | null;
      locked_until: Date | null;
      revision: number;
      last_login_at: Date | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, status, status_reason, locked_until, revision, last_login_at, created_at, updated_at
         FROM users
        WHERE id = $1
        FOR UPDATE`,
      [targetUserId],
    );
    if (userRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
    }

    const current = userRes.rows[0];
    await assertCanManageTargetUser(client, caller, targetUserId);

    if (expectedRevision !== undefined && current.revision !== expectedRevision) {
      await client.query('ROLLBACK');
      throw new IamError(
        409,
        'revision_conflict',
        'Tài khoản đã được cập nhật bởi thao tác khác. Vui lòng tải lại.',
      );
    }

    let nextStatus: UserStatus;
    let nextReason: string | null;
    if (action === 'lock') {
      if (current.status === 'locked') {
        await client.query('ROLLBACK');
        throw new IamError(409, 'invalid_state', 'Tài khoản đang ở trạng thái khoá.');
      }
      nextStatus = 'locked';
      nextReason = rawReason;
    } else if (action === 'unlock') {
      const hasTempLock =
        current.locked_until !== null && new Date(current.locked_until).getTime() > Date.now();
      if (current.status !== 'locked' && !hasTempLock) {
        await client.query('ROLLBACK');
        throw new IamError(409, 'invalid_state', 'Chỉ có thể mở khoá tài khoản đang bị khoá.');
      }
      nextStatus = 'active';
      nextReason = null;
    } else if (action === 'deactivate') {
      if (current.status === 'deactivated') {
        await client.query('ROLLBACK');
        throw new IamError(409, 'invalid_state', 'Tài khoản đã bị vô hiệu hoá.');
      }
      nextStatus = 'deactivated';
      nextReason = rawReason;
    } else {
      if (current.status !== 'deactivated') {
        await client.query('ROLLBACK');
        throw new IamError(
          409,
          'invalid_state',
          'Chỉ có thể kích hoạt lại tài khoản đang bị vô hiệu hoá.',
        );
      }
      nextStatus = 'active';
      nextReason = null;
    }

    // Owner protection: locking or deactivating the LAST active OWNER is forbidden (409 last_owner)
    if (nextStatus === 'locked' || nextStatus === 'deactivated') {
      const targetIsOwner = await client.query<{ id: string }>(
        `SELECT id FROM admin_grants
          WHERE user_id = $1 AND profile_code = 'OWNER' AND status = 'active'
          LIMIT 1`,
        [targetUserId],
      );
      if ((targetIsOwner.rowCount ?? 0) > 0) {
        const otherOwners = await client.query<{ count: number }>(
          `SELECT COUNT(DISTINCT g.user_id)::int AS count
             FROM admin_grants g
             JOIN users u ON u.id = g.user_id
            WHERE g.profile_code = 'OWNER'
              AND g.status = 'active'
              AND u.status = 'active'
              AND g.user_id <> $1`,
          [targetUserId],
        );
        if ((otherOwners.rows[0]?.count ?? 0) === 0) {
          await client.query('ROLLBACK');
          throw new IamError(
            409,
            'last_owner',
            'Không thể khoá hoặc vô hiệu hoá chủ sở hữu (OWNER) đang hoạt động cuối cùng.',
          );
        }
      }
    }

    const updatedRes = await client.query<{
      revision: number;
      updated_at: Date;
    }>(
      `UPDATE users
          SET status = $2,
              status_reason = $3,
              failed_login_count = CASE WHEN $2 = 'active' THEN 0 ELSE failed_login_count END,
              locked_until = CASE WHEN $2 = 'active' THEN NULL ELSE locked_until END,
              revision = revision + 1
        WHERE id = $1
       RETURNING revision, updated_at`,
      [targetUserId, nextStatus, nextReason],
    );

    let revokedSessions = 0;
    if (nextStatus === 'locked' || nextStatus === 'deactivated') {
      revokedSessions = await revokeAllUserSessions(client, {
        userId: targetUserId,
        revokedBy: caller.userId,
        reason: `user_${action}`,
      });
    }

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: `iam.user.${action}`,
      targetType: 'user',
      targetId: targetUserId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/users/:id/status',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      before: {
        status: current.status,
        statusReason: current.status_reason,
        revision: current.revision,
      },
      after: {
        status: nextStatus,
        statusReason: nextReason,
        revision: updatedRes.rows[0].revision,
      },
      detail: {
        ...(rawReason ? { reason: rawReason } : {}),
        ...(revokedSessions > 0 ? { revokedSessions } : {}),
      },
    });

    await client.query('COMMIT');

    const reloaded = await loadPrincipal(pool, targetUserId);
    return {
      ...toUserDto(reloaded!),
      statusReason: nextReason,
      lastLoginAt: current.last_login_at ? new Date(current.last_login_at).toISOString() : null,
      createdAt: new Date(current.created_at).toISOString(),
      updatedAt: new Date(updatedRes.rows[0].updated_at).toISOString(),
      revision: updatedRes.rows[0].revision,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function revokeAllAdminUserSessions(
  pool: Pool,
  caller: Principal,
  targetUserId: string,
  meta: RequestMeta,
): Promise<{ revokedCount: number }> {
  if (!isUuid(targetUserId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
  }

  const userExists = await pool.query<{ id: string }>('SELECT id FROM users WHERE id = $1', [
    targetUserId,
  ]);
  if (userExists.rowCount === 0) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
  }

  await assertCanManageTargetUser(pool, caller, targetUserId);

  const revokedCount = await revokeAllUserSessions(pool, {
    userId: targetUserId,
    revokedBy: caller.userId,
    reason: 'revoked_by_admin',
  });

  await recordAuditEvent(pool, {
    actorUserId: caller.userId,
    actorKind: 'user',
    actorLabel: caller.emailNormalized,
    action: 'iam.sessions.revoke_all',
    targetType: 'user',
    targetId: targetUserId,
    outcome: 'success',
    httpMethod: meta.httpMethod ?? 'POST',
    route: meta.route ?? '/api/v1/users/:id/sessions/revoke-all',
    statusCode: 200,
    correlationId: meta.correlationId,
    ip: meta.ip,
    detail: { revokedCount },
  });

  return { revokedCount };
}

function validateGovReason(raw: unknown): string {
  const trimmed = typeof raw === 'string' ? raw.normalize('NFKC').trim() : '';
  if (trimmed.length < 5) {
    throw new IamError(
      400,
      'reason_required',
      'Cần nhập lý do tối thiểu 5 ký tự khi gán hoặc thay đổi địa bàn cơ quan quản lý.',
    );
  }
  if (trimmed.length > 500) {
    throw new IamError(400, 'invalid_reason', 'Lý do không được vượt quá 500 ký tự.');
  }
  return trimmed;
}

async function validateGovVillageIds(pool: Pool, rawVillageIds: unknown): Promise<string[]> {
  if (!Array.isArray(rawVillageIds)) {
    throw new IamError(
      400,
      'invalid_village',
      'Danh sách địa bàn (villageIds) phải là mảng các mã UUID làng hợp lệ.',
    );
  }
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const item of rawVillageIds) {
    if (typeof item !== 'string') {
      throw new IamError(400, 'invalid_village', 'Danh sách villageIds chứa giá trị không hợp lệ.');
    }
    const id = item.trim();
    if (!isUuid(id)) {
      throw new IamError(
        400,
        'invalid_village',
        'Mỗi phần tử trong villageIds phải là UUID làng nghề hợp lệ (không hỗ trợ phạm vi toàn cục/vùng).',
      );
    }
    if (!seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }
  if (uniqueIds.length === 0) {
    return [];
  }
  const vRes = await pool.query<{ id: string }>(
    'SELECT id FROM villages WHERE id = ANY($1::uuid[])',
    [uniqueIds],
  );
  if (vRes.rowCount !== uniqueIds.length) {
    throw new IamError(400, 'invalid_village', 'Một hoặc nhiều villageIds không tồn tại.');
  }
  return uniqueIds;
}

export async function grantBusinessRole(
  pool: Pool,
  caller: Principal,
  targetUserId: string,
  input: { role?: unknown; villageId?: unknown; villageIds?: unknown; reason?: unknown },
  meta: RequestMeta,
): Promise<UserDto> {
  if (!isUuid(targetUserId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
  }

  const role = typeof input.role === 'string' ? input.role.trim() : '';
  if (DERIVED_OR_ADMIN_ROLES.has(role)) {
    throw new IamError(
      400,
      'derived_role_not_assignable',
      `Vai trò "${role}" được suy ra tự động từ tenant hoặc admin grant và không thể gán trực tiếp.`,
    );
  }
  if (!ASSIGNABLE_BUSINESS_ROLES.has(role)) {
    throw new IamError(
      400,
      'invalid_role',
      'Vai trò nghiệp vụ phải là ROLE_TOURIST, ROLE_RESIDENT hoặc ROLE_GOV_OFFICER.',
    );
  }

  let resolvedVillageId: string | null = null;
  let validatedVillageIds: string[] = [];
  let govReason: string | undefined;

  if (role === 'ROLE_RESIDENT') {
    if (typeof input.villageId !== 'string' || !isUuid(input.villageId.trim())) {
      throw new IamError(400, 'invalid_village', 'ROLE_RESIDENT yêu cầu villageId hợp lệ.');
    }
    const vRes = await pool.query<{ id: string }>('SELECT id FROM villages WHERE id = $1', [
      input.villageId.trim(),
    ]);
    if (vRes.rowCount === 0) {
      throw new IamError(400, 'invalid_village', 'Không tìm thấy làng theo villageId.');
    }
    resolvedVillageId = vRes.rows[0].id;
  } else if (role === 'ROLE_GOV_OFFICER') {
    govReason = validateGovReason(input.reason);
    if (input.villageIds !== undefined) {
      validatedVillageIds = await validateGovVillageIds(pool, input.villageIds);
      resolvedVillageId = validatedVillageIds[0] ?? null;
    } else if (typeof input.villageId === 'string' && input.villageId.trim().length > 0) {
      validatedVillageIds = await validateGovVillageIds(pool, [input.villageId.trim()]);
      resolvedVillageId = validatedVillageIds[0] ?? null;
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const userRes = await client.query<{ id: string }>('SELECT id FROM users WHERE id = $1 FOR UPDATE', [
      targetUserId,
    ]);
    if (userRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
    }

    await assertCanManageTargetUser(client, caller, targetUserId);

    const existingActive = await client.query<{ role_code: string }>(
      `SELECT role_code FROM user_roles WHERE user_id = $1 AND status = 'active' ORDER BY role_code`,
      [targetUserId],
    );
    const beforeRoles = existingActive.rows.map((r) => r.role_code);
    if (beforeRoles.includes(role)) {
      await client.query('ROLLBACK');
      throw new IamError(409, 'role_already_assigned', `Người dùng đã có vai trò ${role}.`);
    }

    await client.query(
      `INSERT INTO user_roles (user_id, role_code, village_id, scope_village_ids, verification, status, granted_by)
       VALUES ($1, $2, $3, $4::uuid[], 'admin_assigned', 'active', $5)`,
      [
        targetUserId,
        role,
        resolvedVillageId,
        role === 'ROLE_GOV_OFFICER' ? validatedVillageIds : [],
        caller.userId,
      ],
    );

    const afterRoles = [...beforeRoles, role].sort();

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: 'iam.role.grant',
      targetType: 'user',
      targetId: targetUserId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/users/:id/roles',
      statusCode: 201,
      correlationId: meta.correlationId,
      ip: meta.ip,
      before: {
        roles: beforeRoles,
        ...(role === 'ROLE_GOV_OFFICER' ? { villageIds: [] } : {}),
      },
      after: {
        roles: afterRoles,
        ...(role === 'ROLE_GOV_OFFICER' ? { villageIds: validatedVillageIds } : {}),
      },
      detail: {
        role,
        ...(resolvedVillageId ? { villageId: resolvedVillageId } : {}),
        ...(role === 'ROLE_GOV_OFFICER'
          ? { villageIds: validatedVillageIds, reason: govReason }
          : {}),
      },
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  const updated = await loadPrincipal(pool, targetUserId);
  return toUserDto(updated!);
}

export async function updateGovOfficerJurisdiction(
  pool: Pool,
  caller: Principal,
  targetUserId: string,
  input: { villageIds?: unknown; reason?: unknown },
  meta: RequestMeta,
): Promise<UserDto> {
  if (!isUuid(targetUserId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
  }

  const reason = validateGovReason(input.reason);
  const nextVillageIds = await validateGovVillageIds(pool, input.villageIds);
  const nextPrimaryVillageId = nextVillageIds[0] ?? null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const userRes = await client.query<{ id: string }>('SELECT id FROM users WHERE id = $1 FOR UPDATE', [
      targetUserId,
    ]);
    if (userRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
    }

    await assertCanManageTargetUser(client, caller, targetUserId);

    const roleRes = await client.query<{ id: string; scope_village_ids: string[] | null }>(
      `SELECT id, scope_village_ids
         FROM user_roles
        WHERE user_id = $1
          AND role_code = 'ROLE_GOV_OFFICER'
          AND status = 'active'
        FOR UPDATE`,
      [targetUserId],
    );
    if (roleRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(
        404,
        'role_not_found',
        'Người dùng không có vai trò ROLE_GOV_OFFICER đang hoạt động.',
      );
    }

    const beforeVillageIds = Array.isArray(roleRes.rows[0].scope_village_ids)
      ? [...roleRes.rows[0].scope_village_ids]
      : [];

    await client.query(
      `UPDATE user_roles
          SET scope_village_ids = $2::uuid[],
              village_id = $3,
              verification = 'admin_assigned'
        WHERE id = $1`,
      [roleRes.rows[0].id, nextVillageIds, nextPrimaryVillageId],
    );

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: 'iam.role.gov_jurisdiction_update',
      targetType: 'user',
      targetId: targetUserId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'PUT',
      route: meta.route ?? '/api/v1/users/:id/roles/ROLE_GOV_OFFICER/jurisdiction',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      before: { villageIds: beforeVillageIds },
      after: { villageIds: nextVillageIds },
      detail: {
        role: 'ROLE_GOV_OFFICER',
        reason,
      },
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  const updated = await loadPrincipal(pool, targetUserId);
  return toUserDto(updated!);
}

export async function revokeBusinessRole(
  pool: Pool,
  caller: Principal,
  targetUserId: string,
  rawRole: string,
  meta: RequestMeta,
): Promise<UserDto> {
  if (!isUuid(targetUserId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
  }

  const role = rawRole.trim();
  if (DERIVED_OR_ADMIN_ROLES.has(role)) {
    throw new IamError(
      400,
      'derived_role_not_assignable',
      `Vai trò "${role}" được suy ra tự động và không thu hồi qua endpoint này.`,
    );
  }
  if (!ASSIGNABLE_BUSINESS_ROLES.has(role)) {
    throw new IamError(400, 'invalid_role', 'Vai trò nghiệp vụ không hợp lệ.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const userRes = await client.query<{ id: string }>('SELECT id FROM users WHERE id = $1 FOR UPDATE', [
      targetUserId,
    ]);
    if (userRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
    }

    await assertCanManageTargetUser(client, caller, targetUserId);

    const existingActive = await client.query<{ role_code: string }>(
      `SELECT role_code FROM user_roles WHERE user_id = $1 AND status = 'active' ORDER BY role_code`,
      [targetUserId],
    );
    const beforeRoles = existingActive.rows.map((r) => r.role_code);
    if (!beforeRoles.includes(role)) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'role_not_found', `Người dùng không có vai trò ${role} đang hoạt động.`);
    }

    await client.query(
      `UPDATE user_roles
          SET status = 'revoked',
              revoked_at = now(),
              revoked_by = $3
        WHERE user_id = $1 AND role_code = $2 AND status = 'active'`,
      [targetUserId, role, caller.userId],
    );

    const afterRoles = beforeRoles.filter((r) => r !== role);

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: 'iam.role.revoke',
      targetType: 'user',
      targetId: targetUserId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/users/:id/roles/:role/revoke',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      before: { roles: beforeRoles },
      after: { roles: afterRoles },
      detail: { role },
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  const updated = await loadPrincipal(pool, targetUserId);
  return toUserDto(updated!);
}
