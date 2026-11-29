import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AdminKeyGate } from '../components/AdminKeyGate';
import { AdminNav } from '../components/AdminNav';
import { useAuth } from '../context/AuthContext';
import { fetchVillages } from '../lib/api';
import type { AdminScopeType } from '../lib/auth';
import {
  createUserAdminGrant,
  getAdminUserDetail,
  grantUserBusinessRole,
  listAdminProfiles,
  revokeAdminUserSessions,
  revokeUserAdminGrant,
  revokeUserBusinessRole,
  updateAdminUserStatus,
  type AdminProfileDto,
  type AdminUserDetailDto,
} from '../lib/iamApi';
import {
  AUDIT_OUTCOME_LABELS,
  formatAdminProfileLabel,
  formatAuditActionLabel,
  formatAuditActorLabel,
  formatIamErrorMessage,
  formatRoleLabel,
  formatVnDateTime,
  TENANT_KIND_LABELS,
  TENANT_MEMBER_ROLE_LABELS,
  TENANT_STATUS_LABELS,
  USER_STATUS_LABELS,
} from '../lib/iamLabels';
import type { Village } from '../types';

type StatusAction = 'lock' | 'unlock' | 'deactivate' | 'reactivate';

const STATUS_ACTION_LABELS: Readonly<Record<StatusAction, string>> = {
  lock: 'Khoá tài khoản',
  unlock: 'Mở khoá tài khoản',
  deactivate: 'Vô hiệu hoá tài khoản',
  reactivate: 'Kích hoạt lại tài khoản',
};

const ASSIGNABLE_ROLES = [
  'ROLE_TOURIST',
  'ROLE_RESIDENT',
  'ROLE_GOV_OFFICER',
] as const;

export function AdminUserDetailPage() {
  return (
    <AdminKeyGate
      title="Chi tiết người dùng"
      requiredPermission="iam_user.V"
      requireGlobal
      bearerOnly
    >
      <AdminUserDetailContent />
    </AdminKeyGate>
  );
}

function AdminUserDetailContent() {
  const { userId } = useParams<{ userId: string }>();
  const { user: currentUser, hasPermission } = useAuth();

  const canManageStatus = hasPermission('iam_user.U', { requireGlobal: true });
  const canManageRoles = hasPermission('iam_role.U', { requireGlobal: true });
  const canGrantAdmin = hasPermission('iam_grant.C', { requireGlobal: true });
  const canRevokeAdmin = hasPermission('iam_grant.U', { requireGlobal: true });

  const [detail, setDetail] = useState<AdminUserDetailDto | null>(null);
  const [profiles, setProfiles] = useState<AdminProfileDto[]>([]);
  const [villages, setVillages] = useState<Village[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  // Status reason dialog
  const [statusDialogAction, setStatusDialogAction] = useState<StatusAction | null>(null);
  const [statusReason, setStatusReason] = useState('');

  // Business role grant form
  const [newRole, setNewRole] = useState<'ROLE_TOURIST' | 'ROLE_RESIDENT' | 'ROLE_GOV_OFFICER'>(
    'ROLE_GOV_OFFICER',
  );
  const [roleVillageId, setRoleVillageId] = useState('');

  // Admin grant form (Owner only)
  const [grantProfileCode, setGrantProfileCode] = useState('DATA_EDITOR');
  const [grantScopeType, setGrantScopeType] = useState<AdminScopeType>('global');
  const [grantVillageIds, setGrantVillageIds] = useState<string[]>([]);
  const [grantReason, setGrantReason] = useState('');

  // Revoke grant dialog
  const [revokeGrantTarget, setRevokeGrantTarget] = useState<{
    id: string;
    profileCode: string;
  } | null>(null);
  const [revokeGrantReason, setRevokeGrantReason] = useState('');

  const villageNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const v of villages) {
      map.set(v.id, v.name);
    }
    return map;
  }, [villages]);

  const loadAll = useCallback(async () => {
    if (!userId) return;
    setIsLoading(true);
    setLoadError(null);
    try {
      const [loadedDetail, loadedVillages, loadedProfiles] = await Promise.all([
        getAdminUserDetail(userId),
        fetchVillages().catch(() => []),
        listAdminProfiles().catch(() => []),
      ]);
      setDetail(loadedDetail);
      setVillages(loadedVillages);
      setProfiles(loadedProfiles.filter((p) => p.status === 'active'));
    } catch (err) {
      setLoadError(formatIamErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleConfirmStatus(event: FormEvent) {
    event.preventDefault();
    if (!detail || !statusDialogAction) return;
    const requiresReason = statusDialogAction === 'lock' || statusDialogAction === 'deactivate';
    if (requiresReason && !statusReason.trim()) {
      setBanner({ kind: 'error', text: 'Vui lòng nhập lý do trước khi xác nhận.' });
      return;
    }

    setIsBusy(true);
    setBanner(null);
    try {
      await updateAdminUserStatus(detail.user.id, {
        action: statusDialogAction,
        reason: statusReason.trim() || undefined,
        revision: detail.user.revision,
      });
      setStatusDialogAction(null);
      setStatusReason('');
      setBanner({
        kind: 'success',
        text: `Đã thực hiện thao tác "${STATUS_ACTION_LABELS[statusDialogAction]}".`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
      setStatusDialogAction(null);
    } finally {
      setIsBusy(false);
    }
  }

  async function handleRevokeAllSessions() {
    if (!detail) return;
    setIsBusy(true);
    setBanner(null);
    try {
      const res = await revokeAdminUserSessions(detail.user.id);
      setBanner({
        kind: 'success',
        text: `Đã thu hồi ${res.revokedCount} phiên đăng nhập đang hoạt động.`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setIsBusy(false);
    }
  }

  async function handleGrantRole(event: FormEvent) {
    event.preventDefault();
    if (!detail) return;
    setIsBusy(true);
    setBanner(null);
    try {
      await grantUserBusinessRole(detail.user.id, {
        role: newRole,
        villageId: newRole === 'ROLE_RESIDENT' && roleVillageId ? roleVillageId : undefined,
      });
      setBanner({
        kind: 'success',
        text: `Đã gán vai trò "${formatRoleLabel(newRole)}".`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setIsBusy(false);
    }
  }

  async function handleRevokeRole(roleCode: string) {
    if (!detail) return;
    setIsBusy(true);
    setBanner(null);
    try {
      await revokeUserBusinessRole(detail.user.id, roleCode);
      setBanner({
        kind: 'success',
        text: `Đã thu hồi vai trò "${formatRoleLabel(roleCode)}".`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setIsBusy(false);
    }
  }

  function toggleGrantVillage(villageId: string) {
    setGrantVillageIds((prev) =>
      prev.includes(villageId) ? prev.filter((id) => id !== villageId) : [...prev, villageId],
    );
  }

  async function handleCreateAdminGrant(event: FormEvent) {
    event.preventDefault();
    if (!detail) return;
    if (grantScopeType === 'village' && grantVillageIds.length === 0) {
      setBanner({ kind: 'error', text: 'Vui lòng chọn ít nhất một làng nghề cho phạm vi Theo làng.' });
      return;
    }

    setIsBusy(true);
    setBanner(null);
    try {
      await createUserAdminGrant(detail.user.id, {
        profileCode: grantProfileCode,
        scopeType: grantScopeType,
        villageIds: grantScopeType === 'village' ? grantVillageIds : undefined,
        reason: grantReason.trim() || undefined,
      });
      setGrantReason('');
      setGrantVillageIds([]);
      setBanner({
        kind: 'success',
        text: `Đã cấp hồ sơ quyền "${formatAdminProfileLabel(grantProfileCode)}". Quyền có hiệu lực ngay ở yêu cầu tiếp theo.`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setIsBusy(false);
    }
  }

  async function handleConfirmRevokeGrant(event: FormEvent) {
    event.preventDefault();
    if (!detail || !revokeGrantTarget) return;
    setIsBusy(true);
    setBanner(null);
    try {
      await revokeUserAdminGrant(
        detail.user.id,
        revokeGrantTarget.id,
        revokeGrantReason.trim() || undefined,
      );
      setRevokeGrantTarget(null);
      setRevokeGrantReason('');
      setBanner({
        kind: 'success',
        text: `Đã thu hồi hồ sơ quyền "${formatAdminProfileLabel(revokeGrantTarget.profileCode)}".`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
      setRevokeGrantTarget(null);
    } finally {
      setIsBusy(false);
    }
  }

  const isSelf = Boolean(detail && currentUser && detail.user.id === currentUser.id);

  return (
    <div className="admin-import survey-page res-page">
      <header className="admin-import__header">
        <div className="survey-breadcrumb">
          <Link to="/admin/users">← Quay lại danh sách người dùng và phân quyền</Link>
        </div>
        <h1>{detail ? detail.user.fullName : 'Chi tiết người dùng'}</h1>
        <AdminNav current="/admin/users" />
      </header>

      {banner && (
        <div
          className={`iam-banner iam-banner--${banner.kind === 'success' ? 'success' : 'error'}`}
          role="alert"
        >
          <span>{banner.text}</span>
        </div>
      )}

      {isLoading ? (
        <p>Đang tải chi tiết tài khoản...</p>
      ) : loadError || !detail ? (
        <div className="iam-banner iam-banner--error" role="alert">
          <span>{loadError ?? 'Không tìm thấy tài khoản.'}</span>
        </div>
      ) : (
        <>
          {/* 1. THÔNG TIN & TRẠNG THÁI */}
          <section className="iam-card" aria-labelledby="user-overview-heading">
            <div className="iam-card__header">
              <h2 id="user-overview-heading" className="iam-card__title">
                Thông tin tài khoản &amp; trạng thái
              </h2>
              <span className={`iam-badge iam-badge--${detail.user.status}`}>
                {USER_STATUS_LABELS[detail.user.status] ?? detail.user.status}
              </span>
            </div>

            <dl className="iam-kv-grid" style={{ marginBottom: '1rem' }}>
              <div>
                <dt>Họ và tên</dt>
                <dd>{detail.user.fullName}</dd>
              </div>
              <div>
                <dt>Email</dt>
                <dd>{detail.user.email}</dd>
              </div>
              <div>
                <dt>Số điện thoại</dt>
                <dd>{detail.user.phone || '—'}</dd>
              </div>
              <div>
                <dt>Ngày tạo</dt>
                <dd>{formatVnDateTime(detail.user.createdAt)}</dd>
              </div>
              <div>
                <dt>Đăng nhập gần nhất</dt>
                <dd>{formatVnDateTime(detail.sessionSummary.lastLoginAt)}</dd>
              </div>
              <div>
                <dt>Phiên đang hoạt động</dt>
                <dd>{detail.sessionSummary.activeCount} phiên</dd>
              </div>
              {detail.user.statusReason && (
                <div>
                  <dt>Lý do trạng thái hiện tại</dt>
                  <dd>{detail.user.statusReason}</dd>
                </div>
              )}
            </dl>

            {canManageStatus && (
              <div className="iam-actions">
                {detail.user.status === 'active' && (
                  <>
                    <button
                      type="button"
                      className="iam-btn iam-btn--danger"
                      disabled={isBusy || isSelf}
                      onClick={() => {
                        setStatusReason('');
                        setStatusDialogAction('lock');
                      }}
                    >
                      Khoá tài khoản
                    </button>
                    <button
                      type="button"
                      className="iam-btn iam-btn--danger"
                      disabled={isBusy || isSelf}
                      onClick={() => {
                        setStatusReason('');
                        setStatusDialogAction('deactivate');
                      }}
                    >
                      Vô hiệu hoá tài khoản
                    </button>
                  </>
                )}
                {detail.user.status === 'locked' && (
                  <button
                    type="button"
                    className="iam-btn iam-btn--primary"
                    disabled={isBusy}
                    onClick={() => {
                      setStatusReason('');
                      setStatusDialogAction('unlock');
                    }}
                  >
                    Mở khoá tài khoản
                  </button>
                )}
                {detail.user.status === 'deactivated' && (
                  <button
                    type="button"
                    className="iam-btn iam-btn--primary"
                    disabled={isBusy}
                    onClick={() => {
                      setStatusReason('');
                      setStatusDialogAction('reactivate');
                    }}
                  >
                    Kích hoạt lại tài khoản
                  </button>
                )}
                <button
                  type="button"
                  className="iam-btn"
                  disabled={isBusy || detail.sessionSummary.activeCount === 0}
                  onClick={() => void handleRevokeAllSessions()}
                >
                  Thu hồi tất cả phiên
                </button>
              </div>
            )}
          </section>

          {/* 2. VAI TRÒ NGHIỆP VỤ */}
          <section className="iam-card" aria-labelledby="user-roles-heading">
            <h2 id="user-roles-heading" className="iam-card__title" style={{ marginBottom: '0.75rem' }}>
              Vai trò nghiệp vụ
            </h2>

            {detail.roles.length === 0 ? (
              <p className="iam-field__hint">Chưa có vai trò nghiệp vụ trực tiếp.</p>
            ) : (
              <div className="iam-table-wrap" style={{ marginBottom: '0.9rem' }}>
                <table className="iam-table">
                  <thead>
                    <tr>
                      <th>Vai trò</th>
                      <th>Làng nghề</th>
                      <th>Trạng thái</th>
                      <th>Thời điểm cấp</th>
                      {canManageRoles && <th>Thao tác</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {detail.roles.map((r, idx) => (
                      <tr key={`${r.roleCode}-${r.grantedAt}-${idx}`}>
                        <td>{formatRoleLabel(r.roleCode)}</td>
                        <td>{r.villageId ? villageNameById.get(r.villageId) ?? '—' : '—'}</td>
                        <td>
                          <span className={`iam-badge iam-badge--${r.status}`}>
                            {r.status === 'active' ? 'Đang hiệu lực' : 'Đã thu hồi'}
                          </span>
                        </td>
                        <td>{formatVnDateTime(r.grantedAt)}</td>
                        {canManageRoles && (
                          <td>
                            {r.status === 'active' && (
                              <button
                                type="button"
                                className="iam-btn iam-btn--danger iam-btn--sm"
                                disabled={isBusy}
                                onClick={() => void handleRevokeRole(r.roleCode)}
                              >
                                Thu hồi
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {canManageRoles && (
              <form className="iam-form" onSubmit={(e) => void handleGrantRole(e)}>
                <div className="iam-form-grid">
                  <div className="iam-field">
                    <label htmlFor="grant-business-role">Gán thêm vai trò nghiệp vụ</label>
                    <select
                      id="grant-business-role"
                      className="iam-select"
                      value={newRole}
                      onChange={(e) =>
                        setNewRole(
                          e.target.value as 'ROLE_TOURIST' | 'ROLE_RESIDENT' | 'ROLE_GOV_OFFICER',
                        )
                      }
                    >
                      {ASSIGNABLE_ROLES.map((code) => (
                        <option key={code} value={code}>
                          {formatRoleLabel(code)}
                        </option>
                      ))}
                    </select>
                  </div>
                  {newRole === 'ROLE_RESIDENT' && (
                    <div className="iam-field">
                      <label htmlFor="grant-role-village">Làng nghề (cho Người dân địa phương)</label>
                      <select
                        id="grant-role-village"
                        className="iam-select"
                        value={roleVillageId}
                        onChange={(e) => setRoleVillageId(e.target.value)}
                      >
                        <option value="">— Chọn làng nghề —</option>
                        {villages.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
                <div className="iam-actions">
                  <button type="submit" className="iam-btn iam-btn--primary iam-btn--sm" disabled={isBusy}>
                    Gán vai trò
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* 3. QUYỀN QUẢN TRỊ (OWNER ONLY FOR GRANT/REVOKE) */}
          <section className="iam-card" aria-labelledby="user-grants-heading">
            <h2 id="user-grants-heading" className="iam-card__title" style={{ marginBottom: '0.75rem' }}>
              Quyền quản trị hệ thống
            </h2>

            {detail.adminGrants.length === 0 ? (
              <p className="iam-field__hint">Tài khoản này chưa được cấp hồ sơ quyền quản trị nào.</p>
            ) : (
              <div className="iam-table-wrap" style={{ marginBottom: '1rem' }}>
                <table className="iam-table">
                  <thead>
                    <tr>
                      <th>Hồ sơ quyền</th>
                      <th>Phạm vi</th>
                      <th>Trạng thái</th>
                      <th>Lý do</th>
                      <th>Cấp lúc</th>
                      {canRevokeAdmin && <th>Thao tác</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {detail.adminGrants.map((g) => (
                      <tr key={g.id}>
                        <td>
                          <strong>{formatAdminProfileLabel(g.profileCode)}</strong>
                        </td>
                        <td>
                          {g.scopeType === 'global'
                            ? 'Toàn hệ thống'
                            : `Theo làng: ${g.villageIds
                                .map((vid) => villageNameById.get(vid) ?? 'Làng đã chọn')
                                .join(', ')}`}
                        </td>
                        <td>
                          <span className={`iam-badge iam-badge--${g.status}`}>
                            {g.status === 'active' ? 'Đang hiệu lực' : 'Đã thu hồi'}
                          </span>
                        </td>
                        <td>{g.reason || '—'}</td>
                        <td>{formatVnDateTime(g.grantedAt)}</td>
                        {canRevokeAdmin && (
                          <td>
                            {g.status === 'active' && (
                              <button
                                type="button"
                                className="iam-btn iam-btn--danger iam-btn--sm"
                                disabled={isBusy}
                                onClick={() => {
                                  setRevokeGrantReason('');
                                  setRevokeGrantTarget({ id: g.id, profileCode: g.profileCode });
                                }}
                              >
                                Thu hồi quyền
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {canGrantAdmin && (
              <form
                className="iam-form"
                onSubmit={(e) => void handleCreateAdminGrant(e)}
                data-testid="admin-grant-form"
              >
                <h3 style={{ margin: '0.5rem 0 0', fontSize: '1rem' }}>
                  Cấp hồ sơ quyền quản trị mới
                </h3>
                <div className="iam-form-grid">
                  <div className="iam-field">
                    <label htmlFor="grant-profile">Hồ sơ quản trị</label>
                    <select
                      id="grant-profile"
                      className="iam-select"
                      value={grantProfileCode}
                      onChange={(e) => {
                        const nextCode = e.target.value;
                        setGrantProfileCode(nextCode);
                        if (nextCode === 'OWNER') {
                          setGrantScopeType('global');
                        }
                      }}
                    >
                      {profiles.map((p) => (
                        <option key={p.code} value={p.code}>
                          {formatAdminProfileLabel(p.code, p.name)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="iam-field">
                    <label htmlFor="grant-scope">Phạm vi áp dụng</label>
                    <select
                      id="grant-scope"
                      className="iam-select"
                      value={grantScopeType}
                      disabled={grantProfileCode === 'OWNER'}
                      onChange={(e) => setGrantScopeType(e.target.value as AdminScopeType)}
                    >
                      <option value="global">Toàn hệ thống</option>
                      <option value="village">Theo làng</option>
                    </select>
                  </div>
                </div>

                {grantScopeType === 'village' && (
                  <div className="iam-field">
                    <span className="iam-field__label">Chọn các làng nghề được phép quản lý</span>
                    <div className="iam-checkbox-grid">
                      {villages.map((v) => (
                        <label key={v.id} className="iam-checkbox-item">
                          <input
                            type="checkbox"
                            checked={grantVillageIds.includes(v.id)}
                            onChange={() => toggleGrantVillage(v.id)}
                          />
                          <span>{v.name}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                <div className="iam-field">
                  <label htmlFor="grant-reason">Lý do cấp quyền (tuỳ chọn)</label>
                  <input
                    id="grant-reason"
                    type="text"
                    className="iam-input"
                    maxLength={300}
                    value={grantReason}
                    onChange={(e) => setGrantReason(e.target.value)}
                    placeholder="Ví dụ: Phân công biên tập dữ liệu làng Ước Lễ"
                  />
                </div>

                <div className="iam-actions">
                  <button
                    type="submit"
                    className="iam-btn iam-btn--primary"
                    disabled={isBusy || isSelf || detail.user.status !== 'active'}
                  >
                    Cấp quyền quản trị
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* 4. TỔ CHỨC THAM GIA */}
          <section className="iam-card" aria-labelledby="user-tenants-heading">
            <h2 id="user-tenants-heading" className="iam-card__title" style={{ marginBottom: '0.75rem' }}>
              Tổ chức tham gia ({detail.memberships.length})
            </h2>
            {detail.memberships.length === 0 ? (
              <p className="iam-field__hint">Người dùng chưa thuộc tổ chức hoặc hộ kinh doanh nào.</p>
            ) : (
              <div className="iam-table-wrap">
                <table className="iam-table">
                  <thead>
                    <tr>
                      <th>Tên tổ chức</th>
                      <th>Loại hình</th>
                      <th>Vai trò</th>
                      <th>Trạng thái tổ chức</th>
                      <th>Tham gia lúc</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.memberships.map((m) => (
                      <tr key={`${m.tenantId}-${m.joinedAt}`}>
                        <td>{m.name}</td>
                        <td>{TENANT_KIND_LABELS[m.kind] ?? m.kind}</td>
                        <td>{TENANT_MEMBER_ROLE_LABELS[m.memberRole] ?? m.memberRole}</td>
                        <td>
                          <span className={`iam-badge iam-badge--${m.tenantStatus}`}>
                            {TENANT_STATUS_LABELS[m.tenantStatus] ?? m.tenantStatus}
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

          {/* 5. LỊCH SỬ GẦN ĐÂY */}
          <section className="iam-card" aria-labelledby="user-history-heading">
            <h2 id="user-history-heading" className="iam-card__title" style={{ marginBottom: '0.75rem' }}>
              Lịch sử hoạt động gần đây
            </h2>
            {detail.recentAuditEvents.length === 0 ? (
              <p className="iam-field__hint">Chưa có sự kiện nào được ghi nhận cho tài khoản này.</p>
            ) : (
              <>
                <div className="iam-table-wrap iam-table-wrap--responsive">
                  <table className="iam-table" data-testid="user-history-table">
                    <thead>
                      <tr>
                        <th>Thời điểm</th>
                        <th>Hành động</th>
                        <th>Người thực hiện</th>
                        <th>Kết quả</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.recentAuditEvents.map((ev) => (
                        <tr key={ev.id}>
                          <td>{formatVnDateTime(ev.occurredAt)}</td>
                          <td>{formatAuditActionLabel(ev.action)}</td>
                          <td>{formatAuditActorLabel(ev)}</td>
                          <td>
                            <span className={`iam-badge iam-badge--${ev.outcome}`}>
                              {AUDIT_OUTCOME_LABELS[ev.outcome] ?? ev.outcome}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="iam-cards-list iam-cards-list--responsive" data-testid="user-history-cards">
                  {detail.recentAuditEvents.map((ev) => (
                    <article key={ev.id} className="iam-mobile-card">
                      <div className="iam-mobile-card__head">
                        <h3 className="iam-mobile-card__title">{formatAuditActionLabel(ev.action)}</h3>
                        <span className={`iam-badge iam-badge--${ev.outcome}`} data-testid="card-result-badge">
                          {AUDIT_OUTCOME_LABELS[ev.outcome] ?? ev.outcome}
                        </span>
                      </div>
                      <div className="iam-mobile-card__meta">
                        <div className="iam-mobile-card__row">
                          <span className="iam-mobile-card__label">Người thực hiện:</span>
                          <span>{formatAuditActorLabel(ev)}</span>
                        </div>
                        <div className="iam-mobile-card__row">
                          <span className="iam-mobile-card__label">Thời điểm:</span>
                          <span>{formatVnDateTime(ev.occurredAt)}</span>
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

      {/* Dialog xác nhận thay đổi trạng thái */}
      {statusDialogAction && (
        <div className="iam-modal-backdrop" role="presentation">
          <div
            className="iam-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="status-dialog-title"
          >
            <h2 id="status-dialog-title">{STATUS_ACTION_LABELS[statusDialogAction]}</h2>
            <p className="iam-field__hint" style={{ marginBottom: '0.85rem' }}>
              {statusDialogAction === 'lock' || statusDialogAction === 'deactivate'
                ? 'Toàn bộ phiên đăng nhập của tài khoản này sẽ bị thu hồi ngay lập tức.'
                : 'Tài khoản sẽ được khôi phục trạng thái Đang hoạt động.'}
            </p>
            <form className="iam-form" onSubmit={(e) => void handleConfirmStatus(e)}>
              <div className="iam-field">
                <label htmlFor="status-dialog-reason">
                  Lý do{' '}
                  {statusDialogAction === 'lock' || statusDialogAction === 'deactivate'
                    ? '(bắt buộc)'
                    : '(tuỳ chọn)'}
                </label>
                <textarea
                  id="status-dialog-reason"
                  className="iam-textarea"
                  required={statusDialogAction === 'lock' || statusDialogAction === 'deactivate'}
                  maxLength={500}
                  value={statusReason}
                  onChange={(e) => setStatusReason(e.target.value)}
                  placeholder="Ghi rõ lý do để lưu vào nhật ký quản trị..."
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
                  onClick={() => setStatusDialogAction(null)}
                >
                  Huỷ
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Dialog thu hồi admin grant */}
      {revokeGrantTarget && (
        <div className="iam-modal-backdrop" role="presentation">
          <div
            className="iam-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="revoke-grant-title"
          >
            <h2 id="revoke-grant-title">
              Thu hồi quyền {formatAdminProfileLabel(revokeGrantTarget.profileCode)}
            </h2>
            <p className="iam-field__hint" style={{ marginBottom: '0.85rem' }}>
              Quyền quản trị sẽ chấm dứt ngay ở yêu cầu tiếp theo của người dùng.
            </p>
            <form className="iam-form" onSubmit={(e) => void handleConfirmRevokeGrant(e)}>
              <div className="iam-field">
                <label htmlFor="revoke-grant-reason">Lý do thu hồi (tuỳ chọn)</label>
                <textarea
                  id="revoke-grant-reason"
                  className="iam-textarea"
                  maxLength={300}
                  value={revokeGrantReason}
                  onChange={(e) => setRevokeGrantReason(e.target.value)}
                  placeholder="Ví dụ: Hoàn thành nhiệm vụ biên tập..."
                />
              </div>
              <div className="iam-actions">
                <button type="submit" className="iam-btn iam-btn--danger" disabled={isBusy}>
                  Xác nhận thu hồi
                </button>
                <button
                  type="button"
                  className="iam-btn"
                  disabled={isBusy}
                  onClick={() => setRevokeGrantTarget(null)}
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
