import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  resolvePublicAltText,
  type PublicWorkMediaItem,
} from '../../lib/heritageWorksApi';

export interface ImageViewerProps {
  items: PublicWorkMediaItem[];
  initialIndex: number;
  sectionTitle?: string;
  returnFocusEl: HTMLElement | null;
  onClose: () => void;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

export function ImageViewer({
  items,
  initialIndex,
  sectionTitle,
  returnFocusEl,
  onClose,
}: ImageViewerProps) {
  const [index, setIndex] = useState(
    Math.min(Math.max(initialIndex, 0), Math.max(items.length - 1, 0)),
  );
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const current = items[index] ?? items[0];

  const resetTransform = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const goPrev = useCallback(() => {
    if (items.length <= 1) return;
    setIndex((prev) => (prev - 1 + items.length) % items.length);
    resetTransform();
  }, [items.length, resetTransform]);

  const goNext = useCallback(() => {
    if (items.length <= 1) return;
    setIndex((prev) => (prev + 1) % items.length);
    resetTransform();
  }, [items.length, resetTransform]);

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
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        goPrev();
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        goNext();
        return;
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        setZoom((z) => Math.min(MAX_ZOOM, Number((z + 0.5).toFixed(2))));
        return;
      }
      if (event.key === '-') {
        event.preventDefault();
        setZoom((z) => {
          const next = Math.max(MIN_ZOOM, Number((z - 0.5).toFixed(2)));
          if (next === 1) setPan({ x: 0, y: 0 });
          return next;
        });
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
  }, [goNext, goPrev, handleClose]);

  if (!current) return null;

  const alt = resolvePublicAltText(current.media, current.caption, sectionTitle);
  const src = zoom > 1.25 ? current.media.variants.large : current.media.variants.web;

  return createPortal(
    <div
      ref={dialogRef}
      className="work-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`Trình xem ảnh: ${alt}`}
      data-testid="work-image-viewer"
    >
      <div className="work-lightbox__bar">
        <span>
          {index + 1} / {items.length}
        </span>
        <div className="work-lightbox__controls">
          {items.length > 1 && (
            <>
              <button type="button" className="work-lightbox__btn" onClick={goPrev} aria-label="Ảnh trước">
                ← Trước
              </button>
              <button type="button" className="work-lightbox__btn" onClick={goNext} aria-label="Ảnh sau">
                Sau →
              </button>
            </>
          )}
          <button
            type="button"
            className="work-lightbox__btn"
            onClick={() =>
              setZoom((z) => {
                const next = Math.max(MIN_ZOOM, Number((z - 0.5).toFixed(2)));
                if (next === 1) setPan({ x: 0, y: 0 });
                return next;
              })
            }
            aria-label="Thu nhỏ"
          >
            −
          </button>
          <button
            type="button"
            className="work-lightbox__btn"
            onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Number((z + 0.5).toFixed(2))))}
            aria-label="Phóng to"
          >
            + ({Math.round(zoom * 100)}%)
          </button>
          {zoom > 1 && (
            <button type="button" className="work-lightbox__btn" onClick={resetTransform}>
              Đặt lại
            </button>
          )}
          <button
            ref={closeBtnRef}
            type="button"
            className="work-lightbox__btn"
            onClick={handleClose}
            aria-label="Đóng trình xem ảnh"
          >
            Đóng ✕
          </button>
        </div>
      </div>

      <div
        className="work-lightbox__stage"
        onMouseDown={(e) => {
          if (zoom <= 1) return;
          dragStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
        }}
        onMouseMove={(e) => {
          if (!dragStartRef.current) return;
          const dx = e.clientX - dragStartRef.current.x;
          const dy = e.clientY - dragStartRef.current.y;
          setPan({ x: dragStartRef.current.panX + dx, y: dragStartRef.current.panY + dy });
        }}
        onMouseUp={() => {
          dragStartRef.current = null;
        }}
        onMouseLeave={() => {
          dragStartRef.current = null;
        }}
        onTouchStart={(e) => {
          if (e.touches.length === 1) {
            const t = e.touches[0];
            touchStartRef.current = { x: t.clientX, y: t.clientY };
            if (zoom > 1) {
              dragStartRef.current = { x: t.clientX, y: t.clientY, panX: pan.x, panY: pan.y };
            }
          }
        }}
        onTouchMove={(e) => {
          if (zoom > 1 && dragStartRef.current && e.touches.length === 1) {
            const t = e.touches[0];
            setPan({
              x: dragStartRef.current.panX + (t.clientX - dragStartRef.current.x),
              y: dragStartRef.current.panY + (t.clientY - dragStartRef.current.y),
            });
          }
        }}
        onTouchEnd={(e) => {
          if (zoom === 1 && touchStartRef.current && e.changedTouches.length === 1) {
            const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
            if (Math.abs(dx) > 48) {
              if (dx < 0) goNext();
              else goPrev();
            }
          }
          touchStartRef.current = null;
          dragStartRef.current = null;
        }}
      >
        <img
          src={src}
          alt={alt}
          className="work-lightbox__img"
          draggable={false}
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            cursor: zoom > 1 ? 'grab' : 'default',
          }}
        />
      </div>

      <div className="work-lightbox__footer">
        <div>{current.caption || current.media.title || alt}</div>
        {(current.media.creator || current.media.rightsHolder || current.media.license) && (
          <p className="work-lightbox__credit">
            {[
              current.media.creator ? `Tác giả: ${current.media.creator}` : null,
              current.media.rightsHolder ? `Chủ quyền: ${current.media.rightsHolder}` : null,
              current.media.license ? `Giấy phép: ${current.media.license}` : null,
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
