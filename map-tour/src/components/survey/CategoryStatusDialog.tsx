import { useEffect, useRef, useState } from 'react';
import {
  deactivateCategory,
  formatCategoryErrorMessage,
  getCategoryImpact,
  reactivateCategory,
} from '../../lib/resourceCategoryApi';
import { SurveyApiError } from '../../lib/surveyClient';
import type { ResourceCategoryImpactDto, ResourceCategoryNode } from '../../lib/surveyTypes';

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

export interface CategoryStatusDialogProps {
  action: 'deactivate' | 'reactivate' | null;
  node: ResourceCategoryNode | null;
  onCancel: () => void;
  onCompleted: (updatedNode: ResourceCategoryNode, message: string) => void;
  onReloadRequired: () => void;
}

export function CategoryStatusDialog({
  action,
  node,
  onCancel,
  onCompleted,
  onReloadRequired,
}: CategoryStatusDialogProps) {
  const isOpen = action !== null && node !== null;
  const isDeactivate = action === 'deactivate';

  const [impact, setImpact] = useState<ResourceCategoryImpactDto | null>(null);
  const [isLoadingImpact, setIsLoadingImpact] = useState(false);
  const [note, setNote] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hasConflict, setHasConflict] = useState(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const submittingRef = useRef(false);
  submittingRef.current = isSubmitting;

  useEffect(() => {
    if (!isOpen || !node) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    setNote('');
    setErrorMessage(null);
    setHasConflict(false);
    setImpact(null);

    let cancelled = false;
    setIsLoadingImpact(true);
    void getCategoryImpact(node.code)
      .then((loaded) => {
        if (!cancelled) setImpact(loaded);
      })
      .catch((error) => {
        if (!cancelled) setErrorMessage(formatCategoryErrorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setIsLoadingImpact(false);
      });

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const frame = window.requestAnimationFrame(() => {
      noteInputRef.current?.focus();
    });

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (!submittingRef.current) {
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
      cancelled = true;
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      const toRestore = previousFocusRef.current;
      previousFocusRef.current = null;
      if (toRestore && document.contains(toRestore)) {
        toRestore.focus();
      }
    };
  }, [isOpen, node, action]);

  if (!isOpen || !node) return null;

  async function handleConfirm() {
    if (!node) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    setHasConflict(false);
    const trimmedNote = note.trim() || undefined;
    try {
      const result = isDeactivate
        ? await deactivateCategory(node.code, {
            revision: node.revision,
            ...(trimmedNote ? { note: trimmedNote } : {}),
          })
        : await reactivateCategory(node.code, {
            revision: node.revision,
            ...(trimmedNote ? { note: trimmedNote } : {}),
          });
      onCompleted(
        result.category,
        isDeactivate
          ? `Đã ngừng sử dụng danh mục "${result.category.name}".`
          : `Đã khôi phục sử dụng danh mục "${result.category.name}".`,
      );
    } catch (error) {
      if (error instanceof SurveyApiError && error.status === 409 && error.code === 'revision_conflict') {
        setHasConflict(true);
      }
      setErrorMessage(formatCategoryErrorMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  }

  const branchCount = impact?.branchUsageCount ?? node.branchUsageCount;
  const descendantCount = impact?.descendantCount ?? 0;

  return (
    <div
      className="survey-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isSubmitting) {
          onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="survey-dialog cat-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cat-status-dialog-title"
      >
        <div className="survey-cat-dialog__header">
          <div>
            <h2 id="cat-status-dialog-title" className="survey-dialog__title">
              {isDeactivate ? 'Xác nhận ngừng sử dụng danh mục' : 'Xác nhận dùng lại danh mục'}
            </h2>
            <p className="survey-cat-dialog__subtitle">
              {node.path.join(' › ')} ({node.code})
            </p>
          </div>
          <button
            type="button"
            className="survey-cat-dialog__close"
            aria-label="Đóng hộp thoại"
            disabled={isSubmitting}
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

        <div className="cat-dialog__form">
          {isLoadingImpact ? (
            <p className="survey-state">Đang kiểm tra tác động...</p>
          ) : isDeactivate ? (
            <div className="cat-impact-box" role="status" data-testid="deactivate-impact-summary">
              <p>
                {branchCount > 0 ? (
                  <>
                    <strong>Đang gán cho {branchCount} hồ sơ</strong> khảo sát. Các hồ sơ đã gán trước đó vẫn giữ
                    nguyên và hiển thị đầy đủ danh mục này, nhưng sẽ không thể chọn cho lần gán mới.
                  </>
                ) : (
                  <>Hiện chưa có hồ sơ khảo sát nào gắn với danh mục này. Sau khi ngừng dùng, mục sẽ ẩn khỏi khung chọn mới.</>
                )}
              </p>
              {descendantCount > 0 && (
                <p>
                  <strong>Nhánh có {descendantCount} mục con</strong> cháu. Khi ngừng sử dụng mục nhóm này, toàn bộ các
                  mục con cháu sẽ tạm ẩn khỏi khung chọn mới (trạng thái riêng của từng mục con không bị thay đổi).
                </p>
              )}
            </div>
          ) : (
            <div className="cat-impact-box" role="status" data-testid="reactivate-impact-summary">
              <p>
                Khôi phục sử dụng danh mục <strong>&ldquo;{node.name}&rdquo;</strong>.{' '}
                {descendantCount > 0
                  ? `Nhánh có ${descendantCount} mục con cháu đang hoạt động sẽ được chọn lại trong khung phân loại.`
                  : 'Mục này sẽ xuất hiện trở lại trong khung chọn danh mục cho hồ sơ mới.'}
              </p>
              {branchCount > 0 && <p>Đang gán cho {branchCount} hồ sơ khảo sát trong nhánh này.</p>}
            </div>
          )}

          <div className="cat-dialog__field">
            <label htmlFor="cat-status-note">Lý do / ghi chú (tuỳ chọn)</label>
            <input
              ref={noteInputRef}
              id="cat-status-note"
              type="text"
              className="survey-input"
              maxLength={500}
              value={note}
              disabled={isSubmitting}
              placeholder={
                isDeactivate ? 'Ví dụ: Tạm ẩn để rà soát phân loại' : 'Ví dụ: Mở lại sau khi rà soát'
              }
              onChange={(e) => setNote(e.target.value)}
            />
          </div>

          <div className="survey-dialog__actions cat-dialog__actions">
            <button type="button" disabled={isSubmitting} onClick={onCancel}>
              Huỷ
            </button>
            <button
              type="button"
              className={isDeactivate ? 'admin-btn--danger' : 'admin-btn--primary'}
              disabled={isSubmitting || isLoadingImpact}
              onClick={() => void handleConfirm()}
            >
              {isSubmitting
                ? 'Đang thực hiện...'
                : isDeactivate
                  ? 'Xác nhận ngừng sử dụng'
                  : 'Xác nhận dùng lại'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
