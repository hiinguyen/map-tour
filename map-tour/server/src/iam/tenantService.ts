import type { Pool } from 'pg';
import { normalizeNameKey } from '../lib/slugify.js';
import { isUuid } from '../survey/surveyStorage.js';
import { insertAuditEventStrict } from './audit.js';
import { effectivePermissions } from './authorize.js';
import { IamError } from './errors.js';
import { normalizeAndValidateEmail, type RequestMeta } from './identityService.js';
import type { Principal, TenantKind, TenantMemberRole, TenantStatus } from './principal.js';

const MAX_PENDING_APPLICATIONS_PER_USER = 3;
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

interface ParsedContact {
  contactPhone: string | null;
  contactEmail: string | null;
  description: string | null;
}

function parseStoredContact(raw: string | null): ParsedContact {
  if (!raw) {
    return { contactPhone: null, contactEmail: null, description: null };
  }
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      return {
        contactPhone: typeof obj.phone === 'string' ? obj.phone : null,
        contactEmail: typeof obj.email === 'string' ? obj.email : null,
        description: typeof obj.description === 'string' ? obj.description : null,
      };
    }
  } catch {
    // Plain-text fallback
  }
  return { contactPhone: null, contactEmail: null, description: raw };
}

function serializeContact(input: {
  contactPhone?: unknown;
  contactEmail?: unknown;
  description?: unknown;
}): string | null {
  const out: Record<string, string> = {};

  if (input.contactPhone !== undefined && input.contactPhone !== null && input.contactPhone !== '') {
    if (typeof input.contactPhone !== 'string' || input.contactPhone.trim().length > 32) {
      throw new IamError(400, 'invalid_phone', 'Số điện thoại liên hệ không hợp lệ (tối đa 32 ký tự).');
    }
    out.phone = input.contactPhone.trim();
  }
  if (input.contactEmail !== undefined && input.contactEmail !== null && input.contactEmail !== '') {
    const { emailNormalized } = normalizeAndValidateEmail(input.contactEmail);
    out.email = emailNormalized;
  }
  if (input.description !== undefined && input.description !== null && input.description !== '') {
    if (typeof input.description !== 'string' || input.description.trim().length > 300) {
      throw new IamError(400, 'invalid_description', 'Mô tả ngắn không được vượt quá 300 ký tự.');
    }
    out.description = input.description.normalize('NFKC').trim();
  }

  if (Object.keys(out).length === 0) {
    return null;
  }
  const serialized = JSON.stringify(out);
  if (serialized.length > 500) {
    throw new IamError(400, 'invalid_contact', 'Thông tin liên hệ và mô tả vượt quá giới hạn 500 ký tự.');
  }
  return serialized;
}

export interface TenantViewDto {
  id: string;
  kind: TenantKind;
  name: string;
  villageId: string | null;
  villageName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  description: string | null;
  status: TenantStatus;
  revision: number;
  createdAt: string;
  updatedAt: string;
  myRole?: TenantMemberRole;
  myMembershipStatus?: string;
}

export interface TenantAdminViewDto extends TenantViewDto {
  decisionNote: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdBy: string | null;
}

export interface TenantMemberDto {
  userId: string;
  fullName: string;
  email?: string;
  memberRole: TenantMemberRole;
  status: 'pending' | 'active' | 'revoked';
  joinedAt: string;
}

interface TenantRow {
  id: string;
  kind: TenantKind;
  name: string;
  village_id: string | null;
  village_name: string | null;
  contact: string | null;
  status: TenantStatus;
  decision_note: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
  revision: number;
}

function toTenantView(row: TenantRow, adminView: boolean): TenantViewDto | TenantAdminViewDto {
  const contact = parseStoredContact(row.contact);
  const base: TenantViewDto = {
    id: row.id,
    kind: row.kind,
    name: row.name,
    villageId: row.village_id,
    villageName: row.village_name,
    contactPhone: contact.contactPhone,
    contactEmail: contact.contactEmail,
    description: contact.description,
    status: row.status,
    revision: row.revision,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };

  if (!adminView) {
    return base;
  }

  return {
    ...base,
    decisionNote: row.decision_note,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
    createdBy: row.created_by,
  };
}

function hasGlobalAdminPerm(principal: Principal, perm: string): boolean {
  const perms = effectivePermissions(principal);
  return perms.get(perm)?.global === true;
}

async function fetchTenantRow(pool: Pool, tenantId: string): Promise<TenantRow | null> {
  if (!isUuid(tenantId)) return null;
  const res = await pool.query<TenantRow>(
    `SELECT t.id, t.kind, t.name, t.village_id, v.name AS village_name,
            t.contact, t.status, t.decision_note, t.decided_by, t.decided_at,
            t.created_by, t.created_at, t.updated_at, t.revision
       FROM tenants t
       LEFT JOIN villages v ON v.id = t.village_id
      WHERE t.id = $1`,
    [tenantId],
  );
  return res.rows[0] ?? null;
}

export async function applyTenant(
  pool: Pool,
  caller: Principal,
  input: {
    kind?: unknown;
    name?: unknown;
    villageSlug?: unknown;
    contactPhone?: unknown;
    contactEmail?: unknown;
    description?: unknown;
  },
  meta: RequestMeta,
): Promise<TenantViewDto> {
  const kind = input.kind;
  if (kind !== 'merchant' && kind !== 'tour_operator') {
    throw new IamError(400, 'invalid_tenant_kind', 'Loại đơn vị phải là "merchant" hoặc "tour_operator".');
  }

  const name = typeof input.name === 'string' ? input.name.normalize('NFKC').trim() : '';
  if (name.length < 1 || name.length > 200) {
    throw new IamError(400, 'invalid_name', 'Tên hộ kinh doanh / đơn vị phải dài 1–200 ký tự.');
  }

  let villageId: string | null = null;
  if (input.villageSlug !== undefined && input.villageSlug !== null && input.villageSlug !== '') {
    if (typeof input.villageSlug !== 'string' || input.villageSlug.trim().length === 0) {
      throw new IamError(400, 'invalid_village', 'villageSlug không hợp lệ.');
    }
    const vRes = await pool.query<{ id: string }>(
      'SELECT id FROM villages WHERE slug = $1 LIMIT 1',
      [input.villageSlug.trim()],
    );
    if (vRes.rowCount === 0) {
      throw new IamError(400, 'invalid_village', 'Không tìm thấy làng theo villageSlug.');
    }
    villageId = vRes.rows[0].id;
  }

  const serializedContact = serializeContact({
    contactPhone: input.contactPhone,
    contactEmail: input.contactEmail,
    description: input.description,
  });

  const client = await pool.connect();
  let tenantId: string;
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('tenant_apply:' || $1))`, [
      caller.userId,
    ]);

    const pendingRes = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
         FROM tenants
        WHERE created_by = $1 AND status = 'pending'`,
      [caller.userId],
    );
    if ((pendingRes.rows[0]?.count ?? 0) >= MAX_PENDING_APPLICATIONS_PER_USER) {
      await client.query('ROLLBACK');
      throw new IamError(
        409,
        'max_pending_tenants',
        `Mỗi tài khoản chỉ được có tối đa ${MAX_PENDING_APPLICATIONS_PER_USER} hồ sơ đăng ký đơn vị đang chờ duyệt.`,
      );
    }

    const insertTenant = await client.query<{ id: string }>(
      `INSERT INTO tenants (kind, name, village_id, contact, status, created_by)
       VALUES ($1, $2, $3, $4, 'pending', $5)
       RETURNING id`,
      [kind, name, villageId, serializedContact, caller.userId],
    );
    tenantId = insertTenant.rows[0].id;

    await client.query(
      `INSERT INTO tenant_memberships (tenant_id, user_id, member_role, status, invited_by)
       VALUES ($1, $2, 'owner', 'pending', $2)`,
      [tenantId, caller.userId],
    );

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: 'tenant.apply',
      targetType: 'tenant',
      targetId: tenantId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/tenants',
      statusCode: 201,
      correlationId: meta.correlationId,
      ip: meta.ip,
      after: { id: tenantId, kind, name, villageId, status: 'pending' },
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  const row = (await fetchTenantRow(pool, tenantId))!;
  return {
    ...toTenantView(row, false),
    myRole: 'owner',
    myMembershipStatus: 'pending',
  };
}

export async function listMyTenants(pool: Pool, caller: Principal): Promise<TenantViewDto[]> {
  const res = await pool.query<
    TenantRow & { member_role: TenantMemberRole; membership_status: string }
  >(
    `SELECT t.id, t.kind, t.name, t.village_id, v.name AS village_name,
            t.contact, t.status, t.decision_note, t.decided_by, t.decided_at,
            t.created_by, t.created_at, t.updated_at, t.revision,
            tm.member_role, tm.status AS membership_status
       FROM tenant_memberships tm
       JOIN tenants t ON t.id = tm.tenant_id
       LEFT JOIN villages v ON v.id = t.village_id
      WHERE tm.user_id = $1
        AND tm.status IN ('pending', 'active')
      ORDER BY t.created_at DESC`,
    [caller.userId],
  );

  return res.rows.map((row) => ({
    ...toTenantView(row, false),
    myRole: row.member_role,
    myMembershipStatus: row.membership_status,
  }));
}

export async function listAdminTenants(
  pool: Pool,
  filters: { status?: string; kind?: string; q?: string; page?: string; pageSize?: string },
): Promise<{ items: TenantAdminViewDto[]; total: number; page: number; pageSize: number }> {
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

  if (filters.status && filters.status.trim().length > 0) {
    const st = filters.status.trim();
    if (!['pending', 'active', 'rejected', 'suspended'].includes(st)) {
      throw new IamError(400, 'invalid_parameter', 'Tham số status không hợp lệ.');
    }
    params.push(st);
    clauses.push(`t.status = $${params.length}`);
  }
  if (filters.kind && filters.kind.trim().length > 0) {
    const kind = filters.kind.trim();
    if (kind !== 'merchant' && kind !== 'tour_operator') {
      throw new IamError(400, 'invalid_parameter', 'Tham số kind không hợp lệ.');
    }
    params.push(kind);
    clauses.push(`t.kind = $${params.length}`);
  }
  if (filters.q && filters.q.trim().length > 0) {
    const folded = normalizeNameKey(filters.q);
    if (folded.length > 0) {
      params.push(`%${escapeLike(folded)}%`);
      clauses.push(`${sqlFold('t.name')} LIKE $${params.length} ESCAPE '\\'`);
    }
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRes = await pool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM tenants t ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const offset = (page - 1) * pageSize;
  const rowsRes = await pool.query<TenantRow>(
    `SELECT t.id, t.kind, t.name, t.village_id, v.name AS village_name,
            t.contact, t.status, t.decision_note, t.decided_by, t.decided_at,
            t.created_by, t.created_at, t.updated_at, t.revision
       FROM tenants t
       LEFT JOIN villages v ON v.id = t.village_id
       ${whereSql}
      ORDER BY t.created_at DESC, t.id ASC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset],
  );

  return {
    items: rowsRes.rows.map((r) => toTenantView(r, true) as TenantAdminViewDto),
    total,
    page,
    pageSize,
  };
}

async function loadCallerMembership(
  pool: Pool,
  tenantId: string,
  userId: string,
): Promise<{ memberRole: TenantMemberRole; status: 'pending' | 'active' | 'revoked' } | null> {
  const res = await pool.query<{
    member_role: TenantMemberRole;
    status: 'pending' | 'active' | 'revoked';
  }>(
    `SELECT member_role, status
       FROM tenant_memberships
      WHERE tenant_id = $1 AND user_id = $2 AND status IN ('pending', 'active')
      LIMIT 1`,
    [tenantId, userId],
  );
  if (res.rowCount === 0) return null;
  return { memberRole: res.rows[0].member_role, status: res.rows[0].status };
}

export async function getTenantById(
  pool: Pool,
  caller: Principal,
  tenantId: string,
): Promise<TenantViewDto | TenantAdminViewDto> {
  const isAdmin = hasGlobalAdminPerm(caller, 'tenant.V');
  const row = await fetchTenantRow(pool, tenantId);
  if (!row) {
    throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị (tenant).');
  }

  if (isAdmin) {
    return toTenantView(row, true);
  }

  const membership = await loadCallerMembership(pool, tenantId, caller.userId);
  if (!membership) {
    // IDOR protection: non-members always get 404
    throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị (tenant).');
  }

  if (row.status === 'suspended') {
    throw new IamError(403, 'tenant_suspended', 'Đơn vị này đang bị đình chỉ hoạt động.');
  }
  if (row.status === 'rejected') {
    throw new IamError(403, 'tenant_not_active', 'Hồ sơ đơn vị đã bị từ chối.');
  }
  if (row.status === 'pending' && membership.memberRole !== 'owner') {
    throw new IamError(403, 'tenant_not_active', 'Đơn vị đang chờ duyệt.');
  }

  return {
    ...toTenantView(row, false),
    myRole: membership.memberRole,
    myMembershipStatus: membership.status,
  };
}

export async function updateTenant(
  pool: Pool,
  caller: Principal,
  tenantId: string,
  input: {
    name?: unknown;
    villageSlug?: unknown;
    contactPhone?: unknown;
    contactEmail?: unknown;
    description?: unknown;
  },
  meta: RequestMeta,
): Promise<TenantViewDto | TenantAdminViewDto> {
  const isAdmin = hasGlobalAdminPerm(caller, 'tenant.U');
  const row = await fetchTenantRow(pool, tenantId);
  if (!row) {
    throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị (tenant).');
  }

  if (!isAdmin) {
    const membership = await loadCallerMembership(pool, tenantId, caller.userId);
    if (!membership) {
      throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị (tenant).');
    }
    if (row.status !== 'active' || membership.status !== 'active') {
      throw new IamError(
        403,
        row.status === 'suspended' ? 'tenant_suspended' : 'tenant_not_active',
        'Chỉ có thể cập nhật hồ sơ khi đơn vị đang hoạt động.',
      );
    }
    if (membership.memberRole !== 'owner' && membership.memberRole !== 'manager') {
      throw new IamError(
        403,
        'forbidden',
        'Chỉ chủ sở hữu hoặc quản lý đơn vị mới được cập nhật hồ sơ.',
      );
    }
  }

  let nextName = row.name;
  if (input.name !== undefined) {
    if (typeof input.name !== 'string') {
      throw new IamError(400, 'invalid_name', 'Tên đơn vị không hợp lệ.');
    }
    nextName = input.name.normalize('NFKC').trim();
    if (nextName.length < 1 || nextName.length > 200) {
      throw new IamError(400, 'invalid_name', 'Tên đơn vị phải dài 1–200 ký tự.');
    }
  }

  let nextVillageId = row.village_id;
  if (input.villageSlug !== undefined) {
    if (input.villageSlug === null || input.villageSlug === '') {
      nextVillageId = null;
    } else if (typeof input.villageSlug === 'string') {
      const vRes = await pool.query<{ id: string }>(
        'SELECT id FROM villages WHERE slug = $1 LIMIT 1',
        [input.villageSlug.trim()],
      );
      if (vRes.rowCount === 0) {
        throw new IamError(400, 'invalid_village', 'Không tìm thấy làng theo villageSlug.');
      }
      nextVillageId = vRes.rows[0].id;
    } else {
      throw new IamError(400, 'invalid_village', 'villageSlug không hợp lệ.');
    }
  }

  const prevContact = parseStoredContact(row.contact);
  const nextContact = serializeContact({
    contactPhone: input.contactPhone !== undefined ? input.contactPhone : prevContact.contactPhone,
    contactEmail: input.contactEmail !== undefined ? input.contactEmail : prevContact.contactEmail,
    description: input.description !== undefined ? input.description : prevContact.description,
  });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE tenants
          SET name = $2,
              village_id = $3,
              contact = $4,
              revision = revision + 1
        WHERE id = $1`,
      [tenantId, nextName, nextVillageId, nextContact],
    );

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: 'tenant.update',
      targetType: 'tenant',
      targetId: tenantId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'PATCH',
      route: meta.route ?? '/api/v1/tenants/:id',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      before: { name: row.name, villageId: row.village_id, revision: row.revision },
      after: { name: nextName, villageId: nextVillageId, revision: row.revision + 1 },
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  const refreshed = (await fetchTenantRow(pool, tenantId))!;
  return toTenantView(refreshed, isAdmin);
}

export async function decideTenant(
  pool: Pool,
  caller: Principal,
  tenantId: string,
  input: { decision?: unknown; note?: unknown },
  meta: RequestMeta,
): Promise<TenantAdminViewDto> {
  if (!isUuid(tenantId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị (tenant).');
  }

  const decision = input.decision;
  if (
    decision !== 'approve' &&
    decision !== 'reject' &&
    decision !== 'suspend' &&
    decision !== 'reactivate'
  ) {
    throw new IamError(
      400,
      'invalid_decision',
      'Quyết định phải là approve, reject, suspend hoặc reactivate.',
    );
  }

  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if ((decision === 'reject' || decision === 'suspend') && note.length === 0) {
    throw new IamError(400, 'note_required', 'Cần ghi rõ lý do khi từ chối hoặc đình chỉ đơn vị.');
  }
  if (note.length > 500) {
    throw new IamError(400, 'invalid_note', 'Ghi chú không được vượt quá 500 ký tự.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const curRes = await client.query<{
      id: string;
      status: TenantStatus;
      decision_note: string | null;
      revision: number;
    }>(`SELECT id, status, decision_note, revision FROM tenants WHERE id = $1 FOR UPDATE`, [
      tenantId,
    ]);
    if (curRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị (tenant).');
    }

    const current = curRes.rows[0];
    let nextStatus: TenantStatus;

    if (decision === 'approve') {
      if (current.status !== 'pending') {
        await client.query('ROLLBACK');
        throw new IamError(409, 'invalid_state', 'Chỉ có thể duyệt đơn vị đang ở trạng thái chờ duyệt.');
      }
      nextStatus = 'active';
    } else if (decision === 'reject') {
      if (current.status !== 'pending') {
        await client.query('ROLLBACK');
        throw new IamError(409, 'invalid_state', 'Chỉ có thể từ chối đơn vị đang ở trạng thái chờ duyệt.');
      }
      nextStatus = 'rejected';
    } else if (decision === 'suspend') {
      if (current.status !== 'active') {
        await client.query('ROLLBACK');
        throw new IamError(409, 'invalid_state', 'Chỉ có thể đình chỉ đơn vị đang hoạt động.');
      }
      nextStatus = 'suspended';
    } else {
      if (current.status !== 'suspended') {
        await client.query('ROLLBACK');
        throw new IamError(409, 'invalid_state', 'Chỉ có thể kích hoạt lại đơn vị đang bị đình chỉ.');
      }
      nextStatus = 'active';
    }

    await client.query(
      `UPDATE tenants
          SET status = $2,
              decision_note = $3,
              decided_by = $4,
              decided_at = now(),
              revision = revision + 1
        WHERE id = $1`,
      [tenantId, nextStatus, note || null, caller.userId],
    );

    if (decision === 'approve') {
      await client.query(
        `UPDATE tenant_memberships
            SET status = 'active'
          WHERE tenant_id = $1 AND member_role = 'owner' AND status = 'pending'`,
        [tenantId],
      );
    } else if (decision === 'reject') {
      await client.query(
        `UPDATE tenant_memberships
            SET status = 'revoked',
                revoked_by = $2,
                revoked_at = now()
          WHERE tenant_id = $1 AND status = 'pending'`,
        [tenantId, caller.userId],
      );
    }

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: `tenant.${decision}`,
      targetType: 'tenant',
      targetId: tenantId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/tenants/:id/decision',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      before: { status: current.status, revision: current.revision },
      after: { status: nextStatus, revision: current.revision + 1 },
      detail: note ? { note } : null,
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  const refreshed = (await fetchTenantRow(pool, tenantId))!;
  return toTenantView(refreshed, true) as TenantAdminViewDto;
}

export async function listTenantMembers(
  pool: Pool,
  caller: Principal,
  tenantId: string,
): Promise<TenantMemberDto[]> {
  const isAdmin = hasGlobalAdminPerm(caller, 'tenant.V');
  const canSeeEmailAsAdmin = hasGlobalAdminPerm(caller, 'iam_user.V');
  const row = await fetchTenantRow(pool, tenantId);
  if (!row) {
    throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị (tenant).');
  }

  let canSeeEmail = canSeeEmailAsAdmin;
  if (!isAdmin) {
    const membership = await loadCallerMembership(pool, tenantId, caller.userId);
    if (!membership) {
      throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị (tenant).');
    }
    if (row.status !== 'active' || membership.status !== 'active') {
      throw new IamError(
        403,
        row.status === 'suspended' ? 'tenant_suspended' : 'tenant_not_active',
        'Đơn vị không ở trạng thái hoạt động.',
      );
    }
    // TENANT_SCOPE_POLICY §6: owner/manager sees member email; collaborator does NOT
    canSeeEmail = membership.memberRole === 'owner' || membership.memberRole === 'manager';
  }

  const res = await pool.query<{
    user_id: string;
    full_name: string;
    email: string;
    member_role: TenantMemberRole;
    status: 'pending' | 'active' | 'revoked';
    joined_at: Date;
  }>(
    `SELECT tm.user_id, u.full_name, u.email, tm.member_role, tm.status, tm.joined_at
       FROM tenant_memberships tm
       JOIN users u ON u.id = tm.user_id
      WHERE tm.tenant_id = $1
        AND tm.status IN ('pending', 'active')
      ORDER BY
        CASE tm.member_role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END ASC,
        tm.joined_at ASC`,
    [tenantId],
  );

  return res.rows.map((m) => ({
    userId: m.user_id,
    fullName: m.full_name,
    ...(canSeeEmail ? { email: m.email } : {}),
    memberRole: m.member_role,
    status: m.status,
    joinedAt: new Date(m.joined_at).toISOString(),
  }));
}

export async function addTenantMember(
  pool: Pool,
  caller: Principal,
  tenantId: string,
  input: { email?: unknown; memberRole?: unknown },
  meta: RequestMeta,
): Promise<TenantMemberDto> {
  const isAdmin = hasGlobalAdminPerm(caller, 'tenant.U');
  const row = await fetchTenantRow(pool, tenantId);
  if (!row) {
    throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị (tenant).');
  }

  if (!isAdmin) {
    const membership = await loadCallerMembership(pool, tenantId, caller.userId);
    if (!membership) {
      throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị (tenant).');
    }
    if (row.status !== 'active' || membership.status !== 'active') {
      throw new IamError(
        403,
        row.status === 'suspended' ? 'tenant_suspended' : 'tenant_not_active',
        'Chỉ có thể thêm thành viên khi đơn vị đang hoạt động.',
      );
    }
    if (membership.memberRole !== 'owner' && membership.memberRole !== 'manager') {
      throw new IamError(403, 'forbidden', 'Chỉ chủ sở hữu hoặc quản lý đơn vị mới được thêm thành viên.');
    }
  } else if (row.status !== 'active') {
    throw new IamError(409, 'tenant_not_active', 'Chỉ có thể thêm thành viên vào đơn vị đang hoạt động.');
  }

  if (input.memberRole === 'owner') {
    throw new IamError(
      400,
      'cannot_assign_owner',
      'Không thể gán vai trò owner qua endpoint thêm thành viên.',
    );
  }
  if (input.memberRole !== 'manager' && input.memberRole !== 'collaborator') {
    throw new IamError(400, 'invalid_member_role', 'Vai trò thành viên phải là "manager" hoặc "collaborator".');
  }
  const memberRole: TenantMemberRole = input.memberRole;
  const { emailNormalized } = normalizeAndValidateEmail(input.email);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const userRes = await client.query<{
      id: string;
      full_name: string;
      email: string;
      status: string;
    }>(
      `SELECT id, full_name, email, status
         FROM users
        WHERE email_normalized = $1`,
      [emailNormalized],
    );
    if (userRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'user_not_found', 'Không tìm thấy tài khoản theo địa chỉ email này.');
    }
    const targetUser = userRes.rows[0];
    if (targetUser.status !== 'active') {
      await client.query('ROLLBACK');
      throw new IamError(409, 'target_not_active', 'Chỉ có thể thêm tài khoản đang hoạt động.');
    }

    const insertRes = await client.query<{ joined_at: Date }>(
      `INSERT INTO tenant_memberships (tenant_id, user_id, member_role, status, invited_by)
       VALUES ($1, $2, $3, 'active', $4)
       RETURNING joined_at`,
      [tenantId, targetUser.id, memberRole, caller.userId],
    );

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: 'tenant.member.add',
      targetType: 'tenant',
      targetId: tenantId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/tenants/:id/members',
      statusCode: 201,
      correlationId: meta.correlationId,
      ip: meta.ip,
      after: { tenantId, userId: targetUser.id, memberRole, status: 'active' },
    });

    await client.query('COMMIT');

    return {
      userId: targetUser.id,
      fullName: targetUser.full_name,
      email: targetUser.email,
      memberRole,
      status: 'active',
      joinedAt: new Date(insertRes.rows[0].joined_at).toISOString(),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505') {
      throw new IamError(409, 'member_already_exists', 'Người dùng này đã là thành viên của đơn vị.');
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function revokeTenantMember(
  pool: Pool,
  caller: Principal,
  tenantId: string,
  targetUserId: string,
  meta: RequestMeta,
): Promise<{ ok: true; tenantId: string; userId: string }> {
  if (!isUuid(tenantId) || !isUuid(targetUserId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị hoặc thành viên.');
  }

  const isAdmin = hasGlobalAdminPerm(caller, 'tenant.U');
  const row = await fetchTenantRow(pool, tenantId);
  if (!row) {
    throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị (tenant).');
  }

  let callerRole: TenantMemberRole | null = null;
  if (!isAdmin) {
    const membership = await loadCallerMembership(pool, tenantId, caller.userId);
    if (!membership) {
      throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị (tenant).');
    }
    if (row.status !== 'active' || membership.status !== 'active') {
      throw new IamError(
        403,
        row.status === 'suspended' ? 'tenant_suspended' : 'tenant_not_active',
        'Đơn vị không ở trạng thái hoạt động.',
      );
    }
    if (membership.memberRole !== 'owner' && membership.memberRole !== 'manager') {
      throw new IamError(403, 'forbidden', 'Chỉ chủ sở hữu hoặc quản lý đơn vị mới được thu hồi thành viên.');
    }
    callerRole = membership.memberRole;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const targetRes = await client.query<{
      id: string;
      member_role: TenantMemberRole;
      status: 'pending' | 'active';
    }>(
      `SELECT id, member_role, status
         FROM tenant_memberships
        WHERE tenant_id = $1 AND user_id = $2 AND status IN ('pending', 'active')
        FOR UPDATE`,
      [tenantId, targetUserId],
    );
    if (targetRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'member_not_found', 'Không tìm thấy thành viên đang hoạt động trong đơn vị.');
    }

    const target = targetRes.rows[0];
    if (!isAdmin && callerRole === 'manager' && target.member_role === 'owner') {
      await client.query('ROLLBACK');
      throw new IamError(403, 'cannot_revoke_owner', 'Quản lý không thể thu hồi tư cách chủ sở hữu đơn vị.');
    }

    // Cannot revoke the last active owner of the tenant
    if (target.member_role === 'owner') {
      const otherOwners = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
           FROM tenant_memberships
          WHERE tenant_id = $1
            AND member_role = 'owner'
            AND status IN ('pending', 'active')
            AND id <> $2`,
        [tenantId, target.id],
      );
      if ((otherOwners.rows[0]?.count ?? 0) === 0) {
        await client.query('ROLLBACK');
        throw new IamError(
          409,
          'last_tenant_owner',
          'Không thể thu hồi chủ sở hữu cuối cùng của đơn vị.',
        );
      }
    }

    await client.query(
      `UPDATE tenant_memberships
          SET status = 'revoked',
              revoked_by = $2,
              revoked_at = now()
        WHERE id = $1`,
      [target.id, caller.userId],
    );

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: 'tenant.member.revoke',
      targetType: 'tenant',
      targetId: tenantId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/tenants/:id/members/:userId/revoke',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      before: { tenantId, userId: targetUserId, memberRole: target.member_role, status: target.status },
      after: { tenantId, userId: targetUserId, memberRole: target.member_role, status: 'revoked' },
    });

    await client.query('COMMIT');
    return { ok: true, tenantId, userId: targetUserId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
