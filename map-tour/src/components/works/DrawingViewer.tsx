import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  resolvePublicAltText,
  type PublicWorkMediaItem,
} from '../../lib/heritageWorksApi';

export interface DrawingViewerProps {
  item: PublicWorkMediaItem;
  sectionTitle?: string;
  returnFocusEl: HTMLElement | null;
  onClose: () => void;
}

const ZOOM_STEPS = [1, 2, 3, 4] as const;

/**
 * Architectural drawing zoom-by-region viewer: uses the `large` variant for crisp linework
 * when zooming into plans and section drawings (08 §1, MM-PUBLIC-05).
 */
export function DrawingViewer({
  item,
  sectionTitle,
  returnFocusEl,
  onClose,
}: DrawingViewerProps) {
  const [zoom, setZoom] = useState<number>(2);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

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

  const alt = resolvePublicAltText(item.media, item.caption, sectionTitle);

  return createPortal(
    <div
      ref={dialogRef}
      className="work-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`Bản vẽ kiến trúc: ${alt}`}
      data-testid="work-drawing-viewer"
    >
      <div className="work-lightbox__bar">
        <span>Bản vẽ kiến trúc — Kéo để di chuyển vùng phóng to</span>
        <div className="work-lightbox__controls">
          {ZOOM_STEPS.map((step) => (
            <button
              key={step}
              type="button"
              className="work-lightbox__btn"
              aria-pressed={zoom === step}
              onClick={() => {
                setZoom(step);
                if (step === 1) setPan({ x: 0, y: 0 });
              }}
            >
              {step}x
            </button>
          ))}
          <button
            ref={closeBtnRef}
            type="button"
            className="work-lightbox__btn"
            onClick={handleClose}
            aria-label="Đóng bản vẽ"
          >
            Đóng ✕
          </button>
        </div>
      </div>

      <div
        className="work-lightbox__stage"
        onMouseDown={(e) => {
          dragStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
        }}
        onMouseMove={(e) => {
          if (!dragStartRef.current) return;
          setPan({
            x: dragStartRef.current.panX + (e.clientX - dragStartRef.current.x),
            y: dragStartRef.current.panY + (e.clientY - dragStartRef.current.y),
          });
        }}
        onMouseUp={() => {
          dragStartRef.current = null;
        }}
        onMouseLeave={() => {
          dragStartRef.current = null;
        }}
      >
        <img
          src={item.media.variants.large}
          alt={alt}
          className="work-lightbox__img"
          draggable={false}
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            cursor: 'grab',
          }}
        />
      </div>

      <div className="work-lightbox__footer">
        <div>{item.caption || item.media.title || alt}</div>
        {(item.media.creator || item.media.rightsHolder || item.media.license) && (
          <p className="work-lightbox__credit">
            {[
              item.media.creator ? `Tác giả: ${item.media.creator}` : null,
              item.media.rightsHolder ? `Chủ quyền: ${item.media.rightsHolder}` : null,
              item.media.license ? `Giấy phép: ${item.media.license}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        )}
      </div>
    </div>,
    document.body,
  );
}
