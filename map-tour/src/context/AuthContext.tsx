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
  fetchAuthConfig,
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
  verifyMfaChallenge,
  type AuthConfig,
  type AuthUser,
  type LoginResult,
  type RegisterAcceptedResponse,
} from '../lib/auth';

export const ADMIN_SESSION_EXPIRED_NOTICE =
  'Phiên quản trị đã hết hạn do không hoạt động hoặc quá thời gian cho phép. Vui lòng đăng nhập lại.';

export interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  authConfig: AuthConfig;
  authConfigLoaded: boolean;
  permissions: readonly string[];
  isLegacyKeyActive: boolean;
  hasPermission: (code: string, options?: { requireGlobal?: boolean }) => boolean;
  hasAnyAdminPermission: boolean;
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
  const [authConfig, setAuthConfig] = useState<AuthConfig>(DEFAULT_AUTH_CONFIG);
  const [authConfigLoaded, setAuthConfigLoaded] = useState(false);
  const [legacyKey, setLegacyKeyState] = useState<string>(() => getLegacyAdminKey());
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = subscribeAuthState(({ user: nextUser, reason }) => {
      setUser(nextUser);
      if (reason === 'session_expired') {
        setSessionExpiredNotice(ADMIN_SESSION_EXPIRED_NOTICE);
        if (location.pathname !== '/dang-nhap') {
          navigate('/dang-nhap', { replace: true });
        }
      } else if (reason === 'expired') {
        setSessionExpiredNotice(
          'Phiên đăng nhập đã hết hiệu lực hoặc tài khoản đã bị khoá. Vui lòng đăng nhập lại.',
        );
      } else if (reason === 'login' || reason === 'register' || reason === 'logout') {
        setSessionExpiredNotice(null);
      }
    });
    return unsubscribe;
  }, [navigate, location.pathname]);

  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      try {
        const [config, refreshedUser] = await Promise.all([
          fetchAuthConfig(),
          refreshAccessToken(),
        ]);
        if (!cancelled) {
          setAuthConfig(config);
          setAuthConfigLoaded(true);
          if (refreshedUser) {
            setUser(refreshedUser);
          }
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
    if (user !== null) return false;
    if (!legacyKey.trim()) return false;
    if (authConfigLoaded && !authConfig.legacyAdminKeyEnabled) return false;
    return true;
  }, [user, legacyKey, authConfigLoaded, authConfig.legacyAdminKeyEnabled]);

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
    await logoutCurrentSession();
    setUser(null);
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

  const saveLegacyKey = useCallback((key: string) => {
    const trimmed = key.trim();
    setLegacyAdminKey(trimmed);
    setLegacyKeyState(trimmed);
    if (trimmed) {
      clearInMemoryAuth('logout');
    }
  }, []);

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
      authConfig,
      authConfigLoaded,
      permissions,
      isLegacyKeyActive,
      hasPermission,
      hasAnyAdminPermission,
      sessionExpiredNotice,
      clearSessionExpiredNotice,
      login,
      verifyMfa,
      register,
      logout,
      refreshUser,
      saveLegacyKey,
      clearLegacyKey,
    }),
    [
      user,
      isLoading,
      authConfig,
      authConfigLoaded,
      permissions,
      isLegacyKeyActive,
      hasPermission,
      hasAnyAdminPermission,
      sessionExpiredNotice,
      clearSessionExpiredNotice,
      login,
      verifyMfa,
      register,
      logout,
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
