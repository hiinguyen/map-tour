import { useEffect, useMemo, useRef, useState } from 'react';
import { useSurveyClient } from '../../lib/surveyClient';
import { evaluateVisibleFieldKeys, isMultiValue, isSingleValue } from '../../lib/surveyFormLogic';
import type {
  CommonSurveyRecord,
  FieldDef,
  FormDef,
  GeoPointItemValue,
  GeoPointValue,
  SurveyLinkOptionsDto,
  SurveyMediaItemDto,
  SurveyStatus,
} from '../../lib/surveyTypes';
import { HiddenFieldMediaBlock } from './HiddenFieldMediaBlock';

export interface SurveyReviewProps {
  formDef: FormDef;
  record: CommonSurveyRecord;
  linkOptions?: SurveyLinkOptionsDto | null;
  hideLinks?: boolean;
  audience?: 'public' | 'admin';
  groupDisplayName?: string;
  restrictedBadgeLabel?: string;
  heading?: string;
  statusLabels?: Record<SurveyStatus, string>;
  errorByField?: Map<string, string>;
  onEditField?: (fieldKey: string) => void;
  onEditSection?: (sectionIndex: number) => void;
  onMediaRemoved?: (fieldKey: string, mediaId: string, newRevision: number) => void;
}

const STATUS_LABELS: Record<SurveyStatus, string> = {
  draft: 'Nháp',
  submitted: 'Chờ duyệt',
  returned: 'Cần bổ sung',
  approved: 'Đã tiếp nhận',
  rejected: 'Không tiếp nhận',
};

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
});

const NUMBER_FORMATTER = new Intl.NumberFormat('vi-VN', {
  maximumFractionDigits: 6,
});

export function formatSurveyDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : DATE_TIME_FORMATTER.format(date);
}

function isGeoPoint(value: unknown): value is GeoPointValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.lat === 'number' &&
    Number.isFinite(rec.lat) &&
    typeof rec.lng === 'number' &&
    Number.isFinite(rec.lng)
  );
}

function extractGeoPoints(value: unknown): GeoPointItemValue[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isGeoPoint).map((pt) => {
    const rec = pt as GeoPointItemValue;
    return typeof rec.label === 'string' && rec.label.trim().length > 0
      ? { lat: rec.lat, lng: rec.lng, label: rec.label.trim() }
      : { lat: rec.lat, lng: rec.lng };
  });
}

function resolveOptionLabel(field: FieldDef, optionValue: string): string {
  return field.options?.find((opt) => opt.value === optionValue)?.label ?? optionValue;
}

function resolveLinkName(
  list: Array<{ id: string; name: string }> | undefined,
  id: string | null,
): string | null {
  if (!id) return null;
  const found = list?.find((item) => item.id === id);
  return found ? found.name : `Đã liên kết (${id})`;
}

export function SurveyReview({
  formDef,
  record,
  linkOptions = null,
  hideLinks = false,
  audience = 'admin',
  groupDisplayName,
  restrictedBadgeLabel = 'Không công khai',
  heading = 'Chi tiết hồ sơ khảo sát',
  statusLabels = STATUS_LABELS,
  errorByField,
  onEditField,
  onEditSection,
  onMediaRemoved,
}: SurveyReviewProps) {
  const client = useSurveyClient();
  const objectUrlsRef = useRef<Map<string, string>>(new Map());
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [mediaOpenError, setMediaOpenError] = useState<string | null>(null);

  const savedValuesByKey = useMemo<Record<string, unknown>>(
    () => ({
      ...(record.answers ?? {}),
      ...(record.restrictedAnswers ?? {}),
    }),
    [record.answers, record.restrictedAnswers],
  );

  const visibleFieldKeys = useMemo(
    () => evaluateVisibleFieldKeys(formDef, savedValuesByKey),
    [formDef, savedValuesByKey],
  );

  const mediaByField = useMemo(() => {
    const map = new Map<string, SurveyMediaItemDto[]>();
    for (const item of record.media) {
      const list = map.get(item.field) ?? [];
      list.push(item);
      map.set(item.field, list);
    }
    return map;
  }, [record.media]);

  const mediaIdsKey = record.media.map((m) => m.id).join(',');

  // Fetch authenticated thumbnails for all attached images in this record
  useEffect(() => {
    let cancelled = false;
    const currentIds = new Set(record.media.map((m) => m.id));

    for (const [idKey, url] of objectUrlsRef.current.entries()) {
      if (!currentIds.has(idKey)) {
        URL.revokeObjectURL(url);
        objectUrlsRef.current.delete(idKey);
      }
    }

    const imageItems = record.media.filter((item) => item.kind !== 'tai_lieu');
    for (const item of imageItems) {
      if (objectUrlsRef.current.has(item.id)) continue;
      void client
        .fetchMediaBlob(record.id, item.id)
        .then((blob) => {
          if (cancelled) return;
          const objectUrl = URL.createObjectURL(blob);
          objectUrlsRef.current.set(item.id, objectUrl);
          setThumbUrls((prev) => ({ ...prev, [item.id]: objectUrl }));
        })
        .catch(() => {
          // Keep filename fallback if thumbnail cannot be loaded
        });
    }

    return () => {
      cancelled = true;
    };
  }, [client, record.id, mediaIdsKey]);

  // Revoke all remaining object URLs on unmount
  useEffect(() => {
    const map = objectUrlsRef.current;
    return () => {
      for (const url of map.values()) {
        URL.revokeObjectURL(url);
      }
      map.clear();
    };
  }, []);

  async function handleOpenMedia(item: SurveyMediaItemDto) {
    setMediaOpenError(null);
    const cachedUrl = objectUrlsRef.current.get(item.id);
    if (cachedUrl) {
      window.open(cachedUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    setOpeningId(item.id);
    try {
      const blob = await client.fetchMediaBlob(record.id, item.id);
      const objectUrl = URL.createObjectURL(blob);
      objectUrlsRef.current.set(item.id, objectUrl);
      window.open(objectUrl, '_blank', 'noopener,noreferrer');
    } catch (error) {
      setMediaOpenError(error instanceof Error ? error.message : 'Không mở được tệp minh chứng.');
    } finally {
      setOpeningId(null);
    }
  }

  function renderFieldValue(field: FieldDef) {
    const rawValue = savedValuesByKey[field.key];

    if (field.type === 'images' || field.type === 'documents') {
      const items = mediaByField.get(field.key) ?? [];
      if (items.length === 0) {
        return <span className="survey-review__empty">Chưa trả lời</span>;
      }

      return (
        <ul className="survey-review__media-list">
          {items.map((item) => {
            const isPdf = item.kind === 'tai_lieu';
            const thumbUrl = thumbUrls[item.id];
            const displayName = item.caption ?? (isPdf ? 'Tài liệu đính kèm' : 'Ảnh minh chứng');

            return (
              <li
                key={item.id}
                className={`survey-review__media-item${isPdf ? ' survey-review__media-item--doc' : ''}`}
              >
                {!isPdf ? (
                  <div className="survey-review__media-thumb-wrap">
                    {thumbUrl ? (
                      <img
                        src={thumbUrl}
                        alt={displayName}
                        className="survey-review__media-thumb"
                      />
                    ) : (
                      <span className="survey-media__thumb-placeholder">Đang tải ảnh...</span>
                    )}
                  </div>
                ) : (
                  <span className="survey-media__doc-badge" aria-hidden="true">
                    PDF
                  </span>
                )}
                <div className="survey-review__media-meta">
                  <span className="survey-review__media-name" title={displayName}>
                    {displayName}
                  </span>
                  <button
                    type="button"
                    className="survey-link-btn"
                    disabled={openingId === item.id}
                    onClick={() => void handleOpenMedia(item)}
                  >
                    {openingId === item.id ? 'Đang mở...' : 'Mở tệp'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      );
    }

    if (rawValue === undefined || rawValue === null) {
      return <span className="survey-review__empty">Chưa trả lời</span>;
    }

    switch (field.type) {
      case 'text': {
        if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
          return <span className="survey-review__empty">Chưa trả lời</span>;
        }
        return <span>{rawValue.trim()}</span>;
      }

      case 'textarea': {
        if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
          return <span className="survey-review__empty">Chưa trả lời</span>;
        }
        return <p className="survey-review__prewrap">{rawValue.trim()}</p>;
      }

      case 'integer':
      case 'decimal': {
        if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
          return <span className="survey-review__empty">Chưa trả lời</span>;
        }
        const formatted = NUMBER_FORMATTER.format(rawValue);
        return (
          <span>
            {formatted}
            {field.unit ? ` ${field.unit}` : ''}
          </span>
        );
      }

      case 'year': {
        if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
          return <span className="survey-review__empty">Chưa trả lời</span>;
        }
        return (
          <span>
            {String(rawValue)}
            {field.unit ? ` ${field.unit}` : ''}
          </span>
        );
      }

      case 'boolean': {
        if (typeof rawValue !== 'boolean') {
          return <span className="survey-review__empty">Chưa trả lời</span>;
        }
        return <span>{rawValue ? 'Có' : 'Không'}</span>;
      }

      case 'single': {
        if (!isSingleValue(rawValue)) {
          return <span className="survey-review__empty">Chưa trả lời</span>;
        }
        const label = resolveOptionLabel(field, rawValue.value);
        const detail = typeof rawValue.detail === 'string' ? rawValue.detail.trim() : '';
        return (
          <div className="survey-review__option-block">
            <span>{label}</span>
            {detail.length > 0 && <p className="survey-review__detail">Chi tiết: {detail}</p>}
          </div>
        );
      }

      case 'multi': {
        if (!isMultiValue(rawValue) || rawValue.values.length === 0) {
          return <span className="survey-review__empty">Chưa trả lời</span>;
        }
        const detail = typeof rawValue.detail === 'string' ? rawValue.detail.trim() : '';
        return (
          <div className="survey-review__option-block">
            <ul className="survey-review__value-list">
              {rawValue.values.map((val) => (
                <li key={val}>{resolveOptionLabel(field, val)}</li>
              ))}
            </ul>
            {detail.length > 0 && <p className="survey-review__detail">Chi tiết: {detail}</p>}
          </div>
        );
      }

      case 'geo_point': {
        if (!isGeoPoint(rawValue)) {
          return <span className="survey-review__empty">Chưa trả lời</span>;
        }
        return (
          <span className="survey-review__coords">
            Vĩ độ {rawValue.lat.toFixed(6)}, Kinh độ {rawValue.lng.toFixed(6)}
          </span>
        );
      }

      case 'geo_points': {
        const pts = extractGeoPoints(rawValue);
        if (pts.length === 0) {
          return <span className="survey-review__empty">Chưa trả lời</span>;
        }
        return (
          <ol className="survey-review__geo-list">
            {pts.map((pt, idx) => (
              <li key={`${pt.lat}-${pt.lng}-${idx}`}>
                <span className="survey-review__coords">
                  {pt.lat.toFixed(6)}, {pt.lng.toFixed(6)}
                </span>
                {pt.label && <span className="survey-review__geo-label"> — {pt.label}</span>}
              </li>
            ))}
          </ol>
        );
      }

      default:
        return <span className="survey-review__empty">Chưa trả lời</span>;
    }
  }

  function renderFieldRows(fields: FieldDef[]) {
    return (
      <dl className="survey-review__dl">
        {fields.map((field) => {
          const fieldError = errorByField?.get(field.key);
          return (
            <div
              key={field.key}
              className={`survey-review__row${fieldError ? ' survey-review__row--error' : ''}`}
            >
              <dt className="survey-review__dt">
                <span className="survey-review__label">
                  {field.label}
                  {field.requiredOnSubmit && (
                    <span className="survey-field__required" title="Bắt buộc khi gửi">
                      {' '}*
                    </span>
                  )}
                </span>
                {field.aspect && <span className="survey-review__aspect">{field.aspect}</span>}
              </dt>
              <dd className="survey-review__dd">
                <div className="survey-review__value">{renderFieldValue(field)}</div>
                {fieldError && (
                  <p className="survey-field__error" role="alert">
                    {fieldError}
                  </p>
                )}
                {fieldError && onEditField && (
                  <button
                    type="button"
                    className="survey-link-btn"
                    onClick={() => onEditField(field.key)}
                  >
                    Sửa trường này
                  </button>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    );
  }

  const showLinksSection = !hideLinks && Boolean(record.links);
  const resolvedLinks = record.links
    ? [
        {
          fieldKey: 'links.heritageBuildingId',
          label: 'Công trình di sản',
          name: resolveLinkName(linkOptions?.buildings, record.links.heritageBuildingId),
        },
        {
          fieldKey: 'links.siteId',
          label: 'Điểm / khu vực trên bản đồ',
          name: resolveLinkName(linkOptions?.sites, record.links.siteId),
        },
        {
          fieldKey: 'links.intangibleHeritageItemId',
          label: 'Di sản văn hóa phi vật thể',
          name: resolveLinkName(linkOptions?.intangibleItems, record.links.intangibleHeritageItemId),
        },
        {
          fieldKey: 'links.craftProductId',
          label: 'Sản phẩm làng nghề',
          name: resolveLinkName(linkOptions?.craftProducts, record.links.craftProductId),
        },
      ]
    : [];

  const titleError = errorByField?.get('title');

  return (
    <div className="survey-review">
      <section className="survey-card survey-review__summary-card" aria-labelledby="survey-review-heading">
        <div className="survey-review__section-head">
          <h2 id="survey-review-heading" className="survey-card__title">
            {heading}
          </h2>
          {onEditField && (
            <button
              type="button"
              className="survey-link-btn"
              onClick={() => onEditField('title')}
            >
              Sửa tiêu đề
            </button>
          )}
        </div>

        {mediaOpenError && (
          <p className="survey-field__error" role="alert">
            {mediaOpenError}
          </p>
        )}

        <dl className="survey-review__dl survey-review__dl--compact">
          <div className={`survey-review__row${titleError ? ' survey-review__row--error' : ''}`}>
            <dt className="survey-review__dt">Tiêu đề hồ sơ</dt>
            <dd className="survey-review__dd">
              <div className="survey-review__value">
                <strong>{record.title}</strong>
              </div>
              {titleError && (
                <p className="survey-field__error" role="alert">
                  {titleError}
                </p>
              )}
            </dd>
          </div>
          <div className="survey-review__row">
            <dt className="survey-review__dt">{groupDisplayName ? 'Chủ đề' : 'Nhóm biểu mẫu'}</dt>
            <dd className="survey-review__dd">{groupDisplayName ?? formDef.displayName}</dd>
          </div>
          <div className="survey-review__row">
            <dt className="survey-review__dt">Làng</dt>
            <dd className="survey-review__dd">{record.villageName}</dd>
          </div>
          <div className="survey-review__row">
            <dt className="survey-review__dt">Trạng thái</dt>
            <dd className="survey-review__dd">
              <span className={`survey-status-badge survey-status-badge--${record.status}`}>
                {statusLabels[record.status] ?? record.status}
              </span>
            </dd>
          </div>
          {record.submittedAt && (
            <div className="survey-review__row">
              <dt className="survey-review__dt">Thời điểm gửi</dt>
              <dd className="survey-review__dd">{formatSurveyDateTime(record.submittedAt)}</dd>
            </div>
          )}
          <div className="survey-review__row">
            <dt className="survey-review__dt">Cập nhật lần cuối</dt>
            <dd className="survey-review__dd">
              {audience === 'admin'
                ? `${formatSurveyDateTime(record.updatedAt)} (phiên bản #${record.revision})`
                : formatSurveyDateTime(record.updatedAt)}
            </dd>
          </div>
        </dl>
      </section>

      {formDef.sections.map((section, sectionIdx) => {
        const visibleFields = section.fields.filter((f) => visibleFieldKeys.has(f.key));
        if (visibleFields.length === 0) return null;

        const standardFields = visibleFields.filter((f) => !f.restricted);
        const restrictedFields = visibleFields.filter((f) => f.restricted);
        const allVisibleRestricted = restrictedFields.length === visibleFields.length;
        const headingId = `survey-review-section-${section.key}`;

        return (
          <section key={section.key} className="survey-card survey-review__section" aria-labelledby={headingId}>
            <div className="survey-review__section-head">
              <h3 id={headingId} className="survey-review__section-title">
                {sectionIdx + 1}. {section.title}
              </h3>
              {onEditSection && (
                <button
                  type="button"
                  className="survey-link-btn"
                  onClick={() => onEditSection(sectionIdx)}
                >
                  Sửa mục này
                </button>
              )}
            </div>

            {audience === 'public' ? (
              <>
                {allVisibleRestricted && (
                  <p className="survey-review__section-privacy">Những thông tin này không hiển thị công khai.</p>
                )}
                {renderFieldRows(visibleFields)}
              </>
            ) : (
              <>
                {standardFields.length > 0 && renderFieldRows(standardFields)}

                {restrictedFields.length > 0 && (
                  <div className="survey-review__restricted-group">
                    <div className="survey-review__restricted-header">
                      <h4 className="survey-review__restricted-heading">
                        <span className="survey-badge survey-badge--restricted">{restrictedBadgeLabel}</span>
                      </h4>
                    </div>
                    {renderFieldRows(restrictedFields)}
                  </div>
                )}
              </>
            )}
          </section>
        );
      })}

      {showLinksSection && (
        <section className="survey-card survey-review__section" aria-labelledby="survey-review-links-heading">
          <div className="survey-review__section-head">
            <h3 id="survey-review-links-heading" className="survey-review__section-title">
              Liên kết với đối tượng đã có trong làng
            </h3>
            {onEditField && (
              <button
                type="button"
                className="survey-link-btn"
                onClick={() => onEditField('links.heritageBuildingId')}
              >
                Sửa liên kết
              </button>
            )}
          </div>

          <dl className="survey-review__dl survey-review__dl--compact">
            {resolvedLinks.map((item) => {
              const linkError = errorByField?.get(item.fieldKey);
              return (
                <div
                  key={item.fieldKey}
                  className={`survey-review__row${linkError ? ' survey-review__row--error' : ''}`}
                >
                  <dt className="survey-review__dt">{item.label}</dt>
                  <dd className="survey-review__dd">
                    {item.name ? (
                      <span>{item.name}</span>
                    ) : (
                      <span className="survey-review__empty">Chưa liên kết</span>
                    )}
                    {linkError && (
                      <p className="survey-field__error" role="alert">
                        {linkError}
                      </p>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
        </section>
      )}

      <HiddenFieldMediaBlock
        formDef={formDef}
        recordId={record.id}
        mediaItems={record.media}
        visibleFieldKeys={visibleFieldKeys}
        canRemove={(record.status === 'draft' || record.status === 'returned') && Boolean(onMediaRemoved)}
        audience={audience}
        headingTag="h3"
        onMediaRemoved={onMediaRemoved}
      />
    </div>
  );
}
