import { useState } from 'react';
import {
  buildMediaSrcSet,
  resolvePublicAltText,
  type PublicMediaView,
} from '../../lib/heritageWorksApi';

export interface RetryableImageProps {
  media: PublicMediaView;
  caption?: string | null;
  sectionTitle?: string | null;
  className?: string;
  eager?: boolean;
  sizes?: string;
  variant?: 'thumb' | 'web' | 'large';
}

function appendRetryParam(url: string, retryCount: number): string {
  if (retryCount === 0) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}retry=${retryCount}`;
}

export function RetryableImage({
  media,
  caption,
  sectionTitle,
  className,
  eager = false,
  sizes = '(max-width: 600px) 100vw, 33vw',
  variant = 'web',
}: RetryableImageProps) {
  const [failed, setFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const alt = resolvePublicAltText(media, caption, sectionTitle);

  if (failed) {
    return (
      <div className="work-img-failed" data-testid="work-image-failed-tile" role="group" aria-label={alt}>
        <span>Không tải được ảnh tư liệu.</span>
        <button
          type="button"
          className="work-btn"
          onClick={(e) => {
            e.stopPropagation();
            setFailed(false);
            setRetryCount((c) => c + 1);
          }}
        >
          Tải lại ảnh
        </button>
      </div>
    );
  }

  const baseSrc = media.variants[variant];
  const src = appendRetryParam(baseSrc, retryCount);
  const srcSet =
    variant === 'large'
      ? undefined
      : retryCount === 0
        ? buildMediaSrcSet(media)
        : `${appendRetryParam(media.variants.thumb, retryCount)} 320w, ${appendRetryParam(media.variants.web, retryCount)} 1280w`;

  return (
    <img
      key={`${media.id}-${retryCount}`}
      src={src}
      srcSet={srcSet}
      sizes={srcSet ? sizes : undefined}
      alt={alt}
      width={media.width ?? undefined}
      height={media.height ?? undefined}
      className={className}
      loading={eager ? 'eager' : 'lazy'}
      fetchPriority={eager ? 'high' : undefined}
      decoding={eager ? 'sync' : 'async'}
      onError={() => setFailed(true)}
    />
  );
}
