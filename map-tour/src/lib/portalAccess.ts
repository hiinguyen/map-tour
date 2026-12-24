import type { AuthUser } from './auth';
import { DEFAULT_POST_LOGIN_PATH, sanitizeNextPath } from './safeRedirect';

export const STAFF_DASHBOARD_PATH = '/admin';
export const STAFF_LOGIN_PATH = '/admin/login';
export const PUBLIC_LOGIN_PATH = '/dang-nhap';
export const MFA_ENROLLMENT_PATH = '/tai-khoan/bao-mat';

export const STAFF_NOT_AUTHORIZED_MESSAGE =
  'Tài khoản này không có quyền truy cập khu vực quản lý.';
export const GOV_NO_JURISDICTION_MESSAGE = 'Bạn chưa được phân công phạm vi quản lý.';
export const NO_IMPLEMENTED_FEATURES_MESSAGE =
  'Chưa có chức năng nào được triển khai cho hồ sơ quyền của bạn.';

export type PortalKind = 'public' | 'staff';

export type StaffSectionGroup =
  | 'Kiểm duyệt'
  | 'Dữ liệu & tài nguyên'
  | 'Danh mục'
  | 'Nhập–xuất'
  | 'Tài khoản & phân quyền'
  | 'Nhật ký'
  | 'Quản lý địa bàn';

export const STAFF_SECTION_GROUPS: readonly StaffSectionGroup[] = [
  'Kiểm duyệt',
  'Dữ liệu & tài nguyên',
  'Danh mục',
  'Nhập–xuất',
  'Tài khoản & phân quyền',
  'Nhật ký',
  'Quản lý địa bàn',
] as const;

export interface StaffSection {
  key: string;
  label: string;
  path: string;
  group: StaffSectionGroup;
  description: string;
}

export interface PublicSection {
  key: string;
  label: string;
  path: string;
}

interface StaffSectionDef extends StaffSection {
  /** Admin permission codes (OR semantics — any matching permission grants access). */
  permissions?: readonly string[];
  requireGlobal?: boolean;
  /** True for GOV jurisdiction-only section (`/quan-ly/to-chuc`). */
  govJurisdictionOnly?: boolean;
  /** True if accessible via transitional legacy shared admin key. */
  legacyVisible: boolean;
}

/**
 * Single source of truth for every staff/admin section, its Vietnamese label,
 * route path, dashboard group, and exact permission requirement (matching each
 * page's `AdminKeyGate` / `ResourceAdminGate` props).
 */
export const STAFF_SECTION_CATALOG: readonly StaffSectionDef[] = [
  {
    key: 'surveys',
    label: 'Hồ sơ người dân gửi',
    path: '/admin/surveys',
    group: 'Kiểm duyệt',
    description: 'Tiếp nhận, rà soát và xét duyệt hồ sơ đóng góp từ cộng đồng.',
    permissions: ['contribution.V'],
    legacyVisible: true,
  },
  {
    key: 'resources',
    label: 'Quản lý tài nguyên',
    path: '/admin/resources',
    group: 'Dữ liệu & tài nguyên',
    description: 'Tra cứu, biên tập và xác minh danh mục tài nguyên du lịch.',
    permissions: ['resource.V'],
    legacyVisible: true,
  },
  {
    key: 'villages',
    label: 'Làng',
    path: '/admin/villages',
    group: 'Dữ liệu & tài nguyên',
    description: 'Cập nhật thông tin tổng quan và ảnh bìa các làng nghề.',
    permissions: ['village.U'],
    legacyVisible: true,
  },
  {
    key: 'sites',
    label: 'Điểm tham quan',
    path: '/admin/sites',
    group: 'Dữ liệu & tài nguyên',
    description: 'Quản lý thông tin, toạ độ, ranh giới và hình ảnh điểm tham quan.',
    permissions: ['village.V'],
    legacyVisible: true,
  },
  {
    key: 'heritage-buildings',
    label: 'Công trình di sản',
    path: '/admin/heritage-buildings',
    group: 'Dữ liệu & tài nguyên',
    description: 'Cập nhật hồ sơ kỹ thuật và thư viện ảnh công trình di sản.',
    permissions: ['village.V'],
    legacyVisible: true,
  },
  {
    key: 'data',
    label: 'Dữ liệu khác',
    path: '/admin/data',
    group: 'Dữ liệu & tài nguyên',
    description: 'Chỉnh sửa lịch sử, mỹ thuật, di sản phi vật thể, sản phẩm và thư viện ảnh.',
    permissions: ['resource.V'],
    requireGlobal: true,
    legacyVisible: true,
  },
  {
    key: 'resource-categories',
    label: 'Danh mục tài nguyên',
    path: '/admin/resource-categories',
    group: 'Danh mục',
    description: 'Quản lý cây phân loại tài nguyên du lịch dùng chung.',
    permissions: ['category.V'],
    requireGlobal: true,
    legacyVisible: true,
  },
  {
    key: 'api-catalog',
    label: 'Danh mục API',
    path: '/admin/api-catalog',
    group: 'Danh mục',
    description: 'Tra cứu tài liệu kỹ thuật và danh sách giao diện lập trình.',
    permissions: ['api_catalog.V'],
    legacyVisible: true,
  },
  {
    key: 'import',
    label: 'Nhập dữ liệu Excel',
    path: '/admin/import',
    group: 'Nhập–xuất',
    description: 'Nhập dữ liệu khảo sát tổng thể làng nghề từ tệp Excel.',
    permissions: ['village.C'],
    requireGlobal: true,
    legacyVisible: true,
  },
  {
    key: 'kml',
    label: 'Nhập KML/KMZ',
    path: '/admin/kml',
    group: 'Nhập–xuất',
    description: 'Nhập ranh giới khuôn viên địa danh từ tệp bản đồ KML/KMZ.',
    permissions: ['village.U'],
    requireGlobal: true,
    legacyVisible: true,
  },
  {
    key: 'resource-import',
    label: 'Nhập tài nguyên',
    path: '/admin/resource-import',
    group: 'Nhập–xuất',
    description: 'Kiểm tra và nhập hàng loạt tài nguyên du lịch từ Excel, XML hoặc JSON.',
    permissions: ['resource.C'],
    requireGlobal: true,
    legacyVisible: true,
  },
  {
    key: 'resource-export',
    label: 'Xuất tài nguyên',
    path: '/admin/resource-export',
    group: 'Nhập–xuất',
    description: 'Lọc và xuất danh sách tài nguyên du lịch ra tệp Excel.',
    permissions: ['resource.E'],
    legacyVisible: true,
  },
  {
    key: 'resource-templates',
    label: 'Mẫu Excel',
    path: '/admin/resource-templates',
    group: 'Nhập–xuất',
    description: 'Tải biểu mẫu Excel chuẩn theo nhóm và danh mục tài nguyên.',
    permissions: ['resource.V'],
    legacyVisible: true,
  },
  {
    key: 'users',
    label: 'Người dùng và phân quyền',
    path: '/admin/users',
    group: 'Tài khoản & phân quyền',
    description: 'Quản lý tài khoản, vai trò nghiệp vụ, phạm vi địa bàn và quyền quản trị.',
    permissions: ['iam_user.V'],
    requireGlobal: true,
    legacyVisible: false,
  },
  {
    key: 'tenants',
    label: 'Tổ chức & đối tác',
    path: '/admin/tenants',
    group: 'Tài khoản & phân quyền',
    description: 'Xét duyệt hồ sơ hộ kinh doanh, đơn vị lữ hành và quản lý thành viên.',
    permissions: ['tenant.V'],
    requireGlobal: true,
    legacyVisible: false,
  },
  {
    key: 'roles',
    label: 'Vai trò & hồ sơ quyền',
    path: '/admin/roles',
    group: 'Tài khoản & phân quyền',
    description: 'Xem danh mục vai trò nghiệp vụ và cấu hình hồ sơ quyền quản trị.',
    permissions: ['iam_role.V', 'iam_profile.V'],
    requireGlobal: true,
    legacyVisible: false,
  },
  {
    key: 'audit',
    label: 'Nhật ký quản trị',
    path: '/admin/audit',
    group: 'Nhật ký',
    description: 'Tra cứu lịch sử thao tác xác thực, phân quyền và quản trị hệ thống.',
    permissions: ['audit.V'],
    requireGlobal: true,
    legacyVisible: false,
  },
  {
    key: 'gov-tenants',
    label: 'Tổ chức thuộc phạm vi quản lý',
    path: '/quan-ly/to-chuc',
    group: 'Quản lý địa bàn',
    description: 'Xem danh sách tổ chức đang hoạt động thuộc các làng được phân công.',
    govJurisdictionOnly: true,
    legacyVisible: false,
  },
];

/**
 * Checks whether a permission list satisfies `code`.
 * - If `code` includes `@` (e.g. `profile.V@own`, `resource.V@global`), checks exact membership.
 * - Otherwise (e.g. `resource.V`), matches `${code}@global` (or `${code}@village` unless
 *   `requireGlobal` is true) so business-role `@own`/`@tenant` permissions never masquerade
 *   as admin permissions.
 */
export function hasScopedPermission(
  permissions: readonly string[],
  code: string,
  options?: { requireGlobal?: boolean },
): boolean {
  if (code.includes('@')) {
    return permissions.includes(code);
  }
  if (permissions.includes(`${code}@global`)) {
    return true;
  }
  if (!options?.requireGlobal && permissions.includes(`${code}@village`)) {
    return true;
  }
  return permissions.includes(code);
}

/**
 * True when the server-provided `/auth/me` user holds any effective admin profile or
 * admin-scoped permission on this session. Never trusts email, display name, URL params,
 * or client-only flags.
 */
export function hasEffectiveAdminPermission(user: AuthUser | null): boolean {
  if (!user || user.mfaEnrollmentRequired) return false;
  if (user.adminProfiles.length > 0) return true;
  return user.permissions.some(
    (perm) => perm.endsWith('@global') || (perm.endsWith('@village') && perm !== 'tenant.V@village'),
  );
}

/**
 * True when the user is staff: holds any effective admin permission/profile on this session
 * OR holds `ROLE_GOV_OFFICER`.
 */
export function isStaff(user: AuthUser | null): boolean {
  if (!user) return false;
  return hasEffectiveAdminPermission(user) || user.roles.includes('ROLE_GOV_OFFICER');
}

function toPublicSectionDto(def: StaffSectionDef): StaffSection {
  return {
    key: def.key,
    label: def.label,
    path: def.path,
    group: def.group,
    description: def.description,
  };
}

/**
 * Ordered list of real staff/admin sections the user is allowed to open,
 * computed strictly from server-provided `permissions`, `roles`, and `jurisdiction`.
 */
export function staffSections(user: AuthUser | null): StaffSection[] {
  if (!user) return [];

  const isGovWithJurisdiction =
    user.roles.includes('ROLE_GOV_OFFICER') &&
    Array.isArray(user.jurisdiction) &&
    user.jurisdiction.length > 0;

  const canUseAdminPerms = !user.mfaEnrollmentRequired;

  const result: StaffSection[] = [];
  for (const def of STAFF_SECTION_CATALOG) {
    if (def.govJurisdictionOnly) {
      if (isGovWithJurisdiction) {
        result.push(toPublicSectionDto(def));
      }
      continue;
    }
    if (!canUseAdminPerms || !def.permissions || def.permissions.length === 0) {
      continue;
    }
    const allowed = def.permissions.some((code) =>
      hasScopedPermission(user.permissions, code, { requireGlobal: def.requireGlobal }),
    );
    if (allowed) {
      result.push(toPublicSectionDto(def));
    }
  }
  return result;
}

/**
 * Staff sections visible in transitional legacy shared-key mode (from the same single catalog).
 */
export function legacyStaffSections(): StaffSection[] {
  return STAFF_SECTION_CATALOG.filter((def) => def.legacyVisible).map(toPublicSectionDto);
}

/**
 * Personal-area sections for an authenticated user.
 * Includes "Tổ chức của tôi" only when the user has at least one tenant membership.
 * Merchant / tour-operator commercial features do not exist, so nothing extra is shown.
 */
export function publicSections(user: AuthUser | null): PublicSection[] {
  if (!user) return [];

  const items: PublicSection[] = [
    { key: 'profile', label: 'Hồ sơ', path: '/tai-khoan' },
    { key: 'security', label: 'Bảo mật', path: '/tai-khoan/bao-mat' },
    { key: 'password', label: 'Đổi mật khẩu', path: '/tai-khoan?tab=password' },
    { key: 'sessions', label: 'Phiên đăng nhập', path: '/tai-khoan?tab=sessions' },
    { key: 'contributions', label: 'Đóng góp của tôi', path: '/tai-khoan?tab=contributions' },
  ];

  if (Array.isArray(user.tenants) && user.tenants.length > 0) {
    items.push({ key: 'tenants', label: 'Tổ chức của tôi', path: '/tai-khoan?tab=tenants' });
  }

  return items;
}

function stripQueryAndHash(rawPath: string): string {
  const pathOnly = rawPath.split(/[?#]/, 1)[0];
  if (pathOnly.length > 1 && pathOnly.endsWith('/')) {
    return pathOnly.slice(0, -1);
  }
  return pathOnly;
}

function isStaffAreaPath(pathOnly: string): boolean {
  return (
    pathOnly === STAFF_DASHBOARD_PATH ||
    pathOnly.startsWith(`${STAFF_DASHBOARD_PATH}/`) ||
    pathOnly === '/quan-ly/to-chuc'
  );
}

/**
 * Checks whether `user` is allowed to open a specific staff/admin route path
 * (including parameterized detail/create routes).
 */
export function canAccessStaffPath(user: AuthUser | null, rawPath: string): boolean {
  if (!user || user.mfaEnrollmentRequired) return false;
  const pathOnly = stripQueryAndHash(rawPath);

  if (pathOnly === STAFF_DASHBOARD_PATH) {
    return isStaff(user);
  }

  if (pathOnly === '/admin/resources/new') {
    return hasScopedPermission(user.permissions, 'resource.C');
  }

  const allowedSections = staffSections(user);
  const allowedKeys = new Set(allowedSections.map((s) => s.key));

  if (pathOnly.startsWith('/admin/surveys/')) {
    return allowedKeys.has('surveys');
  }
  if (pathOnly.startsWith('/admin/resources/')) {
    return allowedKeys.has('resources');
  }
  if (pathOnly.startsWith('/admin/users/')) {
    return allowedKeys.has('users');
  }

  return allowedSections.some((section) => section.path === pathOnly);
}

/**
 * Computes the safe post-login redirect target for either portal (`public` or `staff`),
 * always sanitizing `next` through `sanitizeNextPath`.
 *
 * Returns `null` when a non-staff user logs in via the staff portal (`/admin/login`),
 * signalling that the UI must stay on `/admin/login` and show the not-authorized panel.
 */
export function postLoginTarget(
  portal: PortalKind,
  user: AuthUser,
  next?: string | null,
): string | null {
  if (user.mfaEnrollmentRequired) {
    return MFA_ENROLLMENT_PATH;
  }

  if (portal === 'staff') {
    if (!isStaff(user)) {
      return null;
    }
    const safeNext = sanitizeNextPath(next, STAFF_DASHBOARD_PATH);
    const pathOnly = stripQueryAndHash(safeNext);
    if (isStaffAreaPath(pathOnly) && canAccessStaffPath(user, safeNext)) {
      return safeNext;
    }
    return STAFF_DASHBOARD_PATH;
  }

  // Public portal
  const safeNext = sanitizeNextPath(next, DEFAULT_POST_LOGIN_PATH);
  const pathOnly = stripQueryAndHash(safeNext);
  if (isStaffAreaPath(pathOnly)) {
    return canAccessStaffPath(user, safeNext) ? safeNext : DEFAULT_POST_LOGIN_PATH;
  }
  return safeNext;
}

/**
 * True when `rawPath` is a bearer-only staff/IAM route where the transitional
 * legacy shared admin key is never accepted and must not be offered.
 */
export function isBearerOnlyStaffPath(rawPath: string): boolean {
  const pathOnly = stripQueryAndHash(rawPath);
  if (pathOnly.startsWith('/admin/users/')) {
    return true;
  }
  return STAFF_SECTION_CATALOG.some((def) => !def.legacyVisible && def.path === pathOnly);
}

/**
 * Resolves the login portal destination on `401 session_expired` / `session_revoked`:
 * while on `/admin` or `/admin/*` -> `/admin/login`, elsewhere -> `/dang-nhap`.
 */
export function resolveExpiryLoginPath(pathname: string): string {
  const pathOnly = stripQueryAndHash(pathname);
  if (pathOnly === STAFF_DASHBOARD_PATH || pathOnly.startsWith(`${STAFF_DASHBOARD_PATH}/`)) {
    return STAFF_LOGIN_PATH;
  }
  return PUBLIC_LOGIN_PATH;
}
