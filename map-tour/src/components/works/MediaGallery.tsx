import {
  resolvePublicAltText,
  type PublicWorkMediaItem,
} from '../../lib/heritageWorksApi';
import { RetryableImage } from './RetryableImage';

export interface MediaGalleryProps {
  items: PublicWorkMediaItem[];
  sectionTitle?: string;
  onSelectImage: (items: PublicWorkMediaItem[], index: number, triggerEl: HTMLElement | null) => void;
  onSelectDrawing: (item: PublicWorkMediaItem, triggerEl: HTMLElement | null) => void;
  onSelectPanorama: (item: PublicWorkMediaItem, triggerEl: HTMLElement | null) => void;
}

function isDrawingItem(item: PublicWorkMediaItem): boolean {
  return (
    item.media.type === 'DRAWING' ||
    item.role === 'plan' ||
    item.role === 'section_drawing'
  );
}

function isPanoramaItem(item: PublicWorkMediaItem): boolean {
  return item.media.type === 'PANORAMA_360' || item.role === 'panorama';
}

export function MediaGallery({
  items,
  sectionTitle,
  onSelectImage,
  onSelectDrawing,
  onSelectPanorama,
}: MediaGalleryProps) {
  const visualItems = items.filter(
    (item) =>
      item.media.type === 'IMAGE' ||
      item.media.type === 'DRAWING' ||
      item.media.type === 'PANORAMA_360',
  );

  if (visualItems.length === 0) {
    return null;
  }

  const imageGroup = visualItems.filter((item) => !isDrawingItem(item) && !isPanoramaItem(item));

  return (
    <div className="work-gallery__grid" data-testid="work-media-gallery">
      {visualItems.map((item) => {
        const isDrawing = isDrawingItem(item);
        const isPanorama = isPanoramaItem(item);
        const alt = resolvePublicAltText(item.media, item.caption, sectionTitle);

        const handleOpen = (triggerEl: HTMLElement | null) => {
          if (isPanorama) {
            onSelectPanorama(item, triggerEl);
          } else if (isDrawing) {
            onSelectDrawing(item, triggerEl);
          } else {
            const idx = imageGroup.findIndex((x) => x.linkId === item.linkId);
            onSelectImage(imageGroup, Math.max(0, idx), triggerEl);
          }
        };

        return (
          <figure key={item.linkId} className="work-gallery__card" data-testid="work-media-card">
            <button
              type="button"
              className="work-gallery__thumb-btn"
              onClick={(e) => handleOpen(e.currentTarget)}
              aria-label={`Mở lớn: ${alt}`}
            >
              <RetryableImage
                media={item.media}
                caption={item.caption}
                sectionTitle={sectionTitle}
                className="work-gallery__img"
                variant="web"
              />
              {isDrawing && <span className="work-gallery__badge">Bản vẽ</span>}
              {isPanorama && <span className="work-gallery__badge">360°</span>}
            </button>
            <figcaption className="work-gallery__caption">
              {item.caption || item.media.title || alt}
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}
