import { useEffect, useState } from 'react';
import type { PublicHeritageResourceDetail } from '../../lib/heritageWorksApi';

export function SourceBadge({ label, value }: { label: string; value: string }) {
  return (
    <span className="work-source-badge">
      {label}: {value}
    </span>
  );
}

export interface MetadataPanelProps {
  sourceLabel: string;
  provenanceSummary: PublicHeritageResourceDetail['provenanceSummary'];
  facts: PublicHeritageResourceDetail['facts'];
}

/**
 * Block 8: SourceBadge / MetadataPanel — displays public attribution (creator, rightsHolder, license)
 * and work summary sourceLabel; expanded on desktop, collapsible on mobile <= 600px (08 §1).
 */
export function MetadataPanel({ sourceLabel, provenanceSummary, facts }: MetadataPanelProps) {
  const [isOpen, setIsOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth > 600 : true,
  );

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 600px)');
    const sync = () => setIsOpen(!mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  return (
    <details
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
      data-testid="work-metadata-panel"
    >
      <summary className="work-meta-panel__summary">
        <span>Nguồn tư liệu &amp; bản quyền</span>
        <span aria-hidden="true">{isOpen ? '−' : '+'}</span>
      </summary>

      <div className="work-meta-panel__badges" style={{ marginTop: '0.5rem' }}>
        <SourceBadge label="Nguồn hồ sơ" value={sourceLabel} />
        {facts.map((fact) => (
          <SourceBadge key={fact.key} label={fact.label} value={fact.value} />
        ))}
      </div>

      {provenanceSummary.length > 0 && (
        <ul className="work-meta-panel__list">
          {provenanceSummary.map((entry, idx) => (
            <li key={`${entry.kind}-${idx}`} className="work-meta-panel__item">
              {entry.kind === 'work' && (
                <span>{entry.sourceLabel || sourceLabel}</span>
              )}
              {entry.kind === 'asset' && (
                <>
                  <strong>{entry.label || 'Tư liệu đa phương tiện'}</strong>
                  <div className="work-meta-panel__badges">
                    {entry.creator && <SourceBadge label="Tác giả" value={entry.creator} />}
                    {entry.rightsHolder && (
                      <SourceBadge label="Chủ quyền" value={entry.rightsHolder} />
                    )}
                    {entry.license && <SourceBadge label="Giấy phép" value={entry.license} />}
                  </div>
                </>
              )}
              {entry.kind === 'citation' && (
                <span>
                  <strong>Trích dẫn:</strong> {entry.label}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
