import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

export function WorkAdminSubnav({ current }: { current: 'list' | 'import' | 'review' | 'detail' }) {
  const { hasPermission } = useAuth();
  const canImport = hasPermission('resource.C');
  const canReview = hasPermission('resource.A') || hasPermission('resource.P');

  return (
    <div className="work-admin__subnav" role="navigation" aria-label="Phân hệ hồ sơ công trình">
      <Link
        to="/admin/cong-trinh"
        className={
          current === 'list' ? 'work-admin__btn work-admin__btn--active' : 'work-admin__btn'
        }
      >
        Danh sách hồ sơ
      </Link>
      {canImport && (
        <Link
          to="/admin/cong-trinh/nhap"
          className={
            current === 'import' ? 'work-admin__btn work-admin__btn--active' : 'work-admin__btn'
          }
        >
          Nhập hồ sơ
        </Link>
      )}
      {canReview && (
        <Link
          to="/admin/cong-trinh/duyet"
          className={
            current === 'review' ? 'work-admin__btn work-admin__btn--active' : 'work-admin__btn'
          }
        >
          Hàng đợi duyệt
        </Link>
      )}
    </div>
  );
}
