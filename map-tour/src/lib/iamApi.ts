import {
  iamFetch,
  parseIamApiError,
  updateInMemoryUser,
  type AdminScopeType,
  type AuthUser,
  type TenantKind,
  type TenantMemberRole,
  type TenantStatus,
  type UserStatus,
} from './auth';

const API_BASE_URL = import.meta.env.VITE_API_URL ?? '/api';

// =========================================================================
// DTO Types
// =========================================================================

export interface UserSessionDto {
  id: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface MyContributionDto {
  id: string;
  formKey: string;
  title: string;
  villageName: string;
  status: string;
  submittedAt: string | null;
  updatedAt: string;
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

export interface AdminUserListItem extends AuthUser {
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
    villageIds?: string[];
    verification: string;
    status: string;
    grantedAt: string;
  }>;
  adminGrants: Array<{
    id: string;
    profileCode: string;
    scopeType: AdminScopeType;
    villageIds: string[];
    status: string;
    reason: string | null;
    grantedBy: string | null;
    grantedAt: string;
    revokedAt: string | null;
  }>;
  memberships: Array<{
    tenantId: string;
    kind: TenantKind;
    name: string;
    tenantStatus: TenantStatus;
    memberRole: TenantMemberRole;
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

export interface AuditEventDto {
  id: string;
  occurredAt: string;
  actorUserId: string | null;
  actorKind: string;
  actorLabel: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  outcome: string;
  httpMethod: string | null;
  route: string | null;
  statusCode: number | null;
  correlationId: string | null;
  ip?: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  detail: Record<string, unknown> | null;
}

// =========================================================================
// Self-Service Account APIs (`/api/v1/users/me*`, `/api/v1/tenants*`)
// =========================================================================

export async function updateMyProfile(input: {
  fullName?: string;
  phone?: string | null;
}): Promise<AuthUser> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/me`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { user: AuthUser };
  updateInMemoryUser(data.user);
  return data.user;
}

export async function changeMyPassword(input: {
  currentPassword: string;
  newPassword: string;
}): Promise<{ revokedOtherSessions: number }> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/me/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}

export async function listMySessions(): Promise<UserSessionDto[]> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/me/sessions`);
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { sessions?: UserSessionDto[] };
  return Array.isArray(data.sessions) ? data.sessions : [];
}

export async function revokeMySession(sessionId: string): Promise<void> {
  const res = await iamFetch(
    `${API_BASE_URL}/v1/users/me/sessions/${encodeURIComponent(sessionId)}/revoke`,
    { method: 'POST', credentials: 'include' },
  );
  if (!res.ok) throw await parseIamApiError(res);
}

export async function revokeAllMySessions(): Promise<{ revokedCount: number }> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/me/sessions/revoke-all`, {
    method: 'POST',
    credentials: 'include',
  });
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}

export async function listMyContributions(): Promise<MyContributionDto[]> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/me/contributions`);
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { items?: MyContributionDto[] };
  return Array.isArray(data.items) ? data.items : [];
}

export async function listMyTenants(): Promise<TenantViewDto[]> {
  const res = await iamFetch(`${API_BASE_URL}/v1/tenants/mine`);
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { items?: TenantViewDto[] };
  return Array.isArray(data.items) ? data.items : [];
}

export async function applyTenant(input: {
  kind: TenantKind;
  name: string;
  villageSlug?: string;
  contactPhone?: string;
  contactEmail?: string;
  description?: string;
}): Promise<TenantViewDto> {
  const res = await iamFetch(`${API_BASE_URL}/v1/tenants`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { tenant: TenantViewDto };
  return data.tenant;
}

// =========================================================================
// Admin Users, Business Roles & Grants APIs
// =========================================================================

export async function listAdminUsers(filters: {
  q?: string;
  status?: UserStatus | '';
  role?: string;
  profile?: string;
  tenantId?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ items: AdminUserListItem[]; total: number; page: number; pageSize: number }> {
  const params = new URLSearchParams();
  if (filters.q?.trim()) params.set('q', filters.q.trim());
  if (filters.status) params.set('status', filters.status);
  if (filters.role) params.set('role', filters.role);
  if (filters.profile) params.set('profile', filters.profile);
  if (filters.tenantId) params.set('tenantId', filters.tenantId);
  if (filters.page) params.set('page', String(filters.page));
  if (filters.pageSize) params.set('pageSize', String(filters.pageSize));
  const qs = params.toString() ? `?${params.toString()}` : '';

  const res = await iamFetch(`${API_BASE_URL}/v1/users${qs}`);
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}

export async function getAdminUserDetail(userId: string): Promise<AdminUserDetailDto> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/${encodeURIComponent(userId)}`);
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}

export async function updateAdminUserStatus(
  userId: string,
  input: {
    action: 'lock' | 'unlock' | 'deactivate' | 'reactivate';
    reason?: string;
    revision: number;
  },
): Promise<AdminUserListItem> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/${encodeURIComponent(userId)}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { user: AdminUserListItem };
  return data.user;
}

export async function revokeAdminUserSessions(userId: string): Promise<{ revokedCount: number }> {
  const res = await iamFetch(
    `${API_BASE_URL}/v1/users/${encodeURIComponent(userId)}/sessions/revoke-all`,
    { method: 'POST' },
  );
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}

export interface MfaStatusDto {
  enabled: boolean;
  status: 'none' | 'pending' | 'active';
  required: boolean;
  createdAt: string | null;
  activatedAt: string | null;
  remainingRecoveryCodes: number;
}

export interface GovTenantDto {
  id: string;
  kind: TenantKind;
  name: string;
  village: {
    id: string;
    name: string;
    slug: string;
  };
  status: 'active';
  approvedAt: string | null;
  activeMemberCount: number;
}

export async function getMyMfaStatus(): Promise<MfaStatusDto> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/me/mfa`);
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}

export async function setupMyTotp(
  currentPassword: string,
): Promise<{ otpauthUri: string; secretBase32: string }> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/me/mfa/totp/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword }),
  });
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}

export async function confirmMyTotp(
  code: string,
): Promise<{ recoveryCodes: string[]; user: AuthUser }> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/me/mfa/totp/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { recoveryCodes: string[]; user: AuthUser };
  updateInMemoryUser(data.user);
  return data;
}

export async function regenerateMyRecoveryCodes(
  code: string,
): Promise<{ recoveryCodes: string[] }> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/me/mfa/recovery-codes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}

export async function disableMyMfa(input: {
  currentPassword: string;
  code: string;
}): Promise<{ ok: true }> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/me/mfa/disable`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}

export async function adminResetUserMfa(
  userId: string,
  reason: string,
): Promise<{ ok: true; revokedFactors: number; revokedSessions: number }> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/${encodeURIComponent(userId)}/mfa/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}

export async function updateGovOfficerJurisdiction(
  userId: string,
  input: { villageIds: string[]; reason: string },
): Promise<AuthUser> {
  const res = await iamFetch(
    `${API_BASE_URL}/v1/users/${encodeURIComponent(userId)}/roles/ROLE_GOV_OFFICER/jurisdiction`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { user: AuthUser };
  return data.user;
}

export async function getMyGovJurisdiction(): Promise<
  Array<{ id: string; name: string; slug: string }>
> {
  const res = await iamFetch(`${API_BASE_URL}/v1/gov/jurisdiction`);
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as {
    villages?: Array<{ id: string; name: string; slug: string }>;
  };
  return Array.isArray(data.villages) ? data.villages : [];
}

export async function listGovTenants(filters: {
  villageId?: string;
  kind?: TenantKind | '';
  q?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ items: GovTenantDto[]; total: number; page: number; pageSize: number }> {
  const params = new URLSearchParams();
  if (filters.villageId) params.set('villageId', filters.villageId);
  if (filters.kind) params.set('kind', filters.kind);
  if (filters.q?.trim()) params.set('q', filters.q.trim());
  if (filters.page) params.set('page', String(filters.page));
  if (filters.pageSize) params.set('pageSize', String(filters.pageSize));
  const qs = params.toString() ? `?${params.toString()}` : '';

  const res = await iamFetch(`${API_BASE_URL}/v1/gov/tenants${qs}`);
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}

export async function grantUserBusinessRole(
  userId: string,
  input: {
    role: 'ROLE_TOURIST' | 'ROLE_RESIDENT' | 'ROLE_GOV_OFFICER';
    villageId?: string;
    villageIds?: string[];
    reason?: string;
  },
): Promise<AuthUser> {
  const res = await iamFetch(`${API_BASE_URL}/v1/users/${encodeURIComponent(userId)}/roles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { user: AuthUser };
  return data.user;
}

export async function revokeUserBusinessRole(userId: string, roleCode: string): Promise<AuthUser> {
  const res = await iamFetch(
    `${API_BASE_URL}/v1/users/${encodeURIComponent(userId)}/roles/${encodeURIComponent(roleCode)}/revoke`,
    { method: 'POST' },
  );
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { user: AuthUser };
  return data.user;
}

export async function createUserAdminGrant(
  userId: string,
  input: {
    profileCode: string;
    scopeType: AdminScopeType;
    villageIds?: string[];
    reason?: string;
  },
): Promise<{ grant: Record<string, unknown> }> {
  const res = await iamFetch(
    `${API_BASE_URL}/v1/users/${encodeURIComponent(userId)}/admin-grants`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}

export async function revokeUserAdminGrant(
  userId: string,
  grantId: string,
  reason?: string,
): Promise<void> {
  const res = await iamFetch(
    `${API_BASE_URL}/v1/users/${encodeURIComponent(userId)}/admin-grants/${encodeURIComponent(grantId)}/revoke`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    },
  );
  if (!res.ok) throw await parseIamApiError(res);
}

// =========================================================================
// Roles & Admin Profiles APIs
// =========================================================================

export async function listCanonicalRoles(): Promise<CanonicalRoleDto[]> {
  const res = await iamFetch(`${API_BASE_URL}/v1/roles`);
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { items?: CanonicalRoleDto[] };
  return Array.isArray(data.items) ? data.items : [];
}

export async function listAdminProfiles(): Promise<AdminProfileDto[]> {
  const res = await iamFetch(`${API_BASE_URL}/v1/admin-profiles`);
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { items?: AdminProfileDto[] };
  return Array.isArray(data.items) ? data.items : [];
}

export async function createAdminProfile(input: {
  code: string;
  name: string;
  description: string;
  permissions: string[];
}): Promise<AdminProfileDto> {
  const res = await iamFetch(`${API_BASE_URL}/v1/admin-profiles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { profile: AdminProfileDto };
  return data.profile;
}

export async function updateAdminProfile(
  code: string,
  input: {
    name?: string;
    description?: string;
    permissions?: string[];
    revision?: number;
  },
): Promise<AdminProfileDto> {
  const res = await iamFetch(`${API_BASE_URL}/v1/admin-profiles/${encodeURIComponent(code)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { profile: AdminProfileDto };
  return data.profile;
}

export async function archiveAdminProfile(code: string): Promise<AdminProfileDto> {
  const res = await iamFetch(
    `${API_BASE_URL}/v1/admin-profiles/${encodeURIComponent(code)}/archive`,
    { method: 'POST' },
  );
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { profile: AdminProfileDto };
  return data.profile;
}

export async function restoreAdminProfile(code: string): Promise<AdminProfileDto> {
  const res = await iamFetch(
    `${API_BASE_URL}/v1/admin-profiles/${encodeURIComponent(code)}/restore`,
    { method: 'POST' },
  );
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { profile: AdminProfileDto };
  return data.profile;
}

// =========================================================================
// Tenants & Members APIs
// =========================================================================

export async function listAdminTenants(filters: {
  status?: TenantStatus | '';
  kind?: TenantKind | '';
  q?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ items: TenantAdminViewDto[]; total: number; page: number; pageSize: number }> {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.kind) params.set('kind', filters.kind);
  if (filters.q?.trim()) params.set('q', filters.q.trim());
  if (filters.page) params.set('page', String(filters.page));
  if (filters.pageSize) params.set('pageSize', String(filters.pageSize));
  const qs = params.toString() ? `?${params.toString()}` : '';

  const res = await iamFetch(`${API_BASE_URL}/v1/tenants${qs}`);
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}

export async function decideTenant(
  tenantId: string,
  input: { decision: 'approve' | 'reject' | 'suspend' | 'reactivate'; note?: string },
): Promise<TenantAdminViewDto> {
  const res = await iamFetch(`${API_BASE_URL}/v1/tenants/${encodeURIComponent(tenantId)}/decision`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { tenant: TenantAdminViewDto };
  return data.tenant;
}

export async function listTenantMembers(tenantId: string): Promise<TenantMemberDto[]> {
  const res = await iamFetch(`${API_BASE_URL}/v1/tenants/${encodeURIComponent(tenantId)}/members`);
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { items?: TenantMemberDto[] };
  return Array.isArray(data.items) ? data.items : [];
}

export async function addTenantMember(
  tenantId: string,
  input: { email: string; memberRole: 'manager' | 'collaborator' },
): Promise<TenantMemberDto> {
  const res = await iamFetch(`${API_BASE_URL}/v1/tenants/${encodeURIComponent(tenantId)}/members`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseIamApiError(res);
  const data = (await res.json()) as { member: TenantMemberDto };
  return data.member;
}

export async function revokeTenantMember(tenantId: string, userId: string): Promise<void> {
  const res = await iamFetch(
    `${API_BASE_URL}/v1/tenants/${encodeURIComponent(tenantId)}/members/${encodeURIComponent(userId)}/revoke`,
    { method: 'POST' },
  );
  if (!res.ok) throw await parseIamApiError(res);
}

// =========================================================================
// Audit Query API (`/api/v1/audit-events`, read-only)
// =========================================================================

export async function listAuditEvents(filters: {
  actorUserId?: string;
  action?: string;
  targetType?: string;
  targetId?: string;
  outcome?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ items: AuditEventDto[]; total: number; page: number; pageSize: number }> {
  const params = new URLSearchParams();
  if (filters.actorUserId?.trim()) params.set('actorUserId', filters.actorUserId.trim());
  if (filters.action?.trim()) params.set('action', filters.action.trim());
  if (filters.targetType?.trim()) params.set('targetType', filters.targetType.trim());
  if (filters.targetId?.trim()) params.set('targetId', filters.targetId.trim());
  if (filters.outcome?.trim()) params.set('outcome', filters.outcome.trim());
  if (filters.from?.trim()) params.set('from', filters.from.trim());
  if (filters.to?.trim()) params.set('to', filters.to.trim());
  if (filters.page) params.set('page', String(filters.page));
  if (filters.pageSize) params.set('pageSize', String(filters.pageSize));
  const qs = params.toString() ? `?${params.toString()}` : '';

  const res = await iamFetch(`${API_BASE_URL}/v1/audit-events${qs}`);
  if (!res.ok) throw await parseIamApiError(res);
  return res.json();
}
