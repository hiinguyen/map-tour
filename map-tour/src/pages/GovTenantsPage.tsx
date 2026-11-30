import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AccountMenu } from '../components/AccountMenu';
import { AuthUnavailablePanel } from '../components/AuthUnavailablePanel';
import { useAuth } from '../context/AuthContext';
import type { TenantKind } from '../lib/auth';
import { listGovTenants, type GovTenantDto } from '../lib/iamApi';
import {
  formatIamErrorMessage,
  formatVnDateTime,
  TENANT_KIND_LABELS,
  TENANT_STATUS_LABELS,
} from '../lib/iamLabels';
import { STAFF_DASHBOARD_PATH, STAFF_LOGIN_PATH } from '../lib/portalAccess';

const NO_JURISDICTION_MESSAGE =
  'Bạn chưa được phân công phạm vi quản lý. Bạn chỉ xem được dữ liệu công khai.';

export function GovTenantsPage() {
  const { user, isLoading, authAvailable } = useAuth();

  const [villageId, setVillageId] = useState('');
  const [kind, setKind] = useState<TenantKind | ''>('');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<GovTenantDto[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const isGovOfficer = Boolean(user?.roles.includes('ROLE_GOV_OFFICER'));
  const jurisdiction = user?.jurisdiction ?? [];
  const hasJurisdiction = isGovOfficer && jurisdiction.length > 0;

  const loadTenants = useCallback(async () => {
    if (!hasJurisdiction) return;
    setListLoading(true);
    setListError(null);
    try {
      const res = await listGovTenants({
        villageId: villageId || undefined,
        kind,
        q,
        page: 1,
        pageSize: 50,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setListError(formatIamErrorMessage(err));
    } finally {
      setListLoading(false);
    }
  }, [hasJurisdiction, villageId, kind, q]);

  useEffect(() => {
    setItems([]);
    setTotal(0);
    setListError(null);
    setVillageId('');
    setKind('');
    setQ('');
  }, [user?.id]);

  useEffect(() => {
    if (hasJurisdiction) {
      void loadTenants();
    }
  }, [hasJurisdiction, loadTenants]);

  if (authAvailable === false) {
    return <AuthUnavailablePanel />;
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
        {authAvailable === null || isLoading ? (
          <p className="survey-state">Đang tải dữ liệu...</p>
        ) : !user ? (
          <section className="iam-auth-card">
            <h1>Tổ chức thuộc phạm vi quản lý</h1>
            <p className="iam-auth-card__lead">
              Vui lòng đăng nhập bằng tài khoản Cơ quan quản lý để xem danh sách tổ chức trong địa bàn.
            </p>
            <div className="iam-actions">
              <Link
                to={`${STAFF_LOGIN_PATH}?next=${encodeURIComponent('/quan-ly/to-chuc')}`}
                className="iam-btn iam-btn--primary"
              >
                Đăng nhập
              </Link>
              <Link to="/" className="iam-btn">
                Về trang chủ
              </Link>
            </div>
          </section>
        ) : !isGovOfficer ? (
          <section className="iam-card" role="alert">
            <h1 style={{ margin: '0 0 0.5rem', color: 'var(--color-primary)' }}>
              Không có quyền truy cập
            </h1>
            <p>Chỉ tài khoản có vai trò Cơ quan quản lý mới có thể xem danh sách tổ chức theo địa bàn.</p>
            <div className="iam-actions">
              <Link to="/tai-khoan" className="iam-btn iam-btn--primary">
                Về tài khoản của tôi
              </Link>
              <Link to="/" className="iam-btn">
                Về trang chủ
              </Link>
            </div>
          </section>
        ) : !hasJurisdiction ? (
          <section className="iam-card" data-testid="gov-no-jurisdiction">
            <h1 style={{ margin: '0 0 0.5rem', color: 'var(--color-primary)' }}>
              Tổ chức thuộc phạm vi quản lý
            </h1>
            <div className="iam-banner iam-banner--warning" role="status">
              <span>{NO_JURISDICTION_MESSAGE}</span>
            </div>
            <div className="iam-actions">
              <Link to="/tai-khoan" className="iam-btn">
                Quay lại tài khoản
              </Link>
              <Link to="/" className="iam-btn iam-btn--primary">
                Xem trang công khai
              </Link>
            </div>
          </section>
        ) : (
          <>
            <div className="iam-card__header" style={{ marginBottom: '1rem' }}>
              <div>
                <h1 style={{ margin: '0 0 0.35rem', color: 'var(--color-primary)' }}>
                  Tổ chức thuộc phạm vi quản lý
                </h1>
                <div className="iam-chips" aria-label="Phạm vi quản lý được phân công">
                  {jurisdiction.map((v) => (
                    <span key={v.id} className="iam-badge iam-badge--system">
                      {v.name}
                    </span>
                  ))}
                </div>
              </div>
              <div className="iam-actions">
                <Link to={STAFF_DASHBOARD_PATH} className="iam-btn iam-btn--primary">
                  Bảng điều khiển
                </Link>
                <Link to="/tai-khoan" className="iam-btn">
                  Quay lại tài khoản
                </Link>
              </div>
            </div>

            <section className="iam-card" aria-labelledby="gov-tenants-heading">
              <div className="iam-card__header">
                <h2 id="gov-tenants-heading" className="iam-card__title">
                  Danh sách tổ chức đang hoạt động ({total})
                </h2>
                <span className="iam-field__hint">Chế độ chỉ đọc — không hiển thị thông tin liên hệ cá nhân</span>
              </div>

              <div className="iam-filters" style={{ marginBottom: '1rem' }}>
                <div className="iam-field">
                  <label htmlFor="gov-filter-village">Làng nghề</label>
                  <select
                    id="gov-filter-village"
                    className="iam-select"
                    value={villageId}
                    onChange={(e) => setVillageId(e.target.value)}
                  >
                    <option value="">Tất cả làng trong phạm vi</option>
                    {jurisdiction.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="iam-field">
                  <label htmlFor="gov-filter-kind">Loại hình</label>
                  <select
                    id="gov-filter-kind"
                    className="iam-select"
                    value={kind}
                    onChange={(e) => setKind(e.target.value as TenantKind | '')}
                  >
                    <option value="">Tất cả loại hình</option>
                    <option value="merchant">Hộ kinh doanh / HTX</option>
                    <option value="tour_operator">Đơn vị lữ hành</option>
                  </select>
                </div>

                <div className="iam-field">
                  <label htmlFor="gov-filter-q">Tìm kiếm theo tên</label>
                  <input
                    id="gov-filter-q"
                    type="search"
                    className="iam-input"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="Nhập tên tổ chức..."
                  />
                </div>
              </div>

              {listError && (
                <div className="iam-banner iam-banner--error" role="alert">
                  <span>{listError}</span>
                </div>
              )}

              {listLoading ? (
                <p>Đang tải danh sách tổ chức...</p>
              ) : items.length === 0 ? (
                <p className="iam-field__hint" data-testid="gov-tenants-empty">
                  Chưa có tổ chức đang hoạt động nào phù hợp với bộ lọc trong phạm vi quản lý của bạn.
                </p>
              ) : (
                <>
                  <div className="iam-table-wrap iam-table-wrap--responsive">
                    <table className="iam-table" data-testid="gov-tenants-table">
                      <thead>
                        <tr>
                          <th>Tên tổ chức</th>
                          <th>Loại hình</th>
                          <th>Làng nghề</th>
                          <th>Trạng thái</th>
                          <th>Ngày phê duyệt</th>
                          <th>Thành viên hoạt động</th>
                        </tr>
                      </thead>
                      <tbody>
                        {items.map((item) => (
                          <tr key={item.id}>
                            <td>
                              <strong>{item.name}</strong>
                            </td>
                            <td>{TENANT_KIND_LABELS[item.kind] ?? item.kind}</td>
                            <td>{item.village.name}</td>
                            <td>
                              <span className={`iam-badge iam-badge--${item.status}`}>
                                {TENANT_STATUS_LABELS[item.status] ?? item.status}
                              </span>
                            </td>
                            <td>{formatVnDateTime(item.approvedAt)}</td>
                            <td>{item.activeMemberCount}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="iam-cards-list iam-cards-list--responsive" data-testid="gov-tenants-cards">
                    {items.map((item) => (
                      <article key={item.id} className="iam-mobile-card" data-testid="gov-tenant-card">
                        <div className="iam-mobile-card__head">
                          <h3 className="iam-mobile-card__title">{item.name}</h3>
                          <span className={`iam-badge iam-badge--${item.status}`}>
                            {TENANT_STATUS_LABELS[item.status] ?? item.status}
                          </span>
                        </div>
                        <div className="iam-mobile-card__meta">
                          <div className="iam-mobile-card__row">
                            <span className="iam-mobile-card__label">Loại hình:</span>
                            <span>{TENANT_KIND_LABELS[item.kind] ?? item.kind}</span>
                          </div>
                          <div className="iam-mobile-card__row">
                            <span className="iam-mobile-card__label">Làng nghề:</span>
                            <span>{item.village.name}</span>
                          </div>
                          <div className="iam-mobile-card__row">
                            <span className="iam-mobile-card__label">Thành viên hoạt động:</span>
                            <span>{item.activeMemberCount}</span>
                          </div>
                          <div className="iam-mobile-card__row">
                            <span className="iam-mobile-card__label">Ngày phê duyệt:</span>
                            <span>{formatVnDateTime(item.approvedAt)}</span>
                          </div>
                        </div>
                      </article>
                    ))}
                  </div>
                </>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
