import { useRef, useState } from 'react';
import type { PublicMediaView } from '../../lib/heritageWorksApi';

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5] as const;

export interface AudioNarrationProps {
  audio?: PublicMediaView;
  video?: PublicMediaView;
  transcript?: string;
  sectionTitle: string;
}

export function AudioNarration({ audio, video, transcript, sectionTitle }: AudioNarrationProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [rate, setRate] = useState<number>(1);

  if (!audio && !video) {
    return null;
  }

  const applyRate = (nextRate: number) => {
    setRate(nextRate);
    if (audioRef.current) audioRef.current.playbackRate = nextRate;
    if (videoRef.current) videoRef.current.playbackRate = nextRate;
  };

  return (
    <div className="work-audio" data-testid="work-audio-narration">
      <div className="work-audio__header">
        <p className="work-audio__title">Thuyết minh — {sectionTitle}</p>
        <div className="work-audio__speeds" role="group" aria-label="Tốc độ phát">
          {PLAYBACK_RATES.map((speed) => (
            <button
              key={speed}
              type="button"
              className={
                speed === rate
                  ? 'work-audio__speed-btn work-audio__speed-btn--active'
                  : 'work-audio__speed-btn'
              }
              aria-pressed={speed === rate}
              onClick={() => applyRate(speed)}
            >
              {speed}x
            </button>
          ))}
        </div>
      </div>

      {audio && (
        <audio
          ref={audioRef}
          className="work-audio__player"
          controls
          preload="metadata"
          src={audio.variants.web}
          aria-label={`Âm thanh thuyết minh ${sectionTitle}`}
        />
      )}

      {video && (
        <video
          ref={videoRef}
          className="work-audio__player"
          controls
          preload="metadata"
          src={video.variants.web}
          aria-label={`Video thuyết minh ${sectionTitle}`}
        />
      )}

      {transcript && (
        <div className="work-audio__transcript">
          <strong>Bản chép lời:</strong>
          <p style={{ margin: '0.4rem 0 0', whiteSpace: 'pre-line' }}>{transcript}</p>
        </div>
      )}
    </div>
  );
}
