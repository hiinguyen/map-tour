import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AdminNav } from '../components/AdminNav';
import { ResourceAdminGate } from '../components/resources/ResourceAdminGate';
import {
  ResourceFilterBar,
  type ResourceFilterValues,
} from '../components/resources/ResourceFilterBar';
import { fetchVillages } from '../lib/api';
import {
  listResources,
  RESOURCE_GROUP_LABELS,
  type ResourceGroup,
} from '../lib/resourceApi';
import {
  downloadResourcesExport,
  formatResourceDataErrorMessage,
  isUnauthorizedError,
} from '../lib/resourceDataApi';
import { fetchResourceCategories } from '../lib/surveyApi';
import type { ResourceCategoryNode } from '../lib/surveyTypes';
import type { Village } from '../types';

const MAX_EXPORT_ROWS = 5000;

const INITIAL_FILTERS: ResourceFilterValues = {
  q: '',
  village: '',
  group: '',
  category: '',
  nature: '',
  status: '',
  linked: '',
  updatedFrom: '',
  updatedTo: '',
};

export function AdminResourceExportPage() {
  return (
    <ResourceAdminGate title="Xuất tài nguyên du lịch" requiredPermission="resource.E">
      {({ onUnauthorized }) => <AdminResourceExportContent onUnauthorized={onUnauthorized} />}
    </ResourceAdminGate>
  );
}

function AdminResourceExportContent({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [villages, setVillages] = useState<Village[]>([]);
  const [categories, setCategories] = useState<ResourceCategoryNode[]>([]);
  const [filters, setFilters] = useState<ResourceFilterValues>(INITIAL_FILTERS);
  const [debouncedQ, setDebouncedQ] = useState('');

  const [matchingCount, setMatchingCount] = useState<number | null>(null);
  const [isCounting, setIsCounting] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQ(filters.q.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [filters.q]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchVillages(), fetchResourceCategories()])
      .then(([vList, catData]) => {
        if (cancelled) return;
        setVillages(vList);
        setCategories(catData.categories);
      })
      .catch((error) => {
        if (cancelled) return;
        if (isUnauthorizedError(error)) {
          onUnauthorized();
        }
      });
    return () => {
      cancelled = true;
    };
  }, [onUnauthorized]);

  // Live count from the resources list endpoint using the exact selected filters
  useEffect(() => {
    let cancelled = false;
    setIsCounting(true);
    setErrorMessage(null);

    listResources({
      q: debouncedQ || undefined,
      village: filters.village || undefined,
      group: filters.group || undefined,
      category: filters.category || undefined,
      nature: filters.nature || undefined,
      status: filters.status || undefined,
      linked: filters.linked || undefined,
      updatedFrom: filters.updatedFrom || undefined,
      updatedTo: filters.updatedTo || undefined,
      page: 1,
      pageSize: 1,
    })
      .then((res) => {
        if (!cancelled) {
          setMatchingCount(res.total);
        }
      })
      .catch((error) => {
        if (cancelled) return;
        if (isUnauthorizedError(error)) {
          onUnauthorized();
          return;
        }
        setMatchingCount(null);
        setErrorMessage(formatResourceDataErrorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setIsCounting(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    debouncedQ,
    filters.village,
    filters.group,
    filters.category,
    filters.nature,
    filters.status,
    filters.linked,
    filters.updatedFrom,
    filters.updatedTo,
    onUnauthorized,
  ]);

  const exceedsLimit = matchingCount !== null && matchingCount > MAX_EXPORT_ROWS;
  const selectedGroup = (filters.group || '') as ResourceGroup | '';

  async function handleExport() {
    if (isExporting || exceedsLimit) return;
    setIsExporting(true);
    setErrorMessage(null);
    setToast(null);
    try {
      const { filename } = await downloadResourcesExport({
        q: filters.q.trim() || undefined,
        village: filters.village || undefined,
        group: filters.group || undefined,
        category: filters.category || undefined,
        nature: filters.nature || undefined,
        status: filters.status || undefined,
        linked: filters.linked || undefined,
        updatedFrom: filters.updatedFrom || undefined,
        updatedTo: filters.updatedTo || undefined,
      });
      setToast(`Đã xuất tệp Excel thành công: ${filename}`);
    } catch (error) {
      if (isUnauthorizedError(error)) {
        onUnauthorized();
        return;
      }
      setErrorMessage(formatResourceDataErrorMessage(error));
    } finally {
      setIsExporting(false);
    }
  }

  return (
    <div className="admin-import survey-page res-page">
      <header className="admin-import__header">
        <h1>Xuất tài nguyên du lịch</h1>
        <p>
          Chọn điều kiện lọc tương tự trang{' '}
          <Link to="/admin/resources" className="admin-inline-link">
            Quản lý tài nguyên
          </Link>{' '}
          để xuất tệp Excel
          (.xlsx) gồm 3 trang tính: Tài nguyên, Điều kiện xuất và Danh mục. Dữ liệu nhạy cảm và nội bộ không bao giờ
          được đưa vào tệp xuất.
        </p>
        <AdminNav current="/admin/resource-export" />
      </header>

      <div className="res-detail-sections">
        {toast && (
          <div className="survey-banner survey-banner--success" role="status" data-testid="export-toast">
            <span>{toast}</span>
          </div>
        )}

        {errorMessage && (
          <div className="survey-banner survey-banner--error" role="alert" data-testid="export-error">
            <span>{errorMessage}</span>
          </div>
        )}

        <section className="res-section" aria-label="Bộ lọc xuất Excel">
          <div className="res-section__head">
            <h2 className="res-section__title">Điều kiện lọc dữ liệu xuất</h2>
          </div>

          <ResourceFilterBar
            idPrefix="export"
            values={filters}
            villages={villages}
            categories={categories}
            showDateRange
            onChange={(patch) => setFilters((prev) => ({ ...prev, ...patch }))}
            onClear={() => setFilters(INITIAL_FILTERS)}
          />

          <div className="res-info-box" style={{ marginTop: '0.85rem' }}>
            {selectedGroup && selectedGroup !== 'tu_nhien' ? (
              <span>
                Đang chọn nhóm <strong>{RESOURCE_GROUP_LABELS[selectedGroup]}</strong>: tệp Excel xuất ra sẽ kèm thêm
                các cột thuộc tính chuyên ngành của nhóm này.
              </span>
            ) : (
              <span>
                Mẹo: hãy chọn một <strong>Nhóm tài nguyên</strong> cụ thể (ví dụ: Di sản kiến trúc, Mỹ thuật, Sản phẩm
                làng nghề…) nếu bạn muốn bổ sung thêm các cột thuộc tính chuyên ngành vào tệp Excel xuất ra.
              </span>
            )}
          </div>

          {exceedsLimit && (
            <div
              className="survey-banner survey-banner--error"
              role="alert"
              data-testid="export-limit-warning"
              style={{ marginTop: '0.85rem' }}
            >
              <span>
                Số tài nguyên phù hợp ({matchingCount.toLocaleString('vi-VN')}) vượt giới hạn tối đa{' '}
                {MAX_EXPORT_ROWS.toLocaleString('vi-VN')} dòng mỗi lần xuất. Vui lòng thu hẹp bộ lọc theo làng, nhóm,
                danh mục hoặc trạng thái trước khi tải xuống.
              </span>
            </div>
          )}

          <div className="res-export-summary-bar">
            <div className="res-export-count" data-testid="export-matching-count">
              {isCounting
                ? 'Đang đếm số tài nguyên phù hợp...'
                : matchingCount !== null
                  ? `Số tài nguyên sẽ xuất: ${matchingCount.toLocaleString('vi-VN')}`
                  : 'Không xác định được số tài nguyên.'}
            </div>
            <button
              type="button"
              className="admin-btn--primary"
              disabled={isExporting || isCounting || exceedsLimit}
              data-testid="export-excel-submit-btn"
              onClick={() => void handleExport()}
            >
              {isExporting ? 'Đang xuất tệp Excel...' : 'Xuất Excel'}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
