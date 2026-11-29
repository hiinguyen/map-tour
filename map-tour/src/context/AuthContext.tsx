import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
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
  type AuthConfig,
  type AuthUser,
} from '../lib/auth';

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
  login: (input: { email: string; password: string }) => Promise<AuthUser>;
  register: (input: {
    accountType: 'tourist' | 'resident';
    email: string;
    password: string;
    fullName: string;
    phone?: string;
    villageSlug?: string;
  }) => Promise<AuthUser>;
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
  const [user, setUser] = useState<AuthUser | null>(() => getCurrentAuthUser());
  const [isLoading, setIsLoading] = useState(true);
  const [authConfig, setAuthConfig] = useState<AuthConfig>(DEFAULT_AUTH_CONFIG);
  const [authConfigLoaded, setAuthConfigLoaded] = useState(false);
  const [legacyKey, setLegacyKeyState] = useState<string>(() => getLegacyAdminKey());
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = subscribeAuthState(({ user: nextUser, reason }) => {
      setUser(nextUser);
      if (reason === 'expired') {
        setSessionExpiredNotice(
          'Phiên đăng nhập đã hết hiệu lực hoặc tài khoản đã bị khoá. Vui lòng đăng nhập lại.',
        );
      } else if (reason === 'login' || reason === 'register' || reason === 'logout') {
        setSessionExpiredNotice(null);
      }
    });
    return unsubscribe;
  }, []);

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
    const loggedInUser = await loginWithPassword(input);
    setUser(loggedInUser);
    return loggedInUser;
  }, []);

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
      const registeredUser = await registerAccount(input);
      setUser(registeredUser);
      return registeredUser;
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
