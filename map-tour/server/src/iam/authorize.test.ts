import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import {
  effectivePermissions,
  formatScopedPermissions,
  hasTenantMembership,
  intersectScopes,
  isOwnRecord,
  requirePermission,
} from './authorize.js';
import { createLegacyKeyPrincipal, type Principal } from './principal.js';

function makeUserPrincipal(overrides?: Partial<Principal>): Principal {
  return {
    kind: 'user',
    userId: '11111111-1111-4111-8111-111111111111',
    sessionId: '22222222-2222-4222-8222-222222222222',
    email: 'user@example.com',
    emailNormalized: 'user@example.com',
    fullName: 'Test User',
    phone: null,
    status: 'active',
    statusReason: null,
    businessRoles: [
      { roleCode: 'ROLE_TOURIST', villageId: null, scopeVillageIds: [], verification: 'self_declared' },
    ],
    roles: ['ROLE_TOURIST'],
    adminGrants: [],
    tenants: [],
    govJurisdiction: [],
    permissions: [],
    mfaEnabled: false,
    mfaEnrollmentRequired: false,
    mfaReauthRequired: false,
    mfaConfigMissingForAdmin: false,
    ...overrides,
  };
}

function makeMockRes(): {
  res: Response;
  getStatus: () => number | undefined;
  getBody: () => unknown;
} {
  let statusCode: number | undefined;
  let body: unknown;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  } as unknown as Response;
  return { res, getStatus: () => statusCode, getBody: () => body };
}

describe('IAM authorize (effectivePermissions, union/intersection rules, PEP middleware)', () => {
  const v1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const v2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const v3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  it('unions village scopes across multiple grants and lets global scope win over village scope', () => {
    const principal = makeUserPrincipal({
      roles: ['ROLE_TOURIST', 'ROLE_ADMIN'],
      adminGrants: [
        {
          grantId: 'g1',
          code: 'DATA_EDITOR',
          scopeType: 'village',
          villageIds: [v1],
          permissions: ['resource.V', 'resource.U', 'village.V'],
        },
        {
          grantId: 'g2',
          code: 'CONTENT_MODERATOR',
          scopeType: 'village',
          villageIds: [v2],
          permissions: ['resource.V', 'resource.A'],
        },
        {
          grantId: 'g3',
          code: 'SYSTEM_ADMIN',
          scopeType: 'global',
          villageIds: [],
          permissions: ['village.V', 'audit.V'],
        },
      ],
    });

    const perms = effectivePermissions(principal);

    // resource.V unioned across g1 (v1) and g2 (v2)
    const resourceV = perms.get('resource.V');
    expect(resourceV).toBeDefined();
    expect(resourceV!.global).toBe(false);
    if (resourceV && !resourceV.global) {
      expect([...resourceV.villageIds].sort()).toEqual([v1, v2].sort());
    }

    // village.V: g1 (village v1) + g3 (global) => global wins!
    expect(perms.get('village.V')).toEqual({ global: true });
    expect(perms.get('audit.V')).toEqual({ global: true });

    // resource.U only on v1; resource.A only on v2
    const resourceU = perms.get('resource.U');
    expect(resourceU && !resourceU.global ? [...resourceU.villageIds] : []).toEqual([v1]);
    const resourceA = perms.get('resource.A');
    expect(resourceA && !resourceA.global ? [...resourceA.villageIds] : []).toEqual([v2]);

    // Intersecting resource.V (v1, v2) and resource.U (v1) => { v1 }
    const inter = intersectScopes(perms, ['resource.V', 'resource.U']);
    expect(inter && !inter.global ? [...inter.villageIds] : []).toEqual([v1]);

    // Intersecting disjoint village sets resource.U (v1) and resource.A (v2) => null
    expect(intersectScopes(perms, ['resource.U', 'resource.A'])).toBeNull();
  });

  it('gives legacy_key global scope for legacy permissions only (no iam_*/tenant.*/audit.*/config.*)', () => {
    const legacy = createLegacyKeyPrincipal();
    const perms = effectivePermissions(legacy);
    expect(perms.get('resource.C')).toEqual({ global: true });
    expect(perms.get('contribution.A')).toEqual({ global: true });
    expect(perms.get('category.U')).toEqual({ global: true });
    expect(perms.has('iam_user.V')).toBe(false);
    expect(perms.has('tenant.A')).toBe(false);
    expect(perms.has('audit.V')).toBe(false);
    expect(perms.has('config.V')).toBe(false);
  });

  it('evaluates own and tenant membership helpers accurately', () => {
    const tActive = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const tSuspended = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const principal = makeUserPrincipal({
      tenants: [
        {
          id: tActive,
          kind: 'merchant',
          name: 'Shop A',
          status: 'active',
          memberRole: 'collaborator',
          villageId: v1,
        },
        {
          id: tSuspended,
          kind: 'merchant',
          name: 'Shop B',
          status: 'suspended',
          memberRole: 'owner',
          villageId: v1,
        },
      ],
    });

    expect(isOwnRecord(principal, principal.userId)).toBe(true);
    expect(isOwnRecord(principal, v1)).toBe(false);
    expect(isOwnRecord(createLegacyKeyPrincipal(), principal.userId)).toBe(false);

    expect(hasTenantMembership(principal, tActive)).toBe(true);
    expect(hasTenantMembership(principal, tActive, ['owner', 'manager'])).toBe(false);
    expect(hasTenantMembership(principal, tActive, ['collaborator'])).toBe(true);
    expect(hasTenantMembership(principal, tSuspended)).toBe(false);
  });

  it('formats sorted scoped permissions for /users/me including @own, @tenant, @village, @global', () => {
    const principal = makeUserPrincipal({
      roles: ['ROLE_TOURIST', 'ROLE_MERCHANT', 'ROLE_ADMIN'],
      tenants: [
        {
          id: 't1',
          kind: 'merchant',
          name: 'Shop',
          status: 'active',
          memberRole: 'collaborator',
          villageId: v1,
        },
      ],
      adminGrants: [
        {
          grantId: 'g1',
          code: 'DATA_EDITOR',
          scopeType: 'village',
          villageIds: [v1],
          permissions: ['resource.U', 'village.V'],
        },
        {
          grantId: 'g2',
          code: 'SYSTEM_ADMIN',
          scopeType: 'global',
          villageIds: [],
          permissions: ['village.V'],
        },
      ],
    });

    const formatted = formatScopedPermissions(principal);
    expect(formatted).toContain('profile.V@own');
    expect(formatted).toContain('contribution.V@own');
    expect(formatted).toContain('tenant.V@tenant');
    // collaborator does NOT receive tenant.U@tenant
    expect(formatted).not.toContain('tenant.U@tenant');
    expect(formatted).toContain('resource.U@village');
    expect(formatted).toContain('village.V@global');
    expect(formatted).not.toContain('village.V@village');
    expect(formatted).toEqual([...formatted].sort());
  });

  it('grants tenant.V@village to ROLE_GOV_OFFICER ONLY when jurisdiction is non-empty (OI-11)', () => {
    const govNoJur = makeUserPrincipal({
      businessRoles: [
        { roleCode: 'ROLE_GOV_OFFICER', villageId: null, scopeVillageIds: [], verification: 'admin_assigned' },
      ],
      roles: ['ROLE_GOV_OFFICER'],
      govJurisdiction: [],
    });
    expect(formatScopedPermissions(govNoJur)).toEqual([
      'profile.C@own',
      'profile.U@own',
      'profile.V@own',
    ]);

    const govWithJur = makeUserPrincipal({
      businessRoles: [
        { roleCode: 'ROLE_GOV_OFFICER', villageId: v1, scopeVillageIds: [v1, v2], verification: 'admin_assigned' },
      ],
      roles: ['ROLE_GOV_OFFICER'],
      govJurisdiction: [
        { id: v1, name: 'Village 1', slug: 'v1' },
        { id: v2, name: 'Village 2', slug: 'v2' },
      ],
    });
    const perms = formatScopedPermissions(govWithJur);
    expect(perms).toEqual([
      'profile.C@own',
      'profile.U@own',
      'profile.V@own',
      'tenant.V@village',
    ]);
    // Must not grant unimplemented future permissions
    expect(perms).not.toContain('assessment.V@village');
    expect(perms).not.toContain('txn_report.V@village');
    expect(perms).not.toContain('forecast.V@village');
    // effectivePermissions (admin routes) must stay empty for GOV without adminGrants
    expect(effectivePermissions(govWithJur).size).toBe(0);
  });

  it('enforces 401, 403 forbidden, default-deny global 403, entity 404, create 403, and req.scope in requirePermission', async () => {
    // 1. Unauthenticated -> 401
    {
      const mw = requirePermission('resource.V');
      const req = {} as Request;
      const { res, getStatus } = makeMockRes();
      const next = vi.fn() as unknown as NextFunction;
      await mw(req, res, next);
      expect(getStatus()).toBe(401);
      expect(next).not.toHaveBeenCalled();
    }

    const villageEditor = makeUserPrincipal({
      roles: ['ROLE_TOURIST', 'ROLE_ADMIN'],
      adminGrants: [
        {
          grantId: 'g1',
          code: 'DATA_EDITOR',
          scopeType: 'village',
          villageIds: [v1],
          permissions: ['resource.V', 'resource.C', 'resource.U'],
        },
      ],
    });

    // 2. Missing permission -> 403 forbidden
    {
      const mw = requirePermission('resource.A');
      const req = { principal: villageEditor } as Request;
      const { res, getStatus, getBody } = makeMockRes();
      const next = vi.fn() as unknown as NextFunction;
      await mw(req, res, next);
      expect(getStatus()).toBe(403);
      expect(getBody()).toMatchObject({ error: { code: 'forbidden' } });
    }

    // 3. Default-deny (no resolver) rejects village-only grant -> 403 out_of_scope
    {
      const mw = requirePermission('resource.V');
      const req = { principal: villageEditor } as Request;
      const { res, getStatus, getBody } = makeMockRes();
      const next = vi.fn() as unknown as NextFunction;
      await mw(req, res, next);
      expect(getStatus()).toBe(403);
      expect(getBody()).toMatchObject({ error: { code: 'out_of_scope' } });
    }

    // 4. Entity resolver out of scope -> 404 not_found (does not leak existence)
    {
      const mw = requirePermission('resource.V', () => ({
        kind: 'entity',
        villageId: v3,
        exists: true,
      }));
      const req = { principal: villageEditor } as Request;
      const { res, getStatus, getBody } = makeMockRes();
      const next = vi.fn() as unknown as NextFunction;
      await mw(req, res, next);
      expect(getStatus()).toBe(404);
      expect(getBody()).toMatchObject({ error: { code: 'not_found' } });
    }

    // 5. Create resolver out of scope or null village -> 403 out_of_scope
    {
      const mw = requirePermission('resource.C', () => ({ kind: 'create', villageId: v3 }));
      const req = { principal: villageEditor } as Request;
      const { res, getStatus, getBody } = makeMockRes();
      const next = vi.fn() as unknown as NextFunction;
      await mw(req, res, next);
      expect(getStatus()).toBe(403);
      expect(getBody()).toMatchObject({ error: { code: 'out_of_scope' } });
    }

    // 6. List resolver (`any`) exposes req.scope with villageIds
    {
      const mw = requirePermission('resource.V', () => ({ kind: 'any' }));
      const req = { principal: villageEditor } as Request;
      const { res } = makeMockRes();
      const next = vi.fn() as unknown as NextFunction;
      await mw(req, res, next);
      expect(next).toHaveBeenCalledTimes(1);
      expect(req.scope).toEqual({ global: false, villageIds: [v1] });
    }
  });

  it('fails closed on MFA gating flags in requirePermission (503 mfa_not_configured, 403 mfa_enrollment_required, 403 mfa_reauth_required)', async () => {
    const cases: Array<{
      flag: Partial<Principal>;
      expectedStatus: number;
      expectedCode: string;
    }> = [
      { flag: { mfaConfigMissingForAdmin: true }, expectedStatus: 503, expectedCode: 'mfa_not_configured' },
      { flag: { mfaEnrollmentRequired: true }, expectedStatus: 403, expectedCode: 'mfa_enrollment_required' },
      { flag: { mfaReauthRequired: true }, expectedStatus: 403, expectedCode: 'mfa_reauth_required' },
    ];
    for (const c of cases) {
      const mw = requirePermission('resource.V', () => ({ kind: 'any' }));
      const req = { principal: makeUserPrincipal(c.flag) } as Request;
      const { res, getStatus, getBody } = makeMockRes();
      const next = vi.fn() as unknown as NextFunction;
      await mw(req, res, next);
      expect(getStatus()).toBe(c.expectedStatus);
      expect(getBody()).toMatchObject({ error: { code: c.expectedCode } });
      expect(next).not.toHaveBeenCalled();
    }
  });
});
