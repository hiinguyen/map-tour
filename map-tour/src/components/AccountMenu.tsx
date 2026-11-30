import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { STAFF_DASHBOARD_PATH } from '../lib/portalAccess';

export function AccountMenu() {
  const { user, isLoading, authAvailable, isStaff, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    setOpen(false);
  }, [location.pathname, location.search]);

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

  if (isLoading || authAvailable !== true) {
    return null;
  }

  if (!user) {
    const nextParam =
      location.pathname !== '/dang-nhap' &&
      location.pathname !== '/dang-ky' &&
      location.pathname !== '/admin/login'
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
            Tài khoản của tôi
          </Link>
          <Link to="/tai-khoan?tab=contributions" className="account-menu__item" role="menuitem">
            Đóng góp của tôi
          </Link>
          {isStaff && (
            <Link to={STAFF_DASHBOARD_PATH} className="account-menu__item" role="menuitem">
              Khu vực quản lý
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
