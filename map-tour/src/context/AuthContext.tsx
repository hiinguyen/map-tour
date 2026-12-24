import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  clearInMemoryAuth,
  fetchAuthConfigResult,
  fetchCurrentUserProfile,
  getCurrentAuthUser,
  getLegacyAdminKey,
  hasAnyAdminAccess,
  hasScopedPermission,
  LEGACY_ADMIN_KEY_PERMISSIONS,
  loginWithPassword,
  logoutCurrentSession,
  refreshAccessToken,
  registerAccount,
  setLegacyAdminKey,
  subscribeAuthState,
  UNAVAILABLE_AUTH_CONFIG,
  verifyMfaChallenge,
  type AuthConfig,
  type AuthUser,
  type LoginResult,
  type RegisterAcceptedResponse,
} from '../lib/auth';
import {
  isStaff as checkIsStaff,
  resolveExpiryLoginPath,
  STAFF_LOGIN_PATH,
} from '../lib/portalAccess';

export const ADMIN_SESSION_EXPIRED_NOTICE =
  'Phiên quản trị đã hết hạn do không hoạt động hoặc quá thời gian cho phép. Vui lòng đăng nhập lại.';

export interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  /**
   * Availability of the IAM auth subsystem, derived strictly from `GET /api/v1/auth/config`:
   * - `null` while the initial probe is in flight
   * - `true` ONLY on HTTP 200 with a valid config body
   * - `false` on any non-200 status (403/404/5xx), invalid payload, or network error
   */
  authAvailable: boolean | null;
  authConfig: AuthConfig;
  authConfigLoaded: boolean;
  permissions: readonly string[];
  isLegacyKeyActive: boolean;
  hasPermission: (code: string, options?: { requireGlobal?: boolean }) => boolean;
  hasAnyAdminPermission: boolean;
  isStaff: boolean;
  sessionExpiredNotice: string | null;
  clearSessionExpiredNotice: () => void;
  login: (input: { email: string; password: string }) => Promise<LoginResult>;
  verifyMfa: (input: {
    challengeToken: string;
    code?: string;
    recoveryCode?: string;
  }) => Promise<AuthUser>;
  register: (input: {
    accountType: 'tourist' | 'resident';
    email: string;
    password: string;
    fullName: string;
    phone?: string;
    villageSlug?: string;
  }) => Promise<RegisterAcceptedResponse>;
  logout: () => Promise<void>;
  /**
   * True from an explicit logout until the next login/register. Route guards use it to send
   * the user to the plain staff login page instead of `login?next=<page they just left>`.
   * (React Router v7 applies navigations in a transition, so a guard may observe the cleared
   * user before the caller's own `navigate(STAFF_LOGIN_PATH)` lands.)
   */
  loggedOutExplicitly: boolean;
  refreshUser: () => Promise<AuthUser | null>;
  saveLegacyKey: (key: string) => void;
  clearLegacyKey: () => void;
}

const DEFAULT_AUTH_CONFIG: AuthConfig = {
  registrationOpen: true,
  legacyAdminKeyEnabled: false,
  accessTtlSeconds: 600,
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [user, setUser] = useState<AuthUser | null>(() => getCurrentAuthUser());
  const [isLoading, setIsLoading] = useState(true);
  const [authAvailable, setAuthAvailable] = useState<boolean | null>(null);
  const [authConfig, setAuthConfig] = useState<AuthConfig>(DEFAULT_AUTH_CONFIG);
  const [authConfigLoaded, setAuthConfigLoaded] = useState(false);
  // Never read legacy key from sessionStorage before `/api/v1/auth/config` confirms
  // auth is available and legacyAdminKeyEnabled is true.
  const [legacyKey, setLegacyKeyState] = useState<string>('');
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState<string | null>(null);
  const [loggedOutExplicitly, setLoggedOutExplicitly] = useState(false);

  useEffect(() => {
    const unsubscribe = subscribeAuthState(({ user: nextUser, reason }) => {
      setUser(nextUser);
      if (reason === 'session_expired' || reason === 'session_revoked') {
        const loginTarget = resolveExpiryLoginPath(location.pathname);
        const isStaffPortal = loginTarget === STAFF_LOGIN_PATH;
        setSessionExpiredNotice(
          reason === 'session_expired' || isStaffPortal
            ? ADMIN_SESSION_EXPIRED_NOTICE
            : 'Phiên đăng nhập đã bị thu hồi hoặc tài khoản đã bị khoá. Vui lòng đăng nhập lại.',
        );
        if (location.pathname !== loginTarget) {
          navigate(loginTarget, { replace: true });
        }
      } else if (reason === 'expired') {
        setSessionExpiredNotice(
          'Phiên đăng nhập đã hết hiệu lực hoặc tài khoản đã bị khoá. Vui lòng đăng nhập lại.',
        );
      } else if (reason === 'login' || reason === 'register' || reason === 'logout') {
        setSessionExpiredNotice(null);
        setLoggedOutExplicitly(reason === 'logout');
      }
    });
    return unsubscribe;
  }, [navigate, location.pathname]);

  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      try {
        const result = await fetchAuthConfigResult();
        if (cancelled) return;

        setAuthAvailable(result.available);
        setAuthConfig(result.config);
        setAuthConfigLoaded(true);

        if (!result.available) {
          clearInMemoryAuth('logout');
          setUser(null);
          setLegacyKeyState('');
          setAuthConfig(UNAVAILABLE_AUTH_CONFIG);
          return;
        }

        if (result.config.legacyAdminKeyEnabled) {
          setLegacyKeyState(getLegacyAdminKey());
        } else {
          setLegacyKeyState('');
        }

        const refreshedUser = await refreshAccessToken();
        if (!cancelled && refreshedUser) {
          setUser(refreshedUser);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  const isLegacyKeyActive = useMemo(() => {
    if (authAvailable !== true) return false;
    if (user !== null) return false;
    if (!authConfig.legacyAdminKeyEnabled) return false;
    if (!legacyKey.trim()) return false;
    return true;
  }, [authAvailable, user, legacyKey, authConfig.legacyAdminKeyEnabled]);

  const permissions = useMemo<readonly string[]>(() => {
    if (user) {
      return user.permissions;
    }
    if (isLegacyKeyActive) {
      return LEGACY_ADMIN_KEY_PERMISSIONS;
    }
    return [];
  }, [user, isLegacyKeyActive]);

  const hasPermission = useCallback(
    (code: string, options?: { requireGlobal?: boolean }) =>
      hasScopedPermission(permissions, code, options),
    [permissions],
  );

  const hasAnyAdminPermission = useMemo(
    () => hasAnyAdminAccess(user, permissions),
    [user, permissions],
  );

  const isStaff = useMemo(() => checkIsStaff(user), [user]);

  const login = useCallback(async (input: { email: string; password: string }) => {
    setSessionExpiredNotice(null);
    const result = await loginWithPassword(input);
    if (result.kind === 'authenticated') {
      setUser(result.user);
    }
    return result;
  }, []);

  const verifyMfa = useCallback(
    async (input: { challengeToken: string; code?: string; recoveryCode?: string }) => {
      setSessionExpiredNotice(null);
      const loggedInUser = await verifyMfaChallenge(input);
      setUser(loggedInUser);
      return loggedInUser;
    },
    [],
  );

  const register = useCallback(
    async (input: {
      accountType: 'tourist' | 'resident';
      email: string;
      password: string;
      fullName: string;
      phone?: string;
      villageSlug?: string;
    }) => {
      setSessionExpiredNotice(null);
      return registerAccount(input);
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      await logoutCurrentSession();
    } finally {
      setLoggedOutExplicitly(true);
      setUser(null);
      setLegacyAdminKey('');
      setLegacyKeyState('');
      setSessionExpiredNotice(null);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const updated = await fetchCurrentUserProfile();
      setUser(updated);
      return updated;
    } catch {
      return null;
    }
  }, []);

  const saveLegacyKey = useCallback(
    (key: string) => {
      if (authAvailable !== true || !authConfig.legacyAdminKeyEnabled) {
        return;
      }
      const trimmed = key.trim();
      setLegacyAdminKey(trimmed);
      setLegacyKeyState(trimmed);
      if (trimmed) {
        clearInMemoryAuth('logout');
      }
    },
    [authAvailable, authConfig.legacyAdminKeyEnabled],
  );

  const clearLegacyKey = useCallback(() => {
    setLegacyAdminKey('');
    setLegacyKeyState('');
  }, []);

  const clearSessionExpiredNotice = useCallback(() => {
    setSessionExpiredNotice(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isLoading,
      authAvailable,
      authConfig,
      authConfigLoaded,
      permissions,
      isLegacyKeyActive,
      hasPermission,
      hasAnyAdminPermission,
      isStaff,
      sessionExpiredNotice,
      clearSessionExpiredNotice,
      login,
      verifyMfa,
      register,
      logout,
      loggedOutExplicitly,
      refreshUser,
      saveLegacyKey,
      clearLegacyKey,
    }),
    [
      user,
      isLoading,
      authAvailable,
      authConfig,
      authConfigLoaded,
      permissions,
      isLegacyKeyActive,
      hasPermission,
      hasAnyAdminPermission,
      isStaff,
      sessionExpiredNotice,
      clearSessionExpiredNotice,
      login,
      verifyMfa,
      register,
      logout,
      loggedOutExplicitly,
      refreshUser,
      saveLegacyKey,
      clearLegacyKey,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside an AuthProvider');
  }
  return ctx;
}
