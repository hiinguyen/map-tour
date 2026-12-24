/**
 * Core browser authentication client for Map-Tour IAM.
 *
 * Security invariants (AUTHENTICATION_AND_JWT_ARCHITECTURE.md §4–§5):
 * - Access token is kept strictly in module memory (NEVER in localStorage or sessionStorage).
 * - Refresh token lives exclusively in HttpOnly SameSite=Strict cookie `mt_refresh` (Path=/api/v1/auth).
 * - `/auth/refresh` and `/auth/logout` send `credentials: 'include'` + `X-CSRF-Token` from `mt_csrf`.
 * - A single header builder (`buildAdminAuthHeaders`) is used across ALL admin API helpers:
 *   sends `Authorization: Bearer` when logged in, otherwise `x-admin-key` ONLY when legacy mode
 *   is enabled and a key was entered — NEVER both headers at once.
 */

import { hasEffectiveAdminPermission, hasScopedPermission } from './portalAccess';

export { hasScopedPermission };

const API_BASE_URL = import.meta.env.VITE_API_URL ?? '/api';
const ADMIN_KEY_STORAGE_KEY = 'map-tour-admin-key';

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

export interface AuthUser {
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
  jurisdiction?: Array<{
    id: string;
    name: string;
    slug: string;
  }>;
  mfaEnabled?: boolean;
  mfaEnrollmentRequired?: boolean;
  permissions: string[];
}

export interface AuthConfig {
  registrationOpen: boolean;
  mfaRequiredForAdmins?: boolean;
  legacyAdminKeyEnabled: boolean;
  accessTtlSeconds: number;
}

export interface AuthConfigResult {
  available: boolean;
  config: AuthConfig;
}

export const UNAVAILABLE_AUTH_CONFIG: AuthConfig = {
  registrationOpen: false,
  mfaRequiredForAdmins: false,
  legacyAdminKeyEnabled: false,
  accessTtlSeconds: 600,
};

/**
 * Strictly validates the JSON payload of `GET /api/v1/auth/config`.
 * Returns `null` for non-objects, HTML fallbacks, or payloads missing required fields.
 */
export function parseAuthConfigResponse(data: unknown): AuthConfig | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return null;
  }
  const record = data as Record<string, unknown>;
  if (
    typeof record.registrationOpen !== 'boolean' ||
    typeof record.legacyAdminKeyEnabled !== 'boolean' ||
    typeof record.accessTtlSeconds !== 'number' ||
    !Number.isFinite(record.accessTtlSeconds) ||
    record.accessTtlSeconds <= 0
  ) {
    return null;
  }
  return {
    registrationOpen: record.registrationOpen,
    mfaRequiredForAdmins: record.mfaRequiredForAdmins === true,
    legacyAdminKeyEnabled: record.legacyAdminKeyEnabled,
    accessTtlSeconds: record.accessTtlSeconds,
  };
}

export interface RegisterAcceptedResponse {
  status: 'accepted';
  message: string;
}

export interface AuthTokenResponse {
  accessToken: string;
  expiresIn: number;
  user: AuthUser;
  mfaEnrollmentRequired?: boolean;
}

export type LoginResult =
  | {
      kind: 'authenticated';
      user: AuthUser;
      mfaEnrollmentRequired: boolean;
    }
  | {
      kind: 'mfa_required';
      challengeToken: string;
      expiresIn: number;
    };

export class IamApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'IamApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Mirrors backend `LEGACY_ADMIN_KEY_PERMISSIONS` (ROLE_PERMISSION_MATRIX.md §4).
 * Transitional shared key NEVER grants iam_*, tenant.*, audit.*, or config.*.
 */
export const LEGACY_ADMIN_KEY_PERMISSIONS: readonly string[] = [
  'api_catalog.V@global',
  'category.C@global',
  'category.U@global',
  'category.V@global',
  'contribution.A@global',
  'contribution.U@global',
  'contribution.V@global',
  'media.A@global',
  'media.C@global',
  'media.U@global',
  'media.V@global',
  'resource.A@global',
  'resource.C@global',
  'resource.E@global',
  'resource.U@global',
  'resource.V@global',
  'village.C@global',
  'village.U@global',
  'village.V@global',
];

// =========================================================================
// Module-scoped in-memory auth state (NEVER persisted to Web Storage)
// =========================================================================

let accessToken: string | null = null;
let currentUser: AuthUser | null = null;
let refreshTimerId: number | null = null;
let inFlightRefresh: Promise<AuthUser | null> | null = null;
let cachedAuthAvailable: boolean | null = null;
let cachedAuthConfig: AuthConfig | null = null;
let inFlightConfig: Promise<AuthConfigResult> | null = null;

type AuthStateReason =
  | 'login'
  | 'register'
  | 'refresh'
  | 'logout'
  | 'expired'
  | 'session_expired'
  | 'session_revoked'
  | 'profile_update';

type AuthStateListener = (state: {
  user: AuthUser | null;
  isAuthenticated: boolean;
  reason?: AuthStateReason;
}) => void;

const listeners = new Set<AuthStateListener>();

export function subscribeAuthState(listener: AuthStateListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyListeners(reason?: AuthStateReason): void {
  const snapshot = {
    user: currentUser,
    isAuthenticated: accessToken !== null && currentUser !== null,
    reason,
  };
  for (const listener of listeners) {
    listener(snapshot);
  }
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function getCurrentAuthUser(): AuthUser | null {
  return currentUser;
}

export function getCachedAuthConfig(): AuthConfig | null {
  return cachedAuthConfig;
}

export function getCachedAuthAvailable(): boolean | null {
  return cachedAuthAvailable;
}

export function resetAuthConfigCacheForTests(): void {
  cachedAuthAvailable = null;
  cachedAuthConfig = null;
  inFlightConfig = null;
}

export function getLegacyAdminKey(): string {
  try {
    return sessionStorage.getItem(ADMIN_KEY_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setLegacyAdminKey(key: string): void {
  try {
    if (key) {
      sessionStorage.setItem(ADMIN_KEY_STORAGE_KEY, key);
    } else {
      sessionStorage.removeItem(ADMIN_KEY_STORAGE_KEY);
    }
  } catch {
    // ignore storage failures in restricted contexts
  }
}

export function isLegacyKeyUsable(): boolean {
  // Never read or use sessionStorage legacy key until `/api/v1/auth/config` confirms
  // auth is available AND legacyAdminKeyEnabled is true.
  if (cachedAuthAvailable !== true) {
    return false;
  }
  if (!cachedAuthConfig || !cachedAuthConfig.legacyAdminKeyEnabled) {
    return false;
  }
  const key = getLegacyAdminKey();
  return Boolean(key);
}

function clearRefreshTimer(): void {
  if (refreshTimerId !== null) {
    window.clearTimeout(refreshTimerId);
    refreshTimerId = null;
  }
}

function scheduleSilentRefresh(expiresInSeconds: number): void {
  clearRefreshTimer();
  // Schedule ~60 s before expiry (clamped to at least 10 s for very short test TTLs)
  const delayMs = Math.max(10_000, (expiresInSeconds - 60) * 1000);
  refreshTimerId = window.setTimeout(() => {
    refreshTimerId = null;
    void refreshAccessToken();
  }, delayMs);
}

function setSessionState(
  token: string,
  expiresInSeconds: number,
  user: AuthUser,
  reason: 'login' | 'register' | 'refresh',
): void {
  accessToken = token;
  currentUser = user;
  scheduleSilentRefresh(expiresInSeconds);
  notifyListeners(reason);
}

export function clearInMemoryAuth(
  reason: 'logout' | 'expired' | 'session_expired' | 'session_revoked' = 'logout',
): void {
  clearRefreshTimer();
  const hadSession = accessToken !== null || currentUser !== null;
  accessToken = null;
  currentUser = null;
  if (hadSession || reason === 'session_expired') {
    notifyListeners(reason);
  }
}

export function updateInMemoryUser(user: AuthUser): void {
  currentUser = user;
  notifyListeners('profile_update');
}

// =========================================================================
// Cookie & Error Helpers
// =========================================================================

export function readCsrfCookie(): string | null {
  if (typeof document === 'undefined' || !document.cookie) return null;
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const name = part.slice(0, eqIndex).trim();
    if (name !== 'mt_csrf') continue;
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!rawValue) return null;
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return null;
}

export async function parseIamApiError(response: Response): Promise<IamApiError> {
  try {
    const body = (await response.json()) as {
      error?: string | { code?: string; message?: string; details?: Record<string, unknown> };
      code?: string;
      message?: string;
    };
    if (body && typeof body.error === 'object' && body.error !== null) {
      return new IamApiError(
        response.status,
        body.error.code ?? `http_${response.status}`,
        body.error.message ?? `Lỗi HTTP ${response.status}`,
        body.error.details,
      );
    }
    if (typeof body?.error === 'string') {
      return new IamApiError(
        response.status,
        body.code ?? `http_${response.status}`,
        body.error,
      );
    }
    return new IamApiError(
      response.status,
      body?.code ?? `http_${response.status}`,
      body?.message ?? `Lỗi HTTP ${response.status}`,
    );
  } catch {
    return new IamApiError(
      response.status,
      `http_${response.status}`,
      response.status === 401
        ? 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.'
        : response.status === 403
          ? 'Bạn không có quyền thực hiện thao tác này.'
          : `Lỗi HTTP ${response.status}`,
    );
  }
}

// =========================================================================
// Single Shared Header Builder (used by ALL admin API helpers)
// =========================================================================

/**
 * Builds authentication headers for existing `/api/admin/*` endpoints:
 * - Sends `Authorization: Bearer <token>` when logged in via IAM.
 * - Otherwise sends `x-admin-key` ONLY if a legacy key was entered AND
 *   `/api/v1/auth/config.legacyAdminKeyEnabled` is true (or not yet loaded).
 * - NEVER sends both `Authorization` and `x-admin-key`.
 */
export function buildAdminAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (cachedAuthAvailable === false) {
    delete headers.Authorization;
    delete headers['x-admin-key'];
    return headers;
  }
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
    delete headers['x-admin-key'];
    return headers;
  }
  if (isLegacyKeyUsable()) {
    headers['x-admin-key'] = getLegacyAdminKey();
  }
  return headers;
}

/**
 * Builds Bearer-only authentication headers for IAM `/api/v1/*` endpoints.
 * NEVER sends `x-admin-key`.
 */
export function buildBearerHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  delete headers['x-admin-key'];
  return headers;
}

function mergeHeaders(base: HeadersInit | undefined, authHeaders: Record<string, string>): Headers {
  const merged = new Headers(base);
  // Strip both auth headers first so we never accidentally transmit both
  merged.delete('Authorization');
  merged.delete('x-admin-key');
  for (const [k, v] of Object.entries(authHeaders)) {
    merged.set(k, v);
  }
  return merged;
}

async function peekErrorCode(response: Response): Promise<string | null> {
  try {
    const body = (await response.clone().json()) as {
      error?: string | { code?: string };
      code?: string;
    };
    if (body && typeof body.error === 'object' && body.error !== null && typeof body.error.code === 'string') {
      return body.error.code;
    }
    if (typeof body?.code === 'string') {
      return body.code;
    }
    return null;
  } catch {
    return null;
  }
}

function normalizeAuthUser(user: AuthUser, topLevelEnrollmentRequired?: boolean): AuthUser {
  const mfaEnrollmentRequired = Boolean(topLevelEnrollmentRequired || user.mfaEnrollmentRequired);
  return {
    ...user,
    mfaEnrollmentRequired,
  };
}

/**
 * Wrapper around `fetch` for `/api/admin/*` endpoints:
 * - Injects `buildAdminAuthHeaders`.
 * - On `401 session_expired`, clears memory auth immediately with reason `session_expired`.
 * - On other `401` when using Bearer auth, attempts ONE silent refresh and retries ONCE.
 * - If refresh fails, clears in-memory auth state so open admin screens kick back to login.
 */
export async function adminFetch(input: string, init?: RequestInit): Promise<Response> {
  const usedBearer = accessToken !== null;
  const response = await fetch(input, {
    ...init,
    headers: mergeHeaders(init?.headers, buildAdminAuthHeaders()),
  });

  if (response.status === 401 && usedBearer) {
    const errCode = await peekErrorCode(response);
    if (errCode === 'session_expired' || errCode === 'session_revoked') {
      clearInMemoryAuth(errCode);
      return response;
    }
    const refreshedUser = await refreshAccessToken();
    if (refreshedUser && accessToken) {
      const retried = await fetch(input, {
        ...init,
        headers: mergeHeaders(init?.headers, buildAdminAuthHeaders()),
      });
      if (retried.status === 401) {
        const retryCode = await peekErrorCode(retried);
        clearInMemoryAuth(
          retryCode === 'session_expired' || retryCode === 'session_revoked'
            ? retryCode
            : 'expired',
        );
      }
      return retried;
    }
    if (accessToken !== null || currentUser !== null) {
      clearInMemoryAuth('expired');
    }
  }

  return response;
}

/**
 * Wrapper around `fetch` for Bearer-only IAM `/api/v1/*` endpoints:
 * - Never sends `x-admin-key`.
 * - On `401 session_expired`, clears memory auth immediately with reason `session_expired`.
 * - On other `401`, attempts ONE silent refresh and retries ONCE.
 * - If refresh fails, clears in-memory auth state immediately.
 */
export async function iamFetch(input: string, init?: RequestInit): Promise<Response> {
  const usedBearer = accessToken !== null;
  const response = await fetch(input, {
    ...init,
    headers: mergeHeaders(init?.headers, buildBearerHeaders()),
  });

  if (response.status === 401 && usedBearer) {
    const errCode = await peekErrorCode(response);
    if (errCode === 'session_expired' || errCode === 'session_revoked') {
      clearInMemoryAuth(errCode);
      return response;
    }
    const refreshedUser = await refreshAccessToken();
    if (refreshedUser && accessToken) {
      const retried = await fetch(input, {
        ...init,
        headers: mergeHeaders(init?.headers, buildBearerHeaders()),
      });
      if (retried.status === 401) {
        const retryCode = await peekErrorCode(retried);
        clearInMemoryAuth(
          retryCode === 'session_expired' || retryCode === 'session_revoked'
            ? retryCode
            : 'expired',
        );
      }
      return retried;
    }
    if (accessToken !== null || currentUser !== null) {
      clearInMemoryAuth('expired');
    }
  }

  return response;
}

// =========================================================================
// Auth Endpoints (`/api/v1/auth/*` and `/api/v1/users/me`)
// =========================================================================

export async function fetchAuthConfigResult(
  force = false,
  fetchImpl: typeof fetch = fetch,
): Promise<AuthConfigResult> {
  if (!force && cachedAuthAvailable !== null) {
    return {
      available: cachedAuthAvailable,
      config: cachedAuthConfig ?? UNAVAILABLE_AUTH_CONFIG,
    };
  }
  if (!force && inFlightConfig) {
    return inFlightConfig;
  }

  let request: Promise<AuthConfigResult> | null = null;
  request = (async (): Promise<AuthConfigResult> => {
    try {
      const response = await fetchImpl(`${API_BASE_URL}/v1/auth/config`, {
        credentials: 'include',
      });
      if (response.status !== 200) {
        cachedAuthAvailable = false;
        cachedAuthConfig = null;
        return {
          available: false,
          config: UNAVAILABLE_AUTH_CONFIG,
        };
      }
      const raw = (await response.json()) as unknown;
      const parsed = parseAuthConfigResponse(raw);
      if (!parsed) {
        cachedAuthAvailable = false;
        cachedAuthConfig = null;
        return {
          available: false,
          config: UNAVAILABLE_AUTH_CONFIG,
        };
      }
      cachedAuthAvailable = true;
      cachedAuthConfig = parsed;
      return {
        available: true,
        config: parsed,
      };
    } catch {
      cachedAuthAvailable = false;
      cachedAuthConfig = null;
      return {
        available: false,
        config: UNAVAILABLE_AUTH_CONFIG,
      };
    } finally {
      if (inFlightConfig === request) {
        inFlightConfig = null;
      }
    }
  })();

  inFlightConfig = request;
  return request;
}

export async function fetchAuthConfig(force = false): Promise<AuthConfig> {
  const result = await fetchAuthConfigResult(force);
  return result.config;
}

/**
 * Calls `POST /api/v1/auth/refresh` with `credentials: 'include'` + `X-CSRF-Token`
 * from cookie `mt_csrf`. Single-flight deduplicated across concurrent 401 retries.
 * Never attempted when auth is unavailable (`cachedAuthAvailable === false`).
 */
export async function refreshAccessToken(): Promise<AuthUser | null> {
  if (cachedAuthAvailable === false) {
    return null;
  }
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  inFlightRefresh = (async () => {
    const csrf = readCsrfCookie();
    if (!csrf) {
      return null;
    }
    try {
      const response = await fetch(`${API_BASE_URL}/v1/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-CSRF-Token': csrf,
        },
      });
      if (!response.ok) {
        const errCode = await peekErrorCode(response);
        clearInMemoryAuth(
          errCode === 'session_expired' || errCode === 'session_revoked' ? errCode : 'expired',
        );
        return null;
      }
      const data = (await response.json()) as AuthTokenResponse;
      const normalized = normalizeAuthUser(data.user, data.mfaEnrollmentRequired);
      setSessionState(data.accessToken, data.expiresIn, normalized, 'refresh');
      return normalized;
    } catch {
      return null;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

export async function loginWithPassword(input: {
  email: string;
  password: string;
}): Promise<LoginResult> {
  if (cachedAuthAvailable === false) {
    throw new IamApiError(
      403,
      'auth_unavailable',
      'Chức năng đăng nhập và quản trị hiện chỉ sử dụng nội bộ.',
    );
  }
  const response = await fetch(`${API_BASE_URL}/v1/auth/login`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw await parseIamApiError(response);
  }
  const data = (await response.json()) as Partial<AuthTokenResponse> & {
    mfaRequired?: boolean;
    challengeToken?: string;
    expiresIn?: number;
  };
  if (data.mfaRequired && typeof data.challengeToken === 'string') {
    return {
      kind: 'mfa_required',
      challengeToken: data.challengeToken,
      expiresIn: typeof data.expiresIn === 'number' ? data.expiresIn : 300,
    };
  }
  const normalized = normalizeAuthUser(data.user!, data.mfaEnrollmentRequired);
  setSessionState(data.accessToken!, data.expiresIn!, normalized, 'login');
  return {
    kind: 'authenticated',
    user: normalized,
    mfaEnrollmentRequired: Boolean(normalized.mfaEnrollmentRequired),
  };
}

export async function verifyMfaChallenge(input: {
  challengeToken: string;
  code?: string;
  recoveryCode?: string;
}): Promise<AuthUser> {
  if (cachedAuthAvailable === false) {
    throw new IamApiError(
      403,
      'auth_unavailable',
      'Chức năng đăng nhập và quản trị hiện chỉ sử dụng nội bộ.',
    );
  }
  const response = await fetch(`${API_BASE_URL}/v1/auth/mfa/verify`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw await parseIamApiError(response);
  }
  const data = (await response.json()) as AuthTokenResponse;
  const normalized = normalizeAuthUser(data.user, data.mfaEnrollmentRequired);
  setSessionState(data.accessToken, data.expiresIn, normalized, 'login');
  return normalized;
}

export async function registerAccount(input: {
  accountType: 'tourist' | 'resident';
  email: string;
  password: string;
  fullName: string;
  phone?: string;
  villageSlug?: string;
}): Promise<RegisterAcceptedResponse> {
  if (cachedAuthAvailable === false) {
    throw new IamApiError(
      403,
      'auth_unavailable',
      'Chức năng đăng nhập và quản trị hiện chỉ sử dụng nội bộ.',
    );
  }
  const response = await fetch(`${API_BASE_URL}/v1/auth/register`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw await parseIamApiError(response);
  }
  return (await response.json()) as RegisterAcceptedResponse;
}

export async function logoutCurrentSession(): Promise<void> {
  const csrf = readCsrfCookie();
  const headers: Record<string, string> = {};
  if (csrf) {
    headers['X-CSRF-Token'] = csrf;
  }
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  try {
    if (csrf) {
      await fetch(`${API_BASE_URL}/v1/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers,
      });
    }
  } catch {
    // Always clear client memory even if network fails
  } finally {
    clearInMemoryAuth('logout');
  }
}

export async function fetchCurrentUserProfile(): Promise<AuthUser> {
  const response = await iamFetch(`${API_BASE_URL}/v1/users/me`);
  if (!response.ok) {
    throw await parseIamApiError(response);
  }
  const data = (await response.json()) as { user: AuthUser; mfaEnrollmentRequired?: boolean };
  const normalized = normalizeAuthUser(data.user, data.mfaEnrollmentRequired);
  updateInMemoryUser(normalized);
  return normalized;
}

// =========================================================================
// Permission Helpers (delegated to portalAccess.ts single source of truth)
// =========================================================================

export function hasAnyAdminAccess(
  user: AuthUser | null,
  _permissions: readonly string[],
): boolean {
  return hasEffectiveAdminPermission(user);
}
