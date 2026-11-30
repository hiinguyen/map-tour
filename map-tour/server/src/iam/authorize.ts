import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { sendIamError } from './errors.js';
import {
  BUSINESS_ROLE_PERMISSIONS,
  GOV_OFFICER_JURISDICTION_PERMISSIONS,
  LEGACY_ADMIN_KEY_PERMISSIONS,
  type BusinessRoleKey,
} from './permissionCatalog.js';
import type { AuthPrincipal, Principal, TenantMemberRole } from './principal.js';

export type PermissionScope =
  | { global: true }
  | { global: false; villageIds: Set<string> };

export type RequestScope =
  | { global: true }
  | { global: false; villageIds: string[] };

export type ScopeResolution =
  | { kind: 'any' }
  | { kind: 'entity'; villageId: string | null; exists?: boolean }
  | { kind: 'create'; villageId: string | null }
  | {
      kind: 'entity_with_target';
      currentVillageId: string | null;
      exists?: boolean;
      targetVillageId?: string | null;
    };

export type ScopeResolver = (req: Request) => ScopeResolution | Promise<ScopeResolution>;

/**
 * Computes effective admin permissions → scope map for a principal (TENANT_SCOPE_POLICY §5).
 * Multiple grants are unioned; a `global` grant always wins over village-scoped grants for the same permission.
 */
export function effectivePermissions(principal: AuthPrincipal): Map<string, PermissionScope> {
  const result = new Map<string, PermissionScope>();

  if (principal.kind === 'legacy_key') {
    for (const perm of LEGACY_ADMIN_KEY_PERMISSIONS) {
      result.set(perm, { global: true });
    }
    return result;
  }

  for (const grant of principal.adminGrants) {
    for (const perm of grant.permissions) {
      const existing = result.get(perm);
      if (grant.scopeType === 'global') {
        result.set(perm, { global: true });
        continue;
      }

      if (existing?.global) {
        continue;
      }

      const merged = existing ? new Set<string>(existing.villageIds) : new Set<string>();
      for (const vid of grant.villageIds) {
        merged.add(vid);
      }
      result.set(perm, { global: false, villageIds: merged });
    }
  }

  return result;
}

/**
 * Intersects scopes across multiple required permissions (e.g. `['village.C', 'resource.C']`).
 * Returns `null` if any permission is missing or if the intersection of village sets is empty.
 */
export function intersectScopes(
  permMap: ReadonlyMap<string, PermissionScope>,
  requiredPerms: readonly string[],
): PermissionScope | null {
  let current: PermissionScope | null = null;

  for (const perm of requiredPerms) {
    const scope = permMap.get(perm);
    if (!scope) {
      return null;
    }

    if (current === null) {
      current = scope.global
        ? { global: true }
        : { global: false, villageIds: new Set(scope.villageIds) };
      continue;
    }

    if (current.global) {
      current = scope.global
        ? { global: true }
        : { global: false, villageIds: new Set(scope.villageIds) };
      continue;
    }

    if (!scope.global) {
      const intersection = new Set<string>();
      for (const vid of current.villageIds) {
        if (scope.villageIds.has(vid)) {
          intersection.add(vid);
        }
      }
      if (intersection.size === 0) {
        return null;
      }
      current = { global: false, villageIds: intersection };
    }
  }

  return current;
}

export function isOwnRecord(
  principal: AuthPrincipal | undefined,
  ownerUserId: string | null | undefined,
): boolean {
  return (
    principal !== undefined &&
    principal.kind === 'user' &&
    typeof ownerUserId === 'string' &&
    ownerUserId.length > 0 &&
    principal.userId === ownerUserId
  );
}

export function hasTenantMembership(
  principal: AuthPrincipal | undefined,
  tenantId: string | null | undefined,
  requiredRoles?: readonly TenantMemberRole[],
): boolean {
  if (!principal || principal.kind !== 'user' || !tenantId) {
    return false;
  }
  const membership = principal.tenants.find(
    (t) => t.id === tenantId && t.status === 'active',
  );
  if (!membership) {
    return false;
  }
  if (!requiredRoles || requiredRoles.length === 0) {
    return true;
  }
  return requiredRoles.includes(membership.memberRole);
}

/**
 * Formats a user principal's effective permissions (business roles + admin grants)
 * with explicit scope suffixes for `/api/v1/users/me` (e.g. `profile.V@own`, `resource.U@village`).
 */
export function formatScopedPermissions(principal: Principal): string[] {
  const out = new Set<string>();

  for (const role of principal.roles) {
    if (role === 'ROLE_ADMIN') continue;
    const rolePerms = BUSINESS_ROLE_PERMISSIONS[role as BusinessRoleKey];
    if (!rolePerms) continue;
    for (const perm of rolePerms) {
      // tenant.U@tenant applies only when user is owner or manager of an active tenant
      if (perm === 'tenant.U@tenant') {
        const canManageTenant = principal.tenants.some(
          (t) =>
            t.status === 'active' &&
            (t.memberRole === 'owner' || t.memberRole === 'manager'),
        );
        if (!canManageTenant) continue;
      }
      out.add(perm);
    }
    // OI-11 (FR-QL-09): ROLE_GOV_OFFICER with >= 1 jurisdiction village gets tenant.V@village only
    if (role === 'ROLE_GOV_OFFICER' && principal.govJurisdiction.length > 0) {
      for (const govPerm of GOV_OFFICER_JURISDICTION_PERMISSIONS) {
        out.add(govPerm);
      }
    }
  }

  const adminPermMap = effectivePermissions(principal);
  for (const [perm, scope] of adminPermMap.entries()) {
    out.add(scope.global ? `${perm}@global` : `${perm}@village`);
  }

  return [...out].sort();
}

export function toRequestScope(scope: PermissionScope): RequestScope {
  if (scope.global) {
    return { global: true };
  }
  return { global: false, villageIds: [...scope.villageIds].sort() };
}

/**
 * Policy Enforcement Point (PEP) middleware:
 * - 401 when unauthenticated
 * - 403 `forbidden` when permission is missing
 * - Default-deny (no resolver): requires `global` scope (village-only grant ⇒ 403 `out_of_scope`)
 * - Entity resolver: out-of-scope single object ⇒ 404 `not_found` (does not leak existence)
 * - Create resolver: out-of-scope or missing village ⇒ 403 `out_of_scope`
 * - Exposes `req.scope` for list/export endpoints to enforce village filters.
 */
export function requirePermission(
  permission: string | readonly string[],
  resolver?: ScopeResolver,
): RequestHandler {
  const requiredPerms = typeof permission === 'string' ? [permission] : [...permission];

  return async function requirePermissionMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const principal = req.principal;
      if (!principal) {
        sendIamError(res, 401, 'unauthenticated', 'Yêu cầu xác thực để thực hiện thao tác này.');
        return;
      }

      if (principal.kind === 'user') {
        if (principal.mfaConfigMissingForAdmin) {
          sendIamError(
            res,
            503,
            'mfa_not_configured',
            'Hệ thống xác thực hai lớp (MFA) chưa được cấu hình khoá mã hoá.',
          );
          return;
        }
        if (principal.mfaEnrollmentRequired) {
          sendIamError(
            res,
            403,
            'mfa_enrollment_required',
            'Tài khoản quản trị bắt buộc thiết lập xác thực hai lớp (MFA) trước khi sử dụng chức năng quản trị.',
          );
          return;
        }
        if (principal.mfaReauthRequired) {
          sendIamError(
            res,
            403,
            'mfa_reauth_required',
            'Quyền quản trị yêu cầu đăng nhập lại và xác thực hai lớp (MFA).',
          );
          return;
        }
      }

      const permMap = effectivePermissions(principal);
      const effectiveScope = intersectScopes(permMap, requiredPerms);
      if (!effectiveScope) {
        sendIamError(res, 403, 'forbidden', 'Bạn không có quyền thực hiện thao tác này.');
        return;
      }

      // Default-deny: endpoints without a scope resolver require global scope.
      if (!resolver) {
        if (!effectiveScope.global) {
          sendIamError(
            res,
            403,
            'out_of_scope',
            'Thao tác này yêu cầu quyền quản trị phạm vi toàn hệ thống.',
          );
          return;
        }
        req.scope = { global: true };
        next();
        return;
      }

      const resolution = await resolver(req);

      if (resolution.kind === 'any') {
        req.scope = toRequestScope(effectiveScope);
        next();
        return;
      }

      if (effectiveScope.global) {
        req.scope = { global: true };
        next();
        return;
      }

      if (resolution.kind === 'entity') {
        if (
          resolution.exists === false ||
          !resolution.villageId ||
          !effectiveScope.villageIds.has(resolution.villageId)
        ) {
          sendIamError(res, 404, 'not_found', 'Không tìm thấy tài nguyên.');
          return;
        }
        req.scope = toRequestScope(effectiveScope);
        next();
        return;
      }

      if (resolution.kind === 'create') {
        if (!resolution.villageId || !effectiveScope.villageIds.has(resolution.villageId)) {
          sendIamError(
            res,
            403,
            'out_of_scope',
            'Không thể tạo tài nguyên ngoài phạm vi làng được cấp quyền.',
          );
          return;
        }
        req.scope = toRequestScope(effectiveScope);
        next();
        return;
      }

      if (resolution.kind === 'entity_with_target') {
        if (
          resolution.exists === false ||
          !resolution.currentVillageId ||
          !effectiveScope.villageIds.has(resolution.currentVillageId)
        ) {
          sendIamError(res, 404, 'not_found', 'Không tìm thấy tài nguyên.');
          return;
        }
        if (
          resolution.targetVillageId !== undefined &&
          (!resolution.targetVillageId ||
            !effectiveScope.villageIds.has(resolution.targetVillageId))
        ) {
          sendIamError(
            res,
            403,
            'out_of_scope',
            'Không thể chuyển tài nguyên sang làng ngoài phạm vi được cấp quyền.',
          );
          return;
        }
        req.scope = toRequestScope(effectiveScope);
        next();
        return;
      }

      sendIamError(res, 403, 'out_of_scope', 'Thao tác nằm ngoài phạm vi được cấp quyền.');
    } catch (error) {
      next(error);
    }
  };
}
