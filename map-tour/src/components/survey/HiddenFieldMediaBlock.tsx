import { useEffect, useMemo, useRef, useState } from 'react';
import { useSurveyClient } from '../../lib/surveyClient';
import type { FieldDef, FormDef, SurveyMediaItemDto } from '../../lib/surveyTypes';

export interface HiddenFieldMediaBlockProps {
  formDef: FormDef;
  recordId: string;
  mediaItems: SurveyMediaItemDto[];
  visibleFieldKeys: Set<string>;
  canRemove?: boolean;
  audience?: 'public' | 'admin';
  headingTag?: 'h2' | 'h3';
  onMediaRemoved?: (fieldKey: string, mediaId: string, newRevision: number) => void;
}

interface HiddenMediaGroup {
  fieldKey: string;
  label: string;
  restricted: boolean;
  items: SurveyMediaItemDto[];
}

export function HiddenFieldMediaBlock({
  formDef,
  recordId,
  mediaItems,
  visibleFieldKeys,
  canRemove = false,
  audience = 'admin',
  headingTag = 'h2',
  onMediaRemoved,
}: HiddenFieldMediaBlockProps) {
  const client = useSurveyClient();
  const objectUrlsRef = useRef<Map<string, string>>(new Map());
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const hiddenGroups = useMemo<HiddenMediaGroup[]>(() => {
    const fieldOrder: FieldDef[] = [];
    const fieldByKey = new Map<string, FieldDef>();
    for (const section of formDef.sections) {
      for (const field of section.fields) {
        fieldOrder.push(field);
        fieldByKey.set(field.key, field);
      }
    }

    const byField = new Map<string, SurveyMediaItemDto[]>();
    for (const item of mediaItems) {
      if (visibleFieldKeys.has(item.field)) continue;
      const list = byField.get(item.field) ?? [];
      list.push(item);
      byField.set(item.field, list);
    }

    const groups: HiddenMediaGroup[] = [];
    for (const field of fieldOrder) {
      const items = byField.get(field.key);
      if (items && items.length > 0) {
        groups.push({
          fieldKey: field.key,
          label: field.label,
          restricted: Boolean(field.restricted),
          items,
        });
        byField.delete(field.key);
      }
    }
    for (const [fieldKey, items] of byField.entries()) {
      const def = fieldByKey.get(fieldKey);
      groups.push({
        fieldKey,
        label: def?.label ?? 'Mục đính kèm',
        restricted: Boolean(def?.restricted),
        items,
      });
    }
    return groups;
  }, [formDef, mediaItems, visibleFieldKeys]);

  const hiddenItems = useMemo(
    () => hiddenGroups.flatMap((group) => group.items),
    [hiddenGroups],
  );
  const hiddenIdsKey = hiddenItems.map((m) => m.id).join(',');

  // Fetch authenticated thumbnails for hidden-field images; revoke removed & on unmount
  useEffect(() => {
    let cancelled = false;
    const currentIds = new Set(hiddenItems.map((m) => m.id));

    for (const [idKey, url] of objectUrlsRef.current.entries()) {
      if (!currentIds.has(idKey)) {
        URL.revokeObjectURL(url);
        objectUrlsRef.current.delete(idKey);
      }
    }

    const imageItems = hiddenItems.filter((item) => item.kind !== 'tai_lieu');
    for (const item of imageItems) {
      if (objectUrlsRef.current.has(item.id)) continue;
      void client
        .fetchMediaBlob(recordId, item.id)
        .then((blob) => {
          if (cancelled) return;
          const objectUrl = URL.createObjectURL(blob);
          objectUrlsRef.current.set(item.id, objectUrl);
          setThumbUrls((prev) => ({ ...prev, [item.id]: objectUrl }));
        })
        .catch(() => {
          // Leave filename fallback if thumbnail cannot load
        });
    }

    return () => {
      cancelled = true;
    };
  }, [client, recordId, hiddenIdsKey]);

  useEffect(() => {
    const map = objectUrlsRef.current;
    return () => {
      for (const url of map.values()) {
        URL.revokeObjectURL(url);
      }
      map.clear();
    };
  }, []);

  if (hiddenGroups.length === 0) {
    return null;
  }

  async function handleOpenMedia(item: SurveyMediaItemDto) {
    setActionError(null);
    const cachedUrl = objectUrlsRef.current.get(item.id);
    if (cachedUrl) {
      window.open(cachedUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    setOpeningId(item.id);
    try {
      const blob = await client.fetchMediaBlob(recordId, item.id);
      const objectUrl = URL.createObjectURL(blob);
      objectUrlsRef.current.set(item.id, objectUrl);
      window.open(objectUrl, '_blank', 'noopener,noreferrer');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Không mở được tệp minh chứng.');
    } finally {
      setOpeningId(null);
    }
  }

  async function handleRemoveMedia(item: SurveyMediaItemDto) {
    if (!canRemove || !onMediaRemoved || deletingId) return;
    const confirmed = window.confirm(`Gỡ tệp "${item.caption ?? 'đính kèm'}" khỏi hồ sơ khảo sát?`);
    if (!confirmed) return;

    setActionError(null);
    setDeletingId(item.id);
    try {
      const result = await client.deleteMedia(recordId, item.id);
      const cachedUrl = objectUrlsRef.current.get(item.id);
      if (cachedUrl) {
        URL.revokeObjectURL(cachedUrl);
        objectUrlsRef.current.delete(item.id);
      }
      setThumbUrls((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      onMediaRemoved(item.field, item.id, result.revision);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Không gỡ được tệp minh chứng.');
    } finally {
      setDeletingId(null);
    }
  }

  const Heading = headingTag;

  return (
    <section
      className="survey-card survey-hidden-media"
      aria-labelledby="survey-hidden-media-heading"
    >
      <Heading
        id="survey-hidden-media-heading"
        className={headingTag === 'h2' ? 'survey-card__title' : 'survey-review__section-title'}
      >
        Tệp đính kèm của trường đang ẩn
      </Heading>
      <p className="survey-field__help">
        {canRemove
          ? 'Các tệp dưới đây thuộc trường hiện đang ẩn theo điều kiện hiển thị. Hệ thống vẫn lưu giữ để tránh mất minh chứng; bạn có thể mở xem hoặc gỡ bỏ khi hồ sơ còn nháp.'
          : 'Các tệp dưới đây thuộc trường đang ẩn theo điều kiện hiển thị và được giữ lại cùng hồ sơ ở chế độ chỉ xem.'}
      </p>

      {actionError && (
        <p className="survey-field__error" role="alert">
          {actionError}
        </p>
      )}

      <div className="survey-hidden-media__groups">
        {hiddenGroups.map((group) => (
          <div key={group.fieldKey} className="survey-hidden-media__group">
            <div className="survey-hidden-media__group-head">
              <strong className="survey-hidden-media__field-label">{group.label}</strong>
              {audience === 'admin' && group.restricted && (
                <span className="survey-badge survey-badge--restricted">Không công khai</span>
              )}
            </div>

            <ul className="survey-media__list">
              {group.items.map((item) => {
                const isPdf = item.kind === 'tai_lieu';
                const thumbUrl = thumbUrls[item.id];
                const displayName = item.caption ?? (isPdf ? 'Tài liệu đính kèm' : 'Ảnh minh chứng');

                return (
                  <li
                    key={item.id}
                    className={`survey-media__item${isPdf ? ' survey-media__item--doc' : ''}`}
                  >
                    {!isPdf ? (
                      <div className="survey-media__thumb-wrap">
                        {thumbUrl ? (
                          <img
                            src={thumbUrl}
                            alt={displayName}
                            className="survey-media__thumb"
                            onClick={() => void handleOpenMedia(item)}
                          />
                        ) : (
                          <div className="survey-media__thumb-placeholder">Đang tải ảnh...</div>
                        )}
                      </div>
                    ) : (
                      <span className="survey-media__doc-badge" aria-hidden="true">
                        PDF
                      </span>
                    )}

                    <div className="survey-media__info">
                      <span className="survey-media__caption" title={displayName}>
                        {displayName}
                      </span>
                      <div className="survey-media__actions">
                        <button
                          type="button"
                          disabled={openingId === item.id}
                          onClick={() => void handleOpenMedia(item)}
                        >
                          {openingId === item.id ? 'Đang mở...' : 'Mở'}
                        </button>
                        {canRemove && onMediaRemoved && (
                          <button
                            type="button"
                            className="admin-btn--danger"
                            disabled={deletingId === item.id}
                            onClick={() => void handleRemoveMedia(item)}
                          >
                            {deletingId === item.id ? 'Đang gỡ...' : 'Gỡ'}
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
