import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { STAFF_DASHBOARD_PATH, STAFF_LOGIN_PATH } from '../lib/portalAccess';

export interface ForbiddenPanelProps {
  title?: string;
}

/**
 * In-place 403 access-denied panel rendered whenever an authenticated user lacks
 * permission to view an admin/staff page. Never redirects to login (no loop).
 */
export function ForbiddenPanel({ title }: ForbiddenPanelProps) {
  const { user, isStaff, logout } = useAuth();
  const navigate = useNavigate();

  async function handleLogout() {
    await logout();
    navigate(STAFF_LOGIN_PATH, { replace: true });
  }

  return (
    <div className="admin-import admin-key-gate">
      {title && (
        <header className="admin-import__header">
          <h1>{title}</h1>
        </header>
      )}
      <section className="admin-gate-forbidden" role="alert" data-testid="forbidden-panel">
        <h2>Bạn không có quyền truy cập trang này.</h2>
        <p>
          {user ? (
            <>
              Tài khoản <strong>{user.fullName}</strong> ({user.email}) hiện chưa được cấp quyền
              cho chức năng này. Nếu cần mở rộng phạm vi công việc, vui lòng liên hệ Quản trị hệ
              thống hoặc Chủ sở hữu.
            </>
          ) : (
            'Tài khoản hiện tại không có quyền truy cập chức năng này.'
          )}
        </p>
        <div className="admin-gate-forbidden__actions">
          {isStaff && (
            <Link to={STAFF_DASHBOARD_PATH} className="iam-btn iam-btn--primary">
              Về bảng điều khiển
            </Link>
          )}
          <Link
            to="/tai-khoan"
            className={isStaff ? 'iam-btn' : 'iam-btn iam-btn--primary'}
          >
            Về trang cá nhân
          </Link>
          <Link to="/" className="iam-btn">
            Về website
          </Link>
          <button type="button" className="iam-btn" onClick={() => void handleLogout()}>
            Đăng xuất
          </button>
        </div>
      </section>
    </div>
  );
}
