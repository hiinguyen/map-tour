/**
 * Single source of truth for IAM objects, actions, permission codes,
 * business-role permissions (ROLE_PERMISSION_MATRIX §3),
 * system admin profiles (ROLE_PERMISSION_MATRIX §4 — synced with migrations 022 & 023),
 * legacy shared-key permissions (§4), and the SRS Ch.8 Admin-column ceiling (§1).
 */

export const PERMISSION_OBJECTS = [
  'profile',
  'village',
  'resource',
  'contribution',
  'media',
  'store',
  'product',
  'service',
  'tour',
  'booking',
  'payment',
  'review',
  'forecast',
  'assessment',
  'txn_report',
  'dataset',
  'ai_model',
  'config',
  'category',
  'tenant',
  'iam_user',
  'iam_role',
  'iam_grant',
  'iam_profile',
  'audit',
  'api_catalog',
] as const;

export type PermissionObject = (typeof PERMISSION_OBJECTS)[number];

export const PERMISSION_ACTIONS = ['V', 'C', 'U', 'A', 'P', 'E', 'U_admin'] as const;
export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];

export type ScopeModifier =
  | 'public'
  | 'own'
  | 'provider'
  | 'related'
  | 'tenant'
  | 'village'
  | 'global';

export type SystemAdminProfileCode =
  | 'OWNER'
  | 'SYSTEM_ADMIN'
  | 'CONTENT_MODERATOR'
  | 'DATA_EDITOR'
  | 'DATA_AI_OPERATOR';

export const SYSTEM_ADMIN_PROFILE_CODES: readonly SystemAdminProfileCode[] = [
  'OWNER',
  'SYSTEM_ADMIN',
  'CONTENT_MODERATOR',
  'DATA_EDITOR',
  'DATA_AI_OPERATOR',
] as const;

export type BusinessRoleKey =
  | 'ANONYMOUS'
  | 'ROLE_TOURIST'
  | 'ROLE_RESIDENT'
  | 'ROLE_MERCHANT'
  | 'ROLE_TOUR_OPERATOR'
  | 'ROLE_GOV_OFFICER';

/**
 * Business-role permissions currently enforced in Map-Tour (ROLE_PERMISSION_MATRIX §3).
 * Note:
 * - No business role holds any iam_*, tenant.A, audit.V, or config.* permission.
 * - ROLE_GOV_OFFICER base permissions cover public read + own profile; officers with >= 1
 *   assigned jurisdiction village dynamically receive `tenant.V@village` (OI-11, FR-QL-09).
 * - ROLE_MERCHANT / ROLE_TOUR_OPERATOR tenant.U@tenant applies only to owner/manager memberships.
 */
export const BUSINESS_ROLE_PERMISSIONS: Readonly<Record<BusinessRoleKey, readonly string[]>> = {
  ANONYMOUS: [
    'village.V@public',
    'resource.V@public',
    'media.V@public',
    'contribution.C',
  ],
  ROLE_TOURIST: [
    'profile.V@own',
    'profile.C@own',
    'profile.U@own',
    'contribution.C',
    'contribution.V@own',
  ],
  ROLE_RESIDENT: [
    'profile.V@own',
    'profile.C@own',
    'profile.U@own',
    'contribution.C',
    'contribution.V@own',
  ],
  ROLE_MERCHANT: [
    'profile.V@own',
    'profile.C@own',
    'profile.U@own',
    'contribution.C',
    'contribution.V@own',
    'tenant.V@tenant',
    'tenant.U@tenant',
  ],
  ROLE_TOUR_OPERATOR: [
    'profile.V@own',
    'profile.C@own',
    'profile.U@own',
    'tenant.V@tenant',
    'tenant.U@tenant',
  ],
  ROLE_GOV_OFFICER: [
    'profile.V@own',
    'profile.C@own',
    'profile.U@own',
  ],
};

/**
 * Additional permission granted dynamically to ROLE_GOV_OFFICER ONLY when the officer
 * holds >= 1 assigned jurisdiction village in `user_roles.scope_village_ids` (OI-11, FR-QL-09).
 * Officers with an empty jurisdiction list keep public-only access.
 */
export const GOV_OFFICER_JURISDICTION_PERMISSIONS: readonly string[] = [
  'tenant.V@village',
] as const;

/**
 * Future ROLE_GOV_OFFICER permissions declared in the catalog for documentation only (OI-11).
 * These have NO endpoints yet and MUST NOT be granted to any principal.
 */
export const GOV_OFFICER_DECLARED_FUTURE_PERMISSIONS: readonly string[] = [
  'assessment.V@village',
  'txn_report.V@village',
  'forecast.V@village',
] as const;

/**
 * Exact permission sets for the 5 system admin profiles (ROLE_PERMISSION_MATRIX §4 + AD-02/AD-03).
 * Must remain 1:1 identical with the effective seed after migrations 022 + 023.
 */
export const ADMIN_PROFILE_PERMISSIONS: Readonly<
  Record<SystemAdminProfileCode, readonly string[]>
> = {
  OWNER: [
    'village.V',
    'village.C',
    'village.U',
    'village.A',
    'resource.V',
    'resource.C',
    'resource.U',
    'resource.A',
    'resource.P',
    'resource.E',
    'media.V',
    'media.C',
    'media.U',
    'media.A',
    'media.P',
    'contribution.V',
    'contribution.U',
    'contribution.A',
    'category.V',
    'category.C',
    'category.U',
    'iam_user.V',
    'iam_user.U',
    'iam_user.U_admin',
    'iam_role.V',
    'iam_role.U',
    'iam_grant.V',
    'iam_grant.C',
    'iam_grant.U',
    'iam_profile.V',
    'iam_profile.C',
    'iam_profile.U',
    'tenant.V',
    'tenant.A',
    'tenant.U',
    'audit.V',
    'config.V',
    'config.C',
    'config.U',
    'api_catalog.V',
    'dataset.V',
    'dataset.C',
    'dataset.U',
    'ai_model.V',
    'ai_model.C',
    'ai_model.U',
  ],
  SYSTEM_ADMIN: [
    'village.V',
    'resource.V',
    'media.V',
    'contribution.V',
    'category.V',
    'category.C',
    'category.U',
    'iam_user.V',
    'iam_user.U',
    'iam_role.V',
    'iam_role.U',
    'iam_grant.V',
    'iam_profile.V',
    'tenant.V',
    'tenant.A',
    'tenant.U',
    'audit.V',
    'config.V',
    'config.C',
    'config.U',
    'api_catalog.V',
  ],
  CONTENT_MODERATOR: [
    'village.V',
    'resource.V',
    'resource.A',
    'media.V',
    'media.A',
    'contribution.V',
    'contribution.U',
    'contribution.A',
    'category.V',
    'api_catalog.V',
  ],
  DATA_EDITOR: [
    'village.V',
    'village.C',
    'village.U',
    'resource.V',
    'resource.C',
    'resource.U',
    'resource.E',
    'media.V',
    'media.C',
    'media.U',
    'contribution.V',
    'category.V',
    'api_catalog.V',
  ],
  DATA_AI_OPERATOR: [
    'dataset.V',
    'dataset.C',
    'dataset.U',
    'ai_model.V',
    'ai_model.C',
    'ai_model.U',
  ],
};

/**
 * Transitional shared-key permission set (ROLE_PERMISSION_MATRIX §4 last paragraph):
 * DATA_EDITOR ∪ CONTENT_MODERATOR ∪ { category.C, category.U } @global.
 * Explicitly excludes all iam_*, tenant.*, audit.*, and config.* permissions.
 */
export const LEGACY_ADMIN_KEY_PERMISSIONS: readonly string[] = Array.from(
  new Set([
    ...ADMIN_PROFILE_PERMISSIONS.DATA_EDITOR,
    ...ADMIN_PROFILE_PERMISSIONS.CONTENT_MODERATOR,
    'category.C',
    'category.U',
  ]),
).sort();

/**
 * SRS Ch.8 Admin column + IAM technical permissions + AD-02 (`contribution.U`) + AD-03 (`resource.E`).
 * Custom admin profiles created by OWNER MUST remain a subset of this ceiling.
 */
export const ADMIN_COLUMN_CEILING: ReadonlySet<string> = new Set([
  // SRS Ch.8 Admin column (business objects)
  'profile.V',
  'profile.U',
  'village.V',
  'village.C',
  'village.U',
  'village.A',
  'resource.V',
  'resource.C',
  'resource.U',
  'resource.A',
  'resource.P',
  'resource.E', // AD-03
  'contribution.V',
  'contribution.U', // AD-02
  'contribution.A',
  'media.V',
  'media.C',
  'media.U',
  'media.A',
  'media.P',
  'store.V',
  'store.C',
  'store.U',
  'store.A',
  'product.V',
  'product.C',
  'product.U',
  'product.A',
  'service.V',
  'service.C',
  'service.U',
  'service.A',
  'tour.V',
  'tour.C',
  'tour.U',
  'tour.A',
  'booking.V',
  'payment.V',
  'review.V',
  'review.A',
  'forecast.V',
  'assessment.V',
  'txn_report.V',
  'txn_report.E',
  'dataset.V',
  'dataset.C',
  'dataset.U',
  'ai_model.V',
  'ai_model.C',
  'ai_model.U',
  'config.V',
  'config.C',
  'config.U',
  // Derived / IAM technical permissions (ROLE_PERMISSION_MATRIX §2 & §4)
  'category.V',
  'category.C',
  'category.U',
  'tenant.V',
  'tenant.A',
  'tenant.U',
  'iam_user.V',
  'iam_user.U',
  'iam_user.U_admin',
  'iam_role.V',
  'iam_role.U',
  'iam_grant.V',
  'iam_grant.C',
  'iam_grant.U',
  'iam_profile.V',
  'iam_profile.C',
  'iam_profile.U',
  'audit.V',
  'api_catalog.V',
]);

export function isWithinAdminCeiling(perms: Iterable<string>): boolean {
  for (const perm of perms) {
    if (typeof perm !== 'string' || !ADMIN_COLUMN_CEILING.has(perm)) {
      return false;
    }
  }
  return true;
}
