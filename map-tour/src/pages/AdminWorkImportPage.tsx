import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AdminNav } from '../components/AdminNav';
import { ResourceAdminGate } from '../components/resources/ResourceAdminGate';
import { WorkAdminSubnav } from '../components/works/WorkAdminSubnav';
import { fetchVillages } from '../lib/api';
import {
  commitWorkImport,
  discardWorkImport,
  formatAdminError,
  HeritageAdminApiError,
  MEDIA_ROLE_LABELS,
  patchWorkImportItem,
  stageWorkImport,
  type CommitImportResponse,
  type ImportItemDto,
  type StageImportResponse,
  type WorkImportProfile,
  type WorkMediaLinkRole,
} from '../lib/heritageAdminApi';
import type { Village } from '../types';
import '../styles/work-admin.css';

const ROLE_OPTIONS = Object.keys(MEDIA_ROLE_LABELS) as WorkMediaLinkRole[];

export function AdminWorkImportPage() {
  return (
    <ResourceAdminGate
      title="Nhập hồ sơ công trình kiến trúc"
      requiredPermission="resource.C"
      bearerOnly
    >
      {({ onUnauthorized }) => <AdminWorkImportContent onUnauthorized={onUnauthorized} />}
    </ResourceAdminGate>
  );
}

function AdminWorkImportContent({ onUnauthorized }: { onUnauthorized: () => void }) {
  const navigate = useNavigate();
  const [villages, setVillages] = useState<Village[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [profile, setProfile] = useState<WorkImportProfile>('A');
  const [sheet, setSheet] = useState('Kiến trúc công trình');
  const [villageId, setVillageId] = useState('');
  const [resourceId, setResourceId] = useState('');

  const [staging, setStaging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [staged, setStaged] = useState<StageImportResponse | null>(null);
  const [savingItemId, setSavingItemId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<'commit' | 'discard' | null>(null);
  const [workingAction, setWorkingAction] = useState(false);
  const [commitResult, setCommitResult] = useState<CommitImportResponse | null>(null);

  useEffect(() => {
    fetchVillages()
      .then((list) => {
        setVillages(list);
        if (list.length > 0) {
          setVillageId((prev) => prev || list[0].id);
        }
      })
      .catch(() => setVillages([]));
  }, []);

  async function handleStageSubmit(e: FormEvent) {
    e.preventDefault();
    if (!file) {
      setError('Vui lòng chọn tệp bảng tính định dạng .xlsx.');
      return;
    }
    if (!sheet.trim()) {
      setError('Vui lòng nhập tên trang tính (sheet).');
      return;
    }
    if (!villageId) {
      setError('Vui lòng chọn làng.');
      return;
    }

    setStaging(true);
    setError(null);
    setNotice(null);
    setCommitResult(null);
    setConfirmAction(null);
    try {
      const res = await stageWorkImport({
        file,
        profile,
        sheet: sheet.trim(),
        villageId,
        resourceId: resourceId.trim() || undefined,
      });
      setStaged(res);
      if (res.reused) {
        setNotice(
          'Tệp và trang tính này đã được tạo lô nhập trước đó; hệ thống đang hiển thị lại lô hiện có (không nhân bản).',
        );
      }
    } catch (err) {
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatAdminError(err));
    } finally {
      setStaging(false);
    }
  }

  async function handlePatchItem(
    item: ImportItemDto,
    patch: { section_code?: string | null; role?: string | null; skip?: boolean },
  ) {
    if (!staged) return;
    const prevItems = staged.items;
    setStaged((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((it) =>
              it.id === item.id ? { ...it, mapping: { ...it.mapping, ...patch } } : it,
            ),
          }
        : prev,
    );
    setSavingItemId(item.id);
    setError(null);
    try {
      const res = await patchWorkImportItem(staged.batch.id, item.id, patch);
      setStaged((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) => (it.id === item.id ? res.item : it)),
            }
          : prev,
      );
      setNotice(`Đã cập nhật ánh xạ cho ô ${item.source_cell ?? item.id}.`);
    } catch (err) {
      setStaged((prev) => (prev ? { ...prev, items: prevItems } : prev));
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatAdminError(err));
    } finally {
      setSavingItemId(null);
    }
  }

  async function handleConfirmCommit() {
    if (!staged) return;
    setWorkingAction(true);
    setError(null);
    try {
      const res = await commitWorkImport(staged.batch.id);
      setCommitResult(res);
      setStaged((prev) => (prev ? { ...prev, batch: res.batch } : prev));
      setConfirmAction(null);
      setNotice(
        res.alreadyCommitted
          ? 'Lô nhập này đã được ghi nhận trước đó.'
          : `Đã ghi nhận hồ sơ ${res.work.work_code} (${res.summary.sections} hạng mục, ${res.summary.links} liên kết tư liệu).`,
      );
    } catch (err) {
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatAdminError(err));
    } finally {
      setWorkingAction(false);
    }
  }

  async function handleConfirmDiscard() {
    if (!staged) return;
    setWorkingAction(true);
    setError(null);
    try {
      const res = await discardWorkImport(staged.batch.id);
      setStaged((prev) => (prev ? { ...prev, batch: res.batch } : prev));
      setConfirmAction(null);
      setNotice('Đã hủy bỏ lô nhập ở vùng đệm.');
    } catch (err) {
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatAdminError(err));
    } finally {
      setWorkingAction(false);
    }
  }

  const surveyPrompts = useMemo(
    () => (staged ? staged.items.filter((i) => i.item_kind === 'survey_prompt') : []),
    [staged],
  );

  const groupedItems = useMemo(() => {
    if (!staged) return [];
    const groups = new Map<string, { code: string; label: string; items: ImportItemDto[] }>();
    for (const item of staged.items) {
      if (item.item_kind === 'survey_prompt') continue;
      const code =
        (typeof item.mapping?.section_code === 'string' && item.mapping.section_code) ||
        (typeof item.parsed?.section_code === 'string' && item.parsed.section_code) ||
        'KHAC';
      const label = item.group_label || item.subsection_label || code;
      const existing = groups.get(code);
      if (existing) {
        existing.items.push(item);
      } else {
        groups.set(code, { code, label, items: [item] });
      }
    }
    return [...groups.values()];
  }, [staged]);

  const isStagedEditable = staged?.batch.status === 'staged';

  return (
    <div className="work-admin" data-testid="admin-work-import-page">
      <AdminNav current="/admin/cong-trinh" />
      <header className="work-admin__header">
        <div>
          <h1 className="work-admin__title">Nhập hồ sơ công trình kiến trúc</h1>
          <p className="work-admin__subtitle">
            Tải bảng tính nguồn lên vùng đệm, kiểm tra ánh xạ theo từng hạng mục và ô nguồn trước khi ghi hồ sơ.
          </p>
        </div>
      </header>

      <WorkAdminSubnav current="import" />

      {error && (
        <div className="work-admin__alert work-admin__alert--error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="work-admin__alert work-admin__alert--success" role="status">
          {notice}
        </div>
      )}

      {/* Upload & Stage Form */}
      <form className="work-admin__card" onSubmit={handleStageSubmit} data-testid="import-stage-form">
        <h2 className="work-admin__card-title">Bước 1: Chọn tệp và cấu hình nhập</h2>
        <div className="work-admin__grid-3">
          <div className="work-admin__field">
            <label htmlFor="work-import-file">Tệp bảng tính (.xlsx)</label>
            <input
              id="work-import-file"
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="work-admin__input"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>
          <div className="work-admin__field">
            <label htmlFor="work-import-profile">Hồ sơ định dạng (Profile)</label>
            <select
              id="work-import-profile"
              className="work-admin__select"
              value={profile}
              onChange={(e) => setProfile(e.target.value as WorkImportProfile)}
            >
              <option value="A">Profile A (Cột A–F: Hạng mục, Tiểu mục, Câu hỏi, Ảnh, Văn bản)</option>
              <option value="B">Profile B (Hạng mục – Ảnh – Mô tả)</option>
            </select>
          </div>
          <div className="work-admin__field">
            <label htmlFor="work-import-sheet">Tên trang tính (Sheet)</label>
            <input
              id="work-import-sheet"
              type="text"
              className="work-admin__input"
              value={sheet}
              onChange={(e) => setSheet(e.target.value)}
            />
          </div>
          <div className="work-admin__field">
            <label htmlFor="work-import-village">Làng di sản</label>
            <select
              id="work-import-village"
              className="work-admin__select"
              value={villageId}
              onChange={(e) => setVillageId(e.target.value)}
            >
              {villages.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.slug})
                </option>
              ))}
            </select>
          </div>
          <div className="work-admin__field">
            <label htmlFor="work-import-resource">Mã tài nguyên gắn sẵn (tuỳ chọn, UUID)</label>
            <input
              id="work-import-resource"
              type="text"
              className="work-admin__input"
              placeholder="Để trống để tự tạo tài nguyên mới"
              value={resourceId}
              onChange={(e) => setResourceId(e.target.value)}
            />
          </div>
          <div className="work-admin__field" style={{ justifyContent: 'flex-end' }}>
            <button
              type="submit"
              className="work-admin__btn work-admin__btn--primary"
              disabled={staging}
            >
              {staging ? 'Đang phân tích...' : 'Phân tích & xem trước'}
            </button>
          </div>
        </div>
      </form>

      {/* Staged Preview */}
      {staged && (
        <>
          {staged.reused && (
            <div className="work-admin__alert work-admin__alert--warn" data-testid="import-reused-banner">
              Lô nhập được tái sử dụng từ bản đã tải trước đó (trạng thái: <strong>{staged.batch.status}</strong>).
            </div>
          )}

          {/* Quality Report */}
          <section className="work-admin__card" data-testid="import-quality-report">
            <h2 className="work-admin__card-title">Báo cáo chất lượng lô nhập</h2>
            <div className="work-admin__metric-grid">
              <div className="work-admin__metric">
                <div className="work-admin__metric-label">Số hạng mục</div>
                <div className="work-admin__metric-value">{staged.qualityReport.sections}</div>
              </div>
              <div className="work-admin__metric">
                <div className="work-admin__metric-label">Văn bản thuyết minh</div>
                <div className="work-admin__metric-value">{staged.qualityReport.narratives}</div>
              </div>
              <div className="work-admin__metric">
                <div className="work-admin__metric-label">Tham chiếu tư liệu</div>
                <div className="work-admin__metric-value">
                  {staged.qualityReport.mediaRefs} ({staged.qualityReport.distinctAssets} tệp riêng)
                </div>
              </div>
              <div className="work-admin__metric">
                <div className="work-admin__metric-label">Thiếu tư liệu</div>
                <div className="work-admin__metric-value">
                  {staged.qualityReport.missingMedia.length}
                </div>
              </div>
              <div className="work-admin__metric">
                <div className="work-admin__metric-label">Liên kết trùng</div>
                <div className="work-admin__metric-value">
                  {staged.qualityReport.duplicateRefs.length}
                </div>
              </div>
              <div className="work-admin__metric">
                <div className="work-admin__metric-label">URL không hợp lệ</div>
                <div className="work-admin__metric-value">
                  {staged.qualityReport.invalidUrls.length}
                </div>
              </div>
            </div>

            {staged.qualityReport.missingMedia.length > 0 && (
              <p className="work-admin__subtitle">
                <strong>Ô thiếu tư liệu:</strong>{' '}
                {staged.qualityReport.missingMedia.map((m) => m.source_cell).join(', ')}
              </p>
            )}
            {staged.qualityReport.duplicateRefs.length > 0 && (
              <p className="work-admin__subtitle">
                <strong>Ô trùng liên kết (tái sử dụng 1 bản gốc):</strong>{' '}
                {staged.qualityReport.duplicateRefs
                  .map((d) => `${d.source_cell} (= ${d.first_source_cell})`)
                  .join(', ')}
              </p>
            )}
            {staged.qualityReport.invalidUrls.length > 0 && (
              <p className="work-admin__subtitle">
                <strong>Ô URL không hợp lệ:</strong>{' '}
                {staged.qualityReport.invalidUrls.map((u) => u.source_cell).join(', ')}
              </p>
            )}
            {staged.qualityReport.hyperlinkOnly.length > 0 && (
              <p className="work-admin__subtitle">
                <strong>Ô có siêu liên kết ẩn:</strong>{' '}
                {staged.qualityReport.hyperlinkOnly.map((h) => h.source_cell).join(', ')}
              </p>
            )}
          </section>

          {/* Survey Prompts (separate muted list) */}
          <section className="work-admin__card" data-testid="import-survey-prompts">
            <h2 className="work-admin__card-title">Câu hỏi khảo sát (không công bố)</h2>
            {surveyPrompts.length === 0 ? (
              <p className="work-admin__subtitle">Không có câu hỏi khảo sát trong trang tính này.</p>
            ) : (
              <ul className="work-admin__muted-list">
                {surveyPrompts.map((p) => (
                  <li key={p.id}>
                    <strong>{p.source_cell ?? '—'}</strong> ·{' '}
                    {String(p.parsed?.prompt_text ?? p.group_label ?? '')}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Grouped Preview + Inline Mapping Edit */}
          <section className="work-admin__card" data-testid="import-preview-groups">
            <h2 className="work-admin__card-title">Bước 2: Xem trước &amp; hiệu chỉnh ánh xạ</h2>
            {groupedItems.map((group) => (
              <div key={group.code} style={{ marginBottom: '1.25rem' }}>
                <h3 style={{ margin: '0 0 0.5rem', fontSize: 'var(--text-body)' }}>
                  Nhóm <strong>{group.code}</strong> — {group.label}
                </h3>
                <div className="work-admin__table-wrap">
                  <table className="work-admin__table">
                    <thead>
                      <tr>
                        <th>Ô nguồn</th>
                        <th>Loại mục</th>
                        <th>Nội dung trích xuất</th>
                        <th>Mã mục ánh xạ</th>
                        <th>Vai trò tư liệu</th>
                        <th>Bỏ qua</th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.items.map((item) => {
                        const effectiveSectionCode =
                          (typeof item.mapping?.section_code === 'string' &&
                            item.mapping.section_code) ||
                          (typeof item.parsed?.section_code === 'string' &&
                            item.parsed.section_code) ||
                          '';
                        const effectiveRole =
                          (typeof item.mapping?.role === 'string' && item.mapping.role) ||
                          'gallery';
                        const isSkipped = item.mapping?.skip === true;
                        const summaryText =
                          item.item_kind === 'section'
                            ? String(item.parsed?.title ?? '')
                            : item.item_kind === 'narrative'
                              ? String(item.parsed?.original_text ?? '').slice(0, 140)
                              : item.item_kind === 'media_ref'
                                ? String(
                                    item.parsed?.caption ??
                                      item.parsed?.external_ref ??
                                      'Tham chiếu tư liệu',
                                  ).slice(0, 120)
                                : item.issues.join(', ');

                        return (
                          <tr key={item.id} data-testid={`import-item-${item.source_cell ?? item.id}`}>
                            <td>
                              <code>
                                {item.source_cell ?? '—'}
                                {item.url_index ? `#${item.url_index}` : ''}
                              </code>
                            </td>
                            <td>
                              <span className="work-admin__badge">{item.item_kind}</span>
                            </td>
                            <td>{summaryText || '—'}</td>
                            <td>
                              <input
                                type="text"
                                className="work-admin__input"
                                aria-label={`Mã mục cho ô ${item.source_cell ?? item.id}`}
                                defaultValue={effectiveSectionCode}
                                disabled={!isStagedEditable || savingItemId === item.id}
                                onBlur={(e) => {
                                  const nextVal = e.target.value.trim().toUpperCase();
                                  if (nextVal && nextVal !== effectiveSectionCode) {
                                    void handlePatchItem(item, { section_code: nextVal });
                                  }
                                }}
                              />
                            </td>
                            <td>
                              {item.item_kind === 'media_ref' ? (
                                <select
                                  className="work-admin__select"
                                  aria-label={`Vai trò tư liệu cho ô ${item.source_cell ?? item.id}`}
                                  value={effectiveRole}
                                  disabled={!isStagedEditable || savingItemId === item.id}
                                  onChange={(e) =>
                                    void handlePatchItem(item, { role: e.target.value })
                                  }
                                >
                                  {ROLE_OPTIONS.map((role) => (
                                    <option key={role} value={role}>
                                      {MEDIA_ROLE_LABELS[role]}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td>
                              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44 }}>
                                <input
                                  type="checkbox"
                                  checked={isSkipped}
                                  disabled={!isStagedEditable || savingItemId === item.id}
                                  onChange={(e) =>
                                    void handlePatchItem(item, { skip: e.target.checked })
                                  }
                                />
                                <span>Bỏ</span>
                              </label>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}

            {/* Commit / Discard with confirmation */}
            {isStagedEditable && (
              <div className="work-admin__row" style={{ marginTop: '1rem' }}>
                <button
                  type="button"
                  className="work-admin__btn work-admin__btn--primary"
                  onClick={() => setConfirmAction('commit')}
                  disabled={workingAction}
                >
                  Ghi hồ sơ công trình (Commit)
                </button>
                <button
                  type="button"
                  className="work-admin__btn work-admin__btn--danger"
                  onClick={() => setConfirmAction('discard')}
                  disabled={workingAction}
                >
                  Hủy lô nhập
                </button>
              </div>
            )}

            {confirmAction && (
              <div
                className="work-admin__alert work-admin__alert--warn"
                role="dialog"
                aria-label="Xác nhận thao tác lô nhập"
                style={{ marginTop: '1rem' }}
                data-testid="import-confirm-box"
              >
                <p style={{ margin: '0 0 0.75rem' }}>
                  {confirmAction === 'commit'
                    ? 'Xác nhận ghi dữ liệu từ lô vùng đệm vào hồ sơ công trình (tạo bản nháp mở và giữ nguyên quyền tư liệu ở trạng thái chờ duyệt)?'
                    : 'Xác nhận hủy bỏ lô nhập này? Dữ liệu vùng đệm sẽ chuyển sang trạng thái đã hủy.'}
                </p>
                <div className="work-admin__row">
                  <button
                    type="button"
                    className="work-admin__btn work-admin__btn--primary"
                    disabled={workingAction}
                    onClick={() =>
                      confirmAction === 'commit'
                        ? void handleConfirmCommit()
                        : void handleConfirmDiscard()
                    }
                  >
                    {workingAction ? 'Đang xử lý...' : 'Xác nhận'}
                  </button>
                  <button
                    type="button"
                    className="work-admin__btn"
                    disabled={workingAction}
                    onClick={() => setConfirmAction(null)}
                  >
                    Đóng
                  </button>
                </div>
              </div>
            )}

            {commitResult && (
              <div className="work-admin__alert work-admin__alert--success" style={{ marginTop: '1rem' }} data-testid="import-commit-result">
                <p style={{ margin: '0 0 0.65rem' }}>
                  Đã tạo/cập nhật hồ sơ <strong>{commitResult.work.work_code}</strong> ({commitResult.summary.sections} hạng mục,{' '}
                  {commitResult.summary.narratives} thuyết minh, {commitResult.summary.links} liên kết tư liệu).
                </p>
                <div className="work-admin__row">
                  <button
                    type="button"
                    className="work-admin__btn work-admin__btn--primary"
                    onClick={() => navigate(`/admin/cong-trinh/${commitResult.work.id}`)}
                  >
                    Mở hồ sơ công trình
                  </button>
                  <Link to="/admin/cong-trinh" className="work-admin__btn">
                    Về danh sách hồ sơ
                  </Link>
                </div>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
