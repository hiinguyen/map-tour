import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { AdminNav } from '../components/AdminNav';
import { ForbiddenPanel } from '../components/ForbiddenPanel';
import { useAuth } from '../context/AuthContext';
import { listAdminTenants, listAdminUsers, listGovTenants } from '../lib/iamApi';
import { formatAdminProfileLabel, formatRoleLabel } from '../lib/iamLabels';
import {
  GOV_NO_JURISDICTION_MESSAGE,
  legacyStaffSections,
  MFA_ENROLLMENT_PATH,
  NO_IMPLEMENTED_FEATURES_MESSAGE,
  STAFF_DASHBOARD_PATH,
  STAFF_LOGIN_PATH,
  STAFF_SECTION_GROUPS,
  staffSections,
  type StaffSection,
  type StaffSectionGroup,
} from '../lib/portalAccess';
import { listResources } from '../lib/resourceApi';
import { fetchSurveys } from '../lib/surveyApi';

interface SectionCounts {
  surveys?: number;
  resources?: number;
  users?: number;
  tenants?: number;
  'gov-tenants'?: number;
}

function formatCountLabel(sectionKey: string, count: number | undefined): string | null {
  if (typeof count !== 'number') return null;
  switch (sectionKey) {
    case 'surveys':
      return `${count} hồ sơ chờ duyệt`;
    case 'resources':
      return `${count} tài nguyên`;
    case 'users':
      return `${count} tài khoản`;
    case 'tenants':
      return `${count} hồ sơ chờ duyệt`;
    case 'gov-tenants':
      return `${count} tổ chức hoạt động`;
    default:
      return null;
  }
}

export function StaffDashboardPage() {
  const { user, isLoading, isStaff, isLegacyKeyActive, logout } = useAuth();
  const navigate = useNavigate();
  const [counts, setCounts] = useState<SectionCounts>({});

  const sections = useMemo<StaffSection[]>(() => {
    if (user) {
      return staffSections(user);
    }
    if (isLegacyKeyActive) {
      return legacyStaffSections();
    }
    return [];
  }, [user, isLegacyKeyActive]);

  const sectionKeySignature = useMemo(
    () => sections.map((s) => s.key).join(','),
    [sections],
  );

  // Reset counts whenever the active principal changes so no stale numbers leak across account switches
  useEffect(() => {
    setCounts({});
  }, [user?.id, isLegacyKeyActive]);

  // Fetch real counts ONLY for sections the current user actually has access to, using lightweight queries
  useEffect(() => {
    if (isLoading) return;
    if (!user && !isLegacyKeyActive) return;
    if (user && (!isStaff || user.mfaEnrollmentRequired)) return;

    let cancelled = false;
    const allowedKeys = new Set(sections.map((s) => s.key));

    async function loadCounts() {
      const updates: SectionCounts = {};
      const tasks: Array<Promise<void>> = [];

      if (allowedKeys.has('surveys')) {
        tasks.push(
          fetchSurveys({ status: 'submitted' })
            .then((list) => {
              updates.surveys = list.length;
            })
            .catch(() => undefined),
        );
      }

      if (allowedKeys.has('resources')) {
        tasks.push(
          listResources({ page: 1, pageSize: 1 })
            .then((res) => {
              if (typeof res.total === 'number') {
                updates.resources = res.total;
              }
            })
            .catch(() => undefined),
        );
      }

      if (user && allowedKeys.has('users')) {
        tasks.push(
          listAdminUsers({ page: 1, pageSize: 1 })
            .then((res) => {
              if (typeof res.total === 'number') {
                updates.users = res.total;
              }
            })
            .catch(() => undefined),
        );
      }

      if (user && allowedKeys.has('tenants')) {
        tasks.push(
          listAdminTenants({ status: 'pending', page: 1, pageSize: 1 })
            .then((res) => {
              if (typeof res.total === 'number') {
                updates.tenants = res.total;
              }
            })
            .catch(() => undefined),
        );
      }

      if (user && allowedKeys.has('gov-tenants')) {
        tasks.push(
          listGovTenants({ page: 1, pageSize: 1 })
            .then((res) => {
              if (typeof res.total === 'number') {
                updates['gov-tenants'] = res.total;
              }
            })
            .catch(() => undefined),
        );
      }

      await Promise.all(tasks);
      if (!cancelled) {
        setCounts(updates);
      }
    }

    void loadCounts();
    return () => {
      cancelled = true;
    };
  }, [isLoading, user?.id, isStaff, isLegacyKeyActive, sectionKeySignature]);

  const groupedSections = useMemo(() => {
    const byGroup = new Map<StaffSectionGroup, StaffSection[]>();
    for (const section of sections) {
      const existing = byGroup.get(section.group);
      if (existing) {
        existing.push(section);
      } else {
        byGroup.set(section.group, [section]);
      }
    }
    return STAFF_SECTION_GROUPS.filter((g) => byGroup.has(g)).map((group) => ({
      group,
      items: byGroup.get(group)!,
    }));
  }, [sections]);

  if (isLoading) {
    return (
      <div className="admin-import">
        <header className="admin-import__header">
          <h1>Bảng điều khiển quản lý</h1>
        </header>
        <p className="survey-state">Đang kiểm tra phiên đăng nhập...</p>
      </div>
    );
  }

  if (!user && !isLegacyKeyActive) {
    return <Navigate to={STAFF_LOGIN_PATH} replace />;
  }

  if (user?.mfaEnrollmentRequired) {
    return <Navigate to={MFA_ENROLLMENT_PATH} replace />;
  }

  if (user && !isStaff) {
    return <ForbiddenPanel title="Khu vực quản lý" />;
  }

  const isGovOfficer = Boolean(user?.roles.includes('ROLE_GOV_OFFICER'));
  const jurisdiction = user?.jurisdiction ?? [];
  const hasGovJurisdiction = isGovOfficer && jurisdiction.length > 0;
  const hasUnimplementedOnlyProfile = Boolean(
    user && user.adminProfiles.length > 0 && sections.length === 0,
  );

  // Business role chips to display alongside admin profiles (avoid duplicating generic ROLE_ADMIN when profiles exist)
  const displayRoles = user
    ? user.roles.filter((r) => !(r === 'ROLE_ADMIN' && user.adminProfiles.length > 0))
    : [];

  async function handleLogout() {
    await logout();
    navigate(STAFF_LOGIN_PATH, { replace: true });
  }

  return (
    <div className="admin-import staff-dashboard" data-testid="staff-dashboard">
      <header className="admin-import__header">
        <div className="staff-dashboard__hero">
          <div className="staff-dashboard__greeting">
            <h1>
              {user ? `Xin chào, ${user.fullName}` : 'Bảng điều khiển hệ thống quản lý'}
            </h1>
            {user ? (
              <>
                <div className="iam-chips staff-dashboard__chips" aria-label="Vai trò và hồ sơ quyền">
                  {user.adminProfiles.map((p) => (
                    <span
                      key={`${p.code}-${p.scopeType}`}
                      className="iam-badge iam-badge--system"
                    >
                      {formatAdminProfileLabel(p.code)}
                      {p.scopeType === 'village' ? ' (Theo làng)' : ' (Toàn hệ thống)'}
                    </span>
                  ))}
                  {displayRoles.map((role) => (
                    <span key={role} className="iam-badge">
                      {formatRoleLabel(role)}
                    </span>
                  ))}
                </div>
                <p className="staff-dashboard__mfa" data-testid="dashboard-mfa-status">
                  Xác thực hai lớp (MFA):{' '}
                  <span
                    className={`iam-badge ${user.mfaEnabled ? 'iam-badge--active' : 'iam-badge--pending'}`}
                  >
                    {user.mfaEnabled ? 'Đã bật' : 'Chưa bật'}
                  </span>
                </p>
              </>
            ) : (
              <p className="staff-dashboard__mfa">
                Đang sử dụng khoá quản trị dùng chung (chế độ chuyển tiếp).
              </p>
            )}
          </div>

          <div className="iam-actions staff-dashboard__top-actions">
            <Link to="/" className="iam-btn iam-btn--sm">
              Về website
            </Link>
            {user && (
              <Link to="/tai-khoan" className="iam-btn iam-btn--sm">
                Tài khoản của tôi
              </Link>
            )}
            <button
              type="button"
              className="iam-btn iam-btn--sm"
              onClick={() => void handleLogout()}
            >
              Đăng xuất
            </button>
          </div>
        </div>

        <AdminNav current={STAFF_DASHBOARD_PATH} />
      </header>

      <main className="staff-dashboard__main">
        {isGovOfficer && (
          <section className="iam-card" aria-labelledby="dashboard-gov-heading">
            <div className="iam-card__header">
              <h2 id="dashboard-gov-heading" className="iam-card__title">
                Phạm vi quản lý địa bàn
              </h2>
              {hasGovJurisdiction && (
                <Link to="/quan-ly/to-chuc" className="iam-btn iam-btn--primary iam-btn--sm">
                  Xem tổ chức thuộc phạm vi quản lý
                </Link>
              )}
            </div>

            {hasGovJurisdiction ? (
              <div className="iam-chips" data-testid="dashboard-gov-jurisdiction">
                {jurisdiction.map((village) => (
                  <span key={village.id} className="iam-badge iam-badge--system">
                    {village.name}
                  </span>
                ))}
              </div>
            ) : (
              <div
                className="iam-banner iam-banner--warning"
                role="status"
                data-testid="dashboard-gov-no-jurisdiction"
              >
                <span>{GOV_NO_JURISDICTION_MESSAGE}</span>
              </div>
            )}
          </section>
        )}

        {hasUnimplementedOnlyProfile && (
          <section className="iam-card" data-testid="dashboard-no-features">
            <div className="iam-banner iam-banner--info" role="status">
              <span>{NO_IMPLEMENTED_FEATURES_MESSAGE}</span>
            </div>
          </section>
        )}

        {groupedSections.map(({ group, items }) => (
          <section
            key={group}
            className="staff-dashboard__group"
            aria-labelledby={`staff-group-${group}`}
          >
            <h2 id={`staff-group-${group}`} className="staff-dashboard__group-title">
              {group}
            </h2>
            <div className="staff-dashboard__grid">
              {items.map((section) => {
                const countLabel = formatCountLabel(
                  section.key,
                  counts[section.key as keyof SectionCounts],
                );
                return (
                  <Link
                    key={section.key}
                    to={section.path}
                    className="staff-dashboard__card"
                    data-testid={`dashboard-card-${section.key}`}
                  >
                    <div className="staff-dashboard__card-head">
                      <h3 className="staff-dashboard__card-title">{section.label}</h3>
                      {countLabel && (
                        <span className="iam-badge iam-badge--system staff-dashboard__card-count">
                          {countLabel}
                        </span>
                      )}
                    </div>
                    <p className="staff-dashboard__card-desc">{section.description}</p>
                  </Link>
                );
              })}
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}
