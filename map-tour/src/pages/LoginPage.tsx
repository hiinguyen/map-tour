import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { AccountMenu } from '../components/AccountMenu';
import { AuthUnavailablePanel } from '../components/AuthUnavailablePanel';
import { MfaVerifyStep } from '../components/MfaVerifyStep';
import { PasswordInput } from '../components/PasswordInput';
import { useAuth } from '../context/AuthContext';
import { formatIamErrorMessage } from '../lib/iamLabels';
import { postLoginTarget } from '../lib/portalAccess';

export function LoginPage() {
  const {
    user,
    isLoading,
    authAvailable,
    authConfig,
    authConfigLoaded,
    sessionExpiredNotice,
    clearSessionExpiredNotice,
    login,
  } = useAuth();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const rawNext = searchParams.get('next');
  const registrationMessage =
    typeof (location.state as { registrationMessage?: unknown } | null)?.registrationMessage ===
    'string'
      ? (location.state as { registrationMessage: string }).registrationMessage
      : null;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaChallengeToken, setMfaChallengeToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (authAvailable === true && !isLoading && user) {
      const target = postLoginTarget('public', user, rawNext);
      if (target) {
        navigate(target, { replace: true });
      }
    }
  }, [authAvailable, isLoading, user, navigate, rawNext]);

  if (authAvailable === false) {
    return <AuthUnavailablePanel />;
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
      const target = postLoginTarget('public', result.user, rawNext);
      if (target) {
        navigate(target, { replace: true });
      }
    } catch (err) {
      setError(formatIamErrorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="iam-public-shell">
      <header className="iam-public-header">
        <div className="iam-public-header__inner">
          <Link to="/" className="portal__brand">
            <span className="motif-seal" aria-hidden="true">
              Ð
            </span>
            Làng nghề di sản Việt Nam
          </Link>
          <AccountMenu />
        </div>
      </header>

      <main className="iam-public-main">
        {authAvailable === null || isLoading ? (
          <p className="survey-state">Đang kiểm tra phiên đăng nhập...</p>
        ) : (
        <section className="iam-auth-card" aria-labelledby="login-heading">
          <h1 id="login-heading">Đăng nhập</h1>
          <p className="iam-auth-card__lead">
            Đăng nhập để quản lý hồ sơ cá nhân và theo dõi các đóng góp của bạn.
          </p>

          {registrationMessage && (
            <div className="iam-banner iam-banner--success" role="status">
              <span>{registrationMessage}</span>
            </div>
          )}

          {sessionExpiredNotice && (
            <div className="iam-banner iam-banner--warning" role="alert">
              <span>{sessionExpiredNotice}</span>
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
              idPrefix="login-mfa"
              onSuccess={(loggedInUser) => {
                setMfaChallengeToken(null);
                const target = postLoginTarget('public', loggedInUser, rawNext);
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
                <label htmlFor="login-email">Email</label>
                <input
                  id="login-email"
                  type="email"
                  className="iam-input"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="ban@vidu.vn"
                />
              </div>

              <div className="iam-field">
                <label htmlFor="login-password">Mật khẩu</label>
                <PasswordInput
                  id="login-password"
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
                  Về trang chủ
                </Link>
              </div>
            </form>
          )}

          <div className="iam-auth-card__footer iam-auth-card__footer--stacked">
            {authConfigLoaded && authConfig.registrationOpen && (
              <span>
                Chưa có tài khoản?{' '}
                <Link to="/dang-ky" className="admin-inline-link">
                  Đăng ký ngay
                </Link>
              </span>
            )}
          </div>
        </section>
        )}
      </main>
    </div>
  );
}
