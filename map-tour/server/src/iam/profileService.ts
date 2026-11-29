import type { Pool } from 'pg';
import { insertAuditEventStrict } from './audit.js';
import { IamError } from './errors.js';
import type { RequestMeta } from './identityService.js';
import {
  ADMIN_COLUMN_CEILING,
  BUSINESS_ROLE_PERMISSIONS,
  isWithinAdminCeiling,
} from './permissionCatalog.js';
import type { Principal } from './principal.js';

const PROFILE_CODE_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/;
const DANGEROUS_PERMISSION_REGEX = /^(iam_grant\.|iam_profile\.|iam_user\.U_admin$)/;

export interface CanonicalRoleDto {
  code: string;
  name: string;
  description: string;
  derived: boolean;
  permissions: string[];
}

export interface AdminProfileDto {
  code: string;
  name: string;
  description: string;
  isSystem: boolean;
  status: 'active' | 'archived';
  revision: number;
  permissions: string[];
  activeGrantCount: number;
  createdAt: string;
  updatedAt: string;
}

export function listCanonicalRoles(): CanonicalRoleDto[] {
  return [
    {
      code: 'ROLE_TOURIST',
      name: 'Du khách',
      description: 'Tự đăng ký; xem dữ liệu công khai, quản lý hồ sơ cá nhân và đóng góp khảo sát.',
      derived: false,
      permissions: [...BUSINESS_ROLE_PERMISSIONS.ROLE_TOURIST],
    },
    {
      code: 'ROLE_RESIDENT',
      name: 'Người dân địa phương',
      description: 'Tự đăng ký gắn với làng nghề cụ thể; xem dữ liệu công khai và đóng góp thông tin.',
      derived: false,
      permissions: [...BUSINESS_ROLE_PERMISSIONS.ROLE_RESIDENT],
    },
    {
      code: 'ROLE_MERCHANT',
      name: 'Hộ kinh doanh / HTX',
      description: 'Suy ra tự động khi là thành viên hoạt động của tenant loại merchant đã được duyệt.',
      derived: true,
      permissions: [...BUSINESS_ROLE_PERMISSIONS.ROLE_MERCHANT],
    },
    {
      code: 'ROLE_TOUR_OPERATOR',
      name: 'Đơn vị lữ hành',
      description: 'Suy ra tự động khi là thành viên hoạt động của tenant loại tour_operator đã được duyệt.',
      derived: true,
      permissions: [...BUSINESS_ROLE_PERMISSIONS.ROLE_TOUR_OPERATOR],
    },
    {
      code: 'ROLE_GOV_OFFICER',
      name: 'Cơ quan quản lý',
      description: 'Do quản trị hệ thống cấp; hiện xem dữ liệu công khai và hồ sơ cá nhân.',
      derived: false,
      permissions: [...BUSINESS_ROLE_PERMISSIONS.ROLE_GOV_OFFICER],
    },
    {
      code: 'ROLE_ADMIN',
      name: 'Quản trị hệ thống',
      description: 'Suy ra tự động khi có ít nhất một admin grant đang hoạt động; quyền chi tiết theo hồ sơ quản trị (admin profile).',
      derived: true,
      permissions: [],
    },
  ];
}

function validateCustomProfilePermissions(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new IamError(400, 'invalid_permissions', 'Danh sách quyền phải là mảng không rỗng.');
  }

  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new IamError(400, 'invalid_permissions', 'Mỗi mã quyền phải là chuỗi hợp lệ.');
    }
    const perm = item.trim();
    if (!seen.has(perm)) {
      seen.add(perm);
      normalized.push(perm);
    }
  }

  // UC-ADM-03: dangerous permissions (iam_grant.*, iam_profile.*, iam_user.U_admin) are reserved for OWNER
  const dangerous = normalized.filter((p) => DANGEROUS_PERMISSION_REGEX.test(p));
  if (dangerous.length > 0) {
    throw new IamError(
      400,
      'dangerous_permission',
      'Hồ sơ tuỳ biến không được phép chứa các quyền cấu hình đặc quyền (chỉ dành cho OWNER).',
      { dangerousPermissions: dangerous.sort() },
    );
  }

  if (!isWithinAdminCeiling(normalized)) {
    const disallowed = normalized.filter((p) => !ADMIN_COLUMN_CEILING.has(p)).sort();
    throw new IamError(
      400,
      'exceeds_admin_ceiling',
      'Danh sách quyền vượt quá trần phân quyền cột Admin trong SRS Ch.8.',
      { disallowedPermissions: disallowed },
    );
  }

  return normalized.sort();
}

export async function listAdminProfiles(pool: Pool): Promise<AdminProfileDto[]> {
  const res = await pool.query<{
    code: string;
    name: string;
    description: string;
    is_system: boolean;
    status: 'active' | 'archived';
    revision: number;
    created_at: Date;
    updated_at: Date;
    permissions: string[] | null;
    active_grant_count: number;
  }>(
    `SELECT ap.code,
            ap.name,
            ap.description,
            ap.is_system,
            ap.status,
            ap.revision,
            ap.created_at,
            ap.updated_at,
            COALESCE(
              (SELECT array_agg(p.permission ORDER BY p.permission)
                 FROM admin_profile_permissions p
                WHERE p.profile_code = ap.code),
              '{}'::text[]
            ) AS permissions,
            (SELECT COUNT(*)::int
               FROM admin_grants g
              WHERE g.profile_code = ap.code AND g.status = 'active') AS active_grant_count
       FROM admin_profiles ap
      ORDER BY ap.is_system DESC, ap.code ASC`,
  );

  return res.rows.map((row) => ({
    code: row.code,
    name: row.name,
    description: row.description,
    isSystem: row.is_system,
    status: row.status,
    revision: row.revision,
    permissions: Array.isArray(row.permissions) ? [...row.permissions] : [],
    activeGrantCount: row.active_grant_count,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }));
}

async function getSingleAdminProfile(pool: Pool, code: string): Promise<AdminProfileDto | null> {
  const all = await listAdminProfiles(pool);
  return all.find((p) => p.code === code) ?? null;
}

export async function createAdminProfile(
  pool: Pool,
  caller: Principal,
  input: { code?: unknown; name?: unknown; description?: unknown; permissions?: unknown },
  meta: RequestMeta,
): Promise<AdminProfileDto> {
  const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
  if (!PROFILE_CODE_REGEX.test(code)) {
    throw new IamError(
      400,
      'invalid_profile_code',
      'Mã hồ sơ phải viết hoa, bắt đầu bằng chữ cái và dài 2–64 ký tự (A-Z, 0-9, _).',
    );
  }

  const name = typeof input.name === 'string' ? input.name.normalize('NFKC').trim() : '';
  if (name.length < 1 || name.length > 120) {
    throw new IamError(400, 'invalid_name', 'Tên hồ sơ phải dài từ 1 đến 120 ký tự.');
  }

  const description =
    typeof input.description === 'string' ? input.description.normalize('NFKC').trim() : '';
  if (description.length > 500) {
    throw new IamError(400, 'invalid_description', 'Mô tả không được vượt quá 500 ký tự.');
  }

  const permissions = validateCustomProfilePermissions(input.permissions);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO admin_profiles (code, name, description, is_system, status)
       VALUES ($1, $2, $3, false, 'active')`,
      [code, name, description],
    );

    for (const perm of permissions) {
      await client.query(
        `INSERT INTO admin_profile_permissions (profile_code, permission) VALUES ($1, $2)`,
        [code, perm],
      );
    }

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: 'iam.profile.create',
      targetType: 'admin_profile',
      targetId: code,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/admin-profiles',
      statusCode: 201,
      correlationId: meta.correlationId,
      ip: meta.ip,
      after: { code, name, description, status: 'active', permissions },
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505') {
      throw new IamError(409, 'profile_already_exists', `Hồ sơ "${code}" đã tồn tại.`);
    }
    throw error;
  } finally {
    client.release();
  }

  return (await getSingleAdminProfile(pool, code))!;
}

export async function updateAdminProfile(
  pool: Pool,
  caller: Principal,
  rawCode: string,
  input: { name?: unknown; description?: unknown; permissions?: unknown; revision?: unknown },
  meta: RequestMeta,
): Promise<AdminProfileDto> {
  const code = rawCode.trim().toUpperCase();
  if (!PROFILE_CODE_REGEX.test(code)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ quản trị.');
  }

  let expectedRevision: number | undefined;
  if (input.revision !== undefined) {
    if (
      typeof input.revision !== 'number' ||
      !Number.isInteger(input.revision) ||
      input.revision < 1
    ) {
      throw new IamError(400, 'invalid_revision', 'Tham số revision không hợp lệ.');
    }
    expectedRevision = input.revision;
  }

  let nextName: string | undefined;
  if (input.name !== undefined) {
    if (typeof input.name !== 'string') {
      throw new IamError(400, 'invalid_name', 'Tên hồ sơ không hợp lệ.');
    }
    nextName = input.name.normalize('NFKC').trim();
    if (nextName.length < 1 || nextName.length > 120) {
      throw new IamError(400, 'invalid_name', 'Tên hồ sơ phải dài từ 1 đến 120 ký tự.');
    }
  }

  let nextDescription: string | undefined;
  if (input.description !== undefined) {
    if (typeof input.description !== 'string') {
      throw new IamError(400, 'invalid_description', 'Mô tả không hợp lệ.');
    }
    nextDescription = input.description.normalize('NFKC').trim();
    if (nextDescription.length > 500) {
      throw new IamError(400, 'invalid_description', 'Mô tả không được vượt quá 500 ký tự.');
    }
  }

  const nextPermissions =
    input.permissions !== undefined
      ? validateCustomProfilePermissions(input.permissions)
      : undefined;

  if (nextName === undefined && nextDescription === undefined && nextPermissions === undefined) {
    throw new IamError(400, 'invalid_input', 'Cần cung cấp ít nhất một trường để cập nhật.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const currentRes = await client.query<{
      code: string;
      name: string;
      description: string;
      is_system: boolean;
      status: 'active' | 'archived';
      revision: number;
    }>(
      `SELECT code, name, description, is_system, status, revision
         FROM admin_profiles
        WHERE code = $1
        FOR UPDATE`,
      [code],
    );
    if (currentRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ quản trị.');
    }
    const current = currentRes.rows[0];
    if (current.is_system) {
      await client.query('ROLLBACK');
      throw new IamError(409, 'system_profile', 'Không thể chỉnh sửa hồ sơ quản trị hệ thống.');
    }
    if (expectedRevision !== undefined && current.revision !== expectedRevision) {
      await client.query('ROLLBACK');
      throw new IamError(409, 'revision_conflict', 'Hồ sơ đã bị thay đổi bởi thao tác khác.');
    }

    const beforePermsRes = await client.query<{ permission: string }>(
      `SELECT permission FROM admin_profile_permissions WHERE profile_code = $1 ORDER BY permission`,
      [code],
    );
    const beforePerms = beforePermsRes.rows.map((r) => r.permission);

    const finalName = nextName ?? current.name;
    const finalDescription = nextDescription ?? current.description;
    const finalPerms = nextPermissions ?? beforePerms;

    await client.query(
      `UPDATE admin_profiles
          SET name = $2,
              description = $3,
              revision = revision + 1
        WHERE code = $1`,
      [code, finalName, finalDescription],
    );

    if (nextPermissions !== undefined) {
      await client.query(`DELETE FROM admin_profile_permissions WHERE profile_code = $1`, [code]);
      for (const perm of nextPermissions) {
        await client.query(
          `INSERT INTO admin_profile_permissions (profile_code, permission) VALUES ($1, $2)`,
          [code, perm],
        );
      }
    }

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: 'iam.profile.update',
      targetType: 'admin_profile',
      targetId: code,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'PATCH',
      route: meta.route ?? '/api/v1/admin-profiles/:code',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      before: {
        name: current.name,
        description: current.description,
        permissions: beforePerms,
        revision: current.revision,
      },
      after: {
        name: finalName,
        description: finalDescription,
        permissions: finalPerms,
        revision: current.revision + 1,
      },
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  return (await getSingleAdminProfile(pool, code))!;
}

export async function setAdminProfileStatus(
  pool: Pool,
  caller: Principal,
  rawCode: string,
  action: 'archive' | 'restore',
  meta: RequestMeta,
): Promise<AdminProfileDto> {
  const code = rawCode.trim().toUpperCase();
  if (!PROFILE_CODE_REGEX.test(code)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ quản trị.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const currentRes = await client.query<{
      code: string;
      is_system: boolean;
      status: 'active' | 'archived';
      revision: number;
    }>(
      `SELECT code, is_system, status, revision
         FROM admin_profiles
        WHERE code = $1
        FOR UPDATE`,
      [code],
    );
    if (currentRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'not_found', 'Không tìm thấy hồ sơ quản trị.');
    }
    const current = currentRes.rows[0];
    if (current.is_system) {
      await client.query('ROLLBACK');
      throw new IamError(
        409,
        'system_profile',
        'Không thể lưu trữ hoặc khôi phục hồ sơ quản trị hệ thống.',
      );
    }

    const nextStatus = action === 'archive' ? 'archived' : 'active';
    if (current.status === nextStatus) {
      await client.query('ROLLBACK');
      throw new IamError(
        409,
        'invalid_state',
        action === 'archive' ? 'Hồ sơ đã ở trạng thái lưu trữ.' : 'Hồ sơ đang hoạt động.',
      );
    }

    if (action === 'archive') {
      const grantsRes = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
           FROM admin_grants
          WHERE profile_code = $1 AND status = 'active'`,
        [code],
      );
      if ((grantsRes.rows[0]?.count ?? 0) > 0) {
        await client.query('ROLLBACK');
        throw new IamError(
          409,
          'profile_in_use',
          'Không thể lưu trữ hồ sơ đang được cấp cho người dùng. Vui lòng thu hồi grant trước.',
        );
      }
    }

    await client.query(
      `UPDATE admin_profiles
          SET status = $2,
              revision = revision + 1
        WHERE code = $1`,
      [code, nextStatus],
    );

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: `iam.profile.${action}`,
      targetType: 'admin_profile',
      targetId: code,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? `/api/v1/admin-profiles/:code/${action}`,
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      before: { status: current.status, revision: current.revision },
      after: { status: nextStatus, revision: current.revision + 1 },
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  return (await getSingleAdminProfile(pool, code))!;
}
