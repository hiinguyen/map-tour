import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';

const ADMIN_LINKS = [
  { to: '/admin/import', label: 'Nhập dữ liệu Excel' },
  { to: '/admin/kml', label: 'Nhập KML/KMZ' },
  { to: '/admin/villages', label: 'Làng' },
  { to: '/admin/sites', label: 'Điểm tham quan' },
  { to: '/admin/heritage-buildings', label: 'Công trình di sản' },
  { to: '/admin/data', label: 'Dữ liệu khác' },
  { to: '/admin/surveys', label: 'Hồ sơ người dân gửi' },
  { to: '/admin/resource-categories', label: 'Danh mục tài nguyên' },
  { to: '/admin/resources', label: 'Quản lý tài nguyên' },
  { to: '/admin/resource-import', label: 'Nhập tài nguyên' },
  { to: '/admin/resource-export', label: 'Xuất tài nguyên' },
  { to: '/admin/resource-templates', label: 'Mẫu Excel' },
  { to: '/admin/api-catalog', label: 'Danh mục API' },
];

type Props = {
  current: string;
};

export function AdminNav({ current }: Props) {
  const navRef = useRef<HTMLElement>(null);
  const activeRef = useRef<HTMLSpanElement>(null);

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
  }, [current]);

  return (
    <div className="admin-import__nav admin-nav-wrap">
      <nav ref={navRef} className="admin-nav" aria-label="Điều hướng quản trị">
        {ADMIN_LINKS.map((link) =>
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
  );
}
