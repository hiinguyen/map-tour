import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PublicWorkMediaItem } from '../../lib/heritageWorksApi';

const LazyPanoramaViewer = lazy(() =>
  import('../PanoramaViewer').then((m) => ({ default: m.PanoramaViewer })),
);

export interface WorkPanoramaSheetProps {
  scenes: PublicWorkMediaItem[];
  initialSceneIndex?: number;
  workTitle: string;
  returnFocusEl: HTMLElement | null;
  onClose: () => void;
}

/**
 * Deferred 360° panorama viewer: reuses `PanoramaViewer` via React.lazy so
 * `@photo-sphere-viewer/core` is never fetched or initialized until user click (T22).
 * Desktop shows side scene selector; mobile <= 600px displays as a bottom sheet (T21).
 */
export function WorkPanoramaSheet({
  scenes,
  initialSceneIndex = 0,
  workTitle,
  returnFocusEl,
  onClose,
}: WorkPanoramaSheetProps) {
  const [activeIndex, setActiveIndex] = useState(
    Math.min(Math.max(initialSceneIndex, 0), Math.max(scenes.length - 1, 0)),
  );
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  const handleClose = useCallback(() => {
    onClose();
    requestAnimationFrame(() => {
      returnFocusEl?.focus();
    });
  }, [onClose, returnFocusEl]);

  useEffect(() => {
    closeBtnRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleClose();
        return;
      }
      if (event.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleClose]);

  const activeScene = scenes[activeIndex] ?? scenes[0];
  if (!activeScene) return null;

  const sceneLabel = (scene: PublicWorkMediaItem, idx: number) =>
    scene.caption?.trim() || scene.media.title?.trim() || `Góc nhìn 360° #${idx + 1}`;

  return createPortal(
    <div
      className="work-pano-overlay"
      onClick={handleClose}
      data-testid="work-panorama-overlay"
    >
      <div
        ref={dialogRef}
        className="work-pano-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={`Trải nghiệm toàn cảnh 360° — ${workTitle}`}
        data-testid="work-panorama-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="work-pano-sheet__header">
          <h2 className="work-pano-sheet__title">
            Toàn cảnh 360° — {sceneLabel(activeScene, activeIndex)}
          </h2>
          <button
            ref={closeBtnRef}
            type="button"
            className="work-btn"
            onClick={handleClose}
            aria-label="Đóng trình xem 360°"
          >
            Đóng ✕
          </button>
        </div>

        <div
          className={
            scenes.length > 1
              ? 'work-pano-sheet__body'
              : 'work-pano-sheet__body work-pano-sheet__body--single'
          }
        >
          <Suspense
            fallback={
              <div className="work-pano-sheet__viewer work-state-box">
                Đang tải không gian 360°...
              </div>
            }
          >
            <LazyPanoramaViewer
              key={activeScene.linkId}
              url={activeScene.media.variants.large}
              className="work-pano-sheet__viewer"
            />
          </Suspense>

          {scenes.length > 1 && (
            <aside className="work-pano-sheet__scenes" aria-label="Danh sách góc nhìn 360°">
              {scenes.map((scene, idx) => (
                <button
                  key={scene.linkId}
                  type="button"
                  className={
                    idx === activeIndex
                      ? 'work-pano-sheet__scene-btn work-pano-sheet__scene-btn--active'
                      : 'work-pano-sheet__scene-btn'
                  }
                  aria-current={idx === activeIndex ? 'true' : undefined}
                  onClick={() => setActiveIndex(idx)}
                >
                  {sceneLabel(scene, idx)}
                </button>
              ))}
            </aside>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
