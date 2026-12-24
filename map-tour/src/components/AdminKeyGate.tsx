import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { formatIamErrorMessage } from '../lib/iamLabels';
import { resolveFirstAdminRoute } from './AccountMenu';
import { MfaVerifyStep } from './MfaVerifyStep';

export interface AdminKeyGateProps {
  title: string;
  requiredPermission?: string;
  requiredPermissions?: string[];
  requireGlobal?: boolean;
  /** When true (IAM-only screens), legacy shared admin key is never accepted or offered. */
  bearerOnly?: boolean;
  children: ReactNode;
}

export function AdminKeyGate({
  title,
  requiredPermission,
  requiredPermissions,
  requireGlobal = false,
  bearerOnly = false,
  children,
}: AdminKeyGateProps) {
  const {
    user,
    isLoading,
    authConfig,
    isLegacyKeyActive,
    hasPermission,
    hasAnyAdminPermission,
    sessionExpiredNotice,
    clearSessionExpiredNotice,
    login,
    logout,
    saveLegacyKey,
  } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaChallengeToken, setMfaChallengeToken] = useState<string | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);

  const [adminKeyInput, setAdminKeyInput] = useState('');

  const permList = requiredPermissions ?? (requiredPermission ? [requiredPermission] : []);

  function checkUserAuthorized(): boolean {
    if (!user) return false;
    if (permList.length === 0) {
      return hasAnyAdminPermission;
    }
    return permList.some((code) => hasPermission(code, { requireGlobal }));
  }

  async function handleLoginSubmit(event: FormEvent) {
    event.preventDefault();
    setLoginError(null);
    clearSessionExpiredNotice();
    setIsSigningIn(true);
    try {
      const result = await login({ email: email.trim(), password });
      setPassword('');
      if (result.kind === 'mfa_required') {
        setMfaChallengeToken(result.challengeToken);
      }
    } catch (error) {
      setLoginError(formatIamErrorMessage(error));
    } finally {
      setIsSigningIn(false);
    }
  }

  function handleSaveKey(event: FormEvent) {
    event.preventDefault();
    const trimmed = adminKeyInput.trim();
    if (!trimmed) return;
    saveLegacyKey(trimmed);
  }

  // Legacy key already in sessionStorage (and allowed for this route) -> render immediately
  if (!bearerOnly && isLegacyKeyActive) {
    return <>{children}</>;
  }

  // Wait for silent session refresh on initial load
  if (isLoading) {
    return (
      <div className="admin-import admin-key-gate">
        <header className="admin-import__header">
          <h1>{title}</h1>
        </header>
        <p className="survey-state">Đang kiểm tra phiên đăng nhập...</p>
      </div>
    );
  }

  // Logged-in Bearer user
  if (user) {
    if (user.mfaEnrollmentRequired) {
      return <Navigate to="/tai-khoan/bao-mat" replace />;
    }
    if (!checkUserAuthorized()) {
      const fallbackAdmin = hasAnyAdminPermission ? resolveFirstAdminRoute(hasPermission) : null;
      return (
        <div className="admin-import admin-key-gate">
          <header className="admin-import__header">
            <h1>{title}</h1>
          </header>
          <section className="admin-gate-forbidden" role="alert">
            <h2>Bạn không có quyền truy cập trang này</h2>
            <p>
              Tài khoản <strong>{user.fullName}</strong> ({user.email}) hiện chưa được cấp quyền cho chức năng này.
              Nếu cần mở rộng phạm vi công việc, vui lòng liên hệ Quản trị hệ thống hoặc Chủ sở hữu.
            </p>
            <div className="admin-gate-forbidden__actions">
              {fallbackAdmin && (
                <Link to={fallbackAdmin} className="iam-btn iam-btn--primary">
                  Về trang quản trị được phép
                </Link>
              )}
              <Link to="/tai-khoan" className="iam-btn">
                Tài khoản của tôi
              </Link>
              <Link to="/" className="iam-btn">
                Về trang chủ
              </Link>
              <button type="button" className="iam-btn" onClick={() => void logout()}>
                Đăng xuất
              </button>
            </div>
          </section>
        </div>
      );
    }
    return <>{children}</>;
  }

  // Unauthenticated -> Show primary admin login form first, plus secondary legacy-key disclosure when enabled
  const showLegacyDisclosure = !bearerOnly && authConfig.legacyAdminKeyEnabled;

  return (
    <div className="admin-import admin-key-gate">
      <header className="admin-import__header">
        <h1>{title}</h1>
      </header>

      <section className="admin-gate-card" aria-labelledby="admin-gate-login-heading">
        <h2 id="admin-gate-login-heading" className="admin-gate-card__title">
          Đăng nhập quản trị
        </h2>
        <p className="admin-gate-card__subtitle">
          Sử dụng tài khoản quản trị đã được cấp quyền để tiếp tục.
        </p>

        {sessionExpiredNotice && (
          <div className="iam-banner iam-banner--warning" role="alert">
            <span>{sessionExpiredNotice}</span>
          </div>
        )}

        {loginError && (
          <div className="iam-banner iam-banner--error" role="alert">
            <span>{loginError}</span>
          </div>
        )}

        {mfaChallengeToken ? (
          <MfaVerifyStep
            challengeToken={mfaChallengeToken}
            idPrefix="admin-gate-mfa"
            onSuccess={() => setMfaChallengeToken(null)}
            onCancel={() => {
              setMfaChallengeToken(null);
              setLoginError(null);
            }}
          />
        ) : (
          <form className="admin-gate-form" onSubmit={(e) => void handleLoginSubmit(e)}>
            <div className="iam-field">
              <label htmlFor="admin-login-email">Email</label>
              <input
                id="admin-login-email"
                type="email"
                className="iam-input"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="ten@donvi.vn"
              />
            </div>
            <div className="iam-field">
              <label htmlFor="admin-login-password">Mật khẩu</label>
              <input
                id="admin-login-password"
                type="password"
                className="iam-input"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Nhập mật khẩu"
              />
            </div>
            <div className="iam-actions">
              <button
                type="submit"
                className="iam-btn iam-btn--primary"
                disabled={isSigningIn || !email.trim() || !password}
              >
                {isSigningIn ? 'Đang đăng nhập...' : 'Đăng nhập'}
              </button>
              <Link to="/" className="iam-btn">
                Về trang chủ
              </Link>
            </div>
          </form>
        )}

        {showLegacyDisclosure && (
          <details open className="admin-gate-legacy">
            <summary className="admin-gate-legacy__summary">
              Dùng khoá quản trị (chế độ chuyển tiếp)
            </summary>
            <form className="admin-gate-legacy__form" onSubmit={handleSaveKey}>
              <div className="admin-gate-legacy__field">
                <label htmlFor="admin-key">Khóa quản trị</label>
                <input
                  id="admin-key"
                  type="password"
                  className="iam-input"
                  value={adminKeyInput}
                  onChange={(event) => setAdminKeyInput(event.target.value)}
                  placeholder="Nhập khóa admin để tiếp tục"
                />
              </div>
              <button type="submit" className="iam-btn" disabled={!adminKeyInput.trim()}>
                Tiếp tục
              </button>
            </form>
          </details>
        )}
      </section>
    </div>
  );
}
