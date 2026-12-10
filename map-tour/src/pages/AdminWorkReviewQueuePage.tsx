import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AdminNav } from '../components/AdminNav';
import { ResourceAdminGate } from '../components/resources/ResourceAdminGate';
import { WorkAdminSubnav } from '../components/works/WorkAdminSubnav';
import { WorkViolationsList } from '../components/works/WorkQualityPanel';
import { useAuth } from '../context/AuthContext';
import {
  approveWorkRevision,
  formatAdminError,
  getAdminWorkDetail,
  HeritageAdminApiError,
  listAdminWorks,
  publishWorkRevision,
  rejectWorkRevision,
  returnWorkRevision,
  REVISION_STATE_LABELS,
  startReviewWorkRevision,
  type AdminWorkDetailDto,
  type AdminWorkListItemDto,
  type PublicationViolationDto,
} from '../lib/heritageAdminApi';
import { villageWorkPath } from '../routes';
import '../styles/work-admin.css';

interface SnapshotSectionPreview {
  id: string;
  sectionCode: string;
  title: string;
  narratives?: Array<{ text: string; citation?: string | null; language: string }>;
  children?: SnapshotSectionPreview[];
}

function flattenSnapshotSections(nodes: SnapshotSectionPreview[]): SnapshotSectionPreview[] {
  const out: SnapshotSectionPreview[] = [];
  const walk = (list: SnapshotSectionPreview[]) => {
    for (const n of list) {
      out.push(n);
      if (Array.isArray(n.children) && n.children.length > 0) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

export function AdminWorkReviewQueuePage() {
  return (
    <ResourceAdminGate
      title="Hàng đợi kiểm duyệt & công bố hồ sơ công trình"
      requiredPermissions={['resource.A', 'resource.P']}
      bearerOnly
    >
      {({ onUnauthorized }) => <AdminWorkReviewQueueContent onUnauthorized={onUnauthorized} />}
    </ResourceAdminGate>
  );
}

function AdminWorkReviewQueueContent({ onUnauthorized }: { onUnauthorized: () => void }) {
  const navigate = useNavigate();
  const { user, hasPermission } = useAuth();
  const canApprove = hasPermission('resource.A');
  const canPublish = hasPermission('resource.P');

  const [queueItems, setQueueItems] = useState<AdminWorkListItemDto[]>([]);
  const [loadingQueue, setLoadingQueue] = useState(true);
  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<AdminWorkDetailDto | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [approveWarnings, setApproveWarnings] = useState<PublicationViolationDto[]>([]);
  const [publishViolations, setPublishViolations] = useState<PublicationViolationDto[]>([]);

  const loadQueue = useCallback(async () => {
    setLoadingQueue(true);
    setError(null);
    try {
      const queries = [
        listAdminWorks({ state: 'submitted', limit: 50 }),
        listAdminWorks({ state: 'in_review', limit: 50 }),
      ];
      if (canPublish) {
        queries.push(listAdminWorks({ state: 'approved', limit: 50 }));
      }
      const results = await Promise.all(queries);
      const merged = new Map<string, AdminWorkListItemDto>();
      for (const r of results) {
        for (const item of r.items) {
          merged.set(item.id, item);
        }
      }
      setQueueItems([...merged.values()]);
    } catch (err) {
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatAdminError(err));
    } finally {
      setLoadingQueue(false);
    }
  }, [canPublish, onUnauthorized]);

  const loadSelectedDetail = useCallback(
    async (workId: string) => {
      setLoadingDetail(true);
      setError(null);
      try {
        const det = await getAdminWorkDetail(workId);
        setSelectedDetail(det);
      } catch (err) {
        if (err instanceof HeritageAdminApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError(formatAdminError(err));
      } finally {
        setLoadingDetail(false);
      }
    },
    [onUnauthorized],
  );

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  async function selectWork(workId: string) {
    setSelectedWorkId(workId);
    setReason('');
    setNotice(null);
    setPublishViolations([]);
    setApproveWarnings([]);
    await loadSelectedDetail(workId);
  }

  async function runReviewAction(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      await loadQueue();
      if (selectedWorkId) {
        await loadSelectedDetail(selectedWorkId);
      }
    } catch (err) {
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      if (err instanceof HeritageAdminApiError && err.code === 'publication_blocked') {
        setPublishViolations(err.violations);
      }
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  }

  const openRev = selectedDetail?.openRevision ?? null;
  const snapshotSections: SnapshotSectionPreview[] = (() => {
    const raw = (openRev?.content as { sections?: SnapshotSectionPreview[] } | null)?.sections;
    return Array.isArray(raw) ? flattenSnapshotSections(raw) : [];
  })();

  const isReviewerOwner = Boolean(
    openRev?.state === 'in_review' && openRev.review_started_by === user?.id && canApprove,
  );

  return (
    <div className="work-admin" data-testid="admin-review-queue-page">
      <AdminNav current="/admin/cong-trinh" />

      <header className="work-admin__header">
        <div>
          <h1 className="work-admin__title">Hàng đợi kiểm duyệt &amp; công bố</h1>
          <p className="work-admin__subtitle">
            Đối chiếu bản chụp gửi duyệt cạnh văn bản gốc nhập từ nguồn, quyết định duyệt / trả lại / từ chối và công bố.
          </p>
        </div>
        <button type="button" className="work-admin__btn" onClick={() => void loadQueue()}>
          Làm mới hàng đợi
        </button>
      </header>

      <WorkAdminSubnav current="review" />

      {error && (
        <div
          className="work-admin__alert work-admin__alert--error"
          role="alert"
          data-testid="review-error"
        >
          {error}
        </div>
      )}
      {notice && (
        <div className="work-admin__alert work-admin__alert--success" role="status">
          {notice}
        </div>
      )}

      <WorkViolationsList
        violations={approveWarnings}
        tone="warn"
        title="Cảnh báo kiểm tra công bố (chế độ phê duyệt)"
        onJumpToSection={
          selectedWorkId ? () => navigate(`/admin/cong-trinh/${selectedWorkId}?tab=sections`) : undefined
        }
        onJumpToAsset={
          selectedWorkId ? () => navigate(`/admin/cong-trinh/${selectedWorkId}?tab=media`) : undefined
        }
      />

      <WorkViolationsList
        violations={publishViolations}
        tone="error"
        title="Không thể công bố — các điều kiện bị vi phạm"
        onJumpToSection={
          selectedWorkId ? () => navigate(`/admin/cong-trinh/${selectedWorkId}?tab=sections`) : undefined
        }
        onJumpToAsset={
          selectedWorkId ? () => navigate(`/admin/cong-trinh/${selectedWorkId}?tab=media`) : undefined
        }
      />

      {/* Queue List */}
      <section className="work-admin__card" data-testid="review-queue-list">
        <h2 className="work-admin__card-title">
          Hồ sơ đang chờ xử lý ({queueItems.length})
        </h2>
        {loadingQueue ? (
          <p>Đang tải hàng đợi...</p>
        ) : queueItems.length === 0 ? (
          <p className="work-admin__subtitle">Hiện không có phiên bản nào đang chờ kiểm duyệt hoặc công bố.</p>
        ) : (
          <div className="work-admin__table-wrap">
            <table className="work-admin__table">
              <thead>
                <tr>
                  <th>Mã hồ sơ</th>
                  <th>Tên công trình</th>
                  <th>Làng</th>
                  <th>Trạng thái phiên bản</th>
                  <th>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {queueItems.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <code>{item.workCode}</code>
                    </td>
                    <td>
                      <strong>{item.title}</strong>
                    </td>
                    <td>{item.villageName}</td>
                    <td>
                      {item.openRevisionState && (
                        <span className="work-admin__badge work-admin__badge--warn">
                          #{item.openRevisionNo} · {REVISION_STATE_LABELS[item.openRevisionState]}
                        </span>
                      )}
                    </td>
                    <td>
                      <div className="work-admin__row" style={{ gap: '0.4rem' }}>
                        <button
                          type="button"
                          className="work-admin__btn work-admin__btn--primary"
                          onClick={() => void selectWork(item.id)}
                        >
                          Xem &amp; kiểm duyệt
                        </button>
                        <Link to={`/admin/cong-trinh/${item.id}`} className="work-admin__btn">
                          Mở chi tiết
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Selected Review Panel */}
      {selectedWorkId && (
        <section className="work-admin__card" data-testid="review-detail-panel">
          {loadingDetail && !selectedDetail ? (
            <p>Đang tải bản chụp kiểm duyệt...</p>
          ) : selectedDetail ? (
            <>
              <div className="work-admin__header">
                <div>
                  <h2 className="work-admin__card-title" style={{ marginBottom: 4 }}>
                    Kiểm duyệt: {selectedDetail.work.title} (<code>{selectedDetail.work.workCode}</code>)
                  </h2>
                  {openRev && (
                    <span className="work-admin__badge work-admin__badge--warn">
                      Phiên bản #{openRev.revision_no} · {REVISION_STATE_LABELS[openRev.state]}
                    </span>
                  )}
                </div>
                <div className="work-admin__row">
                  <Link
                    to={`/admin/cong-trinh/${selectedDetail.work.id}?tab=media`}
                    className="work-admin__btn"
                  >
                    Mở tab Tư liệu &amp; Quyền
                  </Link>
                  {selectedDetail.publishedRevision && (
                    <Link
                      to={villageWorkPath(
                        selectedDetail.work.village.slug,
                        selectedDetail.work.id,
                      )}
                      className="work-admin__btn work-admin__btn--secondary"
                    >
                      Xem trang công khai
                    </Link>
                  )}
                </div>
              </div>

              {/* Action Controls */}
              <div className="work-admin__row" style={{ marginBottom: '1rem' }}>
                {openRev?.state === 'submitted' && canApprove && (
                  <button
                    type="button"
                    className="work-admin__btn work-admin__btn--primary"
                    disabled={busy}
                    onClick={() =>
                      void runReviewAction(async () => {
                        await startReviewWorkRevision(openRev.id);
                        setNotice('Đã nhận kiểm duyệt phiên bản.');
                      })
                    }
                  >
                    Nhận kiểm duyệt
                  </button>
                )}

                {openRev?.state === 'approved' && canPublish && (
                  <button
                    type="button"
                    className="work-admin__btn work-admin__btn--primary"
                    disabled={busy}
                    onClick={() =>
                      void runReviewAction(async () => {
                        setPublishViolations([]);
                        await publishWorkRevision(openRev.id);
                        setApproveWarnings([]);
                        setNotice('Đã công bố hồ sơ ra trang công khai.');
                      })
                    }
                  >
                    Công bố
                  </button>
                )}
              </div>

              {isReviewerOwner && openRev && (
                <div
                  style={{
                    marginBottom: '1.25rem',
                    padding: '1rem',
                    background: 'var(--color-surface-container-low)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-outline-variant)',
                  }}
                >
                  <div className="work-admin__field" style={{ marginBottom: '0.75rem' }}>
                    <label htmlFor="queue-decision-reason">
                      Lý do quyết định (bắt buộc 3–2000 ký tự khi Trả lại hoặc Từ chối)
                    </label>
                    <textarea
                      id="queue-decision-reason"
                      className="work-admin__textarea"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Ghi rõ nội dung cần chỉnh sửa hoặc cơ sở phê duyệt..."
                    />
                  </div>
                  <div className="work-admin__row">
                    <button
                      type="button"
                      className="work-admin__btn work-admin__btn--secondary"
                      disabled={busy}
                      onClick={() =>
                        void runReviewAction(async () => {
                          const res = await approveWorkRevision(
                            openRev.id,
                            reason.trim() || undefined,
                          );
                          setApproveWarnings(res.warnings ?? []);
                          setReason('');
                          setNotice('Đã phê duyệt phiên bản.');
                        })
                      }
                    >
                      Duyệt
                    </button>
                    <button
                      type="button"
                      className="work-admin__btn"
                      disabled={busy}
                      onClick={() => {
                        if (reason.trim().length < 3 || reason.trim().length > 2000) {
                          setError('Lý do trả lại là bắt buộc (từ 3 đến 2000 ký tự).');
                          return;
                        }
                        void runReviewAction(async () => {
                          await returnWorkRevision(openRev.id, reason.trim());
                          setReason('');
                          setNotice('Đã trả lại phiên bản cho biên tập viên.');
                        });
                      }}
                    >
                      Trả lại
                    </button>
                    <button
                      type="button"
                      className="work-admin__btn work-admin__btn--danger"
                      disabled={busy}
                      onClick={() => {
                        if (reason.trim().length < 3 || reason.trim().length > 2000) {
                          setError('Lý do từ chối là bắt buộc (từ 3 đến 2000 ký tự).');
                          return;
                        }
                        void runReviewAction(async () => {
                          await rejectWorkRevision(openRev.id, reason.trim());
                          setReason('');
                          setNotice('Đã từ chối phiên bản.');
                        });
                      }}
                    >
                      Từ chối
                    </button>
                  </div>
                </div>
              )}

              {/* Side-by-side comparison: Snapshot vs Original Text */}
              <h3 style={{ margin: '0 0 0.75rem', fontSize: 'var(--text-body)' }}>
                Đối chiếu bản chụp gửi duyệt cạnh văn bản gốc
              </h3>
              {snapshotSections.length === 0 ? (
                <p className="work-admin__subtitle">
                  Phiên bản này chưa có bản chụp nội dung đóng băng.
                </p>
              ) : (
                snapshotSections.map((snapSec) => {
                  const origNar = selectedDetail.narratives.find(
                    (n) => n.section_id === snapSec.id,
                  );
                  const snapNar = snapSec.narratives?.[0];
                  return (
                    <div
                      key={snapSec.id}
                      style={{
                        marginBottom: '0.85rem',
                        padding: '0.85rem',
                        border: '1px solid var(--color-outline-variant)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      <strong>
                        {snapSec.title} (<code>{snapSec.sectionCode}</code>)
                      </strong>
                      <div className="work-admin__grid-2" style={{ marginTop: '0.5rem' }}>
                        <div>
                          <div className="work-admin__subtitle" style={{ marginBottom: 4 }}>
                            Văn bản gốc nhập từ nguồn
                          </div>
                          <div className="work-admin__readonly">
                            {origNar?.original_text || '—'}
                          </div>
                        </div>
                        <div>
                          <div className="work-admin__subtitle" style={{ marginBottom: 4 }}>
                            Bản chụp công bố (verified)
                          </div>
                          <div className="work-admin__readonly">
                            {snapNar?.text || 'Chưa có văn bản kiểm chứng trong bản chụp.'}
                            {snapNar?.citation ? `\n\nTrích dẫn: ${snapNar.citation}` : ''}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </>
          ) : null}
        </section>
      )}
    </div>
  );
}
