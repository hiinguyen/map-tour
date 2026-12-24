import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AdminKeyGate } from '../components/AdminKeyGate';
import { AdminNav } from '../components/AdminNav';
import { CategoryFormDialog } from '../components/survey/CategoryFormDialog';
import { CategoryStatusDialog } from '../components/survey/CategoryStatusDialog';
import { normalizeVietnamese } from '../components/survey/ResourceCategoryPickerDialog';
import { formatCategoryErrorMessage, getCategoryEvents } from '../lib/resourceCategoryApi';
import { fetchResourceCategories } from '../lib/surveyApi';
import type {
  ResourceCategoryEventAction,
  ResourceCategoryEventDto,
  ResourceCategoryNode,
} from '../lib/surveyTypes';

type FilterMode = 'all' | 'active' | 'inactive' | 'admin';

const FILTER_OPTIONS: ReadonlyArray<{ key: FilterMode; label: string }> = [
  { key: 'all', label: 'Tất cả' },
  { key: 'active', label: 'Đang dùng' },
  { key: 'inactive', label: 'Ngừng sử dụng' },
  { key: 'admin', label: 'Quản trị thêm' },
];

const ACTION_LABELS: Record<ResourceCategoryEventAction, string> = {
  created: 'Tạo mới danh mục',
  updated: 'Cập nhật thông tin',
  moved: 'Chuyển danh mục cha',
  deactivated: 'Ngừng sử dụng',
  reactivated: 'Dùng lại danh mục',
};

const FIELD_LABELS: Record<string, string> = {
  code: 'Mã danh mục',
  parentCode: 'Danh mục cha',
  level: 'Cấp danh mục',
  name: 'Tên danh mục',
  examples: 'Mô tả / ví dụ',
  sortOrder: 'Thứ tự hiển thị',
  isLeaf: 'Loại mục',
  isActive: 'Trạng thái',
  isSelectable: 'Cho phép chọn',
  origin: 'Nguồn gốc',
};

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
});

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : DATE_TIME_FORMATTER.format(date);
}

function formatHistoryValue(
  field: string,
  value: unknown,
  byCode: ReadonlyMap<string, ResourceCategoryNode>,
): string {
  if (value === null || value === undefined || value === '') {
    if (field === 'parentCode') return 'Danh mục gốc (cấp 1)';
    return 'Trống';
  }
  if (field === 'isActive') {
    return value ? 'Đang dùng' : 'Ngừng sử dụng';
  }
  if (field === 'isSelectable') {
    return value ? 'Cho phép chọn' : 'Không cho chọn';
  }
  if (field === 'isLeaf') {
    return value ? 'Mục lá' : 'Mục nhóm';
  }
  if (field === 'origin') {
    return value === 'standard' ? 'Danh mục chuẩn' : 'Quản trị thêm';
  }
  if (field === 'parentCode' && typeof value === 'string') {
    const parent = byCode.get(value);
    return parent ? `${parent.name} (${value})` : value;
  }
  return String(value);
}

function getEventChangeRows(
  ev: ResourceCategoryEventDto,
  byCode: ReadonlyMap<string, ResourceCategoryNode>,
): Array<{ key: string; label: string; beforeText: string | null; afterText: string }> {
  const afterObj = ev.after ?? {};
  const beforeObj = ev.before ?? {};
  const keys = Object.keys(afterObj);
  if (keys.length === 0) return [];

  // For 'created', summarize the most useful fields concisely
  const orderedKeys =
    ev.action === 'created'
      ? ['name', 'code', 'parentCode', 'examples', 'sortOrder', 'isActive', 'isSelectable'].filter(
          (k) => k in afterObj && afterObj[k] !== null && afterObj[k] !== undefined,
        )
      : keys;

  return orderedKeys.map((key) => ({
    key,
    label: FIELD_LABELS[key] ?? key,
    beforeText: key in beforeObj ? formatHistoryValue(key, beforeObj[key], byCode) : null,
    afterText: formatHistoryValue(key, afterObj[key], byCode),
  }));
}

export function AdminResourceCategoriesPage() {
  return (
    <AdminKeyGate title="Danh mục tài nguyên du lịch" requiredPermission="category.V" requireGlobal>
      <AdminResourceCategoriesContent />
    </AdminKeyGate>
  );
}

function AdminResourceCategoriesContent() {
  const [categories, setCategories] = useState<ResourceCategoryNode[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [collapsedCodes, setCollapsedCodes] = useState<Set<string>>(() => new Set());
  const [selectedCode, setSelectedCode] = useState<string | null>(null);

  const [events, setEvents] = useState<ResourceCategoryEventDto[]>([]);
  const [isLoadingEvents, setIsLoadingEvents] = useState(false);
  const [eventsError, setEventsError] = useState<string | null>(null);

  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Dialog states
  const [formDialogState, setFormDialogState] = useState<{
    mode: 'create' | 'edit';
    parentCode: string | null;
    editingNode: ResourceCategoryNode | null;
  } | null>(null);
  const [statusDialogState, setStatusDialogState] = useState<{
    action: 'deactivate' | 'reactivate';
    node: ResourceCategoryNode;
  } | null>(null);

  const detailsRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const loadCatalogue = useCallback(async (preferredCode?: string | null) => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const data = await fetchResourceCategories();
      setCategories(data.categories);
      setSelectedCode((prev) => {
        const candidate = preferredCode !== undefined ? preferredCode : prev;
        if (candidate && data.categories.some((c) => c.code === candidate)) {
          return candidate;
        }
        return data.categories[0]?.code ?? null;
      });
    } catch (error) {
      setLoadError(formatCategoryErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  }, []);

  const loadEvents = useCallback(async (code: string | null) => {
    if (!code) {
      setEvents([]);
      setEventsError(null);
      return;
    }
    setIsLoadingEvents(true);
    setEventsError(null);
    try {
      const list = await getCategoryEvents(code);
      setEvents(list);
    } catch (error) {
      setEventsError(formatCategoryErrorMessage(error));
      setEvents([]);
    } finally {
      setIsLoadingEvents(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalogue();
  }, [loadCatalogue]);

  useEffect(() => {
    void loadEvents(selectedCode);
  }, [selectedCode, loadEvents]);

  const byCode = useMemo(
    () => new Map<string, ResourceCategoryNode>(categories.map((n) => [n.code, n])),
    [categories],
  );

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, ResourceCategoryNode[]>();
    for (const node of categories) {
      const list = map.get(node.parentCode) ?? [];
      list.push(node);
      map.set(node.parentCode, list);
    }
    return map;
  }, [categories]);

  const branchCodes = useMemo(
    () => categories.filter((n) => (childrenByParent.get(n.code)?.length ?? 0) > 0).map((n) => n.code),
    [categories, childrenByParent],
  );

  const filterCounts = useMemo(() => {
    let active = 0;
    let inactive = 0;
    let admin = 0;
    for (const n of categories) {
      if (n.isActive) active += 1;
      else inactive += 1;
      if (n.origin === 'admin') admin += 1;
    }
    return {
      all: categories.length,
      active,
      inactive,
      admin,
    };
  }, [categories]);

  const normalizedQuery = useMemo(() => normalizeVietnamese(searchQuery), [searchQuery]);
  const isFilteringOrSearching = normalizedQuery.length > 0 || filterMode !== 'all';

  const { directMatchCodes, visibleCodes } = useMemo(() => {
    const direct = new Set<string>();
    const visible = new Set<string>();

    for (const node of categories) {
      const matchesFilter =
        filterMode === 'all' ||
        (filterMode === 'active' && node.isActive) ||
        (filterMode === 'inactive' && !node.isActive) ||
        (filterMode === 'admin' && node.origin === 'admin');

      if (!matchesFilter) continue;

      if (normalizedQuery.length > 0) {
        const haystack = normalizeVietnamese(`${node.name} ${node.examples ?? ''}`);
        if (!haystack.includes(normalizedQuery)) continue;
      }

      direct.add(node.code);
      visible.add(node.code);

      // Always keep ancestors visible & expanded so tree context stays clear
      let curr = node.parentCode ? byCode.get(node.parentCode) : undefined;
      while (curr) {
        visible.add(curr.code);
        curr = curr.parentCode ? byCode.get(curr.parentCode) : undefined;
      }
    }

    return { directMatchCodes: direct, visibleCodes: visible };
  }, [categories, filterMode, normalizedQuery, byCode]);

  const selectedNode = selectedCode ? byCode.get(selectedCode) ?? null : null;
  const selectedChildren = selectedNode ? childrenByParent.get(selectedNode.code) ?? [] : [];

  // Detect whether selectedNode has an inactive ancestor
  const hasInactiveAncestor = useMemo(() => {
    if (!selectedNode) return false;
    let curr = selectedNode.parentCode ? byCode.get(selectedNode.parentCode) : undefined;
    while (curr) {
      if (!curr.isActive) return true;
      curr = curr.parentCode ? byCode.get(curr.parentCode) : undefined;
    }
    return false;
  }, [selectedNode, byCode]);

  function handleSelectNode(code: string) {
    setSelectedCode(code);
    setToastMessage(null);
    if (window.matchMedia('(max-width: 768px)').matches) {
      window.requestAnimationFrame(() => {
        detailsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }

  function toggleCollapse(code: string) {
    setCollapsedCodes((prev) => {
      const next = new Set(prev);
      if (next.has(code)) {
        next.delete(code);
      } else {
        next.add(code);
      }
      return next;
    });
  }

  function expandAll() {
    setCollapsedCodes(new Set());
  }

  function collapseAll() {
    setCollapsedCodes(new Set(branchCodes));
  }

  function handleMutationSaved(savedNode: ResourceCategoryNode, message: string) {
    setFormDialogState(null);
    setStatusDialogState(null);
    setToastMessage(message);
    // Ensure ancestors of saved node are expanded so it is immediately visible in the tree
    setCollapsedCodes((prev) => {
      const next = new Set(prev);
      let curr = savedNode.parentCode ? byCode.get(savedNode.parentCode) : undefined;
      while (curr) {
        next.delete(curr.code);
        curr = curr.parentCode ? byCode.get(curr.parentCode) : undefined;
      }
      return next;
    });
    void loadCatalogue(savedNode.code).then(() => loadEvents(savedNode.code));
  }

  function renderTreeBranch(parentCode: string | null) {
    const children = (childrenByParent.get(parentCode) ?? []).filter((n) => visibleCodes.has(n.code));
    if (children.length === 0) return null;

    return (
      <ul className={`cat-tree-list${parentCode === null ? ' cat-tree-list--root' : ''}`}>
        {children.map((node) => {
          const allKids = childrenByParent.get(node.code) ?? [];
          const hasVisibleKids = allKids.some((k) => visibleCodes.has(k.code));
          const isExpanded = isFilteringOrSearching || !collapsedCodes.has(node.code);
          const isSelected = selectedCode === node.code;
          const displayCount = node.isLeaf ? node.usageCount : node.branchUsageCount;
          const isOwnInactive = !node.isActive;
          const isAncestorBlocked = node.isLeaf && node.isActive && node.isSelectable && !node.selectable;

          return (
            <li
              key={node.code}
              className="cat-tree-item"
              data-category-code={node.code}
              data-category-leaf={String(node.isLeaf)}
              data-category-origin={node.origin}
              data-category-active={String(node.isActive)}
              data-direct-match={String(directMatchCodes.has(node.code))}
            >
              <div className="cat-tree-row">
                {allKids.length > 0 ? (
                  <button
                    type="button"
                    className="cat-tree-toggle"
                    aria-expanded={isExpanded}
                    aria-label={isExpanded ? `Thu gọn nhánh "${node.name}"` : `Mở rộng nhánh "${node.name}"`}
                    onClick={() => toggleCollapse(node.code)}
                  >
                    <span aria-hidden="true">{isExpanded ? '▾' : '▸'}</span>
                  </button>
                ) : (
                  <span className="cat-tree-spacer" aria-hidden="true">
                    •
                  </span>
                )}

                <button
                  type="button"
                  className={[
                    'cat-tree-node-btn',
                    !node.isLeaf ? 'cat-tree-node-btn--group' : '',
                    node.level === 1 ? 'cat-tree-node-btn--level-1' : '',
                    isOwnInactive ? 'cat-tree-node-btn--inactive' : '',
                    isSelected ? 'cat-tree-node-btn--selected' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => handleSelectNode(node.code)}
                >
                  <div className="cat-tree-node__top">
                    <span className="cat-tree-node__name">{node.name}</span>
                    <span
                      className={`cat-tree-node__count${displayCount > 0 ? ' cat-tree-node__count--nonzero' : ''}`}
                      title={
                        node.isLeaf
                          ? `${node.usageCount} hồ sơ đang gán trực tiếp`
                          : `${node.branchUsageCount} hồ sơ trong toàn nhánh`
                      }
                    >
                      {displayCount} hồ sơ
                    </span>
                  </div>
                  <div className="cat-tree-node__badges">
                    {!node.isLeaf ? (
                      <span className="cat-badge cat-badge--group">Nhóm</span>
                    ) : node.selectable ? (
                      <span className="cat-badge cat-badge--selectable">Chọn được</span>
                    ) : !node.isSelectable ? (
                      <span className="cat-badge cat-badge--locked-select">Không chọn mới</span>
                    ) : null}

                    {isOwnInactive && <span className="cat-badge cat-badge--inactive">Ngừng sử dụng</span>}
                    {isAncestorBlocked && <span className="cat-badge cat-badge--inactive">Nhánh ngừng dùng</span>}
                    {node.origin === 'admin' && <span className="cat-badge cat-badge--admin">Quản trị thêm</span>}
                  </div>
                </button>
              </div>

              {hasVisibleKids && isExpanded && renderTreeBranch(node.code)}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div className="admin-import survey-page cat-mgmt-page">
      <header className="admin-import__header">
        <h1>Danh mục tài nguyên du lịch</h1>
        <p>
          Quản lý cây danh mục phân loại tài nguyên du lịch dùng cho hồ sơ khảo sát. Danh mục chuẩn giữ nguyên tên và
          cấu trúc theo tài liệu chuyên môn; quản trị viên có thể bổ sung mục mới, chỉnh sửa mô tả, sắp xếp thứ tự hoặc
          tạm ngừng sử dụng.
        </p>
        <AdminNav current="/admin/resource-categories" />
      </header>

      {toastMessage && (
        <div className="survey-banner survey-banner--status-approved" role="status" data-testid="cat-toast">
          <span>{toastMessage}</span>
          <button type="button" onClick={() => setToastMessage(null)}>
            Đóng
          </button>
        </div>
      )}

      {loadError && (
        <div className="survey-banner survey-banner--error" role="alert">
          <span>Không tải được cây danh mục: {loadError}</span>
          <button type="button" onClick={() => void loadCatalogue()}>
            Thử lại
          </button>
        </div>
      )}

      {isLoading ? (
        <section className="survey-card">
          <p className="survey-state">Đang tải danh mục tài nguyên du lịch...</p>
        </section>
      ) : (
        <div className="cat-mgmt-layout">
          {/* LEFT PANE: Search, Filters & Tree */}
          <section className="survey-card cat-mgmt-pane" aria-labelledby="cat-tree-heading">
            <div className="cat-mgmt-tree-head">
              <div className="cat-mgmt-toolbar" style={{ marginTop: 0 }}>
                <h2 id="cat-tree-heading" className="survey-card__title" style={{ margin: 0 }}>
                  Cây danh mục
                </h2>
                <button
                  type="button"
                  className="admin-btn--primary cat-mgmt-mini-btn"
                  onClick={() => {
                    const defaultParent =
                      selectedNode &&
                      selectedNode.level < 6 &&
                      !(selectedNode.origin === 'standard' && selectedNode.isLeaf)
                        ? selectedNode.code
                        : (selectedNode?.parentCode ?? null);
                    setFormDialogState({
                      mode: 'create',
                      parentCode: defaultParent,
                      editingNode: null,
                    });
                  }}
                >
                  + Thêm danh mục
                </button>
              </div>

              <div className="cat-mgmt-search-row">
                <label htmlFor="cat-mgmt-search" className="survey-sr-only">
                  Tìm danh mục theo tên hoặc mô tả
                </label>
                <input
                  ref={searchInputRef}
                  id="cat-mgmt-search"
                  type="search"
                  className="survey-input"
                  placeholder="Tìm theo tên hoặc mô tả (không dấu, vd: den, gom, cheo)..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="cat-mgmt-search-clear"
                    onClick={() => {
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                  >
                    Xoá tìm
                  </button>
                )}
              </div>

              <div className="cat-mgmt-filter-chips" role="group" aria-label="Lọc danh mục">
                {FILTER_OPTIONS.map((opt) => {
                  const active = filterMode === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      className={`cat-mgmt-chip${active ? ' cat-mgmt-chip--active' : ''}`}
                      aria-pressed={active}
                      onClick={() => setFilterMode(opt.key)}
                    >
                      <span>{opt.label}</span>
                      <span className="cat-mgmt-chip__count">({filterCounts[opt.key]})</span>
                    </button>
                  );
                })}
              </div>

              <div className="cat-mgmt-tree-controls">
                <p className="cat-mgmt-tree-summary">
                  {isFilteringOrSearching
                    ? `Khớp ${directMatchCodes.size} danh mục`
                    : `${categories.length} danh mục · ${categories.filter((c) => c.selectable).length} chọn được`}
                </p>
                <div className="cat-mgmt-tree-btns">
                  <button type="button" className="cat-mgmt-mini-btn" onClick={expandAll}>
                    Mở tất cả
                  </button>
                  <button type="button" className="cat-mgmt-mini-btn" onClick={collapseAll}>
                    Thu gọn
                  </button>
                </div>
              </div>
            </div>

            {directMatchCodes.size === 0 ? (
              <div className="survey-empty-state">
                <p className="survey-state survey-state--empty">
                  Không tìm thấy danh mục nào phù hợp với bộ lọc hoặc từ khoá hiện tại.
                </p>
              </div>
            ) : (
              <div data-testid="cat-tree-container">{renderTreeBranch(null)}</div>
            )}
          </section>

          {/* RIGHT PANE: Selected Node Details & History */}
          <section
            ref={detailsRef}
            className="survey-card cat-mgmt-pane cat-mgmt-pane--detail"
            aria-labelledby="cat-detail-heading"
            data-testid="cat-detail-pane"
          >
            {!selectedNode ? (
              <div className="survey-empty-state">
                <p className="survey-state survey-state--empty">
                  Chọn một danh mục trong cây bên trái để xem thông tin chi tiết và lịch sử thay đổi.
                </p>
              </div>
            ) : (
              <>
                <div className="cat-detail-header">
                  <h2 id="cat-detail-heading" className="cat-detail-title">
                    {selectedNode.name}
                  </h2>
                  <div className="cat-detail-badges">
                    <span
                      className={`cat-badge ${selectedNode.isActive ? 'cat-badge--active' : 'cat-badge--inactive'}`}
                    >
                      {selectedNode.isActive ? 'Đang dùng' : 'Ngừng sử dụng'}
                    </span>
                    <span
                      className={`cat-badge ${selectedNode.origin === 'standard' ? 'cat-badge--standard' : 'cat-badge--admin'}`}
                    >
                      {selectedNode.origin === 'standard' ? 'Danh mục chuẩn' : 'Quản trị thêm'}
                    </span>
                    <span
                      className={`cat-badge ${!selectedNode.isLeaf ? 'cat-badge--group' : selectedNode.selectable ? 'cat-badge--selectable' : 'cat-badge--locked-select'}`}
                    >
                      {!selectedNode.isLeaf
                        ? 'Nhóm'
                        : selectedNode.selectable
                          ? 'Chọn được'
                          : 'Không chọn mới'}
                    </span>
                  </div>
                </div>

                <div className="cat-detail-actions">
                  {(() => {
                    const isStandardLeaf = selectedNode.origin === 'standard' && selectedNode.isLeaf;
                    const addChildDisabled = isStandardLeaf || selectedNode.level >= 6;
                    return (
                      <button
                        type="button"
                        className={selectedNode.isActive && !isStandardLeaf ? 'admin-btn--primary' : undefined}
                        disabled={addChildDisabled}
                        title={
                          isStandardLeaf
                            ? 'Mục chuẩn có thể chọn — không thêm mục con'
                            : selectedNode.level >= 6
                              ? 'Đã đạt giới hạn tối đa 6 cấp'
                              : undefined
                        }
                        onClick={() =>
                          setFormDialogState({
                            mode: 'create',
                            parentCode: selectedNode.code,
                            editingNode: null,
                          })
                        }
                      >
                        Thêm mục con
                      </button>
                    );
                  })()}
                  <button
                    type="button"
                    onClick={() =>
                      setFormDialogState({
                        mode: 'edit',
                        parentCode: selectedNode.parentCode,
                        editingNode: selectedNode,
                      })
                    }
                  >
                    Sửa
                  </button>
                  {selectedNode.isActive ? (
                    <button
                      type="button"
                      className="admin-btn--danger"
                      onClick={() => setStatusDialogState({ action: 'deactivate', node: selectedNode })}
                    >
                      Ngừng sử dụng
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="admin-btn--primary"
                      onClick={() => setStatusDialogState({ action: 'reactivate', node: selectedNode })}
                    >
                      Dùng lại
                    </button>
                  )}
                </div>

                {selectedNode.origin === 'standard' && selectedNode.isLeaf && (
                  <p className="cat-detail-hint" data-testid="standard-leaf-hint">
                    Mục chuẩn có thể chọn — không thêm mục con
                  </p>
                )}

                {hasInactiveAncestor && selectedNode.isActive && (
                  <div className="cat-detail-callout" role="note">
                    Một danh mục cha ở cấp trên đang ngừng sử dụng, nên mục này tạm thời không được chọn cho lần gán
                    mới. Khi khôi phục danh mục cha, mục này sẽ chọn lại được bình thường.
                  </div>
                )}

                <dl className="cat-detail-dl">
                  <dt>Đường dẫn đầy đủ</dt>
                  <dd data-testid="detail-full-path">{selectedNode.path.join(' › ')}</dd>

                  <dt>Mã danh mục</dt>
                  <dd>
                    <span className="cat-detail-code" data-testid="detail-code">
                      {selectedNode.code}
                    </span>
                  </dd>

                  <dt>Nguồn gốc</dt>
                  <dd data-testid="detail-origin">
                    {selectedNode.origin === 'standard' ? 'Danh mục chuẩn' : 'Quản trị thêm'}
                  </dd>

                  <dt>Loại danh mục</dt>
                  <dd>
                    {!selectedNode.isLeaf
                      ? 'Mục nhóm (chứa mục con, không chọn trực tiếp)'
                      : selectedNode.selectable
                        ? 'Mục lá — được phép chọn cho hồ sơ mới'
                        : 'Mục lá — không được phép chọn cho hồ sơ mới'}
                  </dd>

                  <dt>Mô tả / ví dụ</dt>
                  <dd data-testid="detail-examples">
                    {selectedNode.examples ? (
                      selectedNode.examples
                    ) : (
                      <span className="admin-import__empty">Chưa có mô tả</span>
                    )}
                  </dd>

                  <dt>Thứ tự hiển thị</dt>
                  <dd>
                    {selectedNode.sortOrder} · Cấp {selectedNode.level}/6
                  </dd>

                  <dt>Trạng thái</dt>
                  <dd data-testid="detail-status">
                    {selectedNode.isActive ? 'Đang hoạt động' : 'Ngừng sử dụng'}
                  </dd>

                  <dt>Số hồ sơ đang gán</dt>
                  <dd data-testid="detail-usage">
                    {selectedNode.isLeaf ? (
                      <strong>{selectedNode.usageCount} hồ sơ</strong>
                    ) : (
                      <>
                        <strong>{selectedNode.branchUsageCount} hồ sơ</strong> trong toàn nhánh (gán trực tiếp:{' '}
                        {selectedNode.usageCount})
                      </>
                    )}
                  </dd>
                </dl>

                {selectedChildren.length > 0 && (
                  <div className="cat-detail-section">
                    <h3 className="cat-detail-section__title">
                      Mục con trực tiếp ({selectedChildren.length})
                    </h3>
                    <ul className="cat-children-list">
                      {selectedChildren.map((child) => (
                        <li key={child.code}>
                          <button
                            type="button"
                            className="cat-child-link"
                            onClick={() => handleSelectNode(child.code)}
                          >
                            <span className="cat-child-link__name">{child.name}</span>
                            <span className="cat-child-link__meta">
                              {!child.isActive && (
                                <span className="cat-badge cat-badge--inactive">Ngừng sử dụng</span>
                              )}
                              {child.origin === 'admin' && (
                                <span className="cat-badge cat-badge--admin">Quản trị thêm</span>
                              )}
                              <span className="cat-tree-node__count">
                                {child.isLeaf ? child.usageCount : child.branchUsageCount} hồ sơ
                              </span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="cat-detail-section" data-testid="cat-history-section">
                  <h3 className="cat-detail-section__title">Lịch sử thay đổi</h3>
                  {isLoadingEvents ? (
                    <p className="survey-state">Đang tải lịch sử thay đổi...</p>
                  ) : eventsError ? (
                    <div className="survey-banner survey-banner--error" role="alert">
                      <span>Không tải được lịch sử: {eventsError}</span>
                      <button type="button" onClick={() => void loadEvents(selectedNode.code)}>
                        Thử lại
                      </button>
                    </div>
                  ) : events.length === 0 ? (
                    <p className="survey-panel-card__hint">Chưa có thay đổi nào được ghi nhận cho danh mục này.</p>
                  ) : (
                    <ol className="cat-history-list">
                      {events.map((ev) => {
                        const changes = getEventChangeRows(ev, byCode);
                        return (
                          <li key={ev.id} className="cat-history-item" data-event-action={ev.action}>
                            <div className="cat-history-item__head">
                              <span className="cat-history-item__action">
                                {ACTION_LABELS[ev.action] ?? ev.action}
                              </span>
                              <time className="cat-history-item__time" dateTime={ev.createdAt}>
                                {formatDateTime(ev.createdAt)}
                              </time>
                            </div>
                            <p className="cat-history-item__actor">Người thao tác: Quản trị (khóa chung)</p>
                            {changes.length > 0 && (
                              <ul className="cat-history-changes">
                                {changes.map((ch) => (
                                  <li key={ch.key} className="cat-history-change">
                                    <span className="cat-history-change__label">{ch.label}: </span>
                                    {ch.beforeText !== null ? (
                                      <>
                                        <span className="cat-history-change__before">{ch.beforeText}</span>
                                        {' → '}
                                        <span className="cat-history-change__after">{ch.afterText}</span>
                                      </>
                                    ) : (
                                      <span className="cat-history-change__after">{ch.afterText}</span>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            )}
                            {ev.note && <p className="cat-history-item__note">Ghi chú: {ev.note}</p>}
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      )}

      <CategoryFormDialog
        mode={formDialogState?.mode ?? 'create'}
        isOpen={formDialogState !== null}
        catalogue={categories}
        initialParentCode={formDialogState?.parentCode ?? null}
        editingNode={formDialogState?.editingNode ?? null}
        onCancel={() => setFormDialogState(null)}
        onSaved={handleMutationSaved}
        onReloadRequired={() => void loadCatalogue(selectedCode)}
      />

      <CategoryStatusDialog
        action={statusDialogState?.action ?? null}
        node={statusDialogState?.node ?? null}
        onCancel={() => setStatusDialogState(null)}
        onCompleted={handleMutationSaved}
        onReloadRequired={() => void loadCatalogue(selectedCode)}
      />
    </div>
  );
}
