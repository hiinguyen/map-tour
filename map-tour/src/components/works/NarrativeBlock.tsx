import type { PublicSectionNarrative } from '../../lib/heritageWorksApi';
import { AudioNarration } from './AudioNarration';

export interface NarrativeBlockProps {
  narrative?: PublicSectionNarrative;
  sectionTitle: string;
}

export function NarrativeBlock({ narrative, sectionTitle }: NarrativeBlockProps) {
  if (!narrative || !narrative.text.trim()) {
    return null;
  }

  return (
    <div className="work-narrative" data-testid="work-narrative">
      <p className="work-narrative__text">{narrative.text}</p>
      {narrative.citation && (
        <p className="work-narrative__citation">
          <strong>Nguồn trích dẫn:</strong> {narrative.citation}
        </p>
      )}
      <AudioNarration
        audio={narrative.audio}
        video={narrative.video}
        transcript={narrative.transcript}
        sectionTitle={sectionTitle}
      />
    </div>
  );
}
