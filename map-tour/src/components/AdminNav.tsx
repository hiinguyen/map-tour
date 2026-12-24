import { useEffect, useMemo, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { formatAdminProfileLabel } from '../lib/iamLabels';

interface AdminNavLinkDef {
  to: string;
  label: string;
  permissions: readonly string[];
  requireGlobal?: boolean;
  /** True for legacy transitional shared-key users (keeps existing 13-link strip unchanged). */
  legacyVisible: boolean;
}

const ADMIN_LINKS: readonly AdminNavLinkDef[] = [
  { to: '/admin/import', label: 'Nhập dữ liệu Excel', permissions: ['village.C'], requireGlobal: true, legacyVisible: true },
  { to: '/admin/kml', label: 'Nhập KML/KMZ', permissions: ['village.U'], requireGlobal: true, legacyVisible: true },
  { to: '/admin/villages', label: 'Làng', permissions: ['village.U'], legacyVisible: true },
  { to: '/admin/sites', label: 'Điểm tham quan', permissions: ['village.V'], legacyVisible: true },
  { to: '/admin/heritage-buildings', label: 'Công trình di sản', permissions: ['village.V'], legacyVisible: true },
  { to: '/admin/data', label: 'Dữ liệu khác', permissions: ['resource.V'], requireGlobal: true, legacyVisible: true },
  { to: '/admin/surveys', label: 'Hồ sơ người dân gửi', permissions: ['contribution.V'], legacyVisible: true },
  { to: '/admin/resource-categories', label: 'Danh mục tài nguyên', permissions: ['category.V'], requireGlobal: true, legacyVisible: true },
  { to: '/admin/resources', label: 'Quản lý tài nguyên', permissions: ['resource.V'], legacyVisible: true },
  { to: '/admin/resource-import', label: 'Nhập tài nguyên', permissions: ['resource.C'], requireGlobal: true, legacyVisible: true },
  { to: '/admin/resource-export', label: 'Xuất tài nguyên', permissions: ['resource.E'], legacyVisible: true },
  { to: '/admin/resource-templates', label: 'Mẫu Excel', permissions: ['resource.V'], legacyVisible: true },
  { to: '/admin/api-catalog', label: 'Danh mục API', permissions: ['api_catalog.V'], legacyVisible: true },
  { to: '/admin/users', label: 'Người dùng và phân quyền', permissions: ['iam_user.V'], requireGlobal: true, legacyVisible: false },
  { to: '/admin/tenants', label: 'Tổ chức & đối tác', permissions: ['tenant.V'], requireGlobal: true, legacyVisible: false },
  { to: '/admin/roles', label: 'Vai trò & hồ sơ quyền', permissions: ['iam_role.V', 'iam_profile.V'], requireGlobal: true, legacyVisible: false },
  { to: '/admin/audit', label: 'Nhật ký quản trị', permissions: ['audit.V'], requireGlobal: true, legacyVisible: false },
];

type Props = {
  current: string;
};

export function AdminNav({ current }: Props) {
  const { user, isLegacyKeyActive, hasPermission, logout } = useAuth();
  const navigate = useNavigate();
  const navRef = useRef<HTMLElement>(null);
  const activeRef = useRef<HTMLSpanElement>(null);

  const visibleLinks = useMemo(() => {
    if (user) {
      return ADMIN_LINKS.filter((link) =>
        link.permissions.some((perm) =>
          hasPermission(perm, { requireGlobal: link.requireGlobal }),
        ),
      );
    }
    if (isLegacyKeyActive) {
      return ADMIN_LINKS.filter((link) => link.legacyVisible);
    }
    return ADMIN_LINKS.filter((link) => link.legacyVisible);
  }, [user, isLegacyKeyActive, hasPermission]);

  // On compact viewports (<= 768px), scroll the active item horizontally into view inside the strip
  useEffect(() => {
    function centerActive() {
      const navEl = navRef.current;
      const activeEl = activeRef.current;
      if (!navEl || !activeEl) return;
      if (navEl.scrollWidth <= navEl.clientWidth + 1) return;
      const targetLeft =
        activeEl.offsetLeft - Math.max(0, (navEl.clientWidth - activeEl.offsetWidth) / 2);
      navEl.scrollLeft = Math.max(0, targetLeft);
    }
    centerActive();
    window.addEventListener('resize', centerActive);
    return () => window.removeEventListener('resize', centerActive);
  }, [current, visibleLinks]);

  async function handleLogout() {
    await logout();
    navigate('/dang-nhap');
  }

  return (
    <div className="admin-import__nav">
      {user && (
        <div className="admin-nav-session" data-testid="admin-identity-bar">
          <div className="admin-nav-session__who">
            <strong className="admin-nav-session__name">{user.fullName}</strong>
            <span className="admin-nav-session__email">({user.email})</span>
            {user.adminProfiles.map((p) => (
              <span key={`${p.code}-${p.scopeType}`} className="iam-badge iam-badge--system">
                {formatAdminProfileLabel(p.code)}
                {p.scopeType === 'village' ? ' · Theo làng' : ''}
              </span>
            ))}
          </div>
          <div className="admin-nav-session__actions">
            <Link to="/tai-khoan" className="admin-nav-session__link">
              Tài khoản
            </Link>
            <button
              type="button"
              className="admin-nav-session__logout"
              onClick={() => void handleLogout()}
            >
              Đăng xuất
            </button>
          </div>
        </div>
      )}
      <div className="admin-nav-wrap">
        <nav ref={navRef} className="admin-nav" aria-label="Điều hướng quản trị">
          {visibleLinks.map((link) =>
            link.to === current ? (
              <span
                key={link.to}
                ref={activeRef}
                className="admin-nav__item admin-nav__item--active"
                aria-current="page"
              >
                {link.label}
              </span>
            ) : (
              <Link key={link.to} to={link.to} className="admin-nav__item">
                {link.label}
              </Link>
            ),
          )}
        </nav>
      </div>
    </div>
  );
}
