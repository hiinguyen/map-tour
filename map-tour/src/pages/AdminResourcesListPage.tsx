import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AdminNav } from '../components/AdminNav';
import { DuplicateWarningsPanel } from '../components/resources/DuplicateWarningsPanel';
import { ResourceAdminGate } from '../components/resources/ResourceAdminGate';
import { fetchVillages } from '../lib/api';
import {
  ALL_LINKED_ENTITY_TYPES,
  ALL_RESOURCE_GROUPS,
  ALL_RESOURCE_STATUSES,
  formatResourceErrorMessage,
  isUnauthorizedError,
  LINKED_ENTITY_TYPE_LABELS,
  listResources,
  listUnregisteredEntities,
  registerEntityAsResource,
  RESOURCE_GROUP_LABELS,
  RESOURCE_NATURE_LABELS,
  RESOURCE_SOURCE_TYPE_LABELS,
  RESOURCE_STATUS_LABELS,
  type DuplicateWarningDto,
  type LinkedEntityType,
  type ResourceDetailDto,
  type ResourceGroup,
  type ResourceSummaryDto,
  type UnregisteredEntityDto,
} from '../lib/resourceApi';
import { fetchResourceCategories } from '../lib/surveyApi';
import type { ResourceCategoryNode } from '../lib/surveyTypes';
import type { Village } from '../types';

const PAGE_SIZE = 20;

const DATE_TIME_VN = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function formatVnDateTime(iso: string): string {
  const dt = new Date(iso);
  return Number.isNaN(dt.getTime()) ? iso : DATE_TIME_VN.format(dt);
}

function entitySelectionKey(item: Pick<UnregisteredEntityDto, 'entityType' | 'entityId'>): string {
  return `${item.entityType}:${item.entityId}`;
}

export function AdminResourcesListPage() {
  return (
    <ResourceAdminGate title="Quản lý tài nguyên du lịch">
      {({ onUnauthorized }) => <AdminResourcesListContent onUnauthorized={onUnauthorized} />}
    </ResourceAdminGate>
  );
}

function AdminResourcesListContent({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [searchParams, setSearchParams] = useSearchParams();

  const activeTab = searchParams.get('tab') === 'unregistered' ? 'unregistered' : 'list';

  // List filter values read directly from URL query parameters
  const qParam = searchParams.get('q') ?? '';
  const villageParam = searchParams.get('village') ?? '';
  const groupParam = searchParams.get('group') ?? '';
  const categoryParam = searchParams.get('category') ?? '';
  const natureParam = searchParams.get('nature') ?? '';
  const statusParam = searchParams.get('status') ?? '';
  const linkedParam = searchParams.get('linked') ?? '';
  const sortParam = (searchParams.get('sort') as 'updated_at' | 'name' | 'code' | null) ?? 'updated_at';
  const orderParam = (searchParams.get('order') as 'asc' | 'desc' | null) ?? (sortParam === 'updated_at' ? 'desc' : 'asc');
  const pageParam = Math.max(1, Number.parseInt(searchParams.get('page') ?? '1', 10) || 1);

  // Unregistered tab filters
  const unregVillageParam = searchParams.get('uVillage') ?? '';
  const unregTypeParam = searchParams.get('uType') ?? '';
  const unregQParam = searchParams.get('uQ') ?? '';
  const unregPageParam = Math.max(1, Number.parseInt(searchParams.get('uPage') ?? '1', 10) || 1);

  // Controlled search inputs with debounce
  const [searchInput, setSearchInput] = useState(qParam);
  const [unregSearchInput, setUnregSearchInput] = useState(unregQParam);

  // Sync controlled inputs if URL changes via back/forward or clear
  useEffect(() => {
    setSearchInput(qParam);
  }, [qParam]);

  useEffect(() => {
    setUnregSearchInput(unregQParam);
  }, [unregQParam]);

  const updateParams = useCallback(
    (patch: Record<string, string | null>) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === null || v === '') {
              next.delete(k);
            } else {
              next.set(k, v);
            }
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // Debounce list search -> URL
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === qParam) return;
    const timer = window.setTimeout(() => {
      updateParams({ q: trimmed || null, page: null });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput, qParam, updateParams]);

  // Debounce unregistered search -> URL
  useEffect(() => {
    const trimmed = unregSearchInput.trim();
    if (trimmed === unregQParam) return;
    const timer = window.setTimeout(() => {
      updateParams({ uQ: trimmed || null, uPage: null });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [unregSearchInput, unregQParam, updateParams]);

  // Reference metadata
  const [villages, setVillages] = useState<Village[]>([]);
  const [categories, setCategories] = useState<ResourceCategoryNode[]>([]);

  // Resource list state
  const [items, setItems] = useState<ResourceSummaryDto[]>([]);
  const [total, setTotal] = useState(0);
  const [isLoadingList, setIsLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  // Unregistered entities state
  const [unregItems, setUnregItems] = useState<UnregisteredEntityDto[]>([]);
  const [unregTotal, setUnregTotal] = useState(0);
  const [isLoadingUnreg, setIsLoadingUnreg] = useState(false);
  const [unregError, setUnregError] = useState<string | null>(null);
  const [selectedUnregKeys, setSelectedUnregKeys] = useState<Set<string>>(() => new Set());

  // Registration confirmation dialog state
  const [registerModalItems, setRegisterModalItems] = useState<UnregisteredEntityDto[] | null>(null);
  const [registerGroupsByKey, setRegisterGroupsByKey] = useState<Record<string, ResourceGroup | ''>>({});
  const [isRegistering, setIsRegistering] = useState(false);
  const [registerModalError, setRegisterModalError] = useState<string | null>(null);
  const [registrationSummary, setRegistrationSummary] = useState<{
    created: ResourceDetailDto[];
    warnings: DuplicateWarningDto[];
    failures: Array<{ name: string; message: string }>;
  } | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);

  // Load metadata (villages + category tree)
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

  // Load main resources list
  const loadList = useCallback(async () => {
    setIsLoadingList(true);
    setListError(null);
    try {
      const result = await listResources({
        q: qParam || undefined,
        village: villageParam || undefined,
        group: groupParam || undefined,
        category: categoryParam || undefined,
        nature: natureParam || undefined,
        status: statusParam || undefined,
        linked: linkedParam || undefined,
        sort: sortParam,
        order: orderParam,
        page: pageParam,
        pageSize: PAGE_SIZE,
      });
      setItems(result.items);
      setTotal(result.total);
    } catch (error) {
      if (isUnauthorizedError(error)) {
        onUnauthorized();
        return;
      }
      setListError(formatResourceErrorMessage(error));
      setItems([]);
      setTotal(0);
    } finally {
      setIsLoadingList(false);
    }
  }, [
    qParam,
    villageParam,
    groupParam,
    categoryParam,
    natureParam,
    statusParam,
    linkedParam,
    sortParam,
    orderParam,
    pageParam,
    onUnauthorized,
  ]);

  useEffect(() => {
    if (activeTab === 'list') {
      void loadList();
    }
  }, [activeTab, loadList]);

  // Load unregistered entities
  const loadUnregistered = useCallback(async () => {
    setIsLoadingUnreg(true);
    setUnregError(null);
    try {
      const result = await listUnregisteredEntities({
        village: unregVillageParam || undefined,
        entityType: unregTypeParam || undefined,
        q: unregQParam || undefined,
        page: unregPageParam,
        pageSize: PAGE_SIZE,
      });
      setUnregItems(result.items);
      setUnregTotal(result.total);
      setSelectedUnregKeys(new Set());
    } catch (error) {
      if (isUnauthorizedError(error)) {
        onUnauthorized();
        return;
      }
      setUnregError(formatResourceErrorMessage(error));
      setUnregItems([]);
      setUnregTotal(0);
    } finally {
      setIsLoadingUnreg(false);
    }
  }, [unregVillageParam, unregTypeParam, unregQParam, unregPageParam, onUnauthorized]);

  useEffect(() => {
    if (activeTab === 'unregistered') {
      void loadUnregistered();
    }
  }, [activeTab, loadUnregistered]);

  // Close register dialog on Escape
  useEffect(() => {
    if (!registerModalItems) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !isRegistering) {
        setRegisterModalItems(null);
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [registerModalItems, isRegistering]);

  const hasActiveFilters = Boolean(
    qParam || villageParam || groupParam || categoryParam || natureParam || statusParam || linkedParam,
  );

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const unregTotalPages = Math.max(1, Math.ceil(unregTotal / PAGE_SIZE));

  const categoryOptions = useMemo(
    () =>
      categories.map((node) => ({
        code: node.code,
        label: `${'\u00A0\u00A0'.repeat(Math.max(0, node.level - 1))}${node.code} — ${node.name}`,
      })),
    [categories],
  );

  function handleClearFilters() {
    setSearchInput('');
    updateParams({
      q: null,
      village: null,
      group: null,
      category: null,
      nature: null,
      status: null,
      linked: null,
      page: null,
    });
  }

  function openRegisterModal(targets: UnregisteredEntityDto[]) {
    if (targets.length === 0) return;
    const initialGroups: Record<string, ResourceGroup | ''> = {};
    for (const item of targets) {
      initialGroups[entitySelectionKey(item)] = item.suggestedResourceGroup ?? '';
    }
    setRegisterGroupsByKey(initialGroups);
    setRegisterModalError(null);
    setRegisterModalItems(targets);
  }

  function toggleSelectUnreg(item: UnregisteredEntityDto) {
    const key = entitySelectionKey(item);
    setSelectedUnregKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleSelectAllUnreg() {
    if (selectedUnregKeys.size === unregItems.length && unregItems.length > 0) {
      setSelectedUnregKeys(new Set());
    } else {
      setSelectedUnregKeys(new Set(unregItems.map(entitySelectionKey)));
    }
  }

  async function handleConfirmRegister() {
    if (!registerModalItems || isRegistering) return;

    // Validate every item has a chosen group
    for (const item of registerModalItems) {
      const chosen = registerGroupsByKey[entitySelectionKey(item)];
      if (!chosen) {
        setRegisterModalError(`Vui lòng chọn nhóm tài nguyên cho "${item.name}".`);
        return;
      }
    }

    setIsRegistering(true);
    setRegisterModalError(null);

    const created: ResourceDetailDto[] = [];
    const warnings: DuplicateWarningDto[] = [];
    const failures: Array<{ name: string; message: string }> = [];

    for (const item of registerModalItems) {
      const chosenGroup = registerGroupsByKey[entitySelectionKey(item)] as ResourceGroup;
      try {
        const res = await registerEntityAsResource({
          entityType: item.entityType,
          entityId: item.entityId,
          resourceGroup: chosenGroup,
        });
        created.push(res);
        if (res.duplicateWarnings.length > 0) {
          for (const w of res.duplicateWarnings) {
            if (!warnings.some((existing) => existing.id === w.id)) {
              warnings.push(w);
            }
          }
        }
      } catch (error) {
        if (isUnauthorizedError(error)) {
          setIsRegistering(false);
          setRegisterModalItems(null);
          onUnauthorized();
          return;
        }
        failures.push({ name: item.name, message: formatResourceErrorMessage(error) });
      }
    }

    setIsRegistering(false);
    setRegisterModalItems(null);
    setRegistrationSummary({ created, warnings, failures });
    void loadUnregistered();
  }

  const selectedUnregObjects = useMemo(
    () => unregItems.filter((item) => selectedUnregKeys.has(entitySelectionKey(item))),
    [unregItems, selectedUnregKeys],
  );

  return (
    <div className="admin-import survey-page res-page">
      <header className="admin-import__header">
        <h1>Quản lý tài nguyên du lịch</h1>
        <p>
          Theo dõi, phân loại và quản lý từng tài nguyên du lịch của các làng nghề, hoặc đăng ký quản lý trực tiếp từ
          dữ liệu bản đồ, công trình và di sản hiện có.
        </p>
        <AdminNav current="/admin/resources" />
      </header>

      <div className="res-page__top-bar">
        <div className="res-tabs" role="tablist" aria-label="Chế độ xem tài nguyên">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'list'}
            className={`res-tab-btn${activeTab === 'list' ? ' res-tab-btn--active' : ''}`}
            onClick={() => updateParams({ tab: null })}
          >
            Danh sách tài nguyên
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'unregistered'}
            className={`res-tab-btn${activeTab === 'unregistered' ? ' res-tab-btn--active' : ''}`}
            onClick={() => updateParams({ tab: 'unregistered' })}
          >
            Dữ liệu có sẵn chưa đăng ký
          </button>
        </div>

        <div className="res-top-actions">
          <Link to="/admin/resources/new" className="res-primary-link">
            + Thêm tài nguyên
          </Link>
        </div>
      </div>

      {/* =================================================================== */}
      {/* TAB 1: Main Resource List                                           */}
      {/* =================================================================== */}
      {activeTab === 'list' && (
        <section className="admin-import__card" style={{ marginTop: '1rem' }} aria-label="Danh sách tài nguyên">
          <div className="res-filters">
            <div className="res-filters__search-row">
              <label htmlFor="res-search-input" className="survey-sr-only">
                Tìm tài nguyên theo tên, mã hoặc mã tham chiếu
              </label>
              <input
                id="res-search-input"
                type="search"
                className="survey-input res-filters__search-input"
                placeholder="Tìm theo tên hoặc mã tài nguyên (không cần dấu, ví dụ: dinh lang)..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
              {hasActiveFilters && (
                <button type="button" onClick={handleClearFilters}>
                  Xoá bộ lọc
                </button>
              )}
            </div>

            <div className="res-filters__grid">
              <div className="res-filter-field">
                <label htmlFor="res-filter-village">Làng</label>
                <select
                  id="res-filter-village"
                  className="survey-select"
                  value={villageParam}
                  onChange={(e) => updateParams({ village: e.target.value || null, page: null })}
                >
                  <option value="">Tất cả làng</option>
                  {villages.map((v) => (
                    <option key={v.id} value={v.slug}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="res-filter-field">
                <label htmlFor="res-filter-group">Nhóm tài nguyên</label>
                <select
                  id="res-filter-group"
                  className="survey-select"
                  value={groupParam}
                  onChange={(e) => updateParams({ group: e.target.value || null, page: null })}
                >
                  <option value="">Tất cả nhóm</option>
                  {ALL_RESOURCE_GROUPS.map((g) => (
                    <option key={g} value={g}>
                      {RESOURCE_GROUP_LABELS[g]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="res-filter-field">
                <label htmlFor="res-filter-category">Danh mục (nhánh)</label>
                <select
                  id="res-filter-category"
                  className="survey-select"
                  value={categoryParam}
                  onChange={(e) => updateParams({ category: e.target.value || null, page: null })}
                >
                  <option value="">Tất cả danh mục</option>
                  {categoryOptions.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="res-filter-field">
                <label htmlFor="res-filter-nature">Văn hoá / Tự nhiên</label>
                <select
                  id="res-filter-nature"
                  className="survey-select"
                  value={natureParam}
                  onChange={(e) => updateParams({ nature: e.target.value || null, page: null })}
                >
                  <option value="">Tất cả</option>
                  <option value="culture">{RESOURCE_NATURE_LABELS.culture}</option>
                  <option value="nature">{RESOURCE_NATURE_LABELS.nature}</option>
                </select>
              </div>

              <div className="res-filter-field">
                <label htmlFor="res-filter-status">Trạng thái</label>
                <select
                  id="res-filter-status"
                  className="survey-select"
                  value={statusParam}
                  onChange={(e) => updateParams({ status: e.target.value || null, page: null })}
                >
                  <option value="">Tất cả trạng thái</option>
                  {ALL_RESOURCE_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {RESOURCE_STATUS_LABELS[st]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="res-filter-field">
                <label htmlFor="res-filter-linked">Nguồn liên kết</label>
                <select
                  id="res-filter-linked"
                  className="survey-select"
                  value={linkedParam}
                  onChange={(e) => updateParams({ linked: e.target.value || null, page: null })}
                >
                  <option value="">Tất cả nguồn</option>
                  <option value="true">Liên kết dữ liệu có sẵn</option>
                  <option value="false">Hồ sơ độc lập</option>
                </select>
              </div>
            </div>

            <div className="res-filters__footer">
              <p className="res-summary-count" data-testid="resources-total-count">
                {isLoadingList ? 'Đang tải danh sách...' : `Tìm thấy ${total} tài nguyên`}
              </p>
              <div className="res-sort-group">
                <label htmlFor="res-sort-select" className="res-field__label">
                  Sắp xếp:
                </label>
                <select
                  id="res-sort-select"
                  className="survey-select"
                  value={`${sortParam}:${orderParam}`}
                  onChange={(e) => {
                    const [nextSort, nextOrder] = e.target.value.split(':');
                    updateParams({ sort: nextSort, order: nextOrder, page: null });
                  }}
                >
                  <option value="updated_at:desc">Cập nhật mới nhất</option>
                  <option value="updated_at:asc">Cập nhật cũ nhất</option>
                  <option value="name:asc">Tên A → Z</option>
                  <option value="name:desc">Tên Z → A</option>
                  <option value="code:asc">Mã tăng dần</option>
                  <option value="code:desc">Mã giảm dần</option>
                </select>
              </div>
            </div>
          </div>

          {listError && (
            <div className="survey-banner survey-banner--error" role="alert" style={{ marginTop: '0.85rem' }}>
              <span>{listError}</span>
            </div>
          )}

          {!isLoadingList && !listError && items.length === 0 && (
            <div className="res-empty" data-testid="resources-empty-state">
              <p>
                {hasActiveFilters
                  ? 'Không tìm thấy tài nguyên nào phù hợp với bộ lọc hiện tại.'
                  : 'Chưa có tài nguyên du lịch nào được quản lý. Bạn có thể tạo mới hoặc đăng ký từ dữ liệu hiện có.'}
              </p>
              <div className="res-empty__actions">
                <Link to="/admin/resources/new" className="res-primary-link">
                  + Thêm tài nguyên
                </Link>
                <button
                  type="button"
                  onClick={() => updateParams({ tab: 'unregistered' })}
                >
                  Xem dữ liệu có sẵn chưa đăng ký
                </button>
                {hasActiveFilters && (
                  <button type="button" onClick={handleClearFilters}>
                    Xoá bộ lọc
                  </button>
                )}
              </div>
            </div>
          )}

          {items.length > 0 && (
            <>
              {/* Desktop Table */}
              <div className="res-table-wrap res-table-wrap--responsive">
                <table className="res-table" data-testid="resources-table">
                  <thead>
                    <tr>
                      <th>Mã</th>
                      <th>Tên tài nguyên</th>
                      <th>Làng</th>
                      <th>Nhóm</th>
                      <th>Danh mục chính</th>
                      <th>Trạng thái</th>
                      <th>Cập nhật</th>
                      <th>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => (
                      <tr key={item.id} data-resource-id={item.id} data-resource-code={item.code}>
                        <td>
                          <span className="res-badge res-badge--code">{item.code}</span>
                        </td>
                        <td className="res-table__name-cell">
                          <Link to={`/admin/resources/${item.id}`} className="res-table__title-link">
                            {item.name}
                          </Link>
                          <div className="res-table__sub">
                            <span className={`res-badge res-badge--${item.nature}`}>
                              {RESOURCE_NATURE_LABELS[item.nature]}
                            </span>
                            {item.linkedEntity && (
                              <span className="res-badge res-badge--origin">
                                Liên kết: {LINKED_ENTITY_TYPE_LABELS[item.linkedEntity.type]}
                              </span>
                            )}
                          </div>
                        </td>
                        <td>{item.villageName}</td>
                        <td>{RESOURCE_GROUP_LABELS[item.resourceGroup]}</td>
                        <td>
                          {item.primaryCategory ? (
                            <span>
                              {item.primaryCategory.code} — {item.primaryCategory.name}
                            </span>
                          ) : (
                            <span className="res-field__hint">Chưa phân loại</span>
                          )}
                        </td>
                        <td>
                          <span className={`res-badge res-badge--${item.status}`}>
                            {RESOURCE_STATUS_LABELS[item.status]}
                          </span>
                        </td>
                        <td>{formatVnDateTime(item.updatedAt)}</td>
                        <td>
                          <Link to={`/admin/resources/${item.id}`} className="res-secondary-link">
                            Chi tiết
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards (<= 768px) */}
              <div className="res-cards-list res-cards-list--responsive" data-testid="resources-cards">
                {items.map((item) => (
                  <article key={item.id} className="res-card" data-resource-card-id={item.id}>
                    <div className="res-card__head">
                      <span className="res-badge res-badge--code">{item.code}</span>
                      <span className={`res-badge res-badge--${item.status}`}>
                        {RESOURCE_STATUS_LABELS[item.status]}
                      </span>
                    </div>
                    <h3 className="res-card__title">
                      <Link to={`/admin/resources/${item.id}`}>{item.name}</Link>
                    </h3>
                    <div className="res-card__meta">
                      <span>Làng: {item.villageName}</span>
                      <span>Nhóm: {RESOURCE_GROUP_LABELS[item.resourceGroup]}</span>
                      <span>{RESOURCE_NATURE_LABELS[item.nature]}</span>
                      <span>Nguồn: {RESOURCE_SOURCE_TYPE_LABELS[item.sourceType]}</span>
                      {item.primaryCategory && (
                        <span>
                          Danh mục: {item.primaryCategory.code} — {item.primaryCategory.name}
                        </span>
                      )}
                      <span>Cập nhật: {formatVnDateTime(item.updatedAt)}</span>
                    </div>
                    <div className="res-card__actions">
                      <Link to={`/admin/resources/${item.id}`} className="res-secondary-link">
                        Xem &amp; chỉnh sửa
                      </Link>
                    </div>
                  </article>
                ))}
              </div>

              {totalPages > 1 && (
                <div className="res-pagination">
                  <span className="res-field__hint">
                    Trang {pageParam} / {totalPages} ({total} tài nguyên)
                  </span>
                  <div className="res-pagination__btns">
                    <button
                      type="button"
                      disabled={pageParam <= 1}
                      onClick={() => updateParams({ page: String(pageParam - 1) })}
                    >
                      Trang trước
                    </button>
                    <button
                      type="button"
                      disabled={pageParam >= totalPages}
                      onClick={() => updateParams({ page: String(pageParam + 1) })}
                    >
                      Trang sau
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* =================================================================== */}
      {/* TAB 2: Unregistered Existing Entities                               */}
      {/* =================================================================== */}
      {activeTab === 'unregistered' && (
        <section
          className="admin-import__card"
          style={{ marginTop: '1rem' }}
          aria-label="Dữ liệu có sẵn chưa đăng ký"
          data-testid="unregistered-section"
        >
          <div className="res-filters">
            <div className="res-filters__search-row">
              <label htmlFor="unreg-search-input" className="survey-sr-only">
                Tìm dữ liệu chưa đăng ký theo tên
              </label>
              <input
                id="unreg-search-input"
                type="search"
                className="survey-input res-filters__search-input"
                placeholder="Tìm theo tên điểm bản đồ, công trình, sản phẩm..."
                value={unregSearchInput}
                onChange={(e) => setUnregSearchInput(e.target.value)}
              />
            </div>

            <div className="res-filters__grid">
              <div className="res-filter-field">
                <label htmlFor="unreg-filter-village">Làng</label>
                <select
                  id="unreg-filter-village"
                  className="survey-select"
                  value={unregVillageParam}
                  onChange={(e) => updateParams({ uVillage: e.target.value || null, uPage: null })}
                >
                  <option value="">Tất cả làng</option>
                  {villages.map((v) => (
                    <option key={v.id} value={v.slug}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="res-filter-field">
                <label htmlFor="unreg-filter-type">Loại dữ liệu có sẵn</label>
                <select
                  id="unreg-filter-type"
                  className="survey-select"
                  value={unregTypeParam}
                  onChange={(e) => updateParams({ uType: e.target.value || null, uPage: null })}
                >
                  <option value="">Tất cả loại</option>
                  {ALL_LINKED_ENTITY_TYPES.map((t: LinkedEntityType) => (
                    <option key={t} value={t}>
                      {LINKED_ENTITY_TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {registrationSummary && (
            <div style={{ marginTop: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
              {registrationSummary.created.length > 0 && (
                <div className="survey-banner survey-banner--success" role="status" data-testid="register-success-banner">
                  <div>
                    <strong>Đã đăng ký quản lý {registrationSummary.created.length} mục dữ liệu:</strong>{' '}
                    {registrationSummary.created.map((c, idx) => (
                      <span key={c.id}>
                        {idx > 0 && ', '}
                        <Link to={`/admin/resources/${c.id}`}>
                          {c.code} ({c.name})
                        </Link>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {registrationSummary.warnings.length > 0 && (
                <DuplicateWarningsPanel
                  warnings={registrationSummary.warnings}
                  title="Cảnh báo trùng phát hiện khi đăng ký"
                />
              )}
              {registrationSummary.failures.length > 0 && (
                <div className="survey-banner survey-banner--error" role="alert">
                  <div>
                    {registrationSummary.failures.map((f, i) => (
                      <div key={i}>
                        {f.name}: {f.message}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {unregError && (
            <div className="survey-banner survey-banner--error" role="alert" style={{ marginTop: '0.85rem' }}>
              <span>{unregError}</span>
            </div>
          )}

          <div className="res-bulk-bar">
            <label className="res-checkbox-label">
              <input
                type="checkbox"
                checked={unregItems.length > 0 && selectedUnregKeys.size === unregItems.length}
                onChange={toggleSelectAllUnreg}
              />
              <span>
                Chọn tất cả trang này ({unregTotal} mục chưa đăng ký)
              </span>
            </label>
            <button
              type="button"
              className="admin-btn--primary"
              disabled={selectedUnregObjects.length === 0}
              onClick={() => openRegisterModal(selectedUnregObjects)}
            >
              Đăng ký các mục đã chọn ({selectedUnregObjects.length})
            </button>
          </div>

          {!isLoadingUnreg && unregItems.length === 0 && !unregError && (
            <div className="res-empty">
              <p>Tất cả dữ liệu phù hợp bộ lọc đã được đăng ký quản lý.</p>
            </div>
          )}

          {unregItems.length > 0 && (
            <>
              {/* Desktop Table */}
              <div className="res-table-wrap res-table-wrap--responsive">
                <table className="res-table" data-testid="unregistered-table">
                  <thead>
                    <tr>
                      <th style={{ width: '44px' }}>Chọn</th>
                      <th>Tên dữ liệu</th>
                      <th>Loại dữ liệu</th>
                      <th>Làng</th>
                      <th>Nhóm gợi ý</th>
                      <th>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {unregItems.map((item) => {
                      const key = entitySelectionKey(item);
                      return (
                        <tr
                          key={key}
                          data-unreg-type={item.entityType}
                          data-unreg-id={item.entityId}
                        >
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Chọn ${item.name}`}
                              checked={selectedUnregKeys.has(key)}
                              onChange={() => toggleSelectUnreg(item)}
                            />
                          </td>
                          <td className="res-table__name-cell">
                            <strong>{item.name}</strong>
                            {item.detail && <div className="res-field__hint">{item.detail}</div>}
                          </td>
                          <td>
                            <span className="res-badge res-badge--origin">
                              {LINKED_ENTITY_TYPE_LABELS[item.entityType]}
                            </span>
                          </td>
                          <td>{item.villageName}</td>
                          <td>
                            {item.suggestedResourceGroup
                              ? RESOURCE_GROUP_LABELS[item.suggestedResourceGroup]
                              : 'Cần chọn khi đăng ký'}
                          </td>
                          <td>
                            <button
                              type="button"
                              onClick={() => openRegisterModal([item])}
                            >
                              Đăng ký quản lý
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards */}
              <div className="res-cards-list res-cards-list--responsive">
                {unregItems.map((item) => {
                  const key = entitySelectionKey(item);
                  return (
                    <article key={key} className="res-card">
                      <div className="res-card__head">
                        <label className="res-checkbox-label" style={{ minHeight: '36px' }}>
                          <input
                            type="checkbox"
                            checked={selectedUnregKeys.has(key)}
                            onChange={() => toggleSelectUnreg(item)}
                          />
                          <span className="res-badge res-badge--origin">
                            {LINKED_ENTITY_TYPE_LABELS[item.entityType]}
                          </span>
                        </label>
                      </div>
                      <h3 className="res-card__title">{item.name}</h3>
                      <div className="res-card__meta">
                        <span>Làng: {item.villageName}</span>
                        {item.detail && <span>Phân loại gốc: {item.detail}</span>}
                        <span>
                          Nhóm gợi ý:{' '}
                          {item.suggestedResourceGroup
                            ? RESOURCE_GROUP_LABELS[item.suggestedResourceGroup]
                            : 'Cần chọn'}
                        </span>
                      </div>
                      <div className="res-card__actions">
                        <button type="button" onClick={() => openRegisterModal([item])}>
                          Đăng ký quản lý
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>

              {unregTotalPages > 1 && (
                <div className="res-pagination">
                  <span className="res-field__hint">
                    Trang {unregPageParam} / {unregTotalPages} ({unregTotal} mục)
                  </span>
                  <div className="res-pagination__btns">
                    <button
                      type="button"
                      disabled={unregPageParam <= 1}
                      onClick={() => updateParams({ uPage: String(unregPageParam - 1) })}
                    >
                      Trang trước
                    </button>
                    <button
                      type="button"
                      disabled={unregPageParam >= unregTotalPages}
                      onClick={() => updateParams({ uPage: String(unregPageParam + 1) })}
                    >
                      Trang sau
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* Registration Group Confirmation Dialog */}
      {registerModalItems && (
        <div
          className="survey-dialog-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !isRegistering) {
              setRegisterModalItems(null);
            }
          }}
        >
          <div
            ref={dialogRef}
            className="survey-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="register-dialog-title"
          >
            <h2 id="register-dialog-title" className="survey-dialog__title">
              Xác nhận đăng ký quản lý tài nguyên ({registerModalItems.length} mục)
            </h2>
            <p className="res-field__hint">
              Đăng ký sẽ tạo hồ sơ liên kết trực tiếp tới dữ liệu gốc mà không sao chép hay thay đổi dữ liệu gốc. Vui
              lòng xác nhận nhóm tài nguyên cho từng mục:
            </p>

            {registerModalError && (
              <div className="survey-banner survey-banner--error" role="alert" style={{ marginTop: '0.6rem' }}>
                <span>{registerModalError}</span>
              </div>
            )}

            <div className="res-register-list">
              {registerModalItems.map((item) => {
                const key = entitySelectionKey(item);
                const selectId = `reg-group-${item.entityId}`;
                return (
                  <div key={key} className="res-register-row">
                    <div className="res-register-row__title">{item.name}</div>
                    <div className="res-register-row__meta">
                      {LINKED_ENTITY_TYPE_LABELS[item.entityType]} · {item.villageName}
                      {item.detail ? ` · ${item.detail}` : ''}
                    </div>
                    <label htmlFor={selectId} className="res-field__label">
                      Nhóm tài nguyên *
                    </label>
                    <select
                      id={selectId}
                      className="survey-select"
                      value={registerGroupsByKey[key] ?? ''}
                      disabled={isRegistering}
                      onChange={(e) =>
                        setRegisterGroupsByKey((prev) => ({
                          ...prev,
                          [key]: e.target.value as ResourceGroup | '',
                        }))
                      }
                    >
                      <option value="">— Chọn nhóm tài nguyên —</option>
                      {ALL_RESOURCE_GROUPS.map((g) => (
                        <option key={g} value={g}>
                          {RESOURCE_GROUP_LABELS[g]}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>

            <div className="survey-dialog__actions">
              <button
                type="button"
                disabled={isRegistering}
                onClick={() => setRegisterModalItems(null)}
              >
                Huỷ
              </button>
              <button
                type="button"
                className="admin-btn--primary"
                disabled={isRegistering}
                onClick={() => void handleConfirmRegister()}
              >
                {isRegistering ? 'Đang đăng ký...' : 'Xác nhận đăng ký'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
