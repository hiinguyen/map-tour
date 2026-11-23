import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { SurveyApiError, useSurveyClient } from '../../lib/surveyClient';
import type { FieldDef, SurveyMediaItemDto, UploadSurveyMediaResult } from '../../lib/surveyTypes';

export interface MediaFieldInputProps {
  id: string;
  recordId: string;
  field: FieldDef;
  mediaItems: SurveyMediaItemDto[];
  disabled?: boolean;
  describedBy?: string;
  onMediaAdded: (result: UploadSurveyMediaResult) => void;
  onMediaRemoved: (mediaId: string, newRevision: number) => void;
}

const DEFAULT_MAX_ITEMS = 10;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DOCUMENT_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);

function checkClientFile(field: FieldDef, file: File): string | null {
  const isImages = field.type === 'images';
  const maxBytes = isImages ? MAX_IMAGE_BYTES : MAX_DOCUMENT_BYTES;
  const maxMb = isImages ? 10 : 20;
  const allowedMimes = isImages ? IMAGE_MIMES : DOCUMENT_MIMES;

  if (file.size <= 0) {
    return 'Tệp tải lên đang rỗng.';
  }
  if (file.size > maxBytes) {
    return `Dung lượng tệp vượt quá giới hạn cho phép (tối đa ${maxMb} MB).`;
  }
  if (file.type && !allowedMimes.has(file.type.toLowerCase())) {
    return isImages
      ? 'Trường ảnh chỉ chấp nhận định dạng JPG, PNG hoặc WEBP.'
      : 'Trường tài liệu chỉ chấp nhận định dạng PDF, JPG, PNG hoặc WEBP.';
  }
  return null;
}

export function MediaFieldInput({
  id,
  recordId,
  field,
  mediaItems,
  disabled = false,
  describedBy,
  onMediaAdded,
  onMediaRemoved,
}: MediaFieldInputProps) {
  const client = useSurveyClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const objectUrlsRef = useRef<Map<string, string>>(new Map());

  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});
  const [isUploading, setIsUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const isPublicMode = client.mode === 'public';

  const maxItems = field.maxItems ?? DEFAULT_MAX_ITEMS;
  const remaining = Math.max(0, maxItems - mediaItems.length);
  const isImagesField = field.type === 'images';
  const unitLabel = isImagesField ? 'ảnh' : 'tệp';
  const acceptAttr = isImagesField
    ? 'image/jpeg,image/png,image/webp'
    : 'application/pdf,image/jpeg,image/png,image/webp';

  // Fetch authenticated image thumbnails into object URLs; revoke unused & on unmount
  const mediaIdsKey = mediaItems.map((m) => m.id).join(',');

  useEffect(() => {
    let cancelled = false;
    const currentIds = new Set(mediaItems.map((m) => m.id));

    // Revoke object URLs for items no longer present
    for (const [idKey, url] of objectUrlsRef.current.entries()) {
      if (!currentIds.has(idKey)) {
        URL.revokeObjectURL(url);
        objectUrlsRef.current.delete(idKey);
      }
    }

    const imageItems = mediaItems.filter((item) => item.kind !== 'tai_lieu');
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
          // Leave fallback label if thumbnail fails to load
        });
    }

    return () => {
      cancelled = true;
    };
  }, [client, recordId, mediaIdsKey]);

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

  async function processSelectedFile(file: File | undefined) {
    if (!file || disabled) return;

    setMediaError(null);
    if (mediaItems.length >= maxItems) {
      setMediaError(`Đã đạt giới hạn tối đa ${maxItems} ${unitLabel}.`);
      return;
    }

    const clientErr = checkClientFile(field, file);
    if (clientErr) {
      setMediaError(clientErr);
      return;
    }

    setIsUploading(true);
    try {
      const result = await client.uploadMedia(recordId, field.key, file);
      onMediaAdded(result);
    } catch (error) {
      if (error instanceof SurveyApiError) {
        setMediaError(error.message);
      } else if (error instanceof Error) {
        setMediaError(error.message);
      } else {
        setMediaError('Không tải được tệp lên. Vui lòng thử lại.');
      }
    } finally {
      setIsUploading(false);
    }
  }

  async function handleFileSelect(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    await processSelectedFile(file);
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    if (disabled || isUploading || remaining === 0) return;
    event.preventDefault();
    if (!isDragging) setIsDragging(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setIsDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    if (disabled || isUploading || remaining === 0) return;
    const file = event.dataTransfer.files?.[0];
    void processSelectedFile(file);
  }

  async function handleOpenMedia(item: SurveyMediaItemDto) {
    setMediaError(null);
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
      setMediaError(error instanceof Error ? error.message : 'Không mở được tệp minh chứng.');
    } finally {
      setOpeningId(null);
    }
  }

  async function handleRemoveMedia(item: SurveyMediaItemDto) {
    if (disabled || deletingId) return;
    const confirmed = window.confirm(`Gỡ tệp "${item.caption ?? 'đính kèm'}" khỏi hồ sơ khảo sát?`);
    if (!confirmed) return;

    setMediaError(null);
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
      onMediaRemoved(item.id, result.revision);
    } catch (error) {
      setMediaError(error instanceof Error ? error.message : 'Không gỡ được tệp minh chứng.');
    } finally {
      setDeletingId(null);
    }
  }

  const uploadButtonLabel = isImagesField ? 'Chọn ảnh từ máy' : 'Chọn tệp từ máy';
  const uploadHintText = isImagesField ? 'JPG, PNG, WEBP ≤ 10 MB' : 'PDF, JPG, PNG, WEBP ≤ 20 MB';

  return (
    <div className="survey-media" aria-describedby={describedBy}>
      {isPublicMode ? (
        <div
          className={`contrib-dropzone${isDragging ? ' contrib-dropzone--dragging' : ''}${
            disabled || remaining === 0 ? ' contrib-dropzone--disabled' : ''
          }`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          {!disabled && (
            <>
              <input
                ref={fileInputRef}
                id={id}
                type="file"
                className="contrib-dropzone__input"
                accept={acceptAttr}
                disabled={disabled || isUploading || remaining === 0}
                onChange={(event) => void handleFileSelect(event)}
              />
              <div className="contrib-dropzone__main">
                <button
                  type="button"
                  className="contrib-btn contrib-btn--secondary contrib-dropzone__btn"
                  disabled={disabled || isUploading || remaining === 0}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {isUploading ? 'Đang tải lên...' : uploadButtonLabel}
                </button>
                <span className="contrib-dropzone__hint">
                  Hoặc kéo thả vào khung này · {uploadHintText}
                </span>
              </div>
            </>
          )}
          <span className="survey-media__remaining contrib-dropzone__remaining">
            Còn {remaining}/{maxItems} {unitLabel}
          </span>
        </div>
      ) : (
        <div className="survey-media__upload-row">
          {!disabled && (
            <>
              <input
                ref={fileInputRef}
                id={id}
                type="file"
                className="survey-media__file-input"
                accept={acceptAttr}
                disabled={disabled || isUploading || remaining === 0}
                onChange={(event) => void handleFileSelect(event)}
              />
              <span className="survey-media__upload-hint">{uploadHintText}</span>
            </>
          )}
          <span className="survey-media__remaining">
            Còn {remaining}/{maxItems} {unitLabel}
          </span>
          {isUploading && <span className="survey-media__status">Đang tải lên...</span>}
        </div>
      )}

      {mediaError && (
        <p className="survey-field__error" role="alert">
          {mediaError}
        </p>
      )}

      {mediaItems.length === 0 ? (
        <p className="survey-field__muted" id={disabled ? id : undefined} tabIndex={disabled ? -1 : undefined}>
          Chưa có {unitLabel} nào được đính kèm.
        </p>
      ) : (
        <ul className="survey-media__list" id={disabled ? id : undefined} tabIndex={disabled ? -1 : undefined}>
          {mediaItems.map((item) => {
            const isPdf = item.kind === 'tai_lieu';
            const thumbUrl = thumbUrls[item.id];

            return (
              <li key={item.id} className={`survey-media__item${isPdf ? ' survey-media__item--doc' : ''}`}>
                {!isPdf ? (
                  <div className="survey-media__thumb-wrap">
                    {thumbUrl ? (
                      <img
                        src={thumbUrl}
                        alt={item.caption ?? 'Ảnh minh chứng'}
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
                  <span className="survey-media__caption" title={item.caption ?? undefined}>
                    {item.caption ?? 'Tệp đính kèm'}
                  </span>
                  <div className="survey-media__actions">
                    <button
                      type="button"
                      disabled={openingId === item.id}
                      onClick={() => void handleOpenMedia(item)}
                    >
                      {openingId === item.id ? 'Đang mở...' : 'Mở'}
                    </button>
                    {!disabled && (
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
      )}
    </div>
  );
}
