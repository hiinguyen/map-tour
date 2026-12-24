import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AdminKeyGate } from '../components/AdminKeyGate';
import { AdminNav } from '../components/AdminNav';
import { useAuth } from '../context/AuthContext';
import type { TenantKind, TenantStatus } from '../lib/auth';
import {
  decideTenant,
  listAdminTenants,
  listTenantMembers,
  type TenantAdminViewDto,
  type TenantMemberDto,
} from '../lib/iamApi';
import {
  formatIamErrorMessage,
  formatVnDateTime,
  TENANT_KIND_LABELS,
  TENANT_MEMBER_ROLE_LABELS,
  TENANT_STATUS_LABELS,
} from '../lib/iamLabels';

type StatusFilterTab = TenantStatus | '';
type TenantDecision = 'approve' | 'reject' | 'suspend' | 'reactivate';

const DECISION_LABELS: Readonly<Record<TenantDecision, string>> = {
  approve: 'Duyệt hồ sơ',
  reject: 'Từ chối hồ sơ',
  suspend: 'Đình chỉ tổ chức',
  reactivate: 'Kích hoạt lại tổ chức',
};

export function AdminTenantsPage() {
  return (
    <AdminKeyGate
      title="Tổ chức & đối tác"
      requiredPermission="tenant.V"
      requireGlobal
      bearerOnly
    >
      <AdminTenantsContent />
    </AdminKeyGate>
  );
}

function AdminTenantsContent() {
  const { hasPermission } = useAuth();
  const canDecide = hasPermission('tenant.A', { requireGlobal: true });

  const [statusFilter, setStatusFilter] = useState<StatusFilterTab>('pending');
  const [kindFilter, setKindFilter] = useState<TenantKind | ''>('');
  const [searchInput, setSearchInput] = useState('');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<TenantAdminViewDto[]>([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [selectedTenant, setSelectedTenant] = useState<TenantAdminViewDto | null>(null);
  const [members, setMembers] = useState<TenantMemberDto[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);

  const [decisionDialog, setDecisionDialog] = useState<TenantDecision | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const loadTenants = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await listAdminTenants({
        status: statusFilter || undefined,
        kind: kindFilter || undefined,
        q: searchInput.trim() || undefined,
        page,
        pageSize: 20,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setIsLoading(false);
    }
  }, [statusFilter, kindFilter, searchInput, page]);

  useEffect(() => {
    void loadTenants();
  }, [loadTenants]);

  async function handleSelectTenant(tenant: TenantAdminViewDto) {
    setSelectedTenant(tenant);
    setMembersLoading(true);
    try {
      const list = await listTenantMembers(tenant.id);
      setMembers(list);
    } catch {
      setMembers([]);
    } finally {
      setMembersLoading(false);
    }
  }

  async function handleConfirmDecision(event: FormEvent) {
    event.preventDefault();
    if (!selectedTenant || !decisionDialog) return;
    const noteRequired = decisionDialog === 'reject' || decisionDialog === 'suspend';
    if (noteRequired && !decisionNote.trim()) {
      setBanner({ kind: 'error', text: 'Vui lòng nhập lý do khi từ chối hoặc đình chỉ tổ chức.' });
      return;
    }

    setIsBusy(true);
    setBanner(null);
    try {
      const updated = await decideTenant(selectedTenant.id, {
        decision: decisionDialog,
        note: decisionNote.trim() || undefined,
      });
      setSelectedTenant(updated);
      setDecisionDialog(null);
      setDecisionNote('');
      setBanner({
        kind: 'success',
        text: `Đã cập nhật trạng thái "${updated.name}" thành "${TENANT_STATUS_LABELS[updated.status]}".`,
      });
      await loadTenants();
      const refreshedMembers = await listTenantMembers(updated.id).catch(() => []);
      setMembers(refreshedMembers);
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setIsBusy(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / 20));

  return (
    <div className="admin-import survey-page res-page">
      <header className="admin-import__header">
        <h1>Tổ chức &amp; đối tác</h1>
        <p>
          Xét duyệt hồ sơ đăng ký hộ kinh doanh và đơn vị lữ hành, theo dõi thành viên và trạng thái hoạt động.
        </p>
        <AdminNav current="/admin/tenants" />
      </header>

      <div className="iam-tabs" role="tablist" aria-label="Lọc trạng thái tổ chức">
        {(
          [
            ['pending', 'Chờ duyệt'],
            ['active', 'Đang hoạt động'],
            ['rejected', 'Bị từ chối'],
            ['suspended', 'Đình chỉ'],
            ['', 'Tất cả'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key || 'all'}
            type="button"
            role="tab"
            aria-selected={statusFilter === key}
            className={`iam-tab${statusFilter === key ? ' iam-tab--active' : ''}`}
            onClick={() => {
              setStatusFilter(key);
              setPage(1);
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <section className="iam-card" aria-label="Bộ lọc tổ chức">
        <div className="iam-filters-grid">
          <div className="iam-field">
            <label htmlFor="tenants-search">Tìm theo tên tổ chức</label>
            <input
              id="tenants-search"
              type="search"
              className="iam-input"
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                setPage(1);
              }}
              placeholder="Nhập tên hộ kinh doanh hoặc đơn vị..."
            />
          </div>
          <div className="iam-field">
            <label htmlFor="tenants-kind">Loại hình</label>
            <select
              id="tenants-kind"
              className="iam-select"
              value={kindFilter}
              onChange={(e) => {
                setKindFilter(e.target.value as TenantKind | '');
                setPage(1);
              }}
            >
              <option value="">Tất cả loại hình</option>
              <option value="merchant">Hộ kinh doanh / HTX</option>
              <option value="tour_operator">Đơn vị lữ hành</option>
            </select>
          </div>
        </div>
      </section>

      {banner && (
        <div
          className={`iam-banner iam-banner--${banner.kind === 'success' ? 'success' : 'error'}`}
          role="alert"
        >
          <span>{banner.text}</span>
        </div>
      )}

      <section className="iam-card" aria-label="Danh sách tổ chức">
        <div className="iam-card__header">
          <h2 className="iam-card__title">Danh sách tổ chức ({total})</h2>
        </div>

        {isLoading ? (
          <p>Đang tải danh sách tổ chức...</p>
        ) : items.length === 0 ? (
          <p className="iam-field__hint">Không có tổ chức nào ở trạng thái này.</p>
        ) : (
          <>
            <div className="iam-table-wrap iam-table-wrap--responsive">
              <table className="iam-table" data-testid="admin-tenants-table">
                <thead>
                  <tr>
                    <th>Tên tổ chức</th>
                    <th>Loại hình</th>
                    <th>Làng nghề</th>
                    <th>Trạng thái</th>
                    <th>Ngày gửi</th>
                    <th>Chi tiết</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((t) => (
                    <tr key={t.id}>
                      <td>
                        <strong>{t.name}</strong>
                        {t.description && <div className="iam-field__hint">{t.description}</div>}
                      </td>
                      <td>{TENANT_KIND_LABELS[t.kind] ?? t.kind}</td>
                      <td>{t.villageName || '—'}</td>
                      <td>
                        <span className={`iam-badge iam-badge--${t.status}`}>
                          {TENANT_STATUS_LABELS[t.status] ?? t.status}
                        </span>
                      </td>
                      <td>{formatVnDateTime(t.createdAt)}</td>
                      <td>
                        <button
                          type="button"
                          className="iam-btn iam-btn--sm"
                          onClick={() => void handleSelectTenant(t)}
                        >
                          Xem chi tiết
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="iam-cards-list iam-cards-list--responsive" data-testid="admin-tenants-cards">
              {items.map((t) => (
                <article key={t.id} className="iam-mobile-card" data-testid="admin-tenant-card">
                  <div className="iam-mobile-card__head">
                    <div style={{ minWidth: 0 }}>
                      <h3 className="iam-mobile-card__title">{t.name}</h3>
                      {t.description && <p className="iam-mobile-card__sub">{t.description}</p>}
                    </div>
                    <span className={`iam-badge iam-badge--${t.status}`} data-testid="card-status-badge">
                      {TENANT_STATUS_LABELS[t.status] ?? t.status}
                    </span>
                  </div>
                  <div className="iam-mobile-card__meta">
                    <div className="iam-mobile-card__row">
                      <span className="iam-mobile-card__label">Loại hình:</span>
                      <span>{TENANT_KIND_LABELS[t.kind] ?? t.kind}</span>
                    </div>
                    <div className="iam-mobile-card__row">
                      <span className="iam-mobile-card__label">Làng nghề:</span>
                      <span>{t.villageName || '—'}</span>
                    </div>
                    <div className="iam-mobile-card__row">
                      <span className="iam-mobile-card__label">Ngày gửi:</span>
                      <span>{formatVnDateTime(t.createdAt)}</span>
                    </div>
                  </div>
                  <div className="iam-mobile-card__actions">
                    <button
                      type="button"
                      className="iam-btn iam-btn--sm"
                      onClick={() => void handleSelectTenant(t)}
                    >
                      Xem chi tiết
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </>
        )}

        {totalPages > 1 && (
          <div className="iam-pager">
            <span>
              Trang {page} / {totalPages}
            </span>
            <div className="iam-actions">
              <button
                type="button"
                className="iam-btn iam-btn--sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
              >
                ← Trang trước
              </button>
              <button
                type="button"
                className="iam-btn iam-btn--sm"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Trang sau →
              </button>
            </div>
          </div>
        )}
      </section>

      {selectedTenant && (
        <section className="iam-card" aria-labelledby="tenant-detail-heading" data-testid="tenant-detail-panel">
          <div className="iam-card__header">
            <div>
              <h2 id="tenant-detail-heading" className="iam-card__title">
                {selectedTenant.name}
              </h2>
              <span className={`iam-badge iam-badge--${selectedTenant.status}`}>
                {TENANT_STATUS_LABELS[selectedTenant.status] ?? selectedTenant.status}
              </span>
            </div>
            <button
              type="button"
              className="iam-btn iam-btn--sm"
              onClick={() => setSelectedTenant(null)}
            >
              Đóng chi tiết
            </button>
          </div>

          <dl className="iam-kv-grid" style={{ marginBottom: '1rem' }}>
            <div>
              <dt>Loại hình</dt>
              <dd>{TENANT_KIND_LABELS[selectedTenant.kind] ?? selectedTenant.kind}</dd>
            </div>
            <div>
              <dt>Làng nghề</dt>
              <dd>{selectedTenant.villageName || '—'}</dd>
            </div>
            <div>
              <dt>Điện thoại liên hệ</dt>
              <dd>{selectedTenant.contactPhone || '—'}</dd>
            </div>
            <div>
              <dt>Email liên hệ</dt>
              <dd>{selectedTenant.contactEmail || '—'}</dd>
            </div>
            <div>
              <dt>Mô tả</dt>
              <dd>{selectedTenant.description || '—'}</dd>
            </div>
            {selectedTenant.decisionNote && (
              <div>
                <dt>Ghi chú quyết định</dt>
                <dd>{selectedTenant.decisionNote}</dd>
              </div>
            )}
          </dl>

          {canDecide && (
            <div className="iam-actions" style={{ marginBottom: '1rem' }}>
              {selectedTenant.status === 'pending' && (
                <>
                  <button
                    type="button"
                    className="iam-btn iam-btn--primary"
                    disabled={isBusy}
                    onClick={() => {
                      setDecisionNote('');
                      setDecisionDialog('approve');
                    }}
                  >
                    Duyệt hồ sơ
                  </button>
                  <button
                    type="button"
                    className="iam-btn iam-btn--danger"
                    disabled={isBusy}
                    onClick={() => {
                      setDecisionNote('');
                      setDecisionDialog('reject');
                    }}
                  >
                    Từ chối
                  </button>
                </>
              )}
              {selectedTenant.status === 'active' && (
                <button
                  type="button"
                  className="iam-btn iam-btn--danger"
                  disabled={isBusy}
                  onClick={() => {
                    setDecisionNote('');
                    setDecisionDialog('suspend');
                  }}
                >
                  Đình chỉ
                </button>
              )}
              {selectedTenant.status === 'suspended' && (
                <button
                  type="button"
                  className="iam-btn iam-btn--primary"
                  disabled={isBusy}
                  onClick={() => {
                    setDecisionNote('');
                    setDecisionDialog('reactivate');
                  }}
                >
                  Kích hoạt lại
                </button>
              )}
            </div>
          )}

          <h3 style={{ margin: '0.5rem 0 0.5rem', fontSize: '1rem' }}>
            Thành viên ({members.length})
          </h3>
          {membersLoading ? (
            <p>Đang tải danh sách thành viên...</p>
          ) : members.length === 0 ? (
            <p className="iam-field__hint">Chưa có thành viên nào.</p>
          ) : (
            <div className="iam-table-wrap">
              <table className="iam-table">
                <thead>
                  <tr>
                    <th>Họ tên</th>
                    <th>Email</th>
                    <th>Vai trò</th>
                    <th>Trạng thái</th>
                    <th>Tham gia lúc</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => (
                    <tr key={m.userId}>
                      <td>{m.fullName}</td>
                      <td>{m.email ?? '—'}</td>
                      <td>{TENANT_MEMBER_ROLE_LABELS[m.memberRole] ?? m.memberRole}</td>
                      <td>
                        <span className={`iam-badge iam-badge--${m.status}`}>
                          {m.status === 'active'
                            ? 'Hoạt động'
                            : m.status === 'pending'
                              ? 'Chờ duyệt'
                              : 'Đã thu hồi'}
                        </span>
                      </td>
                      <td>{formatVnDateTime(m.joinedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {decisionDialog && selectedTenant && (
        <div className="iam-modal-backdrop" role="presentation">
          <div
            className="iam-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="tenant-decision-title"
          >
            <h2 id="tenant-decision-title">
              {DECISION_LABELS[decisionDialog]}: {selectedTenant.name}
            </h2>
            <form className="iam-form" onSubmit={(e) => void handleConfirmDecision(e)}>
              <div className="iam-field">
                <label htmlFor="tenant-decision-note">
                  Ghi chú / Lý do{' '}
                  {decisionDialog === 'reject' || decisionDialog === 'suspend'
                    ? '(bắt buộc)'
                    : '(tuỳ chọn)'}
                </label>
                <textarea
                  id="tenant-decision-note"
                  className="iam-textarea"
                  required={decisionDialog === 'reject' || decisionDialog === 'suspend'}
                  maxLength={500}
                  value={decisionNote}
                  onChange={(e) => setDecisionNote(e.target.value)}
                  placeholder="Nhập ghi chú quyết định..."
                />
              </div>
              <div className="iam-actions">
                <button type="submit" className="iam-btn iam-btn--primary" disabled={isBusy}>
                  Xác nhận
                </button>
                <button
                  type="button"
                  className="iam-btn"
                  disabled={isBusy}
                  onClick={() => setDecisionDialog(null)}
                >
                  Huỷ
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
