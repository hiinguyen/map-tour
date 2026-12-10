import type {
  AdminWorkQualityDto,
  PublicationViolationDto,
} from '../../lib/heritageAdminApi';

export interface WorkQualityPanelProps {
  quality: AdminWorkQualityDto | null;
  loading?: boolean;
  onJumpToSection?: (sectionId: string) => void;
  onJumpToAsset?: (assetId: string) => void;
}

function formatRatio(num: number, den: number): string {
  const pct = den > 0 ? Math.round((num / den) * 100) : 0;
  return `${num} / ${den}${den > 0 ? ` (${pct}%)` : ''}`;
}

export function WorkViolationsList({
  violations,
  title = 'Các mục chưa đạt điều kiện công bố',
  tone = 'error',
  onJumpToSection,
  onJumpToAsset,
}: {
  violations: PublicationViolationDto[];
  title?: string;
  tone?: 'error' | 'warn';
  onJumpToSection?: (sectionId: string) => void;
  onJumpToAsset?: (assetId: string) => void;
}) {
  if (violations.length === 0) return null;

  return (
    <div
      className={
        tone === 'error'
          ? 'work-admin__alert work-admin__alert--error'
          : 'work-admin__alert work-admin__alert--warn'
      }
      role={tone === 'error' ? 'alert' : 'status'}
      data-testid={tone === 'error' ? 'publication-violations' : 'approve-warnings'}
    >
      <strong>
        {title} ({violations.length})
      </strong>
      <ul className="work-admin__violations">
        {violations.map((v, idx) => (
          <li key={`${v.code}-${v.sectionId ?? ''}-${v.assetId ?? ''}-${idx}`}>
            <span>{v.message}</span>{' '}
            {v.sectionId && onJumpToSection && (
              <button
                type="button"
                className="work-admin__btn"
                style={{ minHeight: 34, padding: '0.2rem 0.6rem', marginLeft: 4 }}
                onClick={() => onJumpToSection(v.sectionId!)}
              >
                Tới hạng mục
              </button>
            )}
            {v.assetId && onJumpToAsset && (
              <button
                type="button"
                className="work-admin__btn"
                style={{ minHeight: 34, padding: '0.2rem 0.6rem', marginLeft: 4 }}
                onClick={() => onJumpToAsset(v.assetId!)}
              >
                Tới tư liệu
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function WorkQualityPanel({
  quality,
  loading,
  onJumpToSection,
  onJumpToAsset,
}: WorkQualityPanelProps) {
  if (loading && !quality) {
    return <p>Đang tính chỉ số chất lượng hồ sơ...</p>;
  }
  if (!quality) {
    return <p className="work-admin__subtitle">Chưa có dữ liệu chất lượng.</p>;
  }

  return (
    <section className="work-admin__card" data-testid="work-quality-panel">
      <div className="work-admin__header" style={{ marginBottom: '0.75rem' }}>
        <h2 className="work-admin__card-title" style={{ marginBottom: 0 }}>
          Chỉ số chất lượng hồ sơ
        </h2>
        <span
          className={
            quality.publicationReady
              ? 'work-admin__badge work-admin__badge--ok'
              : 'work-admin__badge work-admin__badge--warn'
          }
        >
          {quality.publicationReady ? 'Đủ điều kiện công bố' : 'Chưa đủ điều kiện công bố'}
        </span>
      </div>

      <div className="work-admin__metric-grid">
        <div className="work-admin__metric">
          <div className="work-admin__metric-label">Thuyết minh đã kiểm chứng</div>
          <div className="work-admin__metric-value" data-testid="quality-narratives">
            {formatRatio(quality.narrativesVerified.numerator, quality.narrativesVerified.denominator)}
          </div>
        </div>
        <div className="work-admin__metric">
          <div className="work-admin__metric-label">Liên kết tư liệu đủ quyền + sẵn sàng</div>
          <div className="work-admin__metric-value" data-testid="quality-links">
            {formatRatio(quality.linksPublishable.numerator, quality.linksPublishable.denominator)}
          </div>
        </div>
        <div className="work-admin__metric">
          <div className="work-admin__metric-label">Tư liệu đủ tác giả &amp; giấy phép</div>
          <div className="work-admin__metric-value" data-testid="quality-attributed">
            {formatRatio(quality.assetsAttributed.numerator, quality.assetsAttributed.denominator)}
          </div>
        </div>
        <div className="work-admin__metric">
          <div className="work-admin__metric-label">Thiếu tư liệu chưa khắc phục</div>
          <div className="work-admin__metric-value">{quality.missingMediaOpen}</div>
        </div>
        <div className="work-admin__metric">
          <div className="work-admin__metric-label">Câu hỏi khảo sát chưa trả lời</div>
          <div className="work-admin__metric-value">{quality.unansweredSurveyPrompts}</div>
        </div>
      </div>

      {quality.violations.length > 0 && (
        <div style={{ marginTop: '1rem' }}>
          <WorkViolationsList
            violations={quality.violations}
            tone="warn"
            title="Danh sách điều kiện cần hoàn thiện trước khi công bố"
            onJumpToSection={onJumpToSection}
            onJumpToAsset={onJumpToAsset}
          />
        </div>
      )}
    </section>
  );
}
