export function BlockLoadingSkeleton({ lines = 3, hero = false }: { lines?: number; hero?: boolean }) {
  return (
    <div className="work-skeleton" role="status" aria-live="polite" aria-label="Đang tải dữ liệu">
      {hero && <div className="work-skeleton__bar work-skeleton__bar--hero" />}
      <div className="work-skeleton__bar work-skeleton__bar--title" />
      {Array.from({ length: lines }).map((_, idx) => (
        <div key={idx} className="work-skeleton__bar" />
      ))}
    </div>
  );
}

export function BlockEmptyState({
  message = 'Tư liệu cho hạng mục này đang được bổ sung.',
}: {
  message?: string;
}) {
  return (
    <div className="work-state-box" data-state="EMPTY" role="status">
      {message}
    </div>
  );
}

export function BlockRestrictedState({
  message = 'Tư liệu hạn chế, không hiển thị công khai.',
}: {
  message?: string;
}) {
  return (
    <div className="work-state-box work-state-box--restricted" data-state="RESTRICTED" role="note">
      {message}
    </div>
  );
}

export function BlockErrorState({
  message = 'Không tải được dữ liệu.',
  requestId,
  onRetry,
}: {
  message?: string;
  requestId?: string | null;
  onRetry?: () => void;
}) {
  return (
    <div className="work-state-box work-state-box--error" data-state="ERROR" role="alert">
      <p style={{ margin: 0 }}>{message}</p>
      <div className="work-state-box__actions">
        {onRetry && (
          <button type="button" className="work-btn work-btn--primary" onClick={onRetry}>
            Thử lại
          </button>
        )}
        {requestId && (
          <span className="work-state-box__reqid" data-testid="work-error-request-id">
            Mã hỗ trợ: {requestId}
          </span>
        )}
      </div>
    </div>
  );
}
