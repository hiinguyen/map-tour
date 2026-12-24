import { useCallback, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { formatIamErrorMessage } from '../../lib/iamLabels';
import { resolveFirstAdminRoute } from '../AccountMenu';
import { MfaVerifyStep } from '../MfaVerifyStep';

export interface ResourceAdminGateProps {
  title: string;
  requiredPermission?: string;
  requiredPermissions?: string[];
  requireGlobal?: boolean;
  bearerOnly?: boolean;
  children: (props: { onUnauthorized: () => void }) => ReactNode;
}

/**
 * Admin gate for Module 4.2 / 4.4 / IAM pages:
 * - Shows primary Bearer login ("Đăng nhập quản trị": email + mật khẩu).
 * - In legacy transitional mode (when enabled by server and route is not bearerOnly),
 *   offers the secondary disclosure with `#admin-key` + "Tiếp tục" for backward compatibility.
 * - Logged-in user lacking the page's required permission sees a friendly forbidden notice
 *   and zero child data requests are fired.
 * - On 401 (`onUnauthorized`), returns immediately to the gate with a clear Vietnamese alert.
 */
export function ResourceAdminGate({
  title,
  requiredPermission,
  requiredPermissions,
  requireGlobal = false,
  bearerOnly = false,
  children,
}: ResourceAdminGateProps) {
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
    clearLegacyKey,
  } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaChallengeToken, setMfaChallengeToken] = useState<string | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);

  const [adminKeyInput, setAdminKeyInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const permList = requiredPermissions ?? (requiredPermission ? [requiredPermission] : []);

  const handleUnauthorized = useCallback(() => {
    if (isLegacyKeyActive) {
      clearLegacyKey();
      setAdminKeyInput('');
      setAuthError('Khóa quản trị không đúng hoặc đã hết hiệu lực. Vui lòng nhập lại khóa hợp lệ.');
      return;
    }
    setAuthError(
      'Phiên đăng nhập đã hết hiệu lực hoặc tài khoản đã bị khoá. Vui lòng đăng nhập lại.',
    );
  }, [isLegacyKeyActive, clearLegacyKey]);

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
    setAuthError(null);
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
    setAuthError(null);
    saveLegacyKey(trimmed);
  }

  if (!bearerOnly && isLegacyKeyActive) {
    return <>{children({ onUnauthorized: handleUnauthorized })}</>;
  }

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
    return <>{children({ onUnauthorized: handleUnauthorized })}</>;
  }

  const showLegacyDisclosure = !bearerOnly && authConfig.legacyAdminKeyEnabled;

  return (
    <div className="admin-import admin-key-gate">
      <header className="admin-import__header">
        <h1>{title}</h1>
      </header>

      <section className="admin-gate-card" aria-labelledby="resource-gate-login-heading">
        <h2 id="resource-gate-login-heading" className="admin-gate-card__title">
          Đăng nhập quản trị
        </h2>
        <p className="admin-gate-card__subtitle">
          Sử dụng tài khoản quản trị đã được cấp quyền để tiếp tục.
        </p>

        {(authError || sessionExpiredNotice) && (
          <div className="survey-banner survey-banner--error" role="alert">
            <span>{authError ?? sessionExpiredNotice}</span>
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
            idPrefix="resource-gate-mfa"
            onSuccess={() => setMfaChallengeToken(null)}
            onCancel={() => {
              setMfaChallengeToken(null);
              setLoginError(null);
            }}
          />
        ) : (
          <form className="admin-gate-form" onSubmit={(e) => void handleLoginSubmit(e)}>
            <div className="iam-field">
              <label htmlFor="resource-login-email">Email</label>
              <input
                id="resource-login-email"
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
              <label htmlFor="resource-login-password">Mật khẩu</label>
              <input
                id="resource-login-password"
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
                  placeholder="Nhập khóa quản trị để tiếp tục"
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
