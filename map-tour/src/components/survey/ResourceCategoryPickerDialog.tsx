import { useEffect, useMemo, useRef, useState } from 'react';
import type { ResourceCategoryNode, SurveyCategories, SurveyStatus } from '../../lib/surveyTypes';

const MAX_SECONDARY = 3;

export function normalizeVietnamese(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(', ');
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.offsetParent !== null || el.getClientRects().length > 0,
  );
}

export interface ResourceCategoryPickerDialogProps {
  isOpen: boolean;
  catalogue: ResourceCategoryNode[];
  suggestedCodes: string[];
  formTitle: string;
  recordStatus: SurveyStatus;
  initialCategories: SurveyCategories;
  isDirty: boolean;
  isSaving: boolean;
  errorMessage: string | null;
  onCancel: () => void;
  onSave: (selection: { primary: string | null; secondary: string[] }) => void;
}

export function ResourceCategoryPickerDialog({
  isOpen,
  catalogue,
  suggestedCodes,
  formTitle,
  recordStatus,
  initialCategories,
  isDirty,
  isSaving,
  errorMessage,
  onCancel,
  onSave,
}: ResourceCategoryPickerDialogProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPrimary, setSelectedPrimary] = useState<string | null>(null);
  const [selectedSecondary, setSelectedSecondary] = useState<string[]>([]);
  const [collapsedCodes, setCollapsedCodes] = useState<Set<string>>(() => new Set());

  const dialogRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const isSavingRef = useRef(isSaving);
  isSavingRef.current = isSaving;

  const isApproved = recordStatus === 'approved';

  useEffect(() => {
    if (!isOpen) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    setSearchQuery('');
    setSelectedPrimary(initialCategories.primary?.code ?? null);
    setSelectedSecondary(initialCategories.secondary.map((s) => s.code));
    setCollapsedCodes(new Set());

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const frame = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (!isSavingRef.current) {
          event.preventDefault();
          onCancelRef.current();
        }
        return;
      }

      if (event.key === 'Tab' && dialogRef.current) {
        const focusable = getFocusableElements(dialogRef.current);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || !dialogRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      const toRestore = previousFocusRef.current;
      previousFocusRef.current = null;
      if (toRestore && document.contains(toRestore)) {
        toRestore.focus();
      }
    };
  }, [isOpen, initialCategories]);

  const nodeByCode = useMemo(
    () => new Map<string, ResourceCategoryNode>(catalogue.map((node) => [node.code, node])),
    [catalogue],
  );

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, ResourceCategoryNode[]>();
    for (const node of catalogue) {
      const list = map.get(node.parentCode) ?? [];
      list.push(node);
      map.set(node.parentCode, list);
    }
    return map;
  }, [catalogue]);

  const initialAssignedCodes = useMemo(() => {
    const codes = new Set<string>();
    if (initialCategories.primary) {
      codes.add(initialCategories.primary.code);
    }
    for (const sec of initialCategories.secondary) {
      codes.add(sec.code);
    }
    return codes;
  }, [initialCategories]);

  const normalizedQuery = useMemo(() => normalizeVietnamese(searchQuery), [searchQuery]);
  const isSearching = normalizedQuery.length > 0;

  const matchingLeafCodes = useMemo(() => {
    const matches = new Set<string>();
    for (const node of catalogue) {
      if (!node.isLeaf) continue;
      // Only effective-selectable leaves can be newly chosen; already-assigned leaves stay visible
      // so the admin can see/keep/remove them even after deactivation.
      if (!node.selectable && !initialAssignedCodes.has(node.code)) continue;
      if (!isSearching) {
        matches.add(node.code);
        continue;
      }
      const haystack = normalizeVietnamese(
        [node.name, node.examples ?? '', ...node.path].join(' '),
      );
      if (haystack.includes(normalizedQuery)) {
        matches.add(node.code);
      }
    }
    return matches;
  }, [catalogue, initialAssignedCodes, isSearching, normalizedQuery]);

  // Branches visible in the tree: keep any branch that has at least one matching leaf descendant
  const visibleBranchCodes = useMemo(() => {
    const visible = new Set<string>();
    for (const leafCode of matchingLeafCodes) {
      let curr = nodeByCode.get(leafCode);
      while (curr?.parentCode) {
        visible.add(curr.parentCode);
        curr = nodeByCode.get(curr.parentCode);
      }
    }
    return visible;
  }, [matchingLeafCodes, nodeByCode]);

  const suggestedNodes = useMemo(() => {
    const result: ResourceCategoryNode[] = [];
    for (const code of suggestedCodes) {
      const node = nodeByCode.get(code);
      if (node && node.isLeaf && node.selectable && matchingLeafCodes.has(code)) {
        result.push(node);
      }
    }
    return result;
  }, [suggestedCodes, nodeByCode, matchingLeafCodes]);

  if (!isOpen) return null;

  const primaryNode = selectedPrimary ? nodeByCode.get(selectedPrimary) ?? null : null;
  const secondaryNodes = selectedSecondary
    .map((code) => nodeByCode.get(code))
    .filter((node): node is ResourceCategoryNode => Boolean(node));

  function handleSelectPrimary(code: string) {
    const node = nodeByCode.get(code);
    if (!node) return;
    // Non-selectable categories already on the record can be removed, but not newly chosen or re-added
    if (!node.selectable && selectedPrimary !== code) return;
    setSelectedPrimary(code);
    setSelectedSecondary((prev) => prev.filter((item) => item !== code));
  }

  function handleClearPrimary() {
    if (isApproved) return;
    setSelectedPrimary(null);
    setSelectedSecondary([]);
  }

  function handleToggleSecondary(code: string) {
    if (code === selectedPrimary || !selectedPrimary) return;
    const node = nodeByCode.get(code);
    setSelectedSecondary((prev) => {
      if (prev.includes(code)) {
        return prev.filter((item) => item !== code);
      }
      if (!node || !node.selectable) {
        return prev;
      }
      if (prev.length >= MAX_SECONDARY) {
        return prev;
      }
      return [...prev, code];
    });
  }

  function toggleBranch(code: string) {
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

  function renderLeafRow(node: ResourceCategoryNode, scope: 'suggested' | 'tree') {
    const isPrimary = selectedPrimary === node.code;
    const isSecondary = selectedSecondary.includes(node.code);
    const isUnselectable = !node.selectable;
    const secondaryLimitReached = !isSecondary && selectedSecondary.length >= MAX_SECONDARY;
    const primaryDisabled = isSaving || (isUnselectable && !isPrimary);
    const secondaryDisabled =
      isSaving || !selectedPrimary || isPrimary || secondaryLimitReached || (isUnselectable && !isSecondary);

    const primaryTitle =
      isUnselectable && !isPrimary
        ? 'Danh mục đã ngừng sử dụng — không thể chọn lại'
        : undefined;

    const secondaryTitle = isPrimary
      ? 'Đang là danh mục chính'
      : isUnselectable && !isSecondary
        ? 'Danh mục đã ngừng sử dụng — không thể chọn lại'
        : !selectedPrimary
          ? 'Hãy chọn danh mục chính trước'
          : secondaryLimitReached
            ? `Đã chọn tối đa ${MAX_SECONDARY} danh mục phụ`
            : undefined;

    return (
      <div
        key={`${scope}-${node.code}`}
        className={[
          'survey-cat-leaf',
          isPrimary ? 'survey-cat-leaf--primary' : '',
          isSecondary ? 'survey-cat-leaf--secondary' : '',
          isUnselectable ? 'survey-cat-leaf--inactive' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-category-code={node.code}
        data-category-leaf="true"
        data-category-selectable={String(node.selectable)}
      >
        <div className="survey-cat-leaf__info">
          <div className="survey-cat-leaf__name-row">
            <span className="survey-cat-leaf__name">{node.name}</span>
            {isUnselectable && (
              <span className="survey-cat-badge survey-cat-badge--inactive">Ngừng sử dụng</span>
            )}
          </div>
          {node.examples && <div className="survey-cat-leaf__examples">Ví dụ: {node.examples}</div>}
        </div>
        <div className="survey-cat-leaf__controls">
          <label
            className={`survey-cat-control survey-cat-control--primary${primaryDisabled ? ' survey-cat-control--disabled' : ''}`}
            title={primaryTitle}
          >
            <input
              type="radio"
              name={`survey-cat-primary-${scope}`}
              checked={isPrimary}
              disabled={primaryDisabled}
              aria-label={`Chọn "${node.name}" làm danh mục chính`}
              onChange={() => handleSelectPrimary(node.code)}
            />
            <span>Chính</span>
          </label>
          <label
            className={`survey-cat-control survey-cat-control--secondary${secondaryDisabled ? ' survey-cat-control--disabled' : ''}`}
            title={secondaryTitle}
          >
            <input
              type="checkbox"
              checked={isSecondary}
              disabled={secondaryDisabled}
              aria-label={`Chọn "${node.name}" làm danh mục phụ`}
              onChange={() => handleToggleSecondary(node.code)}
            />
            <span>Phụ</span>
          </label>
        </div>
      </div>
    );
  }

  function renderTreeBranch(parentCode: string | null) {
    const children = childrenByParent.get(parentCode) ?? [];
    if (children.length === 0) return null;

    return (
      <ul className={`survey-cat-tree__list${parentCode === null ? ' survey-cat-tree__list--root' : ''}`}>
        {children.map((node) => {
          if (node.isLeaf) {
            if (!matchingLeafCodes.has(node.code)) return null;
            return (
              <li key={node.code} className="survey-cat-tree__leaf-item">
                {renderLeafRow(node, 'tree')}
              </li>
            );
          }

          if (!visibleBranchCodes.has(node.code)) return null;
          const isExpanded = isSearching || !collapsedCodes.has(node.code);

          return (
            <li
              key={node.code}
              className={`survey-cat-tree__branch survey-cat-tree__branch--level-${node.level}`}
              data-category-code={node.code}
              data-category-leaf="false"
            >
              <button
                type="button"
                className="survey-cat-branch-toggle"
                aria-expanded={isExpanded}
                onClick={() => toggleBranch(node.code)}
              >
                <span className="survey-cat-branch-toggle__chevron" aria-hidden="true">
                  {isExpanded ? '▾' : '▸'}
                </span>
                <span className="survey-cat-branch-toggle__label">{node.name}</span>
              </button>
              {isExpanded && renderTreeBranch(node.code)}
            </li>
          );
        })}
      </ul>
    );
  }

  const canSave = !isSaving && (!isApproved || selectedPrimary !== null);

  return (
    <div
      className="survey-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isSaving) {
          onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="survey-dialog survey-dialog--category-picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby="category-picker-dialog-title"
      >
        <div className="survey-cat-dialog__header">
          <div>
            <h2 id="category-picker-dialog-title" className="survey-dialog__title">
              {initialCategories.primary ? 'Đổi danh mục tài nguyên' : 'Chọn danh mục tài nguyên'}
            </h2>
            <p className="survey-cat-dialog__subtitle">
              Chọn 1 mục lá làm danh mục chính và tối đa {MAX_SECONDARY} mục lá làm danh mục phụ.
            </p>
          </div>
          <button
            type="button"
            className="survey-cat-dialog__close"
            aria-label="Đóng hộp thoại chọn danh mục"
            disabled={isSaving}
            onClick={onCancel}
          >
            ×
          </button>
        </div>

        <div className="survey-cat-dialog__body">
          <div className="survey-cat-dialog__summary" aria-label="Lựa chọn hiện tại">
            <div className="survey-cat-summary__row">
              <span className="survey-cat-summary__label">Mục chính:</span>
              {primaryNode ? (
                <div className="survey-cat-summary__value">
                  <span className="survey-cat-summary__path">{primaryNode.path.join(' › ')}</span>
                  {!primaryNode.selectable && (
                    <span className="survey-cat-badge survey-cat-badge--inactive">Ngừng sử dụng</span>
                  )}
                  <button
                    type="button"
                    className="survey-cat-summary__clear"
                    disabled={isSaving || isApproved}
                    title={
                      isApproved
                        ? 'Hồ sơ đã duyệt không được bỏ trống danh mục chính'
                        : 'Gỡ danh mục chính'
                    }
                    onClick={handleClearPrimary}
                  >
                    Bỏ mục chính
                  </button>
                </div>
              ) : (
                <span className="survey-cat-summary__empty">Chưa chọn mục chính</span>
              )}
            </div>
            {isApproved && (
              <p className="survey-cat-summary__hint">
                Hồ sơ đã duyệt luôn phải có danh mục chính (không thể bỏ trống, nhưng có thể đổi sang mục lá khác).
              </p>
            )}
            <div className="survey-cat-summary__row">
              <span className="survey-cat-summary__label">
                Mục phụ ({secondaryNodes.length}/{MAX_SECONDARY}):
              </span>
              {secondaryNodes.length > 0 ? (
                <div className="survey-cat-chips">
                  {secondaryNodes.map((sec) => (
                    <span key={sec.code} className="survey-cat-chip" title={sec.path.join(' › ')}>
                      <span>{sec.name}</span>
                      {!sec.selectable && (
                        <span className="survey-cat-badge survey-cat-badge--inactive">Ngừng sử dụng</span>
                      )}
                      <button
                        type="button"
                        className="survey-cat-chip__remove"
                        disabled={isSaving}
                        aria-label={`Bỏ danh mục phụ "${sec.name}"`}
                        onClick={() => handleToggleSecondary(sec.code)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <span className="survey-cat-summary__empty">
                  {selectedPrimary
                    ? 'Chưa chọn mục phụ (tuỳ chọn)'
                    : 'Chọn 1 mục chính trước để có thể thêm mục phụ'}
                </span>
              )}
            </div>
          </div>

          {isDirty && (
            <div className="survey-cat-dialog__notice" role="status">
              Lưu danh mục được thực hiện độc lập và không làm mất các chỉnh sửa nội dung hồ sơ chưa lưu.
            </div>
          )}

          {errorMessage && (
            <div className="survey-banner survey-banner--error survey-cat-dialog__error" role="alert">
              <span>{errorMessage}</span>
            </div>
          )}

          <div className="survey-cat-dialog__search">
            <label htmlFor="category-picker-search" className="survey-sr-only">
              Tìm nhanh danh mục tài nguyên theo tên hoặc ví dụ
            </label>
            <input
              ref={searchInputRef}
              id="category-picker-search"
              type="search"
              className="survey-input"
              placeholder="Tìm theo tên hoặc ví dụ (không phân biệt dấu, vd: dinh, gốm, chèo)..."
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="survey-cat-search__clear"
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
              >
                Xoá tìm
              </button>
            )}
          </div>

          <div className="survey-cat-dialog__scroll" tabIndex={0} aria-label="Danh sách danh mục tài nguyên">
            {matchingLeafCodes.size === 0 ? (
              <p className="survey-cat-dialog__empty">
                Không tìm thấy danh mục tài nguyên phù hợp với &ldquo;{searchQuery.trim()}&rdquo;.
              </p>
            ) : (
              <>
                {suggestedNodes.length > 0 && (
                  <section
                    className="survey-cat-section survey-cat-section--suggested"
                    aria-labelledby="category-picker-suggested-heading"
                  >
                    <h3 id="category-picker-suggested-heading" className="survey-cat-section__heading">
                      Gợi ý cho nhóm {formTitle}
                    </h3>
                    <div className="survey-cat-suggested-list">
                      {suggestedNodes.map((node) => renderLeafRow(node, 'suggested'))}
                    </div>
                  </section>
                )}

                <section className="survey-cat-section" aria-labelledby="category-picker-tree-heading">
                  <h3 id="category-picker-tree-heading" className="survey-cat-section__heading">
                    Toàn bộ danh mục tài nguyên
                  </h3>
                  {renderTreeBranch(null)}
                </section>
              </>
            )}
          </div>
        </div>

        <div className="survey-dialog__actions survey-cat-dialog__actions">
          <button type="button" disabled={isSaving} onClick={onCancel}>
            Huỷ
          </button>
          <button
            type="button"
            className="admin-btn--primary"
            disabled={!canSave}
            onClick={() =>
              onSave({
                primary: selectedPrimary,
                secondary: selectedSecondary,
              })
            }
          >
            {isSaving ? 'Đang lưu...' : 'Lưu danh mục'}
          </button>
        </div>
      </div>
    </div>
  );
}
