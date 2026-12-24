import { useEffect, useRef } from 'react';

export interface ConfirmSubmitDialogProps {
  open: boolean;
  recordTitle: string;
  isSubmitting: boolean;
  variant?: 'admin' | 'public';
  onCancel: () => void;
  onConfirm: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function ConfirmSubmitDialog({
  open,
  recordTitle,
  isSubmitting,
  variant = 'admin',
  onCancel,
  onConfirm,
}: ConfirmSubmitDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const isSubmittingRef = useRef(isSubmitting);
  isSubmittingRef.current = isSubmitting;

  useEffect(() => {
    if (!open) return;

    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    // Focus the safe Cancel button when opening the dialog
    const focusTimer = window.requestAnimationFrame(() => {
      cancelButtonRef.current?.focus();
    });

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (!isSubmittingRef.current) {
          event.preventDefault();
          onCancelRef.current();
        }
        return;
      }

      if (event.key !== 'Tab') return;
      const container = dialogRef.current;
      if (!container) return;

      const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === first || !container.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !container.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      window.cancelAnimationFrame(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;

      const prev = previousFocusRef.current;
      if (prev && document.contains(prev)) {
        prev.focus();
      }
      previousFocusRef.current = null;
    };
  }, [open]);

  if (!open) return null;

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
        aria-labelledby="survey-submit-dialog-title"
        aria-describedby="survey-submit-dialog-desc"
      >
        <h2 id="survey-submit-dialog-title" className="survey-dialog__title">
          {variant === 'public' ? 'Xác nhận gửi thông tin đóng góp' : 'Xác nhận gửi hồ sơ khảo sát'}
        </h2>

        <div id="survey-submit-dialog-desc" className="survey-dialog__body">
          {variant === 'public' ? (
            <>
              <p>
                Bạn chuẩn bị gửi hồ sơ <strong>&ldquo;{recordTitle}&rdquo;</strong> cho Ban quản lý làng xem xét.
              </p>
              <ul className="survey-dialog__notices">
                <li>Sau khi gửi, bạn sẽ không thể chỉnh sửa nội dung này nữa.</li>
                <li>
                  Ban quản lý sẽ kiểm tra trước khi sử dụng; hồ sơ không tự động công bố công khai và thông tin liên hệ
                  cá nhân không bao giờ hiển thị công khai.
                </li>
              </ul>
            </>
          ) : (
            <>
              <p>
                Bạn chuẩn bị gửi hồ sơ <strong>&ldquo;{recordTitle}&rdquo;</strong>. Vui lòng đọc kỹ các lưu ý sau trước
                khi xác nhận:
              </p>
              <ul className="survey-dialog__notices">
                <li>
                  <strong>Hồ sơ sẽ bị khoá chỉnh sửa</strong> ngay sau khi gửi và chuyển sang chế độ chỉ xem (không thể
                  sửa câu trả lời hay thêm/gỡ minh chứng).
                </li>
                <li>
                  <strong>Hồ sơ KHÔNG tự động công bố công khai</strong> lên trang thông tin hay bản đồ công khai.
                </li>
                <li>
                  <strong>Hồ sơ sẽ được Ban quản lý xem xét</strong> trước khi quyết định sử dụng.
                </li>
              </ul>
            </>
          )}
        </div>

        <div className="survey-dialog__actions">
          <button
            ref={cancelButtonRef}
            type="button"
            disabled={isSubmitting}
            onClick={onCancel}
          >
            {variant === 'public' ? 'Quay lại' : 'Huỷ'}
          </button>
          <button
            type="button"
            className="admin-btn--primary"
            disabled={isSubmitting}
            onClick={onConfirm}
          >
            {isSubmitting ? 'Đang gửi...' : variant === 'public' ? 'Gửi hồ sơ' : 'Xác nhận gửi hồ sơ'}
          </button>
        </div>
      </div>
    </div>
  );
}
