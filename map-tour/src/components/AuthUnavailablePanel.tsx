import { Link } from 'react-router-dom';

export const AUTH_UNAVAILABLE_TITLE = 'Khu vực nội bộ';
export const AUTH_UNAVAILABLE_MESSAGE =
  'Chức năng đăng nhập và quản trị hiện chỉ sử dụng nội bộ. Vui lòng quay lại trang chủ để tiếp tục tham quan.';

/**
 * Neutral gate/page panel rendered when `GET /api/v1/auth/config` is unavailable
 * (e.g. blocked by Nginx on the public HTTP deployment). Contains zero input fields
 * so no credential, MFA code, or legacy admin key can ever be entered or submitted.
 */
export function AuthUnavailablePanel() {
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
        </div>
      </header>

      <main className="iam-public-main">
        <section
          className="iam-auth-card"
          aria-labelledby="auth-unavailable-heading"
          data-testid="auth-unavailable-panel"
        >
          <h1 id="auth-unavailable-heading">{AUTH_UNAVAILABLE_TITLE}</h1>
          <p className="iam-auth-card__lead">{AUTH_UNAVAILABLE_MESSAGE}</p>
          <div className="iam-actions">
            <Link to="/" className="iam-btn iam-btn--primary">
              Về trang chủ
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
