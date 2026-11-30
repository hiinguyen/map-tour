import type { Queryable } from './audit.js';
import { formatScopedPermissions } from './authorize.js';
import { LEGACY_ADMIN_KEY_PERMISSIONS } from './permissionCatalog.js';

export type UserStatus = 'active' | 'locked' | 'deactivated';
export type BusinessRoleCode =
  | 'ROLE_TOURIST'
  | 'ROLE_RESIDENT'
  | 'ROLE_GOV_OFFICER'
  | 'ROLE_MERCHANT'
  | 'ROLE_TOUR_OPERATOR'
  | 'ROLE_ADMIN';

export type AdminScopeType = 'global' | 'village';
export type TenantKind = 'merchant' | 'tour_operator';
export type TenantStatus = 'pending' | 'active' | 'rejected' | 'suspended';
export type TenantMemberRole = 'owner' | 'manager' | 'collaborator';

export interface PrincipalBusinessRole {
  roleCode: 'ROLE_TOURIST' | 'ROLE_RESIDENT' | 'ROLE_GOV_OFFICER';
  villageId: string | null;
  scopeVillageIds: string[];
  verification: string;
}

export interface GovJurisdictionVillage {
  id: string;
  name: string;
  slug: string;
}

export interface PrincipalAdminGrant {
  grantId: string;
  code: string;
  scopeType: AdminScopeType;
  villageIds: string[];
  permissions: string[];
}

export interface PrincipalTenantMembership {
  id: string;
  kind: TenantKind;
  name: string;
  status: TenantStatus;
  memberRole: TenantMemberRole;
  villageId: string | null;
}

export interface Principal {
  kind: 'user';
  userId: string;
  sessionId?: string;
  email: string;
  emailNormalized: string;
  fullName: string;
  phone: string | null;
  status: UserStatus;
  statusReason: string | null;
  businessRoles: PrincipalBusinessRole[];
  roles: BusinessRoleCode[];
  adminGrants: PrincipalAdminGrant[];
  tenants: PrincipalTenantMembership[];
  govJurisdiction: GovJurisdictionVillage[];
  permissions: string[];
}

export interface LegacyKeyPrincipal {
  kind: 'legacy_key';
  actorLabel: 'legacy_key';
  roles: BusinessRoleCode[];
  permissions: string[];
}

export type AuthPrincipal = Principal | LegacyKeyPrincipal;

export function createLegacyKeyPrincipal(): LegacyKeyPrincipal {
  return {
    kind: 'legacy_key',
    actorLabel: 'legacy_key',
    roles: ['ROLE_ADMIN'],
    permissions: [...LEGACY_ADMIN_KEY_PERMISSIONS],
  };
}

export interface UserDto {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  status: UserStatus;
  roles: BusinessRoleCode[];
  adminProfiles: Array<{
    code: string;
    scopeType: AdminScopeType;
    villageIds: string[];
  }>;
  tenants: Array<{
    id: string;
    kind: TenantKind;
    name: string;
    status: TenantStatus;
    memberRole: TenantMemberRole;
  }>;
  jurisdiction?: GovJurisdictionVillage[];
  permissions: string[];
}

interface UserRow {
  id: string;
  email: string;
  email_normalized: string;
  full_name: string;
  phone: string | null;
  status: UserStatus;
  status_reason: string | null;
}

interface UserRoleRow {
  role_code: 'ROLE_TOURIST' | 'ROLE_RESIDENT' | 'ROLE_GOV_OFFICER';
  village_id: string | null;
  scope_village_ids: string[] | null;
  verification: string;
}

interface AdminGrantRow {
  id: string;
  profile_code: string;
  scope_type: AdminScopeType;
  scope_village_ids: string[] | null;
  permissions: string[] | null;
}

interface TenantMembershipRow {
  tenant_id: string;
  kind: TenantKind;
  name: string;
  status: TenantStatus;
  member_role: TenantMemberRole;
  village_id: string | null;
}

/**
 * Loads the complete IAM principal (user + active business roles + derived MERCHANT/TOUR_OPERATOR
 * + active admin grants with profile permissions + active tenant memberships) in one helper.
 */
export async function loadPrincipal(
  db: Queryable,
  userId: string,
  sessionId?: string,
): Promise<Principal | null> {
  const userRes = await db.query<UserRow>(
    `SELECT id, email, email_normalized, full_name, phone, status, status_reason
       FROM users
      WHERE id = $1`,
    [userId],
  );
  if (userRes.rowCount === 0) {
    return null;
  }
  const user = userRes.rows[0];

  const [rolesRes, grantsRes, membershipsRes] = await Promise.all([
    db.query<UserRoleRow>(
      `SELECT role_code, village_id, scope_village_ids, verification
         FROM user_roles
        WHERE user_id = $1 AND status = 'active'
        ORDER BY role_code ASC`,
      [userId],
    ),
    db.query<AdminGrantRow>(
      `SELECT g.id,
              g.profile_code,
              g.scope_type,
              g.scope_village_ids,
              COALESCE(
                array_agg(DISTINCT p.permission ORDER BY p.permission)
                  FILTER (WHERE p.permission IS NOT NULL),
                '{}'::text[]
              ) AS permissions
         FROM admin_grants g
         JOIN admin_profiles ap
           ON ap.code = g.profile_code AND ap.status = 'active'
         LEFT JOIN admin_profile_permissions p
           ON p.profile_code = ap.code
        WHERE g.user_id = $1
          AND g.status = 'active'
        GROUP BY g.id, g.profile_code, g.scope_type, g.scope_village_ids
        ORDER BY g.profile_code ASC, g.granted_at ASC`,
      [userId],
    ),
    db.query<TenantMembershipRow>(
      `SELECT t.id AS tenant_id,
              t.kind,
              t.name,
              t.status,
              tm.member_role,
              t.village_id
         FROM tenant_memberships tm
         JOIN tenants t ON t.id = tm.tenant_id
        WHERE tm.user_id = $1
          AND tm.status = 'active'
        ORDER BY t.created_at ASC`,
      [userId],
    ),
  ]);

  const businessRoles: PrincipalBusinessRole[] = rolesRes.rows.map((row) => ({
    roleCode: row.role_code,
    villageId: row.village_id,
    scopeVillageIds: Array.isArray(row.scope_village_ids) ? [...row.scope_village_ids] : [],
    verification: row.verification,
  }));

  const govRole = businessRoles.find((r) => r.roleCode === 'ROLE_GOV_OFFICER');
  let govJurisdiction: GovJurisdictionVillage[] = [];
  if (govRole && govRole.scopeVillageIds.length > 0) {
    const vRes = await db.query<{ id: string; name: string; slug: string | null }>(
      `SELECT id, name, slug
         FROM villages
        WHERE id = ANY($1::uuid[])
        ORDER BY name ASC, id ASC`,
      [govRole.scopeVillageIds],
    );
    govJurisdiction = vRes.rows.map((v) => ({
      id: v.id,
      name: v.name,
      slug: v.slug ?? '',
    }));
  }

  const adminGrants: PrincipalAdminGrant[] = grantsRes.rows.map((row) => ({
    grantId: row.id,
    code: row.profile_code,
    scopeType: row.scope_type,
    villageIds: Array.isArray(row.scope_village_ids) ? [...row.scope_village_ids] : [],
    permissions: Array.isArray(row.permissions) ? [...row.permissions] : [],
  }));

  const tenants: PrincipalTenantMembership[] = membershipsRes.rows.map((row) => ({
    id: row.tenant_id,
    kind: row.kind,
    name: row.name,
    status: row.status,
    memberRole: row.member_role,
    villageId: row.village_id,
  }));

  const roleSet = new Set<BusinessRoleCode>();
  for (const r of businessRoles) {
    roleSet.add(r.roleCode);
  }
  for (const t of tenants) {
    // ROLE_MERCHANT / ROLE_TOUR_OPERATOR derived ONLY when both membership & tenant are active
    if (t.status === 'active') {
      if (t.kind === 'merchant') {
        roleSet.add('ROLE_MERCHANT');
      } else if (t.kind === 'tour_operator') {
        roleSet.add('ROLE_TOUR_OPERATOR');
      }
    }
  }
  if (adminGrants.length > 0) {
    roleSet.add('ROLE_ADMIN');
  }

  const permissionSet = new Set<string>();
  for (const grant of adminGrants) {
    for (const perm of grant.permissions) {
      permissionSet.add(perm);
    }
  }

  return {
    kind: 'user',
    userId: user.id,
    ...(sessionId ? { sessionId } : {}),
    email: user.email,
    emailNormalized: user.email_normalized,
    fullName: user.full_name,
    phone: user.phone,
    status: user.status,
    statusReason: user.status_reason,
    businessRoles,
    roles: [...roleSet],
    adminGrants,
    tenants,
    govJurisdiction,
    permissions: [...permissionSet].sort(),
  };
}

export function toUserDto(principal: Principal): UserDto {
  return {
    id: principal.userId,
    email: principal.email,
    fullName: principal.fullName,
    phone: principal.phone,
    status: principal.status,
    roles: [...principal.roles],
    adminProfiles: principal.adminGrants.map((g) => ({
      code: g.code,
      scopeType: g.scopeType,
      villageIds: [...g.villageIds],
    })),
    tenants: principal.tenants.map((t) => ({
      id: t.id,
      kind: t.kind,
      name: t.name,
      status: t.status,
      memberRole: t.memberRole,
    })),
    ...(principal.roles.includes('ROLE_GOV_OFFICER')
      ? {
          jurisdiction: principal.govJurisdiction.map((v) => ({
            id: v.id,
            name: v.name,
            slug: v.slug,
          })),
        }
      : {}),
    permissions: formatScopedPermissions(principal),
  };
}
