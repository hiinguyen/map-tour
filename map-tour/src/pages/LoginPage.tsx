import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { AccountMenu } from '../components/AccountMenu';
import { useAuth } from '../context/AuthContext';
import { formatIamErrorMessage } from '../lib/iamLabels';

function sanitizeNextPath(raw: string | null): string {
  if (!raw) return '/tai-khoan';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return '/tai-khoan';
  }
  if (trimmed === '/dang-nhap' || trimmed === '/dang-ky') {
    return '/tai-khoan';
  }
  return trimmed;
}

export function LoginPage() {
  const { user, isLoading, authConfig, sessionExpiredNotice, clearSessionExpiredNotice, login } = useAuth();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const nextPath = sanitizeNextPath(searchParams.get('next'));
  const registrationMessage =
    typeof (location.state as { registrationMessage?: unknown } | null)?.registrationMessage ===
    'string'
      ? (location.state as { registrationMessage: string }).registrationMessage
      : null;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isLoading && user) {
      navigate(nextPath, { replace: true });
    }
  }, [isLoading, user, navigate, nextPath]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    clearSessionExpiredNotice();
    setIsSubmitting(true);
    try {
      await login({ email: email.trim(), password });
      navigate(nextPath, { replace: true });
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
        <section className="iam-auth-card" aria-labelledby="login-heading">
          <h1 id="login-heading">Đăng nhập</h1>
          <p className="iam-auth-card__lead">
            Đăng nhập để quản lý hồ sơ cá nhân, theo dõi các đóng góp hoặc truy cập trang quản trị được cấp quyền.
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
              <input
                id="login-password"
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
                disabled={isSubmitting || !email.trim() || !password}
              >
                {isSubmitting ? 'Đang đăng nhập...' : 'Đăng nhập'}
              </button>
              <Link to="/" className="iam-btn">
                Về trang chủ
              </Link>
            </div>
          </form>

          <div className="iam-auth-card__footer">
            {authConfig.registrationOpen ? (
              <span>
                Chưa có tài khoản?{' '}
                <Link to="/dang-ky" className="admin-inline-link">
                  Đăng ký ngay
                </Link>
              </span>
            ) : (
              <span>Chức năng tự đăng ký hiện đang tạm đóng.</span>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
