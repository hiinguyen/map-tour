import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AccountMenu } from '../components/AccountMenu';
import { AuthUnavailablePanel } from '../components/AuthUnavailablePanel';
import { MfaSecurityPanel } from '../components/MfaSecurityPanel';
import { useAuth } from '../context/AuthContext';
import { fetchVillages } from '../lib/api';
import type { TenantKind } from '../lib/auth';
import { STAFF_DASHBOARD_PATH } from '../lib/portalAccess';
import {
  addTenantMember,
  applyTenant,
  changeMyPassword,
  listMyContributions,
  listMySessions,
  listMyTenants,
  listTenantMembers,
  revokeAllMySessions,
  revokeMySession,
  revokeTenantMember,
  updateMyProfile,
  type MyContributionDto,
  type TenantMemberDto,
  type TenantViewDto,
  type UserSessionDto,
} from '../lib/iamApi';
import {
  CONTRIBUTION_FORM_LABELS,
  CONTRIBUTION_STATUS_LABELS,
  formatAdminProfileLabel,
  formatIamErrorMessage,
  formatRoleLabel,
  formatVnDateTime,
  TENANT_KIND_LABELS,
  TENANT_MEMBER_ROLE_LABELS,
  TENANT_STATUS_LABELS,
  USER_STATUS_LABELS,
} from '../lib/iamLabels';
import type { Village } from '../types';

type AccountTab = 'profile' | 'security' | 'password' | 'sessions' | 'contributions' | 'tenants';

const VALID_ACCOUNT_TABS = new Set<AccountTab>([
  'profile',
  'security',
  'password',
  'sessions',
  'contributions',
  'tenants',
]);

function resolveTabParam(raw: string | null, fallback: AccountTab): AccountTab {
  if (raw && VALID_ACCOUNT_TABS.has(raw as AccountTab)) {
    return raw as AccountTab;
  }
  return fallback;
}

export function AccountPage({ initialTab = 'profile' }: { initialTab?: AccountTab } = {}) {
  const {
    user,
    isLoading,
    authAvailable,
    authConfig,
    authConfigLoaded,
    isStaff,
    logout,
    refreshUser,
  } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const queryTab = searchParams.get('tab');

  const [activeTab, setActiveTab] = useState<AccountTab>(() =>
    resolveTabParam(queryTab, initialTab),
  );

  useEffect(() => {
    setActiveTab(resolveTabParam(queryTab, initialTab));
  }, [initialTab, queryTab]);

  // Profile tab
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMessage, setProfileMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Password tab
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordMessage, setPasswordMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Sessions tab
  const [sessions, setSessions] = useState<UserSessionDto[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsMessage, setSessionsMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Contributions tab
  const [contributions, setContributions] = useState<MyContributionDto[]>([]);
  const [contributionsLoading, setContributionsLoading] = useState(false);
  const [contributionsError, setContributionsError] = useState<string | null>(null);

  // Tenants tab
  const [villages, setVillages] = useState<Village[]>([]);
  const [tenants, setTenants] = useState<TenantViewDto[]>([]);
  const [tenantsLoading, setTenantsLoading] = useState(false);
  const [tenantsMessage, setTenantsMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [tenantKind, setTenantKind] = useState<TenantKind>('merchant');
  const [tenantName, setTenantName] = useState('');
  const [tenantVillageSlug, setTenantVillageSlug] = useState('');
  const [tenantPhone, setTenantPhone] = useState('');
  const [tenantEmail, setTenantEmail] = useState('');
  const [tenantDescription, setTenantDescription] = useState('');
  const [applyingTenant, setApplyingTenant] = useState(false);

  // Expanded tenant members management
  const [expandedTenantId, setExpandedTenantId] = useState<string | null>(null);
  const [tenantMembers, setTenantMembers] = useState<TenantMemberDto[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [memberEmail, setMemberEmail] = useState('');
  const [memberRole, setMemberRole] = useState<'manager' | 'collaborator'>('collaborator');
  const [memberBusy, setMemberBusy] = useState(false);

  useEffect(() => {
    if (user) {
      setFullName(user.fullName);
      setPhone(user.phone ?? '');
    } else {
      setFullName('');
      setPhone('');
    }
  }, [user?.fullName, user?.phone, user?.id]);

  useEffect(() => {
    // Clear cached account-scoped lists/messages whenever the active user changes or logs out
    setSessions([]);
    setSessionsMessage(null);
    setContributions([]);
    setContributionsError(null);
    setTenants([]);
    setTenantsMessage(null);
    setExpandedTenantId(null);
    setTenantMembers([]);
    setProfileMessage(null);
    setPasswordMessage(null);
  }, [user?.id]);

  useEffect(() => {
    if (authAvailable !== true) return;
    void fetchVillages()
      .then((list) => setVillages(list))
      .catch(() => undefined);
  }, [authAvailable]);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    setSessionsMessage(null);
    try {
      const list = await listMySessions();
      setSessions(list);
    } catch (error) {
      setSessionsMessage({ kind: 'error', text: formatIamErrorMessage(error) });
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  const loadContributions = useCallback(async () => {
    setContributionsLoading(true);
    setContributionsError(null);
    try {
      const list = await listMyContributions();
      setContributions(list);
    } catch (error) {
      setContributionsError(formatIamErrorMessage(error));
    } finally {
      setContributionsLoading(false);
    }
  }, []);

  const loadTenants = useCallback(async () => {
    setTenantsLoading(true);
    try {
      const list = await listMyTenants();
      setTenants(list);
    } catch (error) {
      setTenantsMessage({ kind: 'error', text: formatIamErrorMessage(error) });
    } finally {
      setTenantsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    if (activeTab === 'sessions') {
      void loadSessions();
    } else if (activeTab === 'contributions') {
      void loadContributions();
    } else if (activeTab === 'tenants') {
      void loadTenants();
    }
  }, [activeTab, user, loadSessions, loadContributions, loadTenants]);

  async function handleSaveProfile(event: FormEvent) {
    event.preventDefault();
    setProfileMessage(null);
    setProfileSaving(true);
    try {
      await updateMyProfile({
        fullName: fullName.trim(),
        phone: phone.trim() || null,
      });
      setProfileMessage({ kind: 'success', text: 'Đã lưu thay đổi hồ sơ cá nhân.' });
    } catch (error) {
      setProfileMessage({ kind: 'error', text: formatIamErrorMessage(error) });
    } finally {
      setProfileSaving(false);
    }
  }

  async function handleChangePassword(event: FormEvent) {
    event.preventDefault();
    setPasswordMessage(null);
    if (newPassword.length < 10) {
      setPasswordMessage({ kind: 'error', text: 'Mật khẩu mới phải dài tối thiểu 10 ký tự.' });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordMessage({ kind: 'error', text: 'Mật khẩu xác nhận không khớp.' });
      return;
    }
    setPasswordSaving(true);
    try {
      const res = await changeMyPassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setPasswordMessage({
        kind: 'success',
        text:
          res.revokedOtherSessions > 0
            ? `Đổi mật khẩu thành công và đã đăng xuất ${res.revokedOtherSessions} thiết bị khác.`
            : 'Đổi mật khẩu thành công.',
      });
    } catch (error) {
      setPasswordMessage({ kind: 'error', text: formatIamErrorMessage(error) });
    } finally {
      setPasswordSaving(false);
    }
  }

  async function handleRevokeSession(session: UserSessionDto) {
    setSessionsMessage(null);
    try {
      await revokeMySession(session.id);
      if (session.isCurrent) {
        await logout();
        navigate('/dang-nhap', { replace: true });
        return;
      }
      setSessionsMessage({ kind: 'success', text: 'Đã đăng xuất phiên thiết bị đã chọn.' });
      await loadSessions();
    } catch (error) {
      setSessionsMessage({ kind: 'error', text: formatIamErrorMessage(error) });
    }
  }

  async function handleRevokeOtherSessions() {
    const others = sessions.filter((s) => !s.isCurrent);
    if (others.length === 0) return;
    setSessionsMessage(null);
    try {
      for (const s of others) {
        await revokeMySession(s.id);
      }
      setSessionsMessage({
        kind: 'success',
        text: `Đã đăng xuất ${others.length} thiết bị khác.`,
      });
      await loadSessions();
    } catch (error) {
      setSessionsMessage({ kind: 'error', text: formatIamErrorMessage(error) });
    }
  }

  async function handleRevokeAllSessions() {
    setSessionsMessage(null);
    try {
      await revokeAllMySessions();
      await logout();
      navigate('/dang-nhap', { replace: true });
    } catch (error) {
      setSessionsMessage({ kind: 'error', text: formatIamErrorMessage(error) });
    }
  }

  async function handleApplyTenant(event: FormEvent) {
    event.preventDefault();
    setTenantsMessage(null);
    setApplyingTenant(true);
    try {
      const created = await applyTenant({
        kind: tenantKind,
        name: tenantName.trim(),
        villageSlug: tenantVillageSlug || undefined,
        contactPhone: tenantPhone.trim() || undefined,
        contactEmail: tenantEmail.trim() || undefined,
        description: tenantDescription.trim() || undefined,
      });
      setTenantName('');
      setTenantPhone('');
      setTenantEmail('');
      setTenantDescription('');
      setTenantsMessage({
        kind: 'success',
        text: `Đã gửi hồ sơ đăng ký "${created.name}". Hồ sơ đang ở trạng thái Chờ duyệt.`,
      });
      await loadTenants();
      await refreshUser();
    } catch (error) {
      setTenantsMessage({ kind: 'error', text: formatIamErrorMessage(error) });
    } finally {
      setApplyingTenant(false);
    }
  }

  async function handleToggleTenantMembers(tenant: TenantViewDto) {
    if (expandedTenantId === tenant.id) {
      setExpandedTenantId(null);
      return;
    }
    setExpandedTenantId(tenant.id);
    setMembersLoading(true);
    setTenantsMessage(null);
    try {
      const list = await listTenantMembers(tenant.id);
      setTenantMembers(list);
    } catch (error) {
      setTenantsMessage({ kind: 'error', text: formatIamErrorMessage(error) });
    } finally {
      setMembersLoading(false);
    }
  }

  async function handleAddMember(event: FormEvent, tenantId: string) {
    event.preventDefault();
    setMemberBusy(true);
    setTenantsMessage(null);
    try {
      await addTenantMember(tenantId, {
        email: memberEmail.trim(),
        memberRole,
      });
      setMemberEmail('');
      const list = await listTenantMembers(tenantId);
      setTenantMembers(list);
      setTenantsMessage({ kind: 'success', text: 'Đã thêm thành viên vào tổ chức.' });
    } catch (error) {
      setTenantsMessage({ kind: 'error', text: formatIamErrorMessage(error) });
    } finally {
      setMemberBusy(false);
    }
  }

  async function handleRevokeMember(tenantId: string, userId: string) {
    setMemberBusy(true);
    setTenantsMessage(null);
    try {
      await revokeTenantMember(tenantId, userId);
      const list = await listTenantMembers(tenantId);
      setTenantMembers(list);
      setTenantsMessage({ kind: 'success', text: 'Đã thu hồi quyền thành viên.' });
    } catch (error) {
      setTenantsMessage({ kind: 'error', text: formatIamErrorMessage(error) });
    } finally {
      setMemberBusy(false);
    }
  }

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
          <p className="survey-state">Đang tải thông tin tài khoản...</p>
        ) : !user ? (
          <section className="iam-auth-card">
            <h1>Tài khoản của tôi</h1>
            <p className="iam-auth-card__lead">
              Vui lòng đăng nhập để xem và quản lý thông tin tài khoản của bạn.
            </p>
            <div className="iam-actions">
              <Link to="/dang-nhap?next=%2Ftai-khoan" className="iam-btn iam-btn--primary">
                Đăng nhập
              </Link>
              {(!authConfigLoaded || authConfig.registrationOpen) && (
                <Link to="/dang-ky" className="iam-btn">
                  Đăng ký tài khoản
                </Link>
              )}
            </div>
          </section>
        ) : (
          <>
            <div className="iam-card__header" style={{ marginBottom: '1rem' }}>
              <div>
                <h1 style={{ margin: '0 0 0.25rem', color: 'var(--color-primary)' }}>
                  Tài khoản của tôi
                </h1>
                <p style={{ margin: 0, color: 'var(--color-on-surface-variant)' }}>
                  {user.fullName} · {user.email}
                </p>
              </div>
              <div className="iam-actions">
                {isStaff && (
                  <Link to={STAFF_DASHBOARD_PATH} className="iam-btn iam-btn--primary">
                    Khu vực quản lý
                  </Link>
                )}
                <button
                  type="button"
                  className="iam-btn"
                  onClick={() => void logout().then(() => navigate('/'))}
                >
                  Đăng xuất
                </button>
              </div>
            </div>

            <div className="iam-tabs" role="tablist" aria-label="Mục tài khoản">
              {(
                [
                  ['profile', 'Hồ sơ'],
                  ['security', 'Bảo mật'],
                  ['password', 'Đổi mật khẩu'],
                  ['sessions', 'Phiên đăng nhập'],
                  ['contributions', 'Đóng góp của tôi'],
                  ['tenants', 'Tổ chức của tôi'],
                ] as const
              ).map(([tabKey, label]) => (
                <button
                  key={tabKey}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tabKey}
                  className={`iam-tab${activeTab === tabKey ? ' iam-tab--active' : ''}`}
                  onClick={() => {
                    setActiveTab(tabKey);
                    if (tabKey === 'security') {
                      navigate('/tai-khoan/bao-mat', { replace: true });
                    } else if (initialTab === 'security' || queryTab) {
                      navigate('/tai-khoan', { replace: true });
                    }
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* TAB 1: HỒ SƠ */}
            {activeTab === 'profile' && (
              <>
              <section className="iam-card" aria-labelledby="tab-profile-heading">
                <h2 id="tab-profile-heading" className="iam-card__title" style={{ marginBottom: '0.85rem' }}>
                  Thông tin hồ sơ cá nhân
                </h2>

                {profileMessage && (
                  <div
                    className={`iam-banner iam-banner--${profileMessage.kind === 'success' ? 'success' : 'error'}`}
                    role="alert"
                  >
                    <span>{profileMessage.text}</span>
                  </div>
                )}

                <dl className="iam-kv-grid" style={{ marginBottom: '1.1rem' }}>
                  <div>
                    <dt>Email đăng nhập</dt>
                    <dd>{user.email}</dd>
                  </div>
                  <div>
                    <dt>Trạng thái tài khoản</dt>
                    <dd>
                      <span className={`iam-badge iam-badge--${user.status}`}>
                        {USER_STATUS_LABELS[user.status] ?? user.status}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>Vai trò</dt>
                    <dd>
                      <div className="iam-chips">
                        {user.roles.map((r) => (
                          <span key={r} className="iam-badge">
                            {formatRoleLabel(r)}
                          </span>
                        ))}
                      </div>
                    </dd>
                  </div>
                  {user.adminProfiles.length > 0 && (
                    <div>
                      <dt>Hồ sơ quyền quản trị</dt>
                      <dd>
                        <div className="iam-chips">
                          {user.adminProfiles.map((p) => (
                            <span key={`${p.code}-${p.scopeType}`} className="iam-badge iam-badge--system">
                              {formatAdminProfileLabel(p.code)}
                              {p.scopeType === 'village' ? ' (Theo làng)' : ' (Toàn hệ thống)'}
                            </span>
                          ))}
                        </div>
                      </dd>
                    </div>
                  )}
                </dl>

                <form className="iam-form" onSubmit={(e) => void handleSaveProfile(e)}>
                  <div className="iam-form-grid">
                    <div className="iam-field">
                      <label htmlFor="account-fullname">Họ và tên</label>
                      <input
                        id="account-fullname"
                        type="text"
                        className="iam-input"
                        required
                        maxLength={120}
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                      />
                    </div>
                    <div className="iam-field">
                      <label htmlFor="account-phone">Số điện thoại</label>
                      <input
                        id="account-phone"
                        type="tel"
                        className="iam-input"
                        maxLength={32}
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="Chưa cập nhật"
                      />
                    </div>
                  </div>
                  <div className="iam-actions">
                    <button
                      type="submit"
                      className="iam-btn iam-btn--primary"
                      disabled={profileSaving || !fullName.trim()}
                    >
                      {profileSaving ? 'Đang lưu...' : 'Lưu hồ sơ'}
                    </button>
                  </div>
                </form>
              </section>

              {user.roles.includes('ROLE_GOV_OFFICER') && (
                <section
                  className="iam-card"
                  aria-labelledby="gov-jurisdiction-section-heading"
                  data-testid="account-gov-jurisdiction"
                >
                  <div className="iam-card__header">
                    <h2 id="gov-jurisdiction-section-heading" className="iam-card__title">
                      Phạm vi quản lý
                    </h2>
                    <Link to="/quan-ly/to-chuc" className="iam-btn iam-btn--primary iam-btn--sm">
                      Xem tổ chức thuộc phạm vi quản lý
                    </Link>
                  </div>
                  {user.jurisdiction && user.jurisdiction.length > 0 ? (
                    <div className="iam-chips">
                      {user.jurisdiction.map((v) => (
                        <span key={v.id} className="iam-badge iam-badge--system">
                          {v.name}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="iam-banner iam-banner--warning" role="status">
                      <span>
                        Bạn chưa được phân công phạm vi quản lý. Bạn chỉ xem được dữ liệu công khai.
                      </span>
                    </div>
                  )}
                </section>
              )}
              </>
            )}

            {/* TAB 2: BẢO MẬT (MFA) */}
            {activeTab === 'security' && <MfaSecurityPanel />}

            {/* TAB 2: ĐỔI MẬT KHẨU */}
            {activeTab === 'password' && (
              <section className="iam-card" aria-labelledby="tab-password-heading">
                <h2 id="tab-password-heading" className="iam-card__title" style={{ marginBottom: '0.85rem' }}>
                  Đổi mật khẩu
                </h2>
                <p className="iam-field__hint" style={{ marginBottom: '0.9rem' }}>
                  Sau khi đổi mật khẩu thành công, toàn bộ các phiên đăng nhập trên thiết bị khác sẽ tự động đăng xuất để bảo vệ tài khoản.
                </p>

                {passwordMessage && (
                  <div
                    className={`iam-banner iam-banner--${passwordMessage.kind === 'success' ? 'success' : 'error'}`}
                    role="alert"
                  >
                    <span>{passwordMessage.text}</span>
                  </div>
                )}

                <form className="iam-form" onSubmit={(e) => void handleChangePassword(e)}>
                  <div className="iam-field">
                    <label htmlFor="pw-current">Mật khẩu hiện tại</label>
                    <input
                      id="pw-current"
                      type="password"
                      className="iam-input"
                      autoComplete="current-password"
                      required
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                    />
                  </div>
                  <div className="iam-form-grid">
                    <div className="iam-field">
                      <label htmlFor="pw-new">Mật khẩu mới</label>
                      <input
                        id="pw-new"
                        type="password"
                        className="iam-input"
                        autoComplete="new-password"
                        required
                        minLength={10}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="Tối thiểu 10 ký tự"
                      />
                    </div>
                    <div className="iam-field">
                      <label htmlFor="pw-confirm">Nhập lại mật khẩu mới</label>
                      <input
                        id="pw-confirm"
                        type="password"
                        className="iam-input"
                        autoComplete="new-password"
                        required
                        minLength={10}
                        value={confirmNewPassword}
                        onChange={(e) => setConfirmNewPassword(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="iam-actions">
                    <button
                      type="submit"
                      className="iam-btn iam-btn--primary"
                      disabled={passwordSaving}
                    >
                      {passwordSaving ? 'Đang cập nhật...' : 'Đổi mật khẩu'}
                    </button>
                  </div>
                </form>
              </section>
            )}

            {/* TAB 3: PHIÊN ĐĂNG NHẬP */}
            {activeTab === 'sessions' && (
              <section className="iam-card" aria-labelledby="tab-sessions-heading">
                <div className="iam-card__header">
                  <h2 id="tab-sessions-heading" className="iam-card__title">
                    Phiên đăng nhập đang hoạt động
                  </h2>
                  <div className="iam-actions">
                    {sessions.some((s) => !s.isCurrent) && (
                      <button
                        type="button"
                        className="iam-btn iam-btn--sm"
                        onClick={() => void handleRevokeOtherSessions()}
                      >
                        Đăng xuất thiết bị khác
                      </button>
                    )}
                    <button
                      type="button"
                      className="iam-btn iam-btn--danger iam-btn--sm"
                      onClick={() => void handleRevokeAllSessions()}
                    >
                      Đăng xuất tất cả
                    </button>
                  </div>
                </div>

                {sessionsMessage && (
                  <div
                    className={`iam-banner iam-banner--${sessionsMessage.kind === 'success' ? 'success' : 'error'}`}
                    role="alert"
                  >
                    <span>{sessionsMessage.text}</span>
                  </div>
                )}

                {sessionsLoading ? (
                  <p>Đang tải danh sách phiên...</p>
                ) : sessions.length === 0 ? (
                  <p className="iam-field__hint">Không có phiên đăng nhập nào đang hoạt động.</p>
                ) : (
                  <div className="iam-table-wrap">
                    <table className="iam-table">
                      <thead>
                        <tr>
                          <th>Thiết bị / Trình duyệt</th>
                          <th>Địa chỉ IP</th>
                          <th>Đăng nhập lúc</th>
                          <th>Hoạt động gần nhất</th>
                          <th>Thao tác</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sessions.map((s) => (
                          <tr key={s.id}>
                            <td>
                              <div>{s.userAgent || 'Trình duyệt web'}</div>
                              {s.isCurrent && (
                                <span className="iam-badge iam-badge--active">Thiết bị hiện tại</span>
                              )}
                            </td>
                            <td>{s.ip || '—'}</td>
                            <td>{formatVnDateTime(s.createdAt)}</td>
                            <td>{formatVnDateTime(s.lastUsedAt)}</td>
                            <td>
                              <button
                                type="button"
                                className="iam-btn iam-btn--sm"
                                onClick={() => void handleRevokeSession(s)}
                              >
                                {s.isCurrent ? 'Đăng xuất thiết bị này' : 'Đăng xuất phiên này'}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}

            {/* TAB 4: ĐÓNG GÓP CỦA TÔI */}
            {activeTab === 'contributions' && (
              <section className="iam-card" aria-labelledby="tab-contrib-heading">
                <h2 id="tab-contrib-heading" className="iam-card__title" style={{ marginBottom: '0.85rem' }}>
                  Đóng góp của tôi
                </h2>

                {contributionsError && (
                  <div className="iam-banner iam-banner--error" role="alert">
                    <span>{contributionsError}</span>
                  </div>
                )}

                {contributionsLoading ? (
                  <p>Đang tải danh sách đóng góp...</p>
                ) : contributions.length === 0 ? (
                  <p className="iam-field__hint">
                    Bạn chưa gửi hồ sơ đóng góp nào khi đang đăng nhập. Bạn có thể đóng góp thông tin di sản tại trang của từng làng nghề.
                  </p>
                ) : (
                  <div className="iam-table-wrap">
                    <table className="iam-table">
                      <thead>
                        <tr>
                          <th>Tiêu đề hồ sơ</th>
                          <th>Nhóm di sản</th>
                          <th>Làng nghề</th>
                          <th>Trạng thái</th>
                          <th>Cập nhật lúc</th>
                        </tr>
                      </thead>
                      <tbody>
                        {contributions.map((item) => (
                          <tr key={item.id}>
                            <td>{item.title}</td>
                            <td>{CONTRIBUTION_FORM_LABELS[item.formKey] ?? item.formKey}</td>
                            <td>{item.villageName}</td>
                            <td>
                              <span className={`iam-badge iam-badge--${item.status === 'approved' ? 'active' : item.status === 'rejected' ? 'rejected' : 'pending'}`}>
                                {CONTRIBUTION_STATUS_LABELS[item.status] ?? item.status}
                              </span>
                            </td>
                            <td>{formatVnDateTime(item.submittedAt ?? item.updatedAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}

            {/* TAB 5: TỔ CHỨC CỦA TÔI */}
            {activeTab === 'tenants' && (
              <>
                <section className="iam-card" aria-labelledby="tab-tenants-list-heading">
                  <h2 id="tab-tenants-list-heading" className="iam-card__title" style={{ marginBottom: '0.85rem' }}>
                    Tổ chức của tôi
                  </h2>

                  {tenantsMessage && (
                    <div
                      className={`iam-banner iam-banner--${tenantsMessage.kind === 'success' ? 'success' : 'error'}`}
                      role="alert"
                    >
                      <span>{tenantsMessage.text}</span>
                    </div>
                  )}

                  {tenantsLoading ? (
                    <p>Đang tải danh sách tổ chức...</p>
                  ) : tenants.length === 0 ? (
                    <p className="iam-field__hint">
                      Bạn chưa thuộc hộ kinh doanh hoặc đơn vị lữ hành nào. Hãy điền biểu mẫu bên dưới để gửi hồ sơ đăng ký.
                    </p>
                  ) : (
                    <div className="iam-table-wrap">
                      <table className="iam-table">
                        <thead>
                          <tr>
                            <th>Tên tổ chức</th>
                            <th>Loại hình</th>
                            <th>Làng nghề</th>
                            <th>Vai trò của bạn</th>
                            <th>Trạng thái</th>
                            <th>Thành viên</th>
                          </tr>
                        </thead>
                        <tbody>
                          {tenants.map((t) => {
                            const canManageMembers =
                              t.status === 'active' &&
                              (t.myRole === 'owner' || t.myRole === 'manager');
                            const canViewMembers = t.status === 'active';
                            return (
                              <tr key={t.id}>
                                <td>
                                  <strong>{t.name}</strong>
                                  {t.description && (
                                    <div className="iam-field__hint">{t.description}</div>
                                  )}
                                </td>
                                <td>{TENANT_KIND_LABELS[t.kind] ?? t.kind}</td>
                                <td>{t.villageName || '—'}</td>
                                <td>
                                  {t.myRole
                                    ? TENANT_MEMBER_ROLE_LABELS[t.myRole] ?? t.myRole
                                    : '—'}
                                </td>
                                <td>
                                  <span className={`iam-badge iam-badge--${t.status}`}>
                                    {TENANT_STATUS_LABELS[t.status] ?? t.status}
                                  </span>
                                </td>
                                <td>
                                  {canViewMembers ? (
                                    <button
                                      type="button"
                                      className="iam-btn iam-btn--sm"
                                      onClick={() => void handleToggleTenantMembers(t)}
                                    >
                                      {expandedTenantId === t.id
                                        ? 'Ẩn thành viên'
                                        : canManageMembers
                                          ? 'Quản lý thành viên'
                                          : 'Xem thành viên'}
                                    </button>
                                  ) : (
                                    <span className="iam-field__hint">Chờ kích hoạt</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {expandedTenantId && (() => {
                    const activeTenant = tenants.find((t) => t.id === expandedTenantId);
                    if (!activeTenant) return null;
                    const canManage =
                      activeTenant.status === 'active' &&
                      (activeTenant.myRole === 'owner' || activeTenant.myRole === 'manager');
                    return (
                      <div
                        style={{
                          marginTop: '1rem',
                          paddingTop: '1rem',
                          borderTop: '1px solid var(--color-outline-variant)',
                        }}
                      >
                        <h3 style={{ margin: '0 0 0.65rem', fontSize: '1rem' }}>
                          Thành viên của {activeTenant.name}
                        </h3>
                        {membersLoading ? (
                          <p>Đang tải danh sách thành viên...</p>
                        ) : (
                          <div className="iam-table-wrap">
                            <table className="iam-table">
                              <thead>
                                <tr>
                                  <th>Họ tên</th>
                                  {canManage && <th>Email</th>}
                                  <th>Vai trò</th>
                                  <th>Tham gia lúc</th>
                                  {canManage && <th>Thao tác</th>}
                                </tr>
                              </thead>
                              <tbody>
                                {tenantMembers.map((m) => (
                                  <tr key={m.userId}>
                                    <td>{m.fullName}</td>
                                    {canManage && <td>{m.email ?? '—'}</td>}
                                    <td>{TENANT_MEMBER_ROLE_LABELS[m.memberRole] ?? m.memberRole}</td>
                                    <td>{formatVnDateTime(m.joinedAt)}</td>
                                    {canManage && (
                                      <td>
                                        {m.memberRole !== 'owner' && (
                                          <button
                                            type="button"
                                            className="iam-btn iam-btn--danger iam-btn--sm"
                                            disabled={memberBusy}
                                            onClick={() =>
                                              void handleRevokeMember(activeTenant.id, m.userId)
                                            }
                                          >
                                            Gỡ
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

                        {canManage && (
                          <form
                            className="iam-form"
                            style={{ marginTop: '0.85rem' }}
                            onSubmit={(e) => void handleAddMember(e, activeTenant.id)}
                          >
                            <div className="iam-form-grid">
                              <div className="iam-field">
                                <label htmlFor="tenant-member-email">Email thành viên mới</label>
                                <input
                                  id="tenant-member-email"
                                  type="email"
                                  className="iam-input"
                                  required
                                  value={memberEmail}
                                  onChange={(e) => setMemberEmail(e.target.value)}
                                  placeholder="thanhvien@vidu.vn"
                                />
                              </div>
                              <div className="iam-field">
                                <label htmlFor="tenant-member-role">Vai trò trong tổ chức</label>
                                <select
                                  id="tenant-member-role"
                                  className="iam-select"
                                  value={memberRole}
                                  onChange={(e) =>
                                    setMemberRole(e.target.value as 'manager' | 'collaborator')
                                  }
                                >
                                  <option value="collaborator">Cộng tác viên</option>
                                  <option value="manager">Quản lý</option>
                                </select>
                              </div>
                            </div>
                            <div className="iam-actions">
                              <button
                                type="submit"
                                className="iam-btn iam-btn--primary iam-btn--sm"
                                disabled={memberBusy || !memberEmail.trim()}
                              >
                                Thêm thành viên
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    );
                  })()}
                </section>

                <section className="iam-card" aria-labelledby="tab-tenant-apply-heading">
                  <h2 id="tab-tenant-apply-heading" className="iam-card__title" style={{ marginBottom: '0.5rem' }}>
                    Đăng ký hộ kinh doanh / đơn vị lữ hành
                  </h2>
                  <p className="iam-field__hint" style={{ marginBottom: '0.9rem' }}>
                    Hồ sơ đăng ký sẽ được gửi ở trạng thái Chờ duyệt để Quản trị hệ thống kiểm tra và phê duyệt.
                  </p>

                  <form className="iam-form" onSubmit={(e) => void handleApplyTenant(e)}>
                    <div className="iam-form-grid">
                      <div className="iam-field">
                        <label htmlFor="tenant-kind">Loại hình đơn vị</label>
                        <select
                          id="tenant-kind"
                          className="iam-select"
                          value={tenantKind}
                          onChange={(e) => setTenantKind(e.target.value as TenantKind)}
                        >
                          <option value="merchant">Hộ kinh doanh / HTX</option>
                          <option value="tour_operator">Đơn vị lữ hành</option>
                        </select>
                      </div>
                      <div className="iam-field">
                        <label htmlFor="tenant-village">Làng nghề liên kết (tuỳ chọn)</label>
                        <select
                          id="tenant-village"
                          className="iam-select"
                          value={tenantVillageSlug}
                          onChange={(e) => setTenantVillageSlug(e.target.value)}
                        >
                          <option value="">— Không gắn làng cụ thể —</option>
                          {villages.map((v) => (
                            <option key={v.id} value={v.slug}>
                              {v.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="iam-field">
                      <label htmlFor="tenant-name">Tên hộ kinh doanh / đơn vị</label>
                      <input
                        id="tenant-name"
                        type="text"
                        className="iam-input"
                        required
                        maxLength={200}
                        value={tenantName}
                        onChange={(e) => setTenantName(e.target.value)}
                        placeholder="Ví dụ: Cơ sở Giò Chả Ước Lễ Gia Truyền"
                      />
                    </div>

                    <div className="iam-form-grid">
                      <div className="iam-field">
                        <label htmlFor="tenant-phone">Điện thoại liên hệ (tuỳ chọn)</label>
                        <input
                          id="tenant-phone"
                          type="tel"
                          className="iam-input"
                          maxLength={32}
                          value={tenantPhone}
                          onChange={(e) => setTenantPhone(e.target.value)}
                        />
                      </div>
                      <div className="iam-field">
                        <label htmlFor="tenant-email">Email liên hệ (tuỳ chọn)</label>
                        <input
                          id="tenant-email"
                          type="email"
                          className="iam-input"
                          value={tenantEmail}
                          onChange={(e) => setTenantEmail(e.target.value)}
                        />
                      </div>
                    </div>

                    <div className="iam-field">
                      <label htmlFor="tenant-desc">Mô tả ngắn (tuỳ chọn)</label>
                      <textarea
                        id="tenant-desc"
                        className="iam-textarea"
                        maxLength={300}
                        value={tenantDescription}
                        onChange={(e) => setTenantDescription(e.target.value)}
                        placeholder="Giới thiệu sản phẩm, dịch vụ hoặc tuyến du lịch..."
                      />
                    </div>

                    <div className="iam-actions">
                      <button
                        type="submit"
                        className="iam-btn iam-btn--primary"
                        disabled={applyingTenant || !tenantName.trim()}
                      >
                        {applyingTenant ? 'Đang gửi hồ sơ...' : 'Gửi đăng ký tổ chức'}
                      </button>
                    </div>
                  </form>
                </section>
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
