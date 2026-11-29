import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AdminKeyGate } from '../components/AdminKeyGate';
import { AdminNav } from '../components/AdminNav';
import type { UserStatus } from '../lib/auth';
import {
  listAdminProfiles,
  listAdminUsers,
  type AdminProfileDto,
  type AdminUserListItem,
} from '../lib/iamApi';
import {
  formatAdminProfileLabel,
  formatIamErrorMessage,
  formatRoleLabel,
  formatVnDateTime,
  USER_STATUS_LABELS,
} from '../lib/iamLabels';

const PAGE_SIZE = 20;

const ROLE_FILTER_OPTIONS = [
  'ROLE_TOURIST',
  'ROLE_RESIDENT',
  'ROLE_MERCHANT',
  'ROLE_TOUR_OPERATOR',
  'ROLE_GOV_OFFICER',
  'ROLE_ADMIN',
] as const;

export function AdminUsersListPage() {
  return (
    <AdminKeyGate
      title="Người dùng và phân quyền"
      requiredPermission="iam_user.V"
      requireGlobal
      bearerOnly
    >
      <AdminUsersListContent />
    </AdminKeyGate>
  );
}

function AdminUsersListContent() {
  const [searchParams, setSearchParams] = useSearchParams();

  const qParam = searchParams.get('q') ?? '';
  const statusParam = (searchParams.get('status') ?? '') as UserStatus | '';
  const roleParam = searchParams.get('role') ?? '';
  const profileParam = searchParams.get('profile') ?? '';
  const pageParam = Math.max(1, Number.parseInt(searchParams.get('page') ?? '1', 10) || 1);

  const [searchInput, setSearchInput] = useState(qParam);
  const [profiles, setProfiles] = useState<AdminProfileDto[]>([]);
  const [items, setItems] = useState<AdminUserListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSearchInput(qParam);
  }, [qParam]);

  const updateParams = useCallback(
    (patch: Record<string, string | null>) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (!v) next.delete(k);
            else next.set(k, v);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === qParam) return;
    const timer = window.setTimeout(() => {
      updateParams({ q: trimmed || null, page: null });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput, qParam, updateParams]);

  useEffect(() => {
    void listAdminProfiles()
      .then((list) => setProfiles(list))
      .catch(() => undefined);
  }, []);

  const loadUsers = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await listAdminUsers({
        q: qParam || undefined,
        status: statusParam || undefined,
        role: roleParam || undefined,
        profile: profileParam || undefined,
        page: pageParam,
        pageSize: PAGE_SIZE,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(formatIamErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }, [qParam, statusParam, roleParam, profileParam, pageParam]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="admin-import survey-page res-page">
      <header className="admin-import__header">
        <h1>Người dùng và phân quyền</h1>
        <p>
          Tìm kiếm tài khoản, quản lý trạng thái hoạt động, vai trò nghiệp vụ và hồ sơ quyền quản trị.
        </p>
        <AdminNav current="/admin/users" />
      </header>

      <section className="iam-card" aria-label="Bộ lọc người dùng">
        <div className="iam-filters-grid">
          <div className="iam-field">
            <label htmlFor="users-search">Tìm theo họ tên hoặc email</label>
            <input
              id="users-search"
              type="search"
              className="iam-input"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Gõ có dấu hoặc không dấu..."
            />
          </div>

          <div className="iam-field">
            <label htmlFor="users-filter-status">Trạng thái</label>
            <select
              id="users-filter-status"
              className="iam-select"
              value={statusParam}
              onChange={(e) => updateParams({ status: e.target.value || null, page: null })}
            >
              <option value="">Tất cả trạng thái</option>
              <option value="active">Đang hoạt động</option>
              <option value="locked">Đang bị khoá</option>
              <option value="deactivated">Đã vô hiệu hoá</option>
            </select>
          </div>

          <div className="iam-field">
            <label htmlFor="users-filter-role">Vai trò nghiệp vụ</label>
            <select
              id="users-filter-role"
              className="iam-select"
              value={roleParam}
              onChange={(e) => updateParams({ role: e.target.value || null, page: null })}
            >
              <option value="">Tất cả vai trò</option>
              {ROLE_FILTER_OPTIONS.map((code) => (
                <option key={code} value={code}>
                  {formatRoleLabel(code)}
                </option>
              ))}
            </select>
          </div>

          <div className="iam-field">
            <label htmlFor="users-filter-profile">Hồ sơ quản trị</label>
            <select
              id="users-filter-profile"
              className="iam-select"
              value={profileParam}
              onChange={(e) => updateParams({ profile: e.target.value || null, page: null })}
            >
              <option value="">Tất cả hồ sơ quản trị</option>
              {profiles.map((p) => (
                <option key={p.code} value={p.code}>
                  {formatAdminProfileLabel(p.code, p.name)}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {error && (
        <div className="iam-banner iam-banner--error" role="alert">
          <span>{error}</span>
          <button type="button" className="iam-btn iam-btn--sm" onClick={() => void loadUsers()}>
            Thử lại
          </button>
        </div>
      )}

      <section className="iam-card" aria-label="Danh sách tài khoản người dùng">
        <div className="iam-card__header">
          <h2 className="iam-card__title">Danh sách tài khoản ({total})</h2>
        </div>

        {isLoading ? (
          <p>Đang tải danh sách người dùng...</p>
        ) : items.length === 0 ? (
          <p className="iam-field__hint">Không tìm thấy tài khoản nào phù hợp bộ lọc hiện tại.</p>
        ) : (
          <>
            <div className="iam-table-wrap iam-table-wrap--responsive">
              <table className="iam-table" data-testid="admin-users-table">
                <thead>
                  <tr>
                    <th>Họ tên &amp; Email</th>
                    <th>Trạng thái</th>
                    <th>Vai trò</th>
                    <th>Hồ sơ quản trị</th>
                    <th>Đăng nhập gần nhất</th>
                    <th>Chi tiết</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((u) => (
                    <tr key={u.id}>
                      <td>
                        <div>
                          <strong>{u.fullName}</strong>
                        </div>
                        <div className="iam-field__hint">{u.email}</div>
                      </td>
                      <td>
                        <span className={`iam-badge iam-badge--${u.status}`}>
                          {USER_STATUS_LABELS[u.status] ?? u.status}
                        </span>
                      </td>
                      <td>
                        <div className="iam-chips">
                          {u.roles.map((r) => (
                            <span key={r} className="iam-badge">
                              {formatRoleLabel(r)}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td>
                        {u.adminProfiles.length === 0 ? (
                          <span className="iam-field__hint">—</span>
                        ) : (
                          <div className="iam-chips">
                            {u.adminProfiles.map((p) => (
                              <span key={`${p.code}-${p.scopeType}`} className="iam-badge iam-badge--system">
                                {formatAdminProfileLabel(p.code)}
                                {p.scopeType === 'village' ? ' (Theo làng)' : ''}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td>{formatVnDateTime(u.lastLoginAt)}</td>
                      <td>
                        <Link to={`/admin/users/${u.id}`} className="admin-inline-link">
                          Xem &amp; phân quyền
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="iam-cards-list iam-cards-list--responsive" data-testid="admin-users-cards">
              {items.map((u) => (
                <article key={u.id} className="iam-mobile-card" data-testid="admin-user-card">
                  <div className="iam-mobile-card__head">
                    <div style={{ minWidth: 0 }}>
                      <h3 className="iam-mobile-card__title">{u.fullName}</h3>
                      <p className="iam-mobile-card__sub">{u.email}</p>
                    </div>
                    <span className={`iam-badge iam-badge--${u.status}`} data-testid="card-status-badge">
                      {USER_STATUS_LABELS[u.status] ?? u.status}
                    </span>
                  </div>
                  <div className="iam-mobile-card__meta">
                    <div className="iam-mobile-card__row">
                      <span className="iam-mobile-card__label">Vai trò:</span>
                      <div className="iam-chips">
                        {u.roles.map((r) => (
                          <span key={r} className="iam-badge">
                            {formatRoleLabel(r)}
                          </span>
                        ))}
                      </div>
                    </div>
                    {u.adminProfiles.length > 0 && (
                      <div className="iam-mobile-card__row">
                        <span className="iam-mobile-card__label">Hồ sơ quản trị:</span>
                        <div className="iam-chips">
                          {u.adminProfiles.map((p) => (
                            <span key={`${p.code}-${p.scopeType}`} className="iam-badge iam-badge--system">
                              {formatAdminProfileLabel(p.code)}
                              {p.scopeType === 'village' ? ' (Theo làng)' : ''}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    <div className="iam-mobile-card__row">
                      <span className="iam-mobile-card__label">Đăng nhập gần nhất:</span>
                      <span>{formatVnDateTime(u.lastLoginAt)}</span>
                    </div>
                  </div>
                  <div className="iam-mobile-card__actions">
                    <Link to={`/admin/users/${u.id}`} className="iam-btn iam-btn--sm">
                      Xem &amp; phân quyền
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          </>
        )}

        {totalPages > 1 && (
          <div className="iam-pager">
            <span>
              Trang {pageParam} / {totalPages} · Tổng {total} tài khoản
            </span>
            <div className="iam-actions">
              <button
                type="button"
                className="iam-btn iam-btn--sm"
                disabled={pageParam <= 1}
                onClick={() => updateParams({ page: String(pageParam - 1) })}
              >
                ← Trang trước
              </button>
              <button
                type="button"
                className="iam-btn iam-btn--sm"
                disabled={pageParam >= totalPages}
                onClick={() => updateParams({ page: String(pageParam + 1) })}
              >
                Trang sau →
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
