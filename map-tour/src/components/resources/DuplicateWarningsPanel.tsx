import { Link } from 'react-router-dom';
import {
  RESOURCE_STATUS_LABELS,
  type DuplicateWarningDto,
} from '../../lib/resourceApi';

export interface DuplicateWarningsPanelProps {
  warnings: DuplicateWarningDto[];
  title?: string;
}

function formatReasons(warning: DuplicateWarningDto): string {
  const parts: string[] = [];
  if (warning.reasons.includes('same_name')) {
    parts.push('Trùng tên chuẩn hoá trong cùng làng');
  }
  if (warning.reasons.includes('nearby')) {
    parts.push(
      warning.distanceMeters !== null
        ? `Vị trí cách nhau ${warning.distanceMeters} m (dưới 30 m)`
        : 'Vị trí gần nhau (dưới 30 m)',
    );
  }
  return parts.join(' · ');
}

export function DuplicateWarningsPanel({
  warnings,
  title = 'Cảnh báo có thể trùng tài nguyên hiện có',
}: DuplicateWarningsPanelProps) {
  if (warnings.length === 0) return null;

  return (
    <div className="res-dup-panel" role="status" data-testid="duplicate-warnings-panel">
      <p className="res-dup-panel__title">
        {title} ({warnings.length})
      </p>
      <ul className="res-dup-panel__list">
        {warnings.map((w) => (
          <li key={w.id} className="res-dup-panel__item">
            <Link to={`/admin/resources/${w.id}`} target="_blank" rel="noreferrer">
              {w.code} — {w.name}
            </Link>{' '}
            <span>
              ({w.villageName} · {RESOURCE_STATUS_LABELS[w.status]})
            </span>
            {w.reasons.length > 0 && <span> — {formatReasons(w)}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
