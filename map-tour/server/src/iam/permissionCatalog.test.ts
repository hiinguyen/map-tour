import { describe, expect, it } from 'vitest';
import {
  ADMIN_COLUMN_CEILING,
  ADMIN_PROFILE_PERMISSIONS,
  BUSINESS_ROLE_PERMISSIONS,
  LEGACY_ADMIN_KEY_PERMISSIONS,
  SYSTEM_ADMIN_PROFILE_CODES,
  isWithinAdminCeiling,
} from './permissionCatalog.js';

describe('IAM permissionCatalog (ROLE_PERMISSION_MATRIX §1, §3, §4)', () => {
  it('enforces business-role invariants (§3): no admin/iam permissions on business roles and no non-public permissions on ROLE_GOV_OFFICER', () => {
    for (const [role, perms] of Object.entries(BUSINESS_ROLE_PERMISSIONS)) {
      for (const perm of perms) {
        expect(perm, `${role} must not hold iam_*`).not.toMatch(/^iam_/);
        expect(perm, `${role} must not hold tenant.A`).not.toMatch(/^tenant\.A/);
        expect(perm, `${role} must not hold audit.V`).not.toMatch(/^audit\./);
        expect(perm, `${role} must not hold config.*`).not.toMatch(/^config\./);
      }
    }

    // ROLE_GOV_OFFICER: only own profile (no '*' / non-public permissions — OI-11 open)
    expect(BUSINESS_ROLE_PERMISSIONS.ROLE_GOV_OFFICER).toEqual([
      'profile.V@own',
      'profile.C@own',
      'profile.U@own',
    ]);

    // ROLE_TOUR_OPERATOR has no account-bound contribution permission (empty cell in SRS Ch.8)
    expect(BUSINESS_ROLE_PERMISSIONS.ROLE_TOUR_OPERATOR).not.toContain('contribution.V@own');
    expect(BUSINESS_ROLE_PERMISSIONS.ROLE_TOUR_OPERATOR).not.toContain('contribution.C');
    expect(BUSINESS_ROLE_PERMISSIONS.ROLE_TOUR_OPERATOR).toContain('tenant.V@tenant');
    expect(BUSINESS_ROLE_PERMISSIONS.ROLE_TOUR_OPERATOR).toContain('tenant.U@tenant');

    // Tourist, Resident, Merchant have own contribution view/create
    for (const role of ['ROLE_TOURIST', 'ROLE_RESIDENT', 'ROLE_MERCHANT'] as const) {
      expect(BUSINESS_ROLE_PERMISSIONS[role]).toContain('profile.V@own');
      expect(BUSINESS_ROLE_PERMISSIONS[role]).toContain('contribution.C');
      expect(BUSINESS_ROLE_PERMISSIONS[role]).toContain('contribution.V@own');
    }
    expect(BUSINESS_ROLE_PERMISSIONS.ROLE_MERCHANT).toContain('tenant.V@tenant');
    expect(BUSINESS_ROLE_PERMISSIONS.ROLE_MERCHANT).toContain('tenant.U@tenant');
    expect(BUSINESS_ROLE_PERMISSIONS.ROLE_RESIDENT).not.toContain('store.C');
    expect(BUSINESS_ROLE_PERMISSIONS.ROLE_RESIDENT).not.toContain('product.C');
  });

  it('enforces exact system admin profile permissions (§4) and separation of duties', () => {
    expect(SYSTEM_ADMIN_PROFILE_CODES).toEqual([
      'OWNER',
      'SYSTEM_ADMIN',
      'CONTENT_MODERATOR',
      'DATA_EDITOR',
      'DATA_AI_OPERATOR',
    ]);

    expect(ADMIN_PROFILE_PERMISSIONS.OWNER).toHaveLength(46);
    expect(ADMIN_PROFILE_PERMISSIONS.SYSTEM_ADMIN).toHaveLength(21);
    expect(ADMIN_PROFILE_PERMISSIONS.CONTENT_MODERATOR).toHaveLength(9);
    expect(ADMIN_PROFILE_PERMISSIONS.DATA_EDITOR).toHaveLength(14);
    expect(ADMIN_PROFILE_PERMISSIONS.DATA_AI_OPERATOR).toHaveLength(6);

    // DATA_EDITOR: NO .A (approve) and NO .P (publish)
    for (const perm of ADMIN_PROFILE_PERMISSIONS.DATA_EDITOR) {
      expect(perm, `DATA_EDITOR must not hold ${perm}`).not.toMatch(/\.(A|P)$/);
    }
    expect(ADMIN_PROFILE_PERMISSIONS.DATA_EDITOR).toContain('resource.E');
    expect(ADMIN_PROFILE_PERMISSIONS.DATA_EDITOR).toContain('contribution.U');

    // CONTENT_MODERATOR: view + approve only (no create/update)
    for (const perm of ADMIN_PROFILE_PERMISSIONS.CONTENT_MODERATOR) {
      expect(perm, `CONTENT_MODERATOR must not hold ${perm}`).not.toMatch(/\.(C|U|E|P)$/);
    }
    expect(ADMIN_PROFILE_PERMISSIONS.CONTENT_MODERATOR).toContain('contribution.A');
    expect(ADMIN_PROFILE_PERMISSIONS.CONTENT_MODERATOR).toContain('resource.A');

    // SYSTEM_ADMIN: cannot grant admin profiles or modify admin accounts
    expect(ADMIN_PROFILE_PERMISSIONS.SYSTEM_ADMIN).not.toContain('iam_grant.C');
    expect(ADMIN_PROFILE_PERMISSIONS.SYSTEM_ADMIN).not.toContain('iam_grant.U');
    expect(ADMIN_PROFILE_PERMISSIONS.SYSTEM_ADMIN).not.toContain('iam_profile.C');
    expect(ADMIN_PROFILE_PERMISSIONS.SYSTEM_ADMIN).not.toContain('iam_profile.U');
    expect(ADMIN_PROFILE_PERMISSIONS.SYSTEM_ADMIN).not.toContain('iam_user.U_admin');
    expect(ADMIN_PROFILE_PERMISSIONS.SYSTEM_ADMIN).toContain('iam_user.V');
    expect(ADMIN_PROFILE_PERMISSIONS.SYSTEM_ADMIN).toContain('iam_user.U');
    expect(ADMIN_PROFILE_PERMISSIONS.SYSTEM_ADMIN).toContain('tenant.A');
    expect(ADMIN_PROFILE_PERMISSIONS.SYSTEM_ADMIN).toContain('audit.V');

    // OWNER: holds iam_grant.C/U and iam_user.U_admin
    expect(ADMIN_PROFILE_PERMISSIONS.OWNER).toContain('iam_grant.C');
    expect(ADMIN_PROFILE_PERMISSIONS.OWNER).toContain('iam_grant.U');
    expect(ADMIN_PROFILE_PERMISSIONS.OWNER).toContain('iam_user.U_admin');
  });

  it('enforces SRS Ch.8 Admin-column ceiling (§1 + AD-02/AD-03 + IAM technical perms)', () => {
    for (const code of SYSTEM_ADMIN_PROFILE_CODES) {
      expect(
        isWithinAdminCeiling(ADMIN_PROFILE_PERMISSIONS[code]),
        `System profile ${code} must stay within Admin ceiling`,
      ).toBe(true);
    }
    expect(isWithinAdminCeiling(LEGACY_ADMIN_KEY_PERMISSIONS)).toBe(true);
    expect(ADMIN_COLUMN_CEILING.has('contribution.U')).toBe(true); // AD-02
    expect(ADMIN_COLUMN_CEILING.has('resource.E')).toBe(true); // AD-03

    // Permissions outside SRS Ch.8 Admin column MUST fail ceiling check
    for (const forbidden of [
      'booking.C',
      'booking.U',
      'payment.C',
      'payment.U',
      'review.C',
      'review.U',
      'contribution.C',
      'profile.C',
      'village.P',
      'tour.P',
      'unknown.X',
    ]) {
      expect(isWithinAdminCeiling([forbidden]), `${forbidden} must exceed Admin ceiling`).toBe(
        false,
      );
    }
  });

  it('restricts legacy shared-key permission set to DATA_EDITOR ∪ CONTENT_MODERATOR ∪ category.C/U with no IAM/tenant/audit/config perms', () => {
    for (const perm of LEGACY_ADMIN_KEY_PERMISSIONS) {
      expect(perm).not.toMatch(/^iam_/);
      expect(perm).not.toMatch(/^tenant\./);
      expect(perm).not.toMatch(/^audit\./);
      expect(perm).not.toMatch(/^config\./);
    }

    const expected = Array.from(
      new Set([
        ...ADMIN_PROFILE_PERMISSIONS.DATA_EDITOR,
        ...ADMIN_PROFILE_PERMISSIONS.CONTENT_MODERATOR,
        'category.C',
        'category.U',
      ]),
    ).sort();
    expect(LEGACY_ADMIN_KEY_PERMISSIONS).toEqual(expected);
  });
});
