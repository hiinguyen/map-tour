export interface QuickActionsProps {
  hasMap: boolean;
  hasPanorama: boolean;
  hasAudio: boolean;
  onJumpToMap: () => void;
  onOpenPanorama: (triggerEl: HTMLButtonElement | null) => void;
  onJumpToAudio: () => void;
}

/**
 * Block 2: Quick Actions — buttons render ONLY when backing verified data exists (T18, T20).
 */
export function QuickActions({
  hasMap,
  hasPanorama,
  hasAudio,
  onJumpToMap,
  onOpenPanorama,
  onJumpToAudio,
}: QuickActionsProps) {
  if (!hasMap && !hasPanorama && !hasAudio) {
    return null;
  }

  return (
    <div className="work-quick-actions" role="group" aria-label="Hành động nhanh" data-testid="work-quick-actions">
      {hasMap && (
        <button type="button" className="work-btn" onClick={onJumpToMap}>
          Xem bản đồ
        </button>
      )}
      {hasPanorama && (
        <button
          type="button"
          className="work-btn work-btn--primary"
          onClick={(e) => onOpenPanorama(e.currentTarget)}
        >
          Xem 360°
        </button>
      )}
      {hasAudio && (
        <button type="button" className="work-btn" onClick={onJumpToAudio}>
          Nghe thuyết minh
        </button>
      )}
    </div>
  );
}
