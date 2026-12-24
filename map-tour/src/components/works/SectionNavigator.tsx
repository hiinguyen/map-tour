import { useRef } from 'react';
import type {
  PublicSectionNode,
  PublicWorkMediaItem,
} from '../../lib/heritageWorksApi';
import { MediaGallery } from './MediaGallery';
import { NarrativeBlock } from './NarrativeBlock';
import { BlockEmptyState } from './StateBlocks';

export interface SectionNavigatorProps {
  sections: PublicSectionNode[];
  activeSectionId: string | null;
  onSelectSection: (sectionId: string) => void;
  mediaBySectionId: Map<string, PublicWorkMediaItem[]>;
  onSelectImage: (items: PublicWorkMediaItem[], index: number, triggerEl: HTMLElement | null) => void;
  onSelectDrawing: (item: PublicWorkMediaItem, triggerEl: HTMLElement | null) => void;
  onSelectPanorama: (item: PublicWorkMediaItem, triggerEl: HTMLElement | null) => void;
}

function collectNodeAndDescendantMedia(
  node: PublicSectionNode,
  mediaBySectionId: Map<string, PublicWorkMediaItem[]>,
): PublicWorkMediaItem[] {
  const own = mediaBySectionId.get(node.id) ?? [];
  return own;
}

export function SectionNavigator({
  sections,
  activeSectionId,
  onSelectSection,
  mediaBySectionId,
  onSelectImage,
  onSelectDrawing,
  onSelectPanorama,
}: SectionNavigatorProps) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  if (sections.length === 0) {
    return <BlockEmptyState message="Tư liệu cho hạng mục này đang được bổ sung." />;
  }

  const activeIdx = Math.max(
    0,
    sections.findIndex((s) => s.id === activeSectionId),
  );
  const activeSection = sections[activeIdx] ?? sections[0];
  const ownMedia = collectNodeAndDescendantMedia(activeSection, mediaBySectionId);

  const hasText = Boolean(activeSection.narrative?.text.trim());
  const hasMedia = ownMedia.length > 0;
  const hasChildren = activeSection.children.length > 0;

  const focusAndSelect = (nextIdx: number) => {
    const wrapped = (nextIdx + sections.length) % sections.length;
    onSelectSection(sections[wrapped].id);
    tabRefs.current[wrapped]?.focus();
  };

  return (
    <div data-testid="work-section-navigator">
      <div
        className="work-sec-nav__tablist"
        role="tablist"
        aria-label="Mục lục hạng mục kiến trúc"
      >
        {sections.map((section, idx) => {
          const selected = section.id === activeSection.id;
          return (
            <button
              key={section.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              id={`work-tab-${section.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`work-tabpanel-${section.id}`}
              tabIndex={selected ? 0 : -1}
              className="work-sec-nav__tab"
              onClick={() => onSelectSection(section.id)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  focusAndSelect(idx + 1);
                } else if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  focusAndSelect(idx - 1);
                } else if (e.key === 'Home') {
                  e.preventDefault();
                  focusAndSelect(0);
                } else if (e.key === 'End') {
                  e.preventDefault();
                  focusAndSelect(sections.length - 1);
                } else if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectSection(section.id);
                }
              }}
            >
              {section.title}
            </button>
          );
        })}
      </div>

      <div
        id={`work-tabpanel-${activeSection.id}`}
        role="tabpanel"
        aria-labelledby={`work-tab-${activeSection.id}`}
        className="work-sec-nav__panel"
        data-state={
          !hasText && !hasMedia && !hasChildren
            ? 'EMPTY'
            : hasText && !hasMedia && !hasChildren
              ? 'PARTIAL'
              : 'READY'
        }
      >
        <h3 className="work-section-block__subheading">{activeSection.title}</h3>

        {hasText && (
          <NarrativeBlock
            narrative={activeSection.narrative}
            sectionTitle={activeSection.title}
          />
        )}

        {hasMedia && (
          <MediaGallery
            items={ownMedia}
            sectionTitle={activeSection.title}
            onSelectImage={onSelectImage}
            onSelectDrawing={onSelectDrawing}
            onSelectPanorama={onSelectPanorama}
          />
        )}

        {!hasText && !hasMedia && !hasChildren && (
          <BlockEmptyState message="Tư liệu cho hạng mục này đang được bổ sung." />
        )}

        {hasText && !hasMedia && !hasChildren && (
          <p className="work-state-box" data-state="PARTIAL" role="status">
            Hạng mục này hiện có thuyết minh đã xác minh; hình ảnh tư liệu đang được bổ sung.
          </p>
        )}

        {hasChildren && (
          <div className="work-sec-nav__children">
            {activeSection.children.map((child) => {
              const childMedia = mediaBySectionId.get(child.id) ?? [];
              const childHasText = Boolean(child.narrative?.text.trim());
              return (
                <article
                  key={child.id}
                  className="work-sec-nav__child-card"
                  data-testid={`work-subsection-${child.code}`}
                >
                  <h4 className="work-section-block__subheading">{child.title}</h4>
                  {child.partType && (
                    <span className="work-details__part-tag">{child.partType}</span>
                  )}
                  {childHasText && (
                    <NarrativeBlock
                      narrative={child.narrative}
                      sectionTitle={child.title}
                    />
                  )}
                  {childMedia.length > 0 && (
                    <div style={{ marginTop: childHasText ? '0.85rem' : 0 }}>
                      <MediaGallery
                        items={childMedia}
                        sectionTitle={child.title}
                        onSelectImage={onSelectImage}
                        onSelectDrawing={onSelectDrawing}
                        onSelectPanorama={onSelectPanorama}
                      />
                    </div>
                  )}
                  {!childHasText && childMedia.length === 0 && (
                    <BlockEmptyState message="Tư liệu cho hạng mục này đang được bổ sung." />
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
