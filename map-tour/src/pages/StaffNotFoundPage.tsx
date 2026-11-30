import { Link, Navigate, useLocation } from 'react-router-dom';
import { AdminNav } from '../components/AdminNav';
import { AuthUnavailablePanel } from '../components/AuthUnavailablePanel';
import { ForbiddenPanel } from '../components/ForbiddenPanel';
import { useAuth } from '../context/AuthContext';
import {
  MFA_ENROLLMENT_PATH,
  STAFF_DASHBOARD_PATH,
  STAFF_LOGIN_PATH,
} from '../lib/portalAccess';

export function StaffNotFoundPage() {
  const { user, isLoading, authAvailable, isStaff, isLegacyKeyActive } = useAuth();
  const location = useLocation();

  if (authAvailable === null || isLoading) {
    return (
      <div className="admin-import">
        <header className="admin-import__header">
          <h1>Khu vực quản lý</h1>
        </header>
        <p className="survey-state">Đang kiểm tra phiên đăng nhập...</p>
      </div>
    );
  }

  if (authAvailable === false) {
    return <AuthUnavailablePanel />;
  }

  if (!user && !isLegacyKeyActive) {
    return (
      <Navigate
        to={`${STAFF_LOGIN_PATH}?next=${encodeURIComponent(location.pathname + location.search)}`}
        replace
      />
    );
  }

  if (user?.mfaEnrollmentRequired) {
    return <Navigate to={MFA_ENROLLMENT_PATH} replace />;
  }

  if (user && !isStaff) {
    return <ForbiddenPanel title="Khu vực quản lý" />;
  }

  return (
    <div className="admin-import" data-testid="staff-not-found">
      <header className="admin-import__header">
        <h1>Không tìm thấy trang quản lý</h1>
        <p>Đường dẫn bạn truy cập không tồn tại trong hệ thống quản lý.</p>
        <AdminNav current="" />
      </header>

      <section className="admin-gate-forbidden" role="status">
        <h2>Trang không tồn tại (404)</h2>
        <p>
          Vui lòng quay lại bảng điều khiển quản lý hoặc chọn một chức năng hợp lệ từ thanh điều
          hướng.
        </p>
        <div className="admin-gate-forbidden__actions">
          <Link to={STAFF_DASHBOARD_PATH} className="iam-btn iam-btn--primary">
            Về bảng điều khiển
          </Link>
          <Link to="/" className="iam-btn">
            Về website
          </Link>
        </div>
      </section>
    </div>
  );
}
