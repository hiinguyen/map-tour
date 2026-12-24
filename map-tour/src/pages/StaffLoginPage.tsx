import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { AuthUnavailablePanel } from '../components/AuthUnavailablePanel';
import { MfaVerifyStep } from '../components/MfaVerifyStep';
import { PasswordInput } from '../components/PasswordInput';
import { useAuth } from '../context/AuthContext';
import { formatIamErrorMessage } from '../lib/iamLabels';
import {
  isBearerOnlyStaffPath,
  postLoginTarget,
  STAFF_DASHBOARD_PATH,
  STAFF_NOT_AUTHORIZED_MESSAGE,
} from '../lib/portalAccess';
import { sanitizeNextPath } from '../lib/safeRedirect';

function resolveLegacyTarget(rawNext: string | null): string {
  const safe = sanitizeNextPath(rawNext, STAFF_DASHBOARD_PATH);
  const pathOnly = safe.split(/[?#]/, 1)[0];
  if (pathOnly === STAFF_DASHBOARD_PATH || pathOnly.startsWith(`${STAFF_DASHBOARD_PATH}/`)) {
    return safe;
  }
  return STAFF_DASHBOARD_PATH;
}

export function StaffLoginPage() {
  const {
    user,
    isLoading,
    authAvailable,
    authConfig,
    authConfigLoaded,
    isLegacyKeyActive,
    sessionExpiredNotice,
    clearSessionExpiredNotice,
    login,
    logout,
    saveLegacyKey,
  } = useAuth();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const rawNext = searchParams.get('next');
  const routeAuthError =
    typeof (location.state as { authError?: unknown } | null)?.authError === 'string'
      ? (location.state as { authError: string }).authError
      : null;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaChallengeToken, setMfaChallengeToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [adminKeyInput, setAdminKeyInput] = useState('');
  const targetIsBearerOnly = Boolean(rawNext && isBearerOnlyStaffPath(rawNext));

  if (authAvailable === false) {
    return <AuthUnavailablePanel />;
  }

  if (authAvailable === true && !isLoading && user) {
    const target = postLoginTarget('staff', user, rawNext);
    if (target) {
      return <Navigate to={target} replace />;
    }
  }

  if (authAvailable === true && !isLoading && !user && isLegacyKeyActive && !targetIsBearerOnly) {
    return <Navigate to={resolveLegacyTarget(rawNext)} replace />;
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    clearSessionExpiredNotice();
    setIsSubmitting(true);
    try {
      const result = await login({ email: email.trim(), password });
      if (result.kind === 'mfa_required') {
        setPassword('');
        setMfaChallengeToken(result.challengeToken);
        return;
      }
      const target = postLoginTarget('staff', result.user, rawNext);
      if (target) {
        navigate(target, { replace: true });
      }
    } catch (err) {
      setError(formatIamErrorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  }

  function handleSaveKey(event: FormEvent) {
    event.preventDefault();
    const trimmed = adminKeyInput.trim();
    if (!trimmed) return;
    setError(null);
    clearSessionExpiredNotice();
    saveLegacyKey(trimmed);
    navigate(resolveLegacyTarget(rawNext), { replace: true });
  }

  async function handleLogoutAndStay() {
    await logout();
    setEmail('');
    setPassword('');
    setError(null);
  }

  const showLegacyDisclosure =
    authConfigLoaded && authConfig.legacyAdminKeyEnabled && !targetIsBearerOnly;

  return (
    <div className="iam-public-shell iam-staff-shell">
      <header className="iam-staff-header">
        <div className="iam-staff-header__inner">
          <Link to="/" className="iam-staff-header__brand">
            <span className="motif-seal" aria-hidden="true">
              Ð
            </span>
            <span className="iam-staff-header__brand-text">
              <strong>Làng nghề di sản Việt Nam</strong>
              <span className="iam-staff-header__tag">Khu vực quản lý</span>
            </span>
          </Link>
          <Link to="/" className="iam-staff-header__back">
            Về website
          </Link>
        </div>
      </header>

      <main className="iam-public-main">
        {authAvailable === null || isLoading ? (
          <p className="survey-state">Đang kiểm tra phiên đăng nhập...</p>
        ) : user ? (
          /* Logged in as a non-staff account (staff accounts redirect in useEffect above) */
          <section
            className="iam-auth-card iam-auth-card--staff"
            aria-labelledby="staff-no-access-heading"
            data-testid="staff-login-unauthorized"
          >
            <h1 id="staff-no-access-heading">Đăng nhập hệ thống quản lý</h1>
            <p className="iam-auth-card__lead">Dành cho cán bộ quản lý và quản trị viên</p>

            <div className="iam-banner iam-banner--warning" role="alert">
              <span>{STAFF_NOT_AUTHORIZED_MESSAGE}</span>
            </div>

            <p className="iam-staff-who-note">
              Bạn đang đăng nhập bằng tài khoản <strong>{user.fullName}</strong> ({user.email}).
            </p>

            <div className="iam-actions">
              <Link to="/tai-khoan" className="iam-btn iam-btn--primary">
                Tài khoản của tôi
              </Link>
              <Link to="/" className="iam-btn">
                Về website
              </Link>
              <button
                type="button"
                className="iam-btn"
                onClick={() => void handleLogoutAndStay()}
              >
                Đăng xuất
              </button>
            </div>
          </section>
        ) : (
          <section
            className="iam-auth-card iam-auth-card--staff"
            aria-labelledby="staff-login-heading"
          >
            <h1 id="staff-login-heading">Đăng nhập hệ thống quản lý</h1>
            <p className="iam-auth-card__lead">Dành cho cán bộ quản lý và quản trị viên</p>

            {isLegacyKeyActive && targetIsBearerOnly && !error && (
              <div className="iam-banner iam-banner--warning" role="alert">
                <span>
                  Trang này yêu cầu đăng nhập bằng tài khoản quản trị cá nhân (không hỗ trợ khoá
                  quản trị dùng chung).
                </span>
              </div>
            )}

            {sessionExpiredNotice && (
              <div className="iam-banner iam-banner--warning" role="alert">
                <span>{sessionExpiredNotice}</span>
              </div>
            )}

            {routeAuthError && !error && (
              <div className="iam-banner iam-banner--error" role="alert">
                <span>{routeAuthError}</span>
              </div>
            )}

            {error && (
              <div className="iam-banner iam-banner--error" role="alert">
                <span>{error}</span>
              </div>
            )}

            {mfaChallengeToken ? (
              <MfaVerifyStep
                challengeToken={mfaChallengeToken}
                idPrefix="staff-login-mfa"
                onSuccess={(loggedInUser) => {
                  setMfaChallengeToken(null);
                  const target = postLoginTarget('staff', loggedInUser, rawNext);
                  if (target) {
                    navigate(target, { replace: true });
                  }
                }}
                onCancel={() => {
                  setMfaChallengeToken(null);
                  setError(null);
                }}
              />
            ) : (
              <form className="iam-form" onSubmit={(e) => void handleSubmit(e)}>
                <div className="iam-field">
                  <label htmlFor="staff-login-email">Email</label>
                  <input
                    id="staff-login-email"
                    type="email"
                    className="iam-input"
                    autoComplete="username"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="canbo@donvi.vn"
                  />
                </div>

                <div className="iam-field">
                  <label htmlFor="staff-login-password">Mật khẩu</label>
                  <PasswordInput
                    id="staff-login-password"
                    value={password}
                    onChange={setPassword}
                    required
                    autoComplete="current-password"
                  />
                </div>

                <div className="iam-actions">
                  <button
                    type="submit"
                    className="iam-btn iam-btn--primary"
                    disabled={isSubmitting || !email.trim() || !password}
                  >
                    {isSubmitting ? 'Đang đăng nhập...' : 'Đăng nhập'}
                  </button>
                  <Link to="/" className="iam-btn">
                    Về website
                  </Link>
                </div>
              </form>
            )}

            {!mfaChallengeToken && showLegacyDisclosure && (
              <details className="admin-gate-legacy" data-testid="staff-legacy-key-disclosure">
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
        )}
      </main>
    </div>
  );
}
