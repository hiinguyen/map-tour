import { useEffect, useRef, useState } from 'react';
import type { ReviewDecision } from '../../lib/surveyApi';

export interface ReviewDecisionDialogProps {
  decision: ReviewDecision | null;
  recordTitle: string;
  isDirty: boolean;
  isSubmitting: boolean;
  hasPrimaryCategory?: boolean;
  onOpenCategoryPicker?: () => void;
  onCancel: () => void;
  onConfirm: (note: string) => void;
}

const MAX_NOTE_LENGTH = 2000;

const DIALOG_COPY: Record<
  ReviewDecision,
  {
    title: string;
    confirmLabel: string;
    submittingLabel: string;
    noteLabel: string;
    notePlaceholder: string;
    noteRequired: boolean;
    buttonClass: string;
  }
> = {
  approve: {
    title: 'Xác nhận duyệt hồ sơ',
    confirmLabel: 'Xác nhận duyệt',
    submittingLabel: 'Đang duyệt...',
    noteLabel: 'Ghi chú khi duyệt (tuỳ chọn)',
    notePlaceholder: 'Ghi chú thêm nếu cần (không hiển thị cho người gửi)...',
    noteRequired: false,
    buttonClass: 'admin-btn--primary',
  },
  return: {
    title: 'Trả lại hồ sơ để bổ sung',
    confirmLabel: 'Trả lại để bổ sung',
    submittingLabel: 'Đang trả lại...',
    noteLabel: 'Lý do trả lại / nội dung cần bổ sung',
    notePlaceholder: 'Nêu rõ các mục còn thiếu hoặc cần chụp thêm ảnh để người gửi bổ sung...',
    noteRequired: true,
    buttonClass: 'admin-btn--primary',
  },
  reject: {
    title: 'Từ chối hồ sơ',
    confirmLabel: 'Xác nhận từ chối',
    submittingLabel: 'Đang từ chối...',
    noteLabel: 'Lý do từ chối',
    notePlaceholder: 'Nêu rõ lý do không tiếp nhận hồ sơ (người gửi sẽ thấy nội dung này)...',
    noteRequired: true,
    buttonClass: 'admin-btn--danger',
  },
};

export function ReviewDecisionDialog({
  decision,
  recordTitle,
  isDirty,
  isSubmitting,
  hasPrimaryCategory = true,
  onOpenCategoryPicker,
  onCancel,
  onConfirm,
}: ReviewDecisionDialogProps) {
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const openCategoryBtnRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const isSubmittingRef = useRef(isSubmitting);
  isSubmittingRef.current = isSubmitting;

  const isApproveBlockedByCategory = decision === 'approve' && !hasPrimaryCategory;

  useEffect(() => {
    if (!decision) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setNote('');
    setNoteError(null);

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const frame = window.requestAnimationFrame(() => {
      if (decision === 'approve' && !hasPrimaryCategory) {
        openCategoryBtnRef.current?.focus();
      } else if (decision === 'return' || decision === 'reject') {
        textareaRef.current?.focus();
      } else {
        cancelBtnRef.current?.focus();
      }
    });

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !isSubmittingRef.current) {
        event.preventDefault();
        onCancelRef.current();
        return;
      }
      if (event.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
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
  }, [decision, hasPrimaryCategory]);

  if (!decision) return null;

  const copy = DIALOG_COPY[decision];
  const trimmed = note.trim();
  const isOverLimit = note.length > MAX_NOTE_LENGTH;

  function handleConfirmClick() {
    if (isApproveBlockedByCategory) return;
    if (copy.noteRequired && trimmed.length === 0) {
      setNoteError('Vui lòng nhập lý do trước khi xác nhận.');
      textareaRef.current?.focus();
      return;
    }
    if (isOverLimit) {
      setNoteError(`Lý do không được vượt quá ${MAX_NOTE_LENGTH} ký tự.`);
      textareaRef.current?.focus();
      return;
    }
    setNoteError(null);
    onConfirm(trimmed);
  }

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
        className="survey-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="review-decision-dialog-title"
      >
        <h2 id="review-decision-dialog-title" className="survey-dialog__title">
          {copy.title}
        </h2>

        <div className="survey-dialog__body">
          <p>
            Hồ sơ: <strong>&ldquo;{recordTitle}&rdquo;</strong>
          </p>

          {isApproveBlockedByCategory ? (
            <div className="survey-banner survey-banner--error" role="alert">
              <div>
                <strong>Cần chọn danh mục tài nguyên chính trước khi duyệt.</strong>
                <p className="survey-banner__subtext">
                  Hãy chọn ít nhất 1 mục lá làm danh mục tài nguyên chính cho hồ sơ này trước khi xác nhận duyệt.
                </p>
              </div>
            </div>
          ) : (
            <>
              {decision === 'approve' && (
                <ul className="survey-dialog__notices">
                  <li>
                    <strong>Duyệt không tự công bố lên trang công khai.</strong> Hồ sơ sẽ được lưu nhận nội bộ ở trạng
                    thái Đã duyệt.
                  </li>
                  <li>Sau khi duyệt, cả quản trị viên và người gửi đều chuyển sang chế độ chỉ đọc.</li>
                </ul>
              )}

              {decision === 'return' && (
                <p>
                  Hồ sơ sẽ được trả lại cho người gửi để chỉnh sửa và nộp lại. Nội dung lý do bên dưới sẽ hiển thị trực
                  tiếp cho người gửi.
                </p>
              )}

              {decision === 'reject' && (
                <p>
                  Hồ sơ sẽ đóng ở trạng thái Từ chối (chỉ đọc với cả hai phía). Nội dung lý do bên dưới sẽ hiển thị cho
                  người gửi.
                </p>
              )}

              {isDirty && (
                <div className="survey-banner survey-banner--warning" role="status">
                  <span>
                    Bạn đang có chỉnh sửa chưa lưu. Hãy bấm &ldquo;Lưu chỉnh sửa&rdquo; trước nếu muốn giữ các thay đổi
                    đó cùng quyết định này.
                  </span>
                </div>
              )}

              <div className={`survey-field${noteError ? ' survey-field--error' : ''}`}>
                <label htmlFor="review-decision-note" className="survey-field__label">
                  <span className="survey-field__label-text">{copy.noteLabel}</span>
                  {copy.noteRequired && <span className="survey-field__required">*</span>}
                </label>
                <textarea
                  ref={textareaRef}
                  id="review-decision-note"
                  className="survey-textarea"
                  rows={4}
                  maxLength={MAX_NOTE_LENGTH}
                  placeholder={copy.notePlaceholder}
                  value={note}
                  disabled={isSubmitting}
                  aria-invalid={Boolean(noteError || isOverLimit)}
                  aria-describedby={noteError ? 'review-decision-note-error' : undefined}
                  onChange={(event) => {
                    setNote(event.target.value);
                    if (noteError) setNoteError(null);
                  }}
                />
                <div className="survey-field__counters">
                  <span className={isOverLimit ? 'survey-counter--over' : undefined}>
                    {note.length} / {MAX_NOTE_LENGTH} ký tự
                  </span>
                </div>
                {noteError && (
                  <p id="review-decision-note-error" className="survey-field__error" role="alert">
                    {noteError}
                  </p>
                )}
              </div>
            </>
          )}
        </div>

        <div className="survey-dialog__actions">
          <button ref={cancelBtnRef} type="button" disabled={isSubmitting} onClick={onCancel}>
            Huỷ
          </button>
          {isApproveBlockedByCategory ? (
            onOpenCategoryPicker && (
              <button
                ref={openCategoryBtnRef}
                type="button"
                className="admin-btn--primary"
                onClick={() => {
                  onCancel();
                  onOpenCategoryPicker();
                }}
              >
                Chọn danh mục
              </button>
            )
          ) : (
            <button
              type="button"
              className={copy.buttonClass}
              disabled={isSubmitting || isOverLimit}
              onClick={handleConfirmClick}
            >
              {isSubmitting ? copy.submittingLabel : copy.confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
