import { Link } from 'react-router-dom';
import {
  resolvePublicAltText,
  type PublicVillageWorkCard,
} from '../../lib/heritageWorksApi';
import { villageWorkPath } from '../../routes';

export interface RelatedWorksProps {
  villageSlug: string;
  currentWorkId: string;
  works: PublicVillageWorkCard[];
}

export function RelatedWorks({ villageSlug, currentWorkId, works }: RelatedWorksProps) {
  const related = works.filter((w) => w.workId !== currentWorkId);
  if (related.length === 0) {
    return null;
  }

  return (
    <section className="work-section-block" aria-labelledby="work-related-heading" data-testid="work-related">
      <h2 id="work-related-heading" className="work-section-block__heading">
        Hồ sơ công trình cùng làng
      </h2>
      <div className="work-related__grid">
        {related.map((work) => (
          <Link
            key={work.workId}
            to={villageWorkPath(villageSlug, work.workId)}
            className="work-related__card"
          >
            {work.cover && (
              <img
                src={work.cover.variants.thumb}
                alt={resolvePublicAltText(work.cover, work.title)}
                className="work-related__thumb"
                loading="lazy"
                decoding="async"
              />
            )}
            <div className="work-related__body">
              <h3 className="work-related__title">{work.title}</h3>
              {work.shortDescription && (
                <p className="work-related__desc">{work.shortDescription}</p>
              )}
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
