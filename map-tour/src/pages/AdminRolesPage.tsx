import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AdminKeyGate } from '../components/AdminKeyGate';
import { AdminNav } from '../components/AdminNav';
import { useAuth } from '../context/AuthContext';
import {
  archiveAdminProfile,
  createAdminProfile,
  listAdminProfiles,
  listCanonicalRoles,
  restoreAdminProfile,
  updateAdminProfile,
  type AdminProfileDto,
  type CanonicalRoleDto,
} from '../lib/iamApi';
import {
  formatAdminProfileLabel,
  formatIamErrorMessage,
  formatPermissionLabel,
  formatRoleLabel,
  isDangerousPermission,
  PROFILE_PERMISSION_GROUPS,
} from '../lib/iamLabels';

export function AdminRolesPage() {
  return (
    <AdminKeyGate
      title="Vai trò & hồ sơ quyền"
      requiredPermissions={['iam_role.V', 'iam_profile.V']}
      requireGlobal
      bearerOnly
    >
      <AdminRolesContent />
    </AdminKeyGate>
  );
}

function AdminRolesContent() {
  const { hasPermission } = useAuth();
  const canCreateProfile = hasPermission('iam_profile.C', { requireGlobal: true });
  const canUpdateProfile = hasPermission('iam_profile.U', { requireGlobal: true });

  const [roles, setRoles] = useState<CanonicalRoleDto[]>([]);
  const [profiles, setProfiles] = useState<AdminProfileDto[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  // Create / Edit custom profile dialog
  const [editorMode, setEditorMode] = useState<'create' | 'edit' | null>(null);
  const [editingRevision, setEditingRevision] = useState<number | undefined>(undefined);
  const [profileCode, setProfileCode] = useState('');
  const [profileName, setProfileName] = useState('');
  const [profileDesc, setProfileDesc] = useState('');
  const [selectedPerms, setSelectedPerms] = useState<string[]>([]);
  const [editorError, setEditorError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setIsLoading(true);
    try {
      const [loadedRoles, loadedProfiles] = await Promise.all([
        listCanonicalRoles().catch(() => []),
        listAdminProfiles().catch(() => []),
      ]);
      setRoles(loadedRoles);
      setProfiles(loadedProfiles);
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const selectedDangerousPerms = useMemo(
    () => selectedPerms.filter((code) => isDangerousPermission(code)),
    [selectedPerms],
  );

  function openCreateDialog() {
    setEditorMode('create');
    setEditingRevision(undefined);
    setProfileCode('');
    setProfileName('');
    setProfileDesc('');
    setSelectedPerms(['resource.V', 'village.V']);
    setEditorError(null);
  }

  function openEditDialog(profile: AdminProfileDto) {
    setEditorMode('edit');
    setEditingRevision(profile.revision);
    setProfileCode(profile.code);
    setProfileName(profile.name);
    setProfileDesc(profile.description);
    setSelectedPerms([...profile.permissions]);
    setEditorError(null);
  }

  function togglePerm(code: string) {
    setSelectedPerms((prev) =>
      prev.includes(code) ? prev.filter((item) => item !== code) : [...prev, code],
    );
  }

  async function handleSaveProfile(event: FormEvent) {
    event.preventDefault();
    setEditorError(null);
    if (selectedPerms.length === 0) {
      setEditorError('Vui lòng chọn ít nhất một quyền cho hồ sơ quản trị.');
      return;
    }

    setIsBusy(true);
    try {
      if (editorMode === 'create') {
        const created = await createAdminProfile({
          code: profileCode.trim().toUpperCase(),
          name: profileName.trim(),
          description: profileDesc.trim(),
          permissions: selectedPerms,
        });
        setBanner({
          kind: 'success',
          text: `Đã tạo hồ sơ quyền "${created.name}".`,
        });
      } else if (editorMode === 'edit') {
        const updated = await updateAdminProfile(profileCode, {
          name: profileName.trim(),
          description: profileDesc.trim(),
          permissions: selectedPerms,
          revision: editingRevision,
        });
        setBanner({
          kind: 'success',
          text: `Đã cập nhật hồ sơ quyền "${updated.name}".`,
        });
      }
      setEditorMode(null);
      await loadAll();
    } catch (err) {
      setEditorError(formatIamErrorMessage(err));
    } finally {
      setIsBusy(false);
    }
  }

  async function handleArchive(profile: AdminProfileDto) {
    setIsBusy(true);
    setBanner(null);
    try {
      await archiveAdminProfile(profile.code);
      setBanner({ kind: 'success', text: `Đã lưu trữ hồ sơ "${profile.name}".` });
      await loadAll();
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setIsBusy(false);
    }
  }

  async function handleRestore(profile: AdminProfileDto) {
    setIsBusy(true);
    setBanner(null);
    try {
      await restoreAdminProfile(profile.code);
      setBanner({ kind: 'success', text: `Đã khôi phục hồ sơ "${profile.name}".` });
      await loadAll();
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <div className="admin-import survey-page res-page">
      <header className="admin-import__header">
        <h1>Vai trò &amp; hồ sơ quyền</h1>
        <p>
          Danh mục 5 vai trò nghiệp vụ chuẩn cùng các hồ sơ quyền quản trị. Hồ sơ mặc định của hệ thống được bảo vệ
          không thể chỉnh sửa; Chủ sở hữu có thể tạo thêm hồ sơ tuỳ biến trong giới hạn an toàn.
        </p>
        <AdminNav current="/admin/roles" />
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
        <p>Đang tải danh mục vai trò và hồ sơ quyền...</p>
      ) : (
        <>
          {/* 1. VAI TRÒ NGHIỆP VỤ */}
          <section className="iam-card" aria-labelledby="canonical-roles-heading">
            <h2 id="canonical-roles-heading" className="iam-card__title" style={{ marginBottom: '0.85rem' }}>
              Vai trò nghiệp vụ chuẩn ({roles.length})
            </h2>
            <div className="iam-table-wrap iam-table-wrap--responsive">
              <table className="iam-table" data-testid="canonical-roles-table">
                <thead>
                  <tr>
                    <th>Vai trò</th>
                    <th>Cách xác định</th>
                    <th>Mô tả</th>
                    <th>Quyền đang thực thi</th>
                  </tr>
                </thead>
                <tbody>
                  {roles.map((r) => (
                    <tr key={r.code}>
                      <td>
                        <strong>{formatRoleLabel(r.code)}</strong>
                      </td>
                      <td>
                        <span className="iam-badge">
                          {r.derived ? 'Suy ra tự động' : 'Gán trực tiếp'}
                        </span>
                      </td>
                      <td>{r.description}</td>
                      <td>
                        {r.permissions.length === 0 ? (
                          <span className="iam-field__hint">Theo hồ sơ quản trị được cấp</span>
                        ) : (
                          <div className="iam-chips">
                            {r.permissions.map((perm) => (
                              <span key={perm} className="iam-badge">
                                {formatPermissionLabel(perm)}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="iam-cards-list iam-cards-list--responsive" data-testid="canonical-roles-cards">
              {roles.map((r) => (
                <article key={r.code} className="iam-mobile-card">
                  <div className="iam-mobile-card__head">
                    <h3 className="iam-mobile-card__title">{formatRoleLabel(r.code)}</h3>
                    <span className="iam-badge">
                      {r.derived ? 'Suy ra tự động' : 'Gán trực tiếp'}
                    </span>
                  </div>
                  <p className="iam-mobile-card__sub">{r.description}</p>
                  <div className="iam-mobile-card__meta">
                    <div className="iam-mobile-card__row">
                      <span className="iam-mobile-card__label">Quyền đang thực thi:</span>
                      {r.permissions.length === 0 ? (
                        <span className="iam-field__hint">Theo hồ sơ quản trị được cấp</span>
                      ) : (
                        <div className="iam-chips">
                          {r.permissions.map((perm) => (
                            <span key={perm} className="iam-badge">
                              {formatPermissionLabel(perm)}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>

          {/* 2. HỒ SƠ QUYỀN QUẢN TRỊ */}
          <section className="iam-card" aria-labelledby="admin-profiles-heading">
            <div className="iam-card__header">
              <h2 id="admin-profiles-heading" className="iam-card__title">
                Hồ sơ quyền quản trị ({profiles.length})
              </h2>
              {canCreateProfile && (
                <button
                  type="button"
                  className="iam-btn iam-btn--primary iam-btn--sm"
                  onClick={openCreateDialog}
                >
                  + Tạo hồ sơ quyền mới
                </button>
              )}
            </div>

            <div className="iam-table-wrap iam-table-wrap--responsive">
              <table className="iam-table" data-testid="admin-profiles-table">
                <thead>
                  <tr>
                    <th>Tên hồ sơ</th>
                    <th>Phân loại &amp; Trạng thái</th>
                    <th>Số người đang dùng</th>
                    <th>Danh sách quyền</th>
                    {(canUpdateProfile || canCreateProfile) && <th>Thao tác</th>}
                  </tr>
                </thead>
                <tbody>
                  {profiles.map((p) => (
                    <tr key={p.code}>
                      <td>
                        <strong>{formatAdminProfileLabel(p.code, p.name)}</strong>
                        {p.description && <div className="iam-field__hint">{p.description}</div>}
                      </td>
                      <td>
                        <div className="iam-chips">
                          {p.isSystem && (
                            <span className="iam-badge iam-badge--system">Hồ sơ hệ thống</span>
                          )}
                          <span className={`iam-badge iam-badge--${p.status}`}>
                            {p.status === 'active' ? 'Đang dùng' : 'Đã lưu trữ'}
                          </span>
                        </div>
                      </td>
                      <td>{p.activeGrantCount}</td>
                      <td>
                        <div className="iam-chips">
                          {p.permissions.map((perm) => (
                            <span key={perm} className="iam-badge">
                              {formatPermissionLabel(perm)}
                            </span>
                          ))}
                        </div>
                      </td>
                      {(canUpdateProfile || canCreateProfile) && (
                        <td>
                          {p.isSystem ? (
                            <span className="iam-field__hint">Cố định</span>
                          ) : (
                            <div className="iam-actions">
                              {canUpdateProfile && p.status === 'active' && (
                                <>
                                  <button
                                    type="button"
                                    className="iam-btn iam-btn--sm"
                                    disabled={isBusy}
                                    onClick={() => openEditDialog(p)}
                                  >
                                    Chỉnh sửa
                                  </button>
                                  <button
                                    type="button"
                                    className="iam-btn iam-btn--danger iam-btn--sm"
                                    disabled={isBusy}
                                    onClick={() => void handleArchive(p)}
                                  >
                                    Lưu trữ
                                  </button>
                                </>
                              )}
                              {canUpdateProfile && p.status === 'archived' && (
                                <button
                                  type="button"
                                  className="iam-btn iam-btn--primary iam-btn--sm"
                                  disabled={isBusy}
                                  onClick={() => void handleRestore(p)}
                                >
                                  Khôi phục
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="iam-cards-list iam-cards-list--responsive" data-testid="admin-profiles-cards">
              {profiles.map((p) => (
                <article key={p.code} className="iam-mobile-card">
                  <div className="iam-mobile-card__head">
                    <div style={{ minWidth: 0 }}>
                      <h3 className="iam-mobile-card__title">
                        {formatAdminProfileLabel(p.code, p.name)}
                      </h3>
                      {p.description && <p className="iam-mobile-card__sub">{p.description}</p>}
                    </div>
                    <div className="iam-chips">
                      {p.isSystem && (
                        <span className="iam-badge iam-badge--system">Hồ sơ hệ thống</span>
                      )}
                      <span className={`iam-badge iam-badge--${p.status}`}>
                        {p.status === 'active' ? 'Đang dùng' : 'Đã lưu trữ'}
                      </span>
                    </div>
                  </div>
                  <div className="iam-mobile-card__meta">
                    <div className="iam-mobile-card__row">
                      <span className="iam-mobile-card__label">Số người đang dùng:</span>
                      <span>{p.activeGrantCount}</span>
                    </div>
                    <div className="iam-mobile-card__row">
                      <span className="iam-mobile-card__label">Danh sách quyền:</span>
                      <div className="iam-chips">
                        {p.permissions.map((perm) => (
                          <span key={perm} className="iam-badge">
                            {formatPermissionLabel(perm)}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                  {(canUpdateProfile || canCreateProfile) && !p.isSystem && (
                    <div className="iam-mobile-card__actions">
                      {canUpdateProfile && p.status === 'active' && (
                        <>
                          <button
                            type="button"
                            className="iam-btn iam-btn--sm"
                            disabled={isBusy}
                            onClick={() => openEditDialog(p)}
                          >
                            Chỉnh sửa
                          </button>
                          <button
                            type="button"
                            className="iam-btn iam-btn--danger iam-btn--sm"
                            disabled={isBusy}
                            onClick={() => void handleArchive(p)}
                          >
                            Lưu trữ
                          </button>
                        </>
                      )}
                      {canUpdateProfile && p.status === 'archived' && (
                        <button
                          type="button"
                          className="iam-btn iam-btn--primary iam-btn--sm"
                          disabled={isBusy}
                          onClick={() => void handleRestore(p)}
                        >
                          Khôi phục
                        </button>
                      )}
                    </div>
                  )}
                </article>
              ))}
            </div>
          </section>
        </>
      )}

      {/* Dialog Tạo / Sửa hồ sơ quản trị tuỳ biến */}
      {editorMode && (
        <div className="iam-modal-backdrop" role="presentation">
          <div
            className="iam-modal iam-modal--wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="profile-editor-title"
          >
            <h2 id="profile-editor-title">
              {editorMode === 'create'
                ? 'Tạo hồ sơ quyền quản trị mới'
                : `Chỉnh sửa hồ sơ: ${profileName}`}
            </h2>

            {selectedDangerousPerms.length > 0 && (
              <div className="iam-banner iam-banner--warning" role="alert">
                <span>
                  Cảnh báo cấu hình nguy hiểm: bạn đang chọn quyền đặc quyền chỉ dành riêng cho Chủ sở hữu hệ thống (
                  {selectedDangerousPerms.map((c) => formatPermissionLabel(c)).join(', ')}). Hệ thống sẽ từ chối lưu
                  cấu hình này.
                </span>
              </div>
            )}

            {editorError && (
              <div className="iam-banner iam-banner--error" role="alert">
                <span>{editorError}</span>
              </div>
            )}

            <form className="iam-form" onSubmit={(e) => void handleSaveProfile(e)}>
              <div className="iam-form-grid">
                {editorMode === 'create' && (
                  <div className="iam-field">
                    <label htmlFor="profile-code">Mã định danh hồ sơ (chữ hoa, gạch dưới)</label>
                    <input
                      id="profile-code"
                      type="text"
                      className="iam-input"
                      required
                      pattern="[A-Za-z][A-Za-z0-9_]{1,63}"
                      value={profileCode}
                      onChange={(e) => setProfileCode(e.target.value.toUpperCase())}
                      placeholder="VD: BIEN_TAP_VIEN_VUNG"
                    />
                  </div>
                )}
                <div className="iam-field">
                  <label htmlFor="profile-name">Tên hiển thị hồ sơ</label>
                  <input
                    id="profile-name"
                    type="text"
                    className="iam-input"
                    required
                    maxLength={120}
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                    placeholder="Biên tập viên vùng"
                  />
                </div>
              </div>

              <div className="iam-field">
                <label htmlFor="profile-desc">Mô tả nhiệm vụ</label>
                <input
                  id="profile-desc"
                  type="text"
                  className="iam-input"
                  maxLength={300}
                  value={profileDesc}
                  onChange={(e) => setProfileDesc(e.target.value)}
                  placeholder="Mô tả ngắn gọn phạm vi công việc của hồ sơ..."
                />
              </div>

              <div>
                <span className="iam-field__label" style={{ display: 'block', marginBottom: '0.5rem' }}>
                  Chọn các quyền cho hồ sơ ({selectedPerms.length} quyền đã chọn)
                </span>
                {PROFILE_PERMISSION_GROUPS.map((grp) => (
                  <div
                    key={grp.group}
                    className={`iam-perm-group${grp.dangerous ? ' iam-perm-group--dangerous' : ''}`}
                  >
                    <p className="iam-perm-group__title">{grp.group}</p>
                    <div className="iam-checkbox-grid">
                      {grp.codes.map((code) => (
                        <label key={code} className="iam-checkbox-item">
                          <input
                            type="checkbox"
                            checked={selectedPerms.includes(code)}
                            onChange={() => togglePerm(code)}
                          />
                          <span>{formatPermissionLabel(code)}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <div className="iam-actions">
                <button type="submit" className="iam-btn iam-btn--primary" disabled={isBusy}>
                  {isBusy ? 'Đang lưu...' : 'Lưu hồ sơ quyền'}
                </button>
                <button
                  type="button"
                  className="iam-btn"
                  disabled={isBusy}
                  onClick={() => setEditorMode(null)}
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
