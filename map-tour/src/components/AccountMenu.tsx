import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export function resolveFirstAdminRoute(
  hasPermission: (code: string, options?: { requireGlobal?: boolean }) => boolean,
): string {
  if (hasPermission('iam_user.V', { requireGlobal: true })) return '/admin/users';
  if (hasPermission('resource.V')) return '/admin/resources';
  if (hasPermission('contribution.V')) return '/admin/surveys';
  if (hasPermission('tenant.V', { requireGlobal: true })) return '/admin/tenants';
  if (hasPermission('category.V', { requireGlobal: true })) return '/admin/resource-categories';
  if (hasPermission('village.V')) return '/admin/villages';
  if (hasPermission('audit.V', { requireGlobal: true })) return '/admin/audit';
  if (hasPermission('api_catalog.V')) return '/admin/api-catalog';
  return '/admin/resources';
}

export function AccountMenu() {
  const { user, isLoading, hasPermission, hasAnyAdminPermission, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!open) return;
    function handleOutsideClick(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  if (isLoading) {
    return null;
  }

  if (!user) {
    const nextParam =
      location.pathname !== '/dang-nhap' && location.pathname !== '/dang-ky'
        ? `?next=${encodeURIComponent(location.pathname + location.search)}`
        : '';
    return (
      <div className="account-menu">
        <Link to={`/dang-nhap${nextParam}`} className="account-menu__login-link">
          Đăng nhập
        </Link>
      </div>
    );
  }

  const initial = (user.fullName.trim().charAt(0) || user.email.charAt(0) || 'T').toUpperCase();
  const adminHome = resolveFirstAdminRoute(hasPermission);

  async function handleLogout() {
    setOpen(false);
    await logout();
    navigate('/');
  }

  return (
    <div className="account-menu" ref={menuRef}>
      <button
        type="button"
        className="account-menu__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="account-menu__avatar" aria-hidden="true">
          {initial}
        </span>
        <span className="account-menu__name">{user.fullName}</span>
        <span aria-hidden="true">▾</span>
      </button>

      {open && (
        <div className="account-menu__dropdown" role="menu" aria-label="Tài khoản người dùng">
          <Link to="/tai-khoan" className="account-menu__item" role="menuitem">
            Tài khoản
          </Link>
          <Link to="/tai-khoan/bao-mat" className="account-menu__item" role="menuitem">
            {user.mfaEnrollmentRequired ? 'Thiết lập bảo mật (MFA)' : 'Bảo mật'}
          </Link>
          {user.roles.includes('ROLE_GOV_OFFICER') && (
            <Link to="/quan-ly/to-chuc" className="account-menu__item" role="menuitem">
              Tổ chức thuộc phạm vi quản lý
            </Link>
          )}
          {hasAnyAdminPermission && (
            <Link to={adminHome} className="account-menu__item" role="menuitem">
              Quản trị
            </Link>
          )}
          <button
            type="button"
            className="account-menu__item account-menu__item--danger"
            role="menuitem"
            onClick={() => void handleLogout()}
          >
            Đăng xuất
          </button>
        </div>
      )}
    </div>
  );
}
