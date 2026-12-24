import { useCallback, useEffect, useState } from 'react';
import { AdminKeyGate } from '../components/AdminKeyGate';
import { AdminNav } from '../components/AdminNav';
import { listAuditEvents, type AuditEventDto } from '../lib/iamApi';
import {
  AUDIT_ACTION_LABELS,
  AUDIT_OUTCOME_LABELS,
  AUDIT_TARGET_TYPE_LABELS,
  formatAuditActionLabel,
  formatAuditActorLabel,
  formatAuditTargetTypeLabel,
  formatIamErrorMessage,
  formatVnDateTime,
} from '../lib/iamLabels';

const PAGE_SIZE = 25;

const ACTION_OPTIONS = Object.entries(AUDIT_ACTION_LABELS);
const TARGET_TYPE_OPTIONS = Object.entries(AUDIT_TARGET_TYPE_LABELS);

export function AdminAuditPage() {
  return (
    <AdminKeyGate
      title="Nhật ký quản trị"
      requiredPermission="audit.V"
      requireGlobal
      bearerOnly
    >
      <AdminAuditContent />
    </AdminKeyGate>
  );
}

function AdminAuditContent() {
  const [actorUserId, setActorUserId] = useState('');
  const [action, setAction] = useState('');
  const [targetType, setTargetType] = useState('');
  const [outcome, setOutcome] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<AuditEventDto[]>([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<AuditEventDto | null>(null);

  const loadEvents = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const fromIso = fromDate ? new Date(`${fromDate}T00:00:00+07:00`).toISOString() : undefined;
      const toIso = toDate ? new Date(`${toDate}T23:59:59+07:00`).toISOString() : undefined;
      const res = await listAuditEvents({
        actorUserId: actorUserId.trim() || undefined,
        action: action || undefined,
        targetType: targetType || undefined,
        outcome: outcome || undefined,
        from: fromIso,
        to: toIso,
        page,
        pageSize: PAGE_SIZE,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(formatIamErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }, [actorUserId, action, targetType, outcome, fromDate, toDate, page]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  function handleResetFilters() {
    setActorUserId('');
    setAction('');
    setTargetType('');
    setOutcome('');
    setFromDate('');
    setToDate('');
    setPage(1);
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="admin-import survey-page res-page">
      <header className="admin-import__header">
        <h1>Nhật ký quản trị</h1>
        <p>
          Theo dõi toàn bộ hoạt động xác thực, thay đổi phân quyền, xét duyệt tổ chức và thao tác quản trị (chỉ đọc,
          sắp xếp mới nhất trước).
        </p>
        <AdminNav current="/admin/audit" />
      </header>

      <section className="iam-card" aria-label="Bộ lọc nhật ký quản trị">
        <div className="iam-filters-grid">
          <div className="iam-field">
            <label htmlFor="audit-actor">Mã người thực hiện</label>
            <input
              id="audit-actor"
              type="text"
              className="iam-input"
              value={actorUserId}
              onChange={(e) => {
                setActorUserId(e.target.value);
                setPage(1);
              }}
              placeholder="UUID người dùng (tuỳ chọn)"
            />
          </div>

          <div className="iam-field">
            <label htmlFor="audit-action">Hành động</label>
            <select
              id="audit-action"
              className="iam-select"
              value={action}
              onChange={(e) => {
                setAction(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Tất cả hành động</option>
              {ACTION_OPTIONS.map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="iam-field">
            <label htmlFor="audit-target-type">Đối tượng</label>
            <select
              id="audit-target-type"
              className="iam-select"
              value={targetType}
              onChange={(e) => {
                setTargetType(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Tất cả đối tượng</option>
              {TARGET_TYPE_OPTIONS.map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="iam-field">
            <label htmlFor="audit-outcome">Kết quả</label>
            <select
              id="audit-outcome"
              className="iam-select"
              value={outcome}
              onChange={(e) => {
                setOutcome(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Tất cả kết quả</option>
              <option value="success">Thành công</option>
              <option value="denied">Bị từ chối</option>
              <option value="failed">Thất bại</option>
            </select>
          </div>

          <div className="iam-field">
            <label htmlFor="audit-from">Từ ngày</label>
            <input
              id="audit-from"
              type="date"
              className="iam-input"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
            />
          </div>

          <div className="iam-field">
            <label htmlFor="audit-to">Đến ngày</label>
            <input
              id="audit-to"
              type="date"
              className="iam-input"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
            />
          </div>
        </div>

        <div className="iam-actions" style={{ marginTop: '0.75rem' }}>
          <button type="button" className="iam-btn iam-btn--sm" onClick={handleResetFilters}>
            Xoá bộ lọc
          </button>
          <button type="button" className="iam-btn iam-btn--sm" onClick={() => void loadEvents()}>
            Tải lại
          </button>
        </div>
      </section>

      {error && (
        <div className="iam-banner iam-banner--error" role="alert">
          <span>{error}</span>
        </div>
      )}

      <section className="iam-card" aria-label="Danh sách sự kiện nhật ký">
        <div className="iam-card__header">
          <h2 className="iam-card__title">Sự kiện ghi nhận ({total})</h2>
        </div>

        {isLoading ? (
          <p>Đang tải nhật ký quản trị...</p>
        ) : items.length === 0 ? (
          <p className="iam-field__hint">Chưa có sự kiện nào phù hợp điều kiện lọc.</p>
        ) : (
          <>
            <div className="iam-table-wrap iam-table-wrap--responsive">
              <table className="iam-table" data-testid="admin-audit-table">
                <thead>
                  <tr>
                    <th>Thời điểm</th>
                    <th>Người thực hiện</th>
                    <th>Hành động</th>
                    <th>Đối tượng</th>
                    <th>Kết quả</th>
                    <th>Chi tiết</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((ev) => (
                    <tr key={ev.id}>
                      <td style={{ whiteSpace: 'nowrap' }}>{formatVnDateTime(ev.occurredAt)}</td>
                      <td>{formatAuditActorLabel(ev)}</td>
                      <td>{formatAuditActionLabel(ev.action, ev)}</td>
                      <td>{formatAuditTargetTypeLabel(ev.targetType)}</td>
                      <td>
                        <span className={`iam-badge iam-badge--${ev.outcome}`}>
                          {AUDIT_OUTCOME_LABELS[ev.outcome] ?? ev.outcome}
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="iam-btn iam-btn--sm"
                          onClick={() => setSelectedEvent(ev)}
                        >
                          Xem chi tiết
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="iam-cards-list iam-cards-list--responsive" data-testid="admin-audit-cards">
              {items.map((ev) => (
                <article key={ev.id} className="iam-mobile-card" data-testid="admin-audit-card">
                  <div className="iam-mobile-card__head">
                    <h3 className="iam-mobile-card__title">
                      {formatAuditActionLabel(ev.action, ev)}
                    </h3>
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
                      <span className="iam-mobile-card__label">Đối tượng:</span>
                      <span>{formatAuditTargetTypeLabel(ev.targetType)}</span>
                    </div>
                    <div className="iam-mobile-card__row">
                      <span className="iam-mobile-card__label">Thời điểm:</span>
                      <span>{formatVnDateTime(ev.occurredAt)}</span>
                    </div>
                  </div>
                  <div className="iam-mobile-card__actions">
                    <button
                      type="button"
                      className="iam-btn iam-btn--sm"
                      onClick={() => setSelectedEvent(ev)}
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
              Trang {page} / {totalPages} · Tổng {total} sự kiện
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

      {selectedEvent && (
        <div
          className="iam-drawer-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedEvent(null);
          }}
        >
          <aside
            className="iam-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="audit-drawer-title"
          >
            <div className="iam-card__header">
              <h2 id="audit-drawer-title" className="iam-card__title">
                Chi tiết sự kiện nhật ký
              </h2>
              <button
                type="button"
                className="iam-btn iam-btn--sm"
                onClick={() => setSelectedEvent(null)}
              >
                Đóng
              </button>
            </div>

            <dl className="iam-kv-grid" style={{ marginBottom: '1rem' }}>
              <div>
                <dt>Thời điểm</dt>
                <dd>{formatVnDateTime(selectedEvent.occurredAt)}</dd>
              </div>
              <div>
                <dt>Hành động</dt>
                <dd>{formatAuditActionLabel(selectedEvent.action, selectedEvent)}</dd>
              </div>
              <div>
                <dt>Mã sự kiện kỹ thuật</dt>
                <dd><code>{selectedEvent.action}</code></dd>
              </div>
              <div>
                <dt>Người thực hiện</dt>
                <dd>{formatAuditActorLabel(selectedEvent)}</dd>
              </div>
              <div>
                <dt>Kết quả</dt>
                <dd>
                  <span className={`iam-badge iam-badge--${selectedEvent.outcome}`}>
                    {AUDIT_OUTCOME_LABELS[selectedEvent.outcome] ?? selectedEvent.outcome}
                  </span>
                </dd>
              </div>
              <div>
                <dt>Loại đối tượng</dt>
                <dd>{formatAuditTargetTypeLabel(selectedEvent.targetType)}</dd>
              </div>
              <div>
                <dt>Mã đối tượng</dt>
                <dd>{selectedEvent.targetId || '—'}</dd>
              </div>
              {selectedEvent.route && (
                <div>
                  <dt>Đường dẫn yêu cầu</dt>
                  <dd>
                    {selectedEvent.httpMethod ? `${selectedEvent.httpMethod} ` : ''}
                    {selectedEvent.route}
                    {selectedEvent.statusCode ? ` (${selectedEvent.statusCode})` : ''}
                  </dd>
                </div>
              )}
              {'ip' in selectedEvent && (
                <div>
                  <dt>Địa chỉ IP</dt>
                  <dd>{selectedEvent.ip || '—'}</dd>
                </div>
              )}
              {selectedEvent.correlationId && (
                <div>
                  <dt>Mã tra cứu</dt>
                  <dd>{selectedEvent.correlationId}</dd>
                </div>
              )}
            </dl>

            {selectedEvent.before && (
              <div style={{ marginBottom: '0.85rem' }}>
                <strong>Dữ liệu trước thay đổi</strong>
                <pre className="iam-json-pre">
                  {JSON.stringify(selectedEvent.before, null, 2)}
                </pre>
              </div>
            )}

            {selectedEvent.after && (
              <div style={{ marginBottom: '0.85rem' }}>
                <strong>Dữ liệu sau thay đổi</strong>
                <pre className="iam-json-pre">
                  {JSON.stringify(selectedEvent.after, null, 2)}
                </pre>
              </div>
            )}

            {selectedEvent.detail && (
              <div>
                <strong>Thông tin bổ sung</strong>
                <pre className="iam-json-pre">
                  {JSON.stringify(selectedEvent.detail, null, 2)}
                </pre>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
