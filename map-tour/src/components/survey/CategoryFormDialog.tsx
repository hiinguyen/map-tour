import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createCategory,
  formatCategoryErrorMessage,
  getCategoryImpact,
  updateCategory,
} from '../../lib/resourceCategoryApi';
import { SurveyApiError } from '../../lib/surveyClient';
import type { ResourceCategoryImpactDto, ResourceCategoryNode } from '../../lib/surveyTypes';

const CATEGORY_CODE_REGEX = /^[1-9](\.[1-9][0-9]?)*$/;
const STRICT_CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;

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

function suggestCode(catalogue: readonly ResourceCategoryNode[], parentCode: string | null): string {
  const existing = new Set(catalogue.map((c) => c.code));
  if (parentCode === null) {
    for (let n = 1; n <= 9; n += 1) {
      const candidate = String(n);
      if (!existing.has(candidate)) return candidate;
    }
    return '';
  }
  for (let n = 1; n <= 99; n += 1) {
    const candidate = `${parentCode}.${n}`;
    if (!existing.has(candidate)) return candidate;
  }
  return '';
}

function suggestSortOrder(catalogue: readonly ResourceCategoryNode[], parentCode: string | null): number {
  let maxOrder = 0;
  for (const node of catalogue) {
    if (node.parentCode === parentCode && node.sortOrder > maxOrder) {
      maxOrder = node.sortOrder;
    }
  }
  return maxOrder + 1;
}

export interface CategoryFormDialogProps {
  mode: 'create' | 'edit';
  isOpen: boolean;
  catalogue: ResourceCategoryNode[];
  /** When mode === 'create', optional preselected parent code (null for root). */
  initialParentCode: string | null;
  /** When mode === 'edit', the node being edited. */
  editingNode: ResourceCategoryNode | null;
  onCancel: () => void;
  onSaved: (savedNode: ResourceCategoryNode, message: string) => void;
  onReloadRequired: () => void;
}

export function CategoryFormDialog({
  mode,
  isOpen,
  catalogue,
  initialParentCode,
  editingNode,
  onCancel,
  onSaved,
  onReloadRequired,
}: CategoryFormDialogProps) {
  const isEdit = mode === 'edit' && editingNode !== null;
  const isStandard = isEdit && editingNode.origin === 'standard';

  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [codeManuallyEdited, setCodeManuallyEdited] = useState(false);
  const [parentCode, setParentCode] = useState<string>('');
  const [examples, setExamples] = useState('');
  const [sortOrder, setSortOrder] = useState('1');
  const [isActive, setIsActive] = useState(true);
  const [isSelectable, setIsSelectable] = useState(true);
  const [note, setNote] = useState('');

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hasConflict, setHasConflict] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCheckingImpact, setIsCheckingImpact] = useState(false);
  const [moveImpact, setMoveImpact] = useState<ResourceCategoryImpactDto | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);
  const examplesRef = useRef<HTMLTextAreaElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const busyRef = useRef(false);
  busyRef.current = isSubmitting || isCheckingImpact;

  useEffect(() => {
    if (!isOpen) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    setErrorMessage(null);
    setHasConflict(false);
    setMoveImpact(null);
    setNote('');

    if (mode === 'edit' && editingNode) {
      setName(editingNode.name);
      setCode(editingNode.code);
      setCodeManuallyEdited(true);
      setParentCode(editingNode.parentCode ?? '');
      setExamples(editingNode.examples ?? '');
      setSortOrder(String(editingNode.sortOrder));
      setIsActive(editingNode.isActive);
      setIsSelectable(editingNode.isSelectable);
    } else {
      const parentVal = initialParentCode ?? '';
      setName('');
      setParentCode(parentVal);
      setCode(suggestCode(catalogue, initialParentCode));
      setCodeManuallyEdited(false);
      setExamples('');
      setSortOrder(String(suggestSortOrder(catalogue, initialParentCode)));
      setIsActive(true);
      setIsSelectable(true);
    }

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const frame = window.requestAnimationFrame(() => {
      if (mode === 'edit' && editingNode?.origin === 'standard') {
        examplesRef.current?.focus();
      } else {
        firstInputRef.current?.focus();
      }
    });

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (!busyRef.current) {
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
  }, [isOpen, mode, editingNode, initialParentCode, catalogue]);

  const parentOptions = useMemo(() => {
    return catalogue
      .filter((node) => {
        // D-5: Standard leaves can never become groups, so exclude them from parent/move options
        if (node.origin === 'standard' && node.isLeaf) {
          return isEdit && editingNode?.parentCode === node.code;
        }
        return true;
      })
      .map((node) => {
        const indent = node.level === 1 ? '' : `${'\u00A0\u00A0'.repeat(node.level - 1)}`;
        const prefix = node.isLeaf ? '• ' : '▸ ';
        const inactiveMark = !node.isActive ? ' [Ngừng sử dụng]' : '';
        return {
          code: node.code,
          label: `${indent}${prefix}${node.name} (${node.code})${inactiveMark}`,
        };
      });
  }, [catalogue, isEdit, editingNode]);

  if (!isOpen) return null;

  const busy = isSubmitting || isCheckingImpact;

  function handleParentChange(nextVal: string) {
    setParentCode(nextVal);
    setMoveImpact(null);
    setErrorMessage(null);
    if (!isEdit) {
      const nextParent = nextVal === '' ? null : nextVal;
      if (!codeManuallyEdited) {
        setCode(suggestCode(catalogue, nextParent));
      }
      setSortOrder(String(suggestSortOrder(catalogue, nextParent)));
    }
  }

  function validateClientFields(): {
    trimmedName: string;
    trimmedCode: string;
    trimmedExamples: string | null;
    parsedSortOrder: number;
    nextParentCode: string | null;
    trimmedNote: string | undefined;
  } | null {
    const trimmedName = name.trim();
    if (!isStandard) {
      if (trimmedName.length === 0) {
        setErrorMessage('Vui lòng nhập tên danh mục.');
        return null;
      }
      if (trimmedName.length > 200) {
        setErrorMessage('Tên danh mục không được vượt quá 200 ký tự.');
        return null;
      }
      if (STRICT_CONTROL_CHAR_REGEX.test(name)) {
        setErrorMessage('Tên danh mục không được chứa ký tự xuống dòng hoặc ký tự điều khiển.');
        return null;
      }
    }

    const trimmedCode = code.trim();
    if (!isEdit && trimmedCode.length > 0 && !CATEGORY_CODE_REGEX.test(trimmedCode)) {
      setErrorMessage('Mã danh mục chưa đúng định dạng (ví dụ: 1.2.3.3, gồm các số nguyên dương cách nhau bằng dấu chấm).');
      return null;
    }

    const trimmedExamplesRaw = examples.trim();
    if (trimmedExamplesRaw.length > 1000) {
      setErrorMessage('Mô tả / ví dụ không được vượt quá 1000 ký tự.');
      return null;
    }
    const trimmedExamples = trimmedExamplesRaw.length > 0 ? trimmedExamplesRaw : null;

    const parsedSortOrder = Number(sortOrder);
    if (!Number.isInteger(parsedSortOrder) || parsedSortOrder < 1) {
      setErrorMessage('Thứ tự hiển thị phải là số nguyên dương (từ 1 trở lên).');
      return null;
    }

    const nextParentCode = parentCode === '' ? null : parentCode;
    const trimmedNote = note.trim() || undefined;

    return {
      trimmedName,
      trimmedCode,
      trimmedExamples,
      parsedSortOrder,
      nextParentCode,
      trimmedNote,
    };
  }

  async function executeSave() {
    const validated = validateClientFields();
    if (!validated) return;

    setErrorMessage(null);
    setHasConflict(false);

    if (!isEdit) {
      setIsSubmitting(true);
      try {
        const created = await createCategory({
          ...(validated.trimmedCode ? { code: validated.trimmedCode } : {}),
          parentCode: validated.nextParentCode,
          name: validated.trimmedName,
          examples: validated.trimmedExamples,
          sortOrder: validated.parsedSortOrder,
          isActive,
          isSelectable,
          ...(validated.trimmedNote ? { note: validated.trimmedNote } : {}),
        });
        onSaved(created, `Đã thêm danh mục "${created.name}".`);
      } catch (error) {
        setErrorMessage(formatCategoryErrorMessage(error));
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    // Edit mode
    const parentChanged = !isStandard && validated.nextParentCode !== editingNode.parentCode;

    // If parent changed and we haven't previewed/confirmed impact yet, fetch impact first!
    if (parentChanged && !moveImpact) {
      setIsCheckingImpact(true);
      try {
        const impact = await getCategoryImpact(editingNode.code, validated.nextParentCode);
        if (impact.moveAllowed === false) {
          setErrorMessage(
            impact.moveBlockReason ||
              'Không thể chuyển danh mục sang vị trí đã chọn. Vui lòng chọn danh mục cha khác.',
          );
          return;
        }
        setMoveImpact(impact);
      } catch (error) {
        setErrorMessage(formatCategoryErrorMessage(error));
      } finally {
        setIsCheckingImpact(false);
      }
      return;
    }

    setIsSubmitting(true);
    try {
      const payload: Parameters<typeof updateCategory>[1] = {
        revision: editingNode.revision,
        examples: validated.trimmedExamples,
        sortOrder: validated.parsedSortOrder,
        ...(validated.trimmedNote ? { note: validated.trimmedNote } : {}),
      };
      if (!isStandard) {
        payload.name = validated.trimmedName;
        if (parentChanged) {
          payload.parentCode = validated.nextParentCode;
        }
      }
      if (editingNode.isLeaf) {
        payload.isSelectable = isSelectable;
      }

      const updated = await updateCategory(editingNode.code, payload);
      onSaved(
        updated,
        parentChanged
          ? `Đã chuyển danh mục "${updated.name}" sang nhánh mới.`
          : `Đã cập nhật danh mục "${updated.name}".`,
      );
    } catch (error) {
      if (error instanceof SurveyApiError && error.status === 409 && error.code === 'revision_conflict') {
        setHasConflict(true);
      }
      setErrorMessage(formatCategoryErrorMessage(error));
      setMoveImpact(null);
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div
      className="survey-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="survey-dialog cat-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cat-form-dialog-title"
      >
        <div className="survey-cat-dialog__header">
          <div>
            <h2 id="cat-form-dialog-title" className="survey-dialog__title">
              {moveImpact
                ? 'Xác nhận chuyển danh mục cha'
                : isEdit
                  ? 'Sửa danh mục tài nguyên'
                  : 'Thêm danh mục tài nguyên'}
            </h2>
            <p className="survey-cat-dialog__subtitle">
              {moveImpact
                ? 'Kiểm tra tác động đối với các hồ sơ đang gán trước khi lưu thay đổi nhánh.'
                : isEdit
                  ? isStandard
                    ? 'Danh mục chuẩn chỉ cho phép sửa mô tả, thứ tự hiển thị và cờ cho phép chọn (với mục lá).'
                    : 'Chỉnh sửa thông tin danh mục do quản trị thêm.'
                  : 'Thêm một danh mục mới vào cây tài nguyên du lịch (tối đa 6 cấp).'}
            </p>
          </div>
          <button
            type="button"
            className="survey-cat-dialog__close"
            aria-label="Đóng hộp thoại"
            disabled={busy}
            onClick={onCancel}
          >
            ×
          </button>
        </div>

        {errorMessage && (
          <div className="survey-banner survey-banner--error" role="alert">
            <span>{errorMessage}</span>
            {hasConflict && (
              <button
                type="button"
                onClick={() => {
                  onReloadRequired();
                  onCancel();
                }}
              >
                Tải lại dữ liệu
              </button>
            )}
          </div>
        )}

        {moveImpact ? (
          <div className="cat-dialog__form">
            <div className="cat-impact-box" role="status" data-testid="move-impact-summary">
              <p>
                {moveImpact.branchUsageCount > 0 ? (
                  <>
                    <strong>Đang gán cho {moveImpact.branchUsageCount} hồ sơ</strong> khảo sát trong nhánh này. Sau
                    khi chuyển, bộ lọc nhánh sẽ thống kê các hồ sơ này theo nhánh mới.
                  </>
                ) : (
                  <>Hiện chưa có hồ sơ khảo sát nào gắn với danh mục hoặc nhánh này.</>
                )}
              </p>
              {moveImpact.descendantCount > 0 && (
                <p>
                  Nhánh có <strong>{moveImpact.descendantCount} mục con cháu</strong> sẽ được chuyển đi cùng danh mục
                  này.
                </p>
              )}
              <div className="cat-impact-paths">
                <div>
                  <strong>Nhánh cũ:</strong> {moveImpact.currentPath.join(' › ')}
                </div>
                <div>
                  <strong>Nhánh mới:</strong> {(moveImpact.targetPath ?? [name]).join(' › ')}
                </div>
              </div>
            </div>

            <div className="survey-dialog__actions cat-dialog__actions">
              <button type="button" disabled={busy} onClick={() => setMoveImpact(null)}>
                Quay lại
              </button>
              <button
                type="button"
                className="admin-btn--primary"
                disabled={busy}
                onClick={() => void executeSave()}
              >
                {isSubmitting ? 'Đang chuyển...' : 'Xác nhận chuyển & lưu'}
              </button>
            </div>
          </div>
        ) : (
          <form
            className="cat-dialog__form"
            onSubmit={(event) => {
              event.preventDefault();
              void executeSave();
            }}
          >
            <div className="cat-dialog__field">
              <label htmlFor="cat-form-name">Tên danh mục</label>
              <input
                ref={firstInputRef}
                id="cat-form-name"
                type="text"
                className="survey-input"
                value={name}
                maxLength={200}
                disabled={busy || isStandard}
                readOnly={isStandard}
                placeholder="Ví dụ: Nghề dệt chiếu"
                onChange={(e) => setName(e.target.value)}
              />
              {isStandard && (
                <p className="cat-dialog__hint cat-dialog__hint--locked">
                  Theo tài liệu chuyên môn — không sửa
                </p>
              )}
            </div>

            <div className="cat-dialog__row-2">
              <div className="cat-dialog__field">
                <label htmlFor="cat-form-code">Mã danh mục</label>
                <input
                  id="cat-form-code"
                  type="text"
                  className="survey-input"
                  value={code}
                  disabled={busy || isEdit}
                  readOnly={isEdit}
                  placeholder="Tự gợi ý nếu để trống"
                  onChange={(e) => {
                    setCode(e.target.value);
                    setCodeManuallyEdited(true);
                  }}
                />
                <p className="cat-dialog__hint">
                  {isEdit
                    ? 'Mã định danh ổn định — không thay đổi sau khi tạo'
                    : 'Mã được gợi ý tự động theo danh mục cha; có thể sửa nhưng không được trùng.'}
                </p>
              </div>

              <div className="cat-dialog__field">
                <label htmlFor="cat-form-sort">Thứ tự hiển thị</label>
                <input
                  id="cat-form-sort"
                  type="number"
                  min={1}
                  step={1}
                  className="survey-input"
                  value={sortOrder}
                  disabled={busy}
                  onChange={(e) => setSortOrder(e.target.value)}
                />
                <p className="cat-dialog__hint">Số nhỏ hiển thị trước trong cùng danh mục cha.</p>
              </div>
            </div>

            <div className="cat-dialog__field">
              <label htmlFor="cat-form-parent">Danh mục cha</label>
              <select
                id="cat-form-parent"
                className="survey-select"
                value={parentCode}
                disabled={busy || isStandard}
                onChange={(e) => handleParentChange(e.target.value)}
              >
                <option value="">— Danh mục gốc (cấp 1) —</option>
                {parentOptions.map((opt) => (
                  <option key={opt.code} value={opt.code}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {isStandard && (
                <p className="cat-dialog__hint cat-dialog__hint--locked">
                  Theo tài liệu chuyên môn — không sửa
                </p>
              )}
            </div>

            <div className="cat-dialog__field">
              <label htmlFor="cat-form-examples">Mô tả / ví dụ</label>
              <textarea
                ref={examplesRef}
                id="cat-form-examples"
                className="survey-textarea"
                rows={3}
                maxLength={1000}
                value={examples}
                disabled={busy}
                placeholder="Ví dụ minh hoạ hoặc hướng dẫn phân loại (tối đa 1000 ký tự)..."
                onChange={(e) => setExamples(e.target.value)}
              />
            </div>

            {!isEdit && (
              <label className="cat-dialog__checkbox-row" htmlFor="cat-form-active">
                <input
                  id="cat-form-active"
                  type="checkbox"
                  checked={isActive}
                  disabled={busy}
                  onChange={(e) => setIsActive(e.target.checked)}
                />
                <span>Đang hoạt động (có thể sử dụng ngay sau khi tạo)</span>
              </label>
            )}

            {(!isEdit || editingNode.isLeaf) ? (
              <label className="cat-dialog__checkbox-row" htmlFor="cat-form-selectable">
                <input
                  id="cat-form-selectable"
                  type="checkbox"
                  checked={isSelectable}
                  disabled={busy}
                  onChange={(e) => setIsSelectable(e.target.checked)}
                />
                <span>Cho phép chọn khi gán danh mục cho hồ sơ mới</span>
              </label>
            ) : (
              <p className="cat-dialog__hint">
                Đây là mục nhóm (đang chứa mục con) nên không chọn trực tiếp khi gán hồ sơ.
              </p>
            )}

            <div className="cat-dialog__field">
              <label htmlFor="cat-form-note">Ghi chú lịch sử (tuỳ chọn)</label>
              <input
                id="cat-form-note"
                type="text"
                className="survey-input"
                maxLength={500}
                value={note}
                disabled={busy}
                placeholder="Lý do thêm hoặc cập nhật (tuỳ chọn)"
                onChange={(e) => setNote(e.target.value)}
              />
            </div>

            <div className="survey-dialog__actions cat-dialog__actions">
              <button type="button" disabled={busy} onClick={onCancel}>
                Huỷ
              </button>
              <button type="submit" className="admin-btn--primary" disabled={busy}>
                {isCheckingImpact
                  ? 'Đang kiểm tra tác động...'
                  : isSubmitting
                    ? 'Đang lưu...'
                    : isEdit
                      ? 'Lưu thay đổi'
                      : 'Tạo danh mục'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
