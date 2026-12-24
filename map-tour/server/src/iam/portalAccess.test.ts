import { describe, expect, it } from 'vitest';
import {
  clearInMemoryAuth,
  getCurrentAuthUser,
  subscribeAuthState,
  updateInMemoryUser,
  type AuthUser,
} from '../../../src/lib/auth.js';
import {
  canAccessStaffPath,
  isBearerOnlyStaffPath,
  isStaff,
  legacyStaffSections,
  postLoginTarget,
  publicSections,
  resolveExpiryLoginPath,
  staffSections,
} from '../../../src/lib/portalAccess.js';
import { ADMIN_PROFILE_PERMISSIONS } from './permissionCatalog.js';

function scopePermissions(codes: readonly string[], scope: 'global' | 'village'): string[] {
  return codes.map((c) => `${c}@${scope}`);
}

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 'user-1',
    email: 'user@example.local',
    fullName: 'Người Dùng Mẫu',
    phone: null,
    status: 'active',
    roles: ['ROLE_TOURIST'],
    adminProfiles: [],
    tenants: [],
    mfaEnabled: false,
    mfaEnrollmentRequired: false,
    permissions: ['profile.V@own', 'profile.C@own', 'profile.U@own', 'contribution.C', 'contribution.V@own'],
    ...overrides,
  };
}

function makeAdminUser(
  profileCode: keyof typeof ADMIN_PROFILE_PERMISSIONS,
  scopeType: 'global' | 'village' = 'global',
  extra: Partial<AuthUser> = {},
): AuthUser {
  const basePerms = scopePermissions(ADMIN_PROFILE_PERMISSIONS[profileCode], scopeType);
  return makeUser({
    id: `admin-${profileCode.toLowerCase()}-${scopeType}`,
    email: `${profileCode.toLowerCase()}@example.local`,
    fullName: `Staff ${profileCode}`,
    roles: ['ROLE_TOURIST', 'ROLE_ADMIN'],
    adminProfiles: [
      {
        code: profileCode,
        scopeType,
        villageIds: scopeType === 'village' ? ['v-1'] : [],
      },
    ],
    mfaEnabled: true,
    mfaEnrollmentRequired: false,
    permissions: [
      'profile.V@own',
      'profile.U@own',
      ...basePerms,
      ...(extra.permissions ?? []),
    ],
    ...extra,
  });
}

describe('portalAccess (AT-PORTAL-01 single source of truth)', () => {
  describe('isStaff', () => {
    it('returns false for null and non-staff roles even with admin-looking email or display name', () => {
      expect(isStaff(null)).toBe(false);

      const tourist = makeUser({
        email: 'admin@maptour.vn',
        fullName: 'Quản trị viên giả mạo',
        roles: ['ROLE_TOURIST'],
      });
      expect(isStaff(tourist)).toBe(false);

      const resident = makeUser({ roles: ['ROLE_RESIDENT'] });
      expect(isStaff(resident)).toBe(false);

      const merchant = makeUser({
        roles: ['ROLE_TOURIST', 'ROLE_MERCHANT'],
        tenants: [
          { id: 't-1', kind: 'merchant', name: 'HTX A', status: 'active', memberRole: 'owner' },
        ],
        permissions: ['profile.V@own', 'tenant.V@tenant', 'tenant.U@tenant'],
      });
      expect(isStaff(merchant)).toBe(false);

      const tourOperator = makeUser({
        roles: ['ROLE_TOUR_OPERATOR'],
        tenants: [
          { id: 't-2', kind: 'tour_operator', name: 'Lữ hành B', status: 'active', memberRole: 'owner' },
        ],
        permissions: ['profile.V@own', 'tenant.V@tenant', 'tenant.U@tenant'],
      });
      expect(isStaff(tourOperator)).toBe(false);
    });

    it('returns true for all 5 system admin profiles (global & village) and custom profiles', () => {
      expect(isStaff(makeAdminUser('OWNER', 'global'))).toBe(true);
      expect(isStaff(makeAdminUser('SYSTEM_ADMIN', 'global'))).toBe(true);
      expect(isStaff(makeAdminUser('CONTENT_MODERATOR', 'global'))).toBe(true);
      expect(isStaff(makeAdminUser('CONTENT_MODERATOR', 'village'))).toBe(true);
      expect(isStaff(makeAdminUser('DATA_EDITOR', 'global'))).toBe(true);
      expect(isStaff(makeAdminUser('DATA_EDITOR', 'village'))).toBe(true);
      expect(isStaff(makeAdminUser('DATA_AI_OPERATOR', 'global'))).toBe(true);

      const customProfile = makeUser({
        roles: ['ROLE_ADMIN'],
        adminProfiles: [{ code: 'CUSTOM_REVIEWER', scopeType: 'village', villageIds: ['v-1'] }],
        permissions: ['profile.V@own', 'contribution.V@village'],
        mfaEnabled: true,
      });
      expect(isStaff(customProfile)).toBe(true);
    });

    it('returns true for ROLE_GOV_OFFICER both with and without jurisdiction', () => {
      const govWithJur = makeUser({
        roles: ['ROLE_GOV_OFFICER'],
        jurisdiction: [{ id: 'v-1', name: 'Làng Ước Lễ', slug: 'lang-uoc-le' }],
        permissions: ['profile.V@own', 'tenant.V@village'],
      });
      expect(isStaff(govWithJur)).toBe(true);

      const govWithoutJur = makeUser({
        roles: ['ROLE_GOV_OFFICER'],
        jurisdiction: [],
        permissions: ['profile.V@own'],
      });
      expect(isStaff(govWithoutJur)).toBe(true);
    });

    it('returns false when admin grant is pending MFA enrolment (not effective on this session)', () => {
      const pendingMfaAdmin = makeUser({
        roles: ['ROLE_TOURIST'],
        adminProfiles: [],
        mfaEnabled: false,
        mfaEnrollmentRequired: true,
        permissions: ['profile.V@own', 'contribution.C'],
      });
      expect(isStaff(pendingMfaAdmin)).toBe(false);
    });
  });

  describe('staffSections', () => {
    it('computes exact sections for OWNER, SYSTEM_ADMIN, CONTENT_MODERATOR, DATA_EDITOR, and DATA_AI_OPERATOR', () => {
      const ownerKeys = staffSections(makeAdminUser('OWNER', 'global')).map((s) => s.key);
      expect(ownerKeys).toEqual([
        'surveys',
        'resources',
        'villages',
        'sites',
        'heritage-buildings',
        'data',
        'resource-categories',
        'api-catalog',
        'import',
        'kml',
        'resource-import',
        'resource-export',
        'resource-templates',
        'users',
        'tenants',
        'roles',
        'audit',
      ]);

      const sysAdminKeys = staffSections(makeAdminUser('SYSTEM_ADMIN', 'global')).map((s) => s.key);
      expect(sysAdminKeys).toEqual([
        'surveys',
        'resources',
        'sites',
        'heritage-buildings',
        'data',
        'resource-categories',
        'api-catalog',
        'resource-templates',
        'users',
        'tenants',
        'roles',
        'audit',
      ]);
      expect(sysAdminKeys).not.toContain('villages');
      expect(sysAdminKeys).not.toContain('import');
      expect(sysAdminKeys).not.toContain('resource-export');

      const modGlobalKeys = staffSections(makeAdminUser('CONTENT_MODERATOR', 'global')).map((s) => s.key);
      expect(modGlobalKeys).toEqual([
        'surveys',
        'resources',
        'sites',
        'heritage-buildings',
        'data',
        'resource-categories',
        'api-catalog',
        'resource-templates',
      ]);

      const modVillageKeys = staffSections(makeAdminUser('CONTENT_MODERATOR', 'village')).map((s) => s.key);
      expect(modVillageKeys).toEqual([
        'surveys',
        'resources',
        'sites',
        'heritage-buildings',
        'api-catalog',
        'resource-templates',
      ]);

      const editorGlobalKeys = staffSections(makeAdminUser('DATA_EDITOR', 'global')).map((s) => s.key);
      expect(editorGlobalKeys).toEqual([
        'surveys',
        'resources',
        'villages',
        'sites',
        'heritage-buildings',
        'data',
        'resource-categories',
        'api-catalog',
        'import',
        'kml',
        'resource-import',
        'resource-export',
        'resource-templates',
      ]);
      expect(editorGlobalKeys).not.toContain('users');
      expect(editorGlobalKeys).not.toContain('audit');

      const editorVillageKeys = staffSections(makeAdminUser('DATA_EDITOR', 'village')).map((s) => s.key);
      expect(editorVillageKeys).toEqual([
        'surveys',
        'resources',
        'villages',
        'sites',
        'heritage-buildings',
        'api-catalog',
        'resource-export',
        'resource-templates',
      ]);

      // DATA_AI_OPERATOR has dataset/ai_model permissions only (no implemented endpoints/UI)
      expect(staffSections(makeAdminUser('DATA_AI_OPERATOR', 'global'))).toEqual([]);
    });

    it('includes GOV tenant section only when jurisdiction >= 1, and combines multi-role users', () => {
      const govWithJur = makeUser({
        roles: ['ROLE_GOV_OFFICER'],
        jurisdiction: [{ id: 'v-1', name: 'Làng Ước Lễ', slug: 'lang-uoc-le' }],
        permissions: ['profile.V@own', 'tenant.V@village'],
      });
      expect(staffSections(govWithJur)).toEqual([
        expect.objectContaining({
          key: 'gov-tenants',
          label: 'Tổ chức thuộc phạm vi quản lý',
          path: '/quan-ly/to-chuc',
          group: 'Quản lý địa bàn',
        }),
      ]);

      const govWithoutJur = makeUser({
        roles: ['ROLE_GOV_OFFICER'],
        jurisdiction: [],
        permissions: ['profile.V@own'],
      });
      expect(staffSections(govWithoutJur)).toEqual([]);

      // Multi-role: village DATA_EDITOR + GOV officer with jurisdiction
      const multiRole = makeAdminUser('DATA_EDITOR', 'village', {
        roles: ['ROLE_GOV_OFFICER', 'ROLE_ADMIN'],
        jurisdiction: [{ id: 'v-1', name: 'Làng Ước Lễ', slug: 'lang-uoc-le' }],
        permissions: [
          'profile.V@own',
          'tenant.V@village',
          ...scopePermissions(ADMIN_PROFILE_PERMISSIONS.DATA_EDITOR, 'village'),
        ],
      });
      const multiKeys = staffSections(multiRole).map((s) => s.key);
      expect(multiKeys).toContain('resources');
      expect(multiKeys).toContain('resource-export');
      expect(multiKeys).toContain('gov-tenants');
      expect(multiKeys).not.toContain('users');
    });

    it('returns empty list for non-staff and excludes IAM sections in legacyStaffSections', () => {
      expect(staffSections(null)).toEqual([]);
      expect(staffSections(makeUser())).toEqual([]);

      const legacyKeys = legacyStaffSections().map((s) => s.key);
      expect(legacyKeys).toHaveLength(13);
      expect(legacyKeys).not.toContain('users');
      expect(legacyKeys).not.toContain('tenants');
      expect(legacyKeys).not.toContain('roles');
      expect(legacyKeys).not.toContain('audit');
      expect(legacyKeys).not.toContain('gov-tenants');
    });
  });

  describe('publicSections', () => {
    it('shows 5 personal sections for users without tenants and adds Tổ chức của tôi only when tenant membership exists', () => {
      expect(publicSections(null)).toEqual([]);

      const tourist = makeUser();
      expect(publicSections(tourist).map((s) => s.label)).toEqual([
        'Hồ sơ',
        'Bảo mật',
        'Đổi mật khẩu',
        'Phiên đăng nhập',
        'Đóng góp của tôi',
      ]);

      const merchant = makeUser({
        roles: ['ROLE_TOURIST', 'ROLE_MERCHANT'],
        tenants: [
          { id: 't-1', kind: 'merchant', name: 'HTX Gốm', status: 'active', memberRole: 'owner' },
        ],
      });
      expect(publicSections(merchant).map((s) => s.label)).toEqual([
        'Hồ sơ',
        'Bảo mật',
        'Đổi mật khẩu',
        'Phiên đăng nhập',
        'Đóng góp của tôi',
        'Tổ chức của tôi',
      ]);
    });
  });

  describe('postLoginTarget & canAccessStaffPath', () => {
    it('routes MFA enrolment required to /tai-khoan/bao-mat on both portals', () => {
      const needsMfa = makeUser({ mfaEnrollmentRequired: true });
      expect(postLoginTarget('public', needsMfa, '/lang/uoc-le')).toBe('/tai-khoan/bao-mat');
      expect(postLoginTarget('staff', needsMfa, '/admin/users')).toBe('/tai-khoan/bao-mat');
    });

    it('keeps non-staff on /admin/login (returns null) on staff portal', () => {
      const tourist = makeUser();
      expect(postLoginTarget('staff', tourist, null)).toBeNull();
      expect(postLoginTarget('staff', tourist, '/admin/users')).toBeNull();
      expect(postLoginTarget('staff', tourist, '/tai-khoan')).toBeNull();
    });

    it('redirects staff to allowed /admin next target or falls back to /admin', () => {
      const owner = makeAdminUser('OWNER', 'global');
      expect(postLoginTarget('staff', owner, null)).toBe('/admin');
      expect(postLoginTarget('staff', owner, '/admin/users?page=2')).toBe('/admin/users?page=2');
      expect(postLoginTarget('staff', owner, '/admin/users/u-99')).toBe('/admin/users/u-99');
      expect(postLoginTarget('staff', owner, '/tai-khoan')).toBe('/admin');
      expect(postLoginTarget('staff', owner, '/admin/nonexistent')).toBe('/admin');
      expect(postLoginTarget('staff', owner, '/admin/login')).toBe('/admin');
      expect(postLoginTarget('staff', owner, '//evil.example/admin')).toBe('/admin');
      expect(postLoginTarget('staff', owner, 'https://evil.example')).toBe('/admin');

      const editor = makeAdminUser('DATA_EDITOR', 'village');
      expect(postLoginTarget('staff', editor, '/admin/resources?status=draft')).toBe(
        '/admin/resources?status=draft',
      );
      expect(postLoginTarget('staff', editor, '/admin/resources/new')).toBe('/admin/resources/new');
      expect(postLoginTarget('staff', editor, '/admin/users')).toBe('/admin');
      expect(postLoginTarget('staff', editor, '/admin/resource-import')).toBe('/admin');

      const moderator = makeAdminUser('CONTENT_MODERATOR', 'global');
      expect(postLoginTarget('staff', moderator, '/admin/surveys/rec-1')).toBe('/admin/surveys/rec-1');
      expect(canAccessStaffPath(moderator, '/admin/resources/new')).toBe(false);
      expect(postLoginTarget('staff', moderator, '/admin/resources/new')).toBe('/admin');

      const govWithJur = makeUser({
        roles: ['ROLE_GOV_OFFICER'],
        jurisdiction: [{ id: 'v-1', name: 'Làng Ước Lễ', slug: 'lang-uoc-le' }],
        permissions: ['profile.V@own', 'tenant.V@village'],
      });
      expect(postLoginTarget('staff', govWithJur, '/quan-ly/to-chuc')).toBe('/quan-ly/to-chuc');
      expect(postLoginTarget('staff', govWithJur, '/admin/users')).toBe('/admin');

      const govWithoutJur = makeUser({
        roles: ['ROLE_GOV_OFFICER'],
        jurisdiction: [],
        permissions: ['profile.V@own'],
      });
      expect(postLoginTarget('staff', govWithoutJur, '/quan-ly/to-chuc')).toBe('/admin');

      const aiOperator = makeAdminUser('DATA_AI_OPERATOR', 'global');
      expect(postLoginTarget('staff', aiOperator, '/admin/resources')).toBe('/admin');
      expect(postLoginTarget('staff', aiOperator, null)).toBe('/admin');
    });

    it('enforces cross-portal next and open-redirect protection on public portal', () => {
      const tourist = makeUser();
      expect(postLoginTarget('public', tourist, null)).toBe('/tai-khoan');
      expect(postLoginTarget('public', tourist, '/lang/lang-uoc-le/map')).toBe('/lang/lang-uoc-le/map');
      expect(postLoginTarget('public', tourist, '//evil.example')).toBe('/tai-khoan');
      expect(postLoginTarget('public', tourist, '/\\evil.example')).toBe('/tai-khoan');
      expect(postLoginTarget('public', tourist, 'javascript:alert(1)')).toBe('/tai-khoan');
      expect(postLoginTarget('public', tourist, '/admin/users')).toBe('/tai-khoan');
      expect(postLoginTarget('public', tourist, '/admin')).toBe('/tai-khoan');
      expect(postLoginTarget('public', tourist, '/quan-ly/to-chuc')).toBe('/tai-khoan');

      const editor = makeAdminUser('DATA_EDITOR', 'village');
      expect(postLoginTarget('public', editor, '/admin/resources')).toBe('/admin/resources');
      expect(postLoginTarget('public', editor, '/admin/users')).toBe('/tai-khoan');

      const govWithJur = makeUser({
        roles: ['ROLE_GOV_OFFICER'],
        jurisdiction: [{ id: 'v-1', name: 'Làng Ước Lễ', slug: 'lang-uoc-le' }],
        permissions: ['profile.V@own', 'tenant.V@village'],
      });
      expect(postLoginTarget('public', govWithJur, '/quan-ly/to-chuc')).toBe('/quan-ly/to-chuc');
    });
  });

  describe('resolveExpiryLoginPath', () => {
    it('routes /admin* to /admin/login and everything else to /dang-nhap', () => {
      expect(resolveExpiryLoginPath('/admin')).toBe('/admin/login');
      expect(resolveExpiryLoginPath('/admin/users')).toBe('/admin/login');
      expect(resolveExpiryLoginPath('/admin/surveys/123?tab=review')).toBe('/admin/login');
      expect(resolveExpiryLoginPath('/tai-khoan')).toBe('/dang-nhap');
      expect(resolveExpiryLoginPath('/quan-ly/to-chuc')).toBe('/dang-nhap');
      expect(resolveExpiryLoginPath('/')).toBe('/dang-nhap');
    });

    it('identifies bearer-only IAM staff paths so legacy key is never offered for them', () => {
      expect(isBearerOnlyStaffPath('/admin/users')).toBe(true);
      expect(isBearerOnlyStaffPath('/admin/users/u-123?tab=grants')).toBe(true);
      expect(isBearerOnlyStaffPath('/admin/tenants')).toBe(true);
      expect(isBearerOnlyStaffPath('/admin/roles')).toBe(true);
      expect(isBearerOnlyStaffPath('/admin/audit')).toBe(true);
      expect(isBearerOnlyStaffPath('/quan-ly/to-chuc')).toBe(true);
      expect(isBearerOnlyStaffPath('/admin')).toBe(false);
      expect(isBearerOnlyStaffPath('/admin/resources')).toBe(false);
      expect(isBearerOnlyStaffPath('/admin/surveys')).toBe(false);
    });
  });

  describe('logout & account switching clears cached user/permission state', () => {
    it('clears previous staff user and menus on logout before switching to a tourist account', () => {
      const owner = makeAdminUser('OWNER', 'global', {
        id: 'owner-id',
        fullName: 'Chủ Sở Hữu Cũ',
        email: 'owner@example.local',
      });
      const tourist = makeUser({
        id: 'tourist-id',
        fullName: 'Du Khách Mới',
        email: 'tourist@example.local',
      });

      const observedUsers: Array<string | null> = [];
      const unsubscribe = subscribeAuthState(({ user }) => {
        observedUsers.push(user ? user.fullName : null);
      });

      try {
        updateInMemoryUser(owner);
        expect(getCurrentAuthUser()?.fullName).toBe('Chủ Sở Hữu Cũ');
        expect(isStaff(getCurrentAuthUser())).toBe(true);
        expect(staffSections(getCurrentAuthUser()).length).toBeGreaterThan(10);

        // Logout clears all cached user/permission state
        clearInMemoryAuth('logout');
        expect(getCurrentAuthUser()).toBeNull();
        expect(isStaff(getCurrentAuthUser())).toBe(false);
        expect(staffSections(getCurrentAuthUser())).toEqual([]);

        // Switch to tourist account -> zero leakage from previous owner session
        updateInMemoryUser(tourist);
        expect(getCurrentAuthUser()?.fullName).toBe('Du Khách Mới');
        expect(getCurrentAuthUser()?.email).toBe('tourist@example.local');
        expect(isStaff(getCurrentAuthUser())).toBe(false);
        expect(staffSections(getCurrentAuthUser())).toEqual([]);
        expect(observedUsers).toEqual(['Chủ Sở Hữu Cũ', null, 'Du Khách Mới']);
      } finally {
        clearInMemoryAuth('logout');
        unsubscribe();
      }
    });
  });
});
