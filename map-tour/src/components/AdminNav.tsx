import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { formatAdminProfileLabel, formatRoleLabel } from '../lib/iamLabels';
import {
  legacyStaffSections,
  STAFF_DASHBOARD_PATH,
  STAFF_LOGIN_PATH,
  staffSections,
} from '../lib/portalAccess';

interface NavLinkItem {
  to: string;
  label: string;
}

type Props = {
  current: string;
};

export function AdminNav({ current }: Props) {
  const { user, isLegacyKeyActive, hasPermission, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);

  const visibleLinks = useMemo<NavLinkItem[]>(() => {
    const sections = user
      ? staffSections(user)
      : isLegacyKeyActive
        ? legacyStaffSections()
        : legacyStaffSections();

    const mapped: NavLinkItem[] = sections.map((section) => ({
      to: section.path,
      label: section.label,
    }));

    if (user && hasPermission('resource.V')) {
      mapped.push({ to: '/admin/cong-trinh', label: 'Hồ sơ công trình' });
    }

    return [
      { to: STAFF_DASHBOARD_PATH, label: 'Bảng điều khiển' },
      ...mapped,
      { to: '/', label: 'Về website' },
    ];
  }, [user, isLegacyKeyActive, hasPermission]);

  useEffect(() => {
    setMobileOpen(false);
  }, [current]);

  const activeLabel =
    visibleLinks.find((link) => link.to === current)?.label ?? 'Bảng điều khiển';

  async function handleLogout() {
    setMobileOpen(false);
    await logout();
    navigate(STAFF_LOGIN_PATH, { replace: true });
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
            {user.adminProfiles.length === 0 &&
              user.roles.includes('ROLE_GOV_OFFICER') && (
                <span className="iam-badge iam-badge--system">
                  {formatRoleLabel('ROLE_GOV_OFFICER')}
                </span>
              )}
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
        <nav
          className={`admin-nav${mobileOpen ? ' admin-nav--open' : ''}`}
          aria-label="Điều hướng quản trị"
        >
          <div className="admin-nav__mobile-bar">
            <button
              type="button"
              className="admin-nav__toggle"
              aria-expanded={mobileOpen}
              aria-controls="admin-nav-list"
              onClick={() => setMobileOpen((prev) => !prev)}
            >
              <span className="admin-nav__toggle-label">Menu quản trị</span>
              <span className="admin-nav__toggle-current">{activeLabel}</span>
              <span className="admin-nav__toggle-caret" aria-hidden="true">
                {mobileOpen ? '▴' : '▾'}
              </span>
            </button>
          </div>

          <div id="admin-nav-list" className="admin-nav__list">
            {visibleLinks.map((link) =>
              link.to === current ? (
                <span
                  key={link.to}
                  className="admin-nav__item admin-nav__item--active"
                  aria-current="page"
                >
                  {link.label}
                </span>
              ) : (
                <Link
                  key={link.to}
                  to={link.to}
                  className="admin-nav__item"
                  onClick={() => setMobileOpen(false)}
                >
                  {link.label}
                </Link>
              ),
            )}
          </div>
        </nav>
      </div>
    </div>
  );
}
