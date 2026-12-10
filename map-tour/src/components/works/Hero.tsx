import type {
  PublicHeritageResourceDetail,
  PublicMediaView,
} from '../../lib/heritageWorksApi';
import { RetryableImage } from './RetryableImage';

const WORK_TYPE_LABELS: Record<string, string> = {
  kien_truc: 'Kiến trúc công trình',
  my_thuat: 'Mỹ thuật & hiện vật',
  phi_vat_the: 'Di sản phi vật thể',
  canh_quan: 'Cảnh quan di sản',
  san_pham: 'Sản phẩm làng nghề',
};

export interface HeroProps {
  title: string;
  villageName: string;
  workType: string | null;
  summary: string | null;
  cover: PublicMediaView | null;
  coverCaption?: string | null;
  revision?: PublicHeritageResourceDetail['revision'] | null;
}

export function Hero({
  title,
  villageName,
  workType,
  summary,
  cover,
  coverCaption,
  revision,
}: HeroProps) {
  const workTypeLabel = (workType && WORK_TYPE_LABELS[workType]) || 'Công trình kiến trúc';
  const publishedDateLabel = revision?.publishedAt
    ? new Date(revision.publishedAt).toLocaleDateString('vi-VN')
    : null;

  return (
    <header className={cover ? 'work-hero' : 'work-hero work-hero--text-only'} data-testid="work-hero">
      {cover && (
        <figure className="work-hero__media">
          <div className="work-hero__frame">
            <RetryableImage
              media={cover}
              caption={coverCaption}
              sectionTitle={title}
              className="work-hero__img"
              eager
              sizes="(max-width: 600px) 100vw, 55vw"
              variant="web"
            />
          </div>
          {coverCaption && <figcaption className="work-hero__caption">{coverCaption}</figcaption>}
        </figure>
      )}
      <div className="work-hero__info">
        <div className="work-hero__meta">
          <span className="work-hero__chip work-hero__chip--primary">{villageName}</span>
          <span className="work-hero__chip">{workTypeLabel}</span>
        </div>
        <h1 className="work-hero__title">{title}</h1>
        {summary && <p className="work-hero__summary">{summary}</p>}
        {revision && (
          <p className="work-hero__revision">
            Phiên bản công bố #{revision.no}
            {publishedDateLabel ? ` · Cập nhật ${publishedDateLabel}` : ''}
          </p>
        )}
      </div>
    </header>
  );
}
