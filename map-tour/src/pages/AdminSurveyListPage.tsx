import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AdminKeyGate } from '../components/AdminKeyGate';
import { AdminNav } from '../components/AdminNav';
import { useAuth } from '../context/AuthContext';
import { fetchVillages } from '../lib/api';
import { fetchResourceCategories, fetchSurveyForms, fetchSurveys, SurveyApiError } from '../lib/surveyApi';
import type { FormDef, ResourceCategoryNode, SurveyStatus, SurveySummaryDto } from '../lib/surveyTypes';
import type { Village } from '../types';

export const ADMIN_STATUS_LABELS: Record<SurveyStatus, string> = {
  submitted: 'Chờ duyệt',
  returned: 'Đã trả lại',
  approved: 'Đã duyệt',
  rejected: 'Từ chối',
  draft: 'Đang soạn',
};

type StatusTabKey = SurveyStatus | 'all';

interface StatusTabDef {
  key: StatusTabKey;
  label: string;
  muted?: boolean;
}

const STATUS_TABS: StatusTabDef[] = [
  { key: 'submitted', label: 'Chờ duyệt' },
  { key: 'returned', label: 'Đã trả lại' },
  { key: 'approved', label: 'Đã duyệt' },
  { key: 'rejected', label: 'Từ chối' },
  { key: 'draft', label: 'Đang soạn', muted: true },
  { key: 'all', label: 'Tất cả' },
];

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
});

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Chưa gửi';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : DATE_TIME_FORMATTER.format(date);
}

function getErrorMessage(error: unknown): string {
  if (error instanceof SurveyApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Đã xảy ra lỗi không xác định.';
}

function formatContributorCell(item: SurveySummaryDto): string {
  if (item.source === 'admin') {
    return item.contributorName?.trim() || 'Quản trị viên';
  }
  return item.contributorName?.trim() || '—';
}

export function AdminSurveyListPage() {
  return (
    <AdminKeyGate title="Hồ sơ người dân gửi" requiredPermission="contribution.V">
      <AdminSurveyListContent />
    </AdminKeyGate>
  );
}

function AdminSurveyListContent() {
  const { hasPermission } = useAuth();
  const canReview = hasPermission('contribution.A');
  const canEdit = hasPermission('contribution.U');
  const [forms, setForms] = useState<FormDef[]>([]);
  const [villages, setVillages] = useState<Village[]>([]);
  const [categories, setCategories] = useState<ResourceCategoryNode[]>([]);
  const [metaError, setMetaError] = useState<string | null>(null);

  const [activeStatus, setActiveStatus] = useState<StatusTabKey>('submitted');
  const [filterFormKey, setFilterFormKey] = useState('');
  const [filterVillageId, setFilterVillageId] = useState('');
  const [filterCategory, setFilterCategory] = useState('');

  const [allItems, setAllItems] = useState<SurveySummaryDto[]>([]);
  const [isLoadingList, setIsLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const loadMeta = useCallback(async () => {
    setMetaError(null);
    try {
      const [loadedForms, loadedVillages, loadedCatCatalogue] = await Promise.all([
        fetchSurveyForms(),
        fetchVillages(),
        fetchResourceCategories(),
      ]);
      setForms(loadedForms);
      setVillages(loadedVillages);
      setCategories(loadedCatCatalogue.categories);
    } catch (error) {
      setMetaError(getErrorMessage(error));
    }
  }, []);

  const loadList = useCallback(async () => {
    setIsLoadingList(true);
    setListError(null);
    try {
      const data = await fetchSurveys({
        formKey: filterFormKey || undefined,
        villageId: filterVillageId || undefined,
        category: filterCategory || undefined,
      });
      setAllItems(data);
    } catch (error) {
      setListError(getErrorMessage(error));
    } finally {
      setIsLoadingList(false);
    }
  }, [filterFormKey, filterVillageId, filterCategory]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const countsByStatus = useMemo(() => {
    const counts: Record<StatusTabKey, number> = {
      submitted: 0,
      returned: 0,
      approved: 0,
      rejected: 0,
      draft: 0,
      all: allItems.length,
    };
    for (const item of allItems) {
      if (item.status in counts) {
        counts[item.status] += 1;
      }
    }
    return counts;
  }, [allItems]);

  const visibleItems = useMemo(() => {
    if (activeStatus === 'all') return allItems;
    return allItems.filter((item) => item.status === activeStatus);
  }, [allItems, activeStatus]);

  const formTitleByKey = useMemo(
    () => new Map<string, FormDef>(forms.map((f) => [f.key, f])),
    [forms],
  );

  const categoryByCode = useMemo(
    () => new Map<string, ResourceCategoryNode>(categories.map((node) => [node.code, node])),
    [categories],
  );

  const categoryGroups = useMemo(() => {
    const groups: Array<{ root: ResourceCategoryNode; items: ResourceCategoryNode[] }> = [];
    for (const node of categories) {
      if (node.level === 1) {
        groups.push({ root: node, items: [node] });
      } else if (groups.length > 0) {
        groups[groups.length - 1].items.push(node);
      }
    }
    return groups;
  }, [categories]);

  const hasFilters = Boolean(filterFormKey || filterVillageId || filterCategory);
  const emptyMessage =
    activeStatus === 'submitted' && !hasFilters
      ? 'Chưa có hồ sơ chờ duyệt. Hồ sơ người dân gửi sẽ xuất hiện ở đây.'
      : activeStatus === 'submitted'
        ? 'Chưa có hồ sơ chờ duyệt nào phù hợp với bộ lọc hiện tại.'
        : 'Chưa có hồ sơ nào phù hợp với trạng thái và bộ lọc hiện tại.';

  return (
    <div className="admin-import survey-page">
      <header className="admin-import__header">
        <h1>Hồ sơ người dân gửi</h1>
        <p>
          Hồ sơ do người dân và khách đóng góp qua trang đóng góp của từng làng. Quản trị viên xem xét, chỉnh sửa và
          duyệt trước khi sử dụng; duyệt không tự công bố lên trang công khai.
        </p>
        <AdminNav current="/admin/surveys" />
      </header>

      {metaError && (
        <div className="survey-banner survey-banner--error" role="alert">
          <span>Không tải được danh mục biểu mẫu hoặc làng: {metaError}</span>
          <button type="button" onClick={() => void loadMeta()}>
            Thử lại
          </button>
        </div>
      )}

      <section className="survey-card" aria-labelledby="survey-list-heading">
        <div className="survey-list-header">
          <h2 id="survey-list-heading" className="survey-card__title">
            Danh sách hồ sơ
          </h2>

          <div className="survey-tabs" role="tablist" aria-label="Lọc theo trạng thái hồ sơ">
            {STATUS_TABS.map((tab) => {
              const isSelected = activeStatus === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={[
                    'survey-tab',
                    isSelected ? 'survey-tab--active' : '',
                    tab.muted ? 'survey-tab--muted' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => setActiveStatus(tab.key)}
                >
                  <span>{tab.label}</span>
                  <span className="survey-tab__count">{countsByStatus[tab.key]}</span>
                </button>
              );
            })}
          </div>

          <div className="survey-filters">
            <div className="survey-filters__item">
              <label htmlFor="filter-form-key">Nhóm</label>
              <select
                id="filter-form-key"
                className="survey-select"
                value={filterFormKey}
                onChange={(e) => setFilterFormKey(e.target.value)}
              >
                <option value="">Tất cả nhóm</option>
                {forms.map((form) => (
                  <option key={form.key} value={form.key}>
                    {form.displayName}
                  </option>
                ))}
              </select>
            </div>

            <div className="survey-filters__item">
              <label htmlFor="filter-village">Làng</label>
              <select
                id="filter-village"
                className="survey-select"
                value={filterVillageId}
                onChange={(e) => setFilterVillageId(e.target.value)}
              >
                <option value="">Tất cả làng</option>
                {villages.map((village) => (
                  <option key={village.id} value={village.id}>
                    {village.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="survey-filters__item">
              <label htmlFor="filter-category">Danh mục</label>
              <select
                id="filter-category"
                className="survey-select"
                value={filterCategory}
                onChange={(e) => setFilterCategory(e.target.value)}
              >
                <option value="">Tất cả danh mục</option>
                {categoryGroups.map((group) => (
                  <optgroup key={group.root.code} label={group.root.name}>
                    {group.items.map((node) => {
                      const indent =
                        node.level === 1
                          ? ''
                          : `${'\u00A0\u00A0'.repeat(node.level - 1)}${node.isLeaf ? '• ' : '▸ '}`;
                      const statusMark = !node.isActive
                        ? ' [Ngừng sử dụng]'
                        : node.isLeaf && !node.selectable
                          ? ' [Không chọn mới]'
                          : '';
                      const label =
                        node.level === 1
                          ? `${node.name} (toàn nhánh)${statusMark}`
                          : `${indent}${node.name}${statusMark}`;
                      return (
                        <option key={node.code} value={node.code}>
                          {label}
                        </option>
                      );
                    })}
                  </optgroup>
                ))}
              </select>
            </div>
          </div>
        </div>

        {activeStatus === 'draft' && (
          <p className="survey-draft-hint">
            Hồ sơ ở trạng thái &ldquo;Đang soạn&rdquo; vẫn đang được người gửi hoàn thiện và chỉ hiển thị ở chế độ xem.
          </p>
        )}

        {isLoadingList && <p className="survey-state">Đang tải danh sách hồ sơ...</p>}

        {!isLoadingList && listError && (
          <div className="survey-banner survey-banner--error" role="alert">
            <span>Không tải được danh sách hồ sơ: {listError}</span>
            <button type="button" onClick={() => void loadList()}>
              Thử lại
            </button>
          </div>
        )}

        {!isLoadingList && !listError && visibleItems.length === 0 && (
          <div className="survey-empty-state">
            <p className="survey-state survey-state--empty">{emptyMessage}</p>
          </div>
        )}

        {!isLoadingList && !listError && visibleItems.length > 0 && (
          <div className="survey-table-wrap">
            <table className="survey-table">
              <thead>
                <tr>
                  <th>Tiêu đề</th>
                  <th>Nhóm</th>
                  <th>Danh mục</th>
                  <th>Làng</th>
                  <th>Người gửi</th>
                  <th>Gửi lúc</th>
                  <th>Trạng thái</th>
                  <th aria-label="Thao tác" />
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((item) => {
                  const formDef = formTitleByKey.get(item.formKey);
                  const groupLabel = formDef ? formDef.displayName : item.formCode;
                  return (
                    <tr key={item.id}>
                      <td data-label="Tiêu đề">
                        <Link className="survey-table__link" to={`/admin/surveys/${item.id}`}>
                          {item.title}
                        </Link>
                      </td>
                      <td data-label="Nhóm">{groupLabel}</td>
                      <td data-label="Danh mục" className="survey-table__category">
                        {item.primaryCategory ? (
                          <span className="survey-table__category-wrap">
                            <span
                              className="survey-table__category-name"
                              title={item.primaryCategory.path.join(' › ')}
                            >
                              {item.primaryCategory.name}
                            </span>
                            {(() => {
                              const catNode = categoryByCode.get(item.primaryCategory.code);
                              return catNode && !catNode.selectable ? (
                                <span className="survey-cat-badge survey-cat-badge--inactive">
                                  Ngừng sử dụng
                                </span>
                              ) : null;
                            })()}
                          </span>
                        ) : (
                          <span className="survey-table__category-empty">—</span>
                        )}
                      </td>
                      <td data-label="Làng" className="survey-table__nowrap">
                        {item.villageName}
                      </td>
                      <td data-label="Người gửi">{formatContributorCell(item)}</td>
                      <td data-label="Gửi lúc" className="survey-table__nowrap">
                        {formatDateTime(item.submittedAt)}
                      </td>
                      <td data-label="Trạng thái" className="survey-table__nowrap">
                        <span className={`survey-status-badge survey-status-badge--${item.status}`}>
                          {ADMIN_STATUS_LABELS[item.status] ?? item.status}
                        </span>
                      </td>
                      <td className="survey-table__action">
                        <Link className="survey-table__open-btn" to={`/admin/surveys/${item.id}`}>
                          {item.status === 'submitted' && canReview
                            ? 'Xem & duyệt'
                            : item.status === 'submitted' && canEdit
                              ? 'Xem & sửa'
                              : 'Xem'}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
