import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AdminNav } from '../components/AdminNav';
import { ResourceAdminGate } from '../components/resources/ResourceAdminGate';
import { WorkAdminSubnav } from '../components/works/WorkAdminSubnav';
import { useAuth } from '../context/AuthContext';
import { fetchVillages } from '../lib/api';
import {
  formatAdminError,
  HeritageAdminApiError,
  listAdminWorks,
  REVISION_STATE_LABELS,
  type AdminWorkListItemDto,
  type WorkRevisionState,
} from '../lib/heritageAdminApi';
import { villageWorkPath } from '../routes';
import type { Village } from '../types';
import '../styles/work-admin.css';

const ALL_STATES = Object.keys(REVISION_STATE_LABELS) as WorkRevisionState[];

export function AdminWorksListPage() {
  return (
    <ResourceAdminGate title="Quản lý hồ sơ công trình kiến trúc" requiredPermission="resource.V" bearerOnly>
      {({ onUnauthorized }) => <AdminWorksListContent onUnauthorized={onUnauthorized} />}
    </ResourceAdminGate>
  );
}

function AdminWorksListContent({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { hasPermission } = useAuth();
  const canImport = hasPermission('resource.C');

  const [villages, setVillages] = useState<Village[]>([]);
  const [villageFilter, setVillageFilter] = useState('');
  const [stateFilter, setStateFilter] = useState('');
  const [items, setItems] = useState<AdminWorkListItemDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchVillages()
      .then(setVillages)
      .catch(() => setVillages([]));
  }, []);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listAdminWorks({
        village: villageFilter || undefined,
        state: stateFilter || undefined,
        limit: 100,
      });
      setItems(res.items);
    } catch (err) {
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatAdminError(err));
    } finally {
      setLoading(false);
    }
  }, [villageFilter, stateFilter, onUnauthorized]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  return (
    <div className="work-admin" data-testid="admin-works-list-page">
      <AdminNav current="/admin/cong-trinh" />
      <header className="work-admin__header">
        <div>
          <h1 className="work-admin__title">Hồ sơ công trình kiến trúc</h1>
          <p className="work-admin__subtitle">
            Danh sách hồ sơ trong phạm vi quản lý, trạng thái phiên bản biên tập và bản công bố công khai.
          </p>
        </div>
        {canImport && (
          <Link to="/admin/cong-trinh/nhap" className="work-admin__btn work-admin__btn--primary">
            + Nhập từ bảng tính
          </Link>
        )}
      </header>

      <WorkAdminSubnav current="list" />

      <div className="work-admin__card">
        <div className="work-admin__grid-3">
          <div className="work-admin__field">
            <label htmlFor="works-filter-village">Lọc theo làng</label>
            <select
              id="works-filter-village"
              className="work-admin__select"
              value={villageFilter}
              onChange={(e) => setVillageFilter(e.target.value)}
            >
              <option value="">Tất cả làng trong phạm vi</option>
              {villages.map((v) => (
                <option key={v.id} value={v.slug}>
                  {v.name}
                </option>
              ))}
            </select>
          </div>
          <div className="work-admin__field">
            <label htmlFor="works-filter-state">Lọc theo trạng thái phiên bản</label>
            <select
              id="works-filter-state"
              className="work-admin__select"
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value)}
            >
              <option value="">Tất cả trạng thái</option>
              {ALL_STATES.map((st) => (
                <option key={st} value={st}>
                  {REVISION_STATE_LABELS[st]}
                </option>
              ))}
            </select>
          </div>
          <div className="work-admin__field" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="work-admin__btn" onClick={() => void loadList()}>
              Làm mới danh sách
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="work-admin__alert work-admin__alert--error" role="alert">
          {error}
        </div>
      )}

      <div className="work-admin__card">
        {loading ? (
          <p>Đang tải danh sách hồ sơ...</p>
        ) : items.length === 0 ? (
          <p className="work-admin__subtitle">Chưa có hồ sơ công trình nào phù hợp điều kiện lọc.</p>
        ) : (
          <div className="work-admin__table-wrap">
            <table className="work-admin__table" data-testid="admin-works-table">
              <thead>
                <tr>
                  <th>Mã hồ sơ</th>
                  <th>Tên công trình</th>
                  <th>Làng</th>
                  <th>Phiên bản mở</th>
                  <th>Bản công bố</th>
                  <th>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {items.map((w) => (
                  <tr key={w.id}>
                    <td>
                      <code>{w.workCode}</code>
                    </td>
                    <td>
                      <Link to={`/admin/cong-trinh/${w.id}`}>
                        <strong>{w.title}</strong>
                      </Link>
                    </td>
                    <td>{w.villageName}</td>
                    <td>
                      {w.openRevisionState ? (
                        <span className="work-admin__badge work-admin__badge--warn">
                          #{w.openRevisionNo} · {REVISION_STATE_LABELS[w.openRevisionState]}
                        </span>
                      ) : w.latestRevisionState ? (
                        <span className="work-admin__badge">
                          {REVISION_STATE_LABELS[w.latestRevisionState]}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      {w.publishedRevisionNo ? (
                        <span className="work-admin__badge work-admin__badge--ok">
                          #{w.publishedRevisionNo} · Đã công bố
                        </span>
                      ) : (
                        <span className="work-admin__subtitle">Chưa công bố</span>
                      )}
                    </td>
                    <td>
                      <div className="work-admin__row">
                        <Link to={`/admin/cong-trinh/${w.id}`} className="work-admin__btn">
                          Mở hồ sơ
                        </Link>
                        {w.publishedRevisionId && (
                          <Link
                            to={villageWorkPath(w.villageSlug, w.id)}
                            className="work-admin__btn"
                          >
                            Xem trang công khai
                          </Link>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
