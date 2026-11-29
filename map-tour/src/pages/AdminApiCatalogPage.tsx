import { useEffect, useMemo, useState } from 'react';
import { AdminNav } from '../components/AdminNav';
import { ResourceAdminGate } from '../components/resources/ResourceAdminGate';
import { normalizeVietnamese } from '../components/survey/ResourceCategoryPickerDialog';
import {
  downloadApiCatalogXlsx,
  downloadOpenApiJson,
  fetchApiCatalogJson,
  formatResourceDataErrorMessage,
  isUnauthorizedError,
  READINESS_VI_DESCRIPTIONS,
  type ApiCatalogJsonDto,
  type ApiReadiness,
} from '../lib/resourceDataApi';

const ALL_READINESS: readonly ApiReadiness[] = ['LIVE', 'PARTIAL', 'PLANNED', 'BLOCKED'] as const;
const API_PAGE_SIZE = 20;

export function AdminApiCatalogPage() {
  return (
    <ResourceAdminGate title="Danh mục API" requiredPermission="api_catalog.V">
      {({ onUnauthorized }) => <AdminApiCatalogContent onUnauthorized={onUnauthorized} />}
    </ResourceAdminGate>
  );
}

function AdminApiCatalogContent({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [catalog, setCatalog] = useState<ApiCatalogJsonDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<'xlsx' | 'openapi' | null>(null);

  const [groupFilter, setGroupFilter] = useState('');
  const [readinessFilter, setReadinessFilter] = useState<ApiReadiness | ''>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [groupFilter, readinessFilter, searchQuery]);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setErrorMessage(null);
    fetchApiCatalogJson()
      .then((data) => {
        if (!cancelled) setCatalog(data);
      })
      .catch((error) => {
        if (cancelled) return;
        if (isUnauthorizedError(error)) {
          onUnauthorized();
          return;
        }
        setErrorMessage(formatResourceDataErrorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onUnauthorized]);

  const filteredEntries = useMemo(() => {
    if (!catalog) return [];
    const q = normalizeVietnamese(searchQuery);
    return catalog.entries.filter((entry) => {
      if (groupFilter && entry.group !== groupFilter) return false;
      if (readinessFilter && entry.readiness !== readinessFilter) return false;
      if (q) {
        const hay = normalizeVietnamese(
          `${entry.id} ${entry.group} ${entry.method} ${entry.path} ${entry.name} ${entry.purpose} ${entry.auth}`,
        );
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [catalog, groupFilter, readinessFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / API_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedEntries = useMemo(() => {
    const start = (safePage - 1) * API_PAGE_SIZE;
    return filteredEntries.slice(start, start + API_PAGE_SIZE);
  }, [filteredEntries, safePage]);

  async function handleDownload(kind: 'xlsx' | 'openapi') {
    if (downloadingKey) return;
    setDownloadingKey(kind);
    setErrorMessage(null);
    setToast(null);
    try {
      const { filename } =
        kind === 'xlsx' ? await downloadApiCatalogXlsx() : await downloadOpenApiJson();
      setToast(`Đã tải xuống tệp: ${filename}`);
    } catch (error) {
      if (isUnauthorizedError(error)) {
        onUnauthorized();
        return;
      }
      setErrorMessage(formatResourceDataErrorMessage(error));
    } finally {
      setDownloadingKey(null);
    }
  }

  return (
    <div className="admin-import survey-page res-page">
      <header className="admin-import__header">
        <h1>Danh mục API hệ thống</h1>
        <p>
          Tổng hợp danh sách các điểm kết nối API phục vụ tra cứu công khai, quản trị tài nguyên và trao đổi dữ liệu
          ngoài, kèm bảng Excel chi tiết và đặc tả OpenAPI 3.0.3.
        </p>
        <AdminNav current="/admin/api-catalog" />
      </header>

      <div className="res-detail-sections">
        {toast && (
          <div className="survey-banner survey-banner--success" role="status" data-testid="api-catalog-toast">
            <span>{toast}</span>
          </div>
        )}

        {errorMessage && (
          <div className="survey-banner survey-banner--error" role="alert" data-testid="api-catalog-error">
            <span>{errorMessage}</span>
          </div>
        )}

        <section className="res-section" aria-label="Tải tài liệu API và chú thích mức sẵn sàng">
          <div className="res-api-top-actions">
            <div className="res-api-downloads">
              <button
                type="button"
                className="admin-btn--primary"
                disabled={downloadingKey !== null}
                data-testid="download-api-catalog-xlsx-btn"
                onClick={() => void handleDownload('xlsx')}
              >
                {downloadingKey === 'xlsx' ? 'Đang tải...' : 'Tải danh mục API (Excel)'}
              </button>
              <button
                type="button"
                disabled={downloadingKey !== null}
                data-testid="download-openapi-json-btn"
                onClick={() => void handleDownload('openapi')}
              >
                {downloadingKey === 'openapi' ? 'Đang tải...' : 'Tải OpenAPI (JSON)'}
              </button>
            </div>
            {catalog && (
              <span className="res-field__hint">
                Phiên bản danh mục: <strong>{catalog.version}</strong> · Tổng số mục:{' '}
                <strong>{catalog.entries.length}</strong>
              </span>
            )}
          </div>

          <div className="res-api-legend" data-testid="api-readiness-legend">
            {ALL_READINESS.map((r) => (
              <div key={r} className="res-api-legend__item">
                <span className={`res-badge res-badge--readiness-${r.toLowerCase()}`}>{r}</span>
                <span className="res-api-legend__desc">
                  {READINESS_VI_DESCRIPTIONS[r]}
                  {catalog ? ` (${catalog.counts[r] ?? 0})` : ''}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="res-section" aria-label="Bảng danh sách API">
          <div className="res-filters" style={{ marginBottom: '0.85rem' }}>
            <div className="res-filters__search-row">
              <label htmlFor="api-catalog-search" className="survey-sr-only">
                Tìm kiếm API theo đường dẫn, phương thức hoặc tên
              </label>
              <input
                id="api-catalog-search"
                type="search"
                className="survey-input res-filters__search-input"
                placeholder="Tìm theo đường dẫn (/api/v1/...), phương thức hoặc tên API..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {(searchQuery || groupFilter || readinessFilter) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setGroupFilter('');
                    setReadinessFilter('');
                  }}
                >
                  Xoá bộ lọc
                </button>
              )}
            </div>

            <div className="res-filters__grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
              <div className="res-filter-field">
                <label htmlFor="api-filter-group">Nhóm API</label>
                <select
                  id="api-filter-group"
                  className="survey-select"
                  value={groupFilter}
                  onChange={(e) => setGroupFilter(e.target.value)}
                >
                  <option value="">Tất cả nhóm</option>
                  {(catalog?.groups ?? []).map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </div>

              <div className="res-filter-field">
                <label htmlFor="api-filter-readiness">Mức sẵn sàng</label>
                <select
                  id="api-filter-readiness"
                  className="survey-select"
                  value={readinessFilter}
                  onChange={(e) => setReadinessFilter(e.target.value as ApiReadiness | '')}
                >
                  <option value="">Tất cả trạng thái</option>
                  {ALL_READINESS.map((r) => (
                    <option key={r} value={r}>
                      {r} — {READINESS_VI_DESCRIPTIONS[r]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="res-filters__footer">
              <p className="res-summary-count" data-testid="api-catalog-count">
                {isLoading ? 'Đang tải danh mục API...' : `Hiển thị ${filteredEntries.length} mục API`}
              </p>
            </div>
          </div>

          {!isLoading && filteredEntries.length === 0 && (
            <div className="res-empty">
              <p>Không tìm thấy mục API nào phù hợp với bộ lọc hiện tại.</p>
            </div>
          )}

          {filteredEntries.length > 0 && (
            <>
              {/* Desktop Table */}
              <div className="res-table-wrap res-table-wrap--responsive">
                <table className="res-table" data-testid="api-catalog-table">
                  <thead>
                    <tr>
                      <th>Nhóm</th>
                      <th>Phương thức</th>
                      <th>Đường dẫn</th>
                      <th>Xác thực</th>
                      <th>Mức sẵn sàng</th>
                      <th>Mô tả &amp; chi tiết</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedEntries.map((entry) => (
                      <tr key={entry.id} data-api-id={entry.id} data-api-readiness={entry.readiness}>
                        <td className="res-api-group-cell">{entry.group}</td>
                        <td>
                          <span className={`res-badge res-badge--method-${entry.method.toLowerCase()}`}>
                            {entry.method}
                          </span>
                        </td>
                        <td className="res-api-path-cell">
                          <code className="res-api-path">{entry.path}</code>
                        </td>
                        <td className="res-api-auth-cell">{entry.auth}</td>
                        <td>
                          <span className={`res-badge res-badge--readiness-${entry.readiness.toLowerCase()}`}>
                            {entry.readiness}
                          </span>
                        </td>
                        <td className="res-api-desc-cell">
                          <strong>{entry.name}</strong>
                          <div className="res-field__hint">{entry.purpose}</div>
                          <details className="res-api-inline-details">
                            <summary>Chi tiết kỹ thuật</summary>
                            <div className="res-api-inline-details__body">
                              <div>
                                <strong>Tham số:</strong> {entry.params}
                              </div>
                              <div>
                                <strong>Kết quả trả về:</strong> {entry.returns}
                              </div>
                              <div>
                                <strong>Mã phản hồi:</strong> {entry.statusCodes}
                              </div>
                              <div>
                                <strong>Phân trang / lọc:</strong> {entry.paging}
                              </div>
                              {entry.notes && (
                                <div>
                                  <strong>Ghi chú:</strong> {entry.notes}
                                </div>
                              )}
                            </div>
                          </details>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards (<= 768px) */}
              <div className="res-cards-list res-cards-list--responsive" data-testid="api-catalog-cards">
                {pagedEntries.map((entry) => (
                  <article key={entry.id} className="res-card" data-api-card-id={entry.id}>
                    <div className="res-card__head">
                      <span className={`res-badge res-badge--method-${entry.method.toLowerCase()}`}>
                        {entry.method}
                      </span>
                      <span className={`res-badge res-badge--readiness-${entry.readiness.toLowerCase()}`}>
                        {entry.readiness}
                      </span>
                    </div>
                    <code className="res-api-path">{entry.path}</code>
                    <h3 className="res-card__title">{entry.name}</h3>
                    <p className="res-field__hint">{entry.purpose}</p>
                    <div className="res-card__meta">
                      <span>Nhóm: {entry.group}</span>
                      <span>Xác thực: {entry.auth}</span>
                      <span>Mã phản hồi: {entry.statusCodes}</span>
                    </div>
                  </article>
                ))}
              </div>

              {totalPages > 1 && (
                <div className="res-pagination">
                  <span className="res-field__hint">
                    Trang {safePage} / {totalPages} ({filteredEntries.length} mục API)
                  </span>
                  <div className="res-pagination__btns">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      Trang trước
                    </button>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                      Trang sau
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
