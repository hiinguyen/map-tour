import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import {
  fetchResourceMediaBlob,
  type EntityMediaDto,
  type ResourceMediaDto,
} from '../../lib/resourceApi';

const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);

export interface ResourceMediaSectionProps {
  resourceId: string;
  ownMedia: ResourceMediaDto[];
  entityMedia: EntityMediaDto[];
  coverMediaId: string | null;
  disabled: boolean;
  isBusy: boolean;
  onUpload: (file: File, caption: string) => Promise<void>;
  onSetCover: (mediaId: string | null) => Promise<void>;
  onDelete: (mediaId: string) => Promise<void>;
}

function isImageKind(kind: string): boolean {
  return kind === 'anh' || kind === 'panorama';
}

export function ResourceMediaSection({
  resourceId,
  ownMedia,
  entityMedia,
  coverMediaId,
  disabled,
  isBusy,
  onUpload,
  onSetCover,
  onDelete,
}: ResourceMediaSectionProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const objectUrlsRef = useRef<Map<string, string>>(new Map());

  const [blobUrls, setBlobUrls] = useState<Record<string, string>>({});
  const [captionInput, setCaptionInput] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);

  const ownMediaKey = ownMedia.map((m) => m.id).join(',');

  // Fetch private own image media via authenticated blob -> ObjectURL; revoke removed/unmounted URLs
  useEffect(() => {
    let cancelled = false;
    const currentIds = new Set(ownMedia.map((m) => m.id));

    for (const [id, url] of objectUrlsRef.current.entries()) {
      if (!currentIds.has(id)) {
        URL.revokeObjectURL(url);
        objectUrlsRef.current.delete(id);
      }
    }

    const imageItems = ownMedia.filter((m) => isImageKind(m.kind));
    for (const item of imageItems) {
      if (objectUrlsRef.current.has(item.id)) continue;
      void fetchResourceMediaBlob(resourceId, item.id)
        .then((blob) => {
          if (cancelled) return;
          const objUrl = URL.createObjectURL(blob);
          objectUrlsRef.current.set(item.id, objUrl);
          setBlobUrls((prev) => ({ ...prev, [item.id]: objUrl }));
        })
        .catch(() => {
          // Fallback text remains visible if preview blob fails
        });
    }

    return () => {
      cancelled = true;
    };
  }, [resourceId, ownMediaKey]);

  useEffect(() => {
    const map = objectUrlsRef.current;
    return () => {
      for (const url of map.values()) {
        URL.revokeObjectURL(url);
      }
      map.clear();
    };
  }, []);

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    setLocalError(null);
    const file = event.target.files?.[0] ?? null;
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (file.size <= 0) {
      setLocalError('Tệp tải lên đang rỗng.');
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_MEDIA_BYTES) {
      setLocalError('Dung lượng tệp vượt quá giới hạn tối đa 10 MB.');
      setSelectedFile(null);
      return;
    }
    if (file.type && !ALLOWED_MIME_TYPES.has(file.type.toLowerCase())) {
      setLocalError('Chỉ chấp nhận ảnh JPG, PNG, WEBP hoặc tài liệu PDF.');
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  }

  async function handleUploadClick() {
    if (!selectedFile || disabled || isBusy) return;
    setLocalError(null);
    try {
      await onUpload(selectedFile, captionInput);
      setSelectedFile(null);
      setCaptionInput('');
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    } catch {
      // Error banner is handled by parent
    }
  }

  async function handleOpenPrivateFile(mediaId: string) {
    setOpeningId(mediaId);
    setLocalError(null);
    try {
      const existing = objectUrlsRef.current.get(mediaId);
      if (existing) {
        window.open(existing, '_blank', 'noopener,noreferrer');
        return;
      }
      const blob = await fetchResourceMediaBlob(resourceId, mediaId);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      setLocalError('Không thể mở tệp minh chứng. Vui lòng thử lại.');
    } finally {
      setOpeningId(null);
    }
  }

  return (
    <div data-testid="resource-media-section">
      {!disabled && (
        <div className="res-media-upload-row">
          <div className="res-field" style={{ flex: '1 1 240px' }}>
            <label className="res-field__label" htmlFor="resource-media-file">
              Chọn tệp (JPG, PNG, WEBP, PDF — tối đa 10 MB)
            </label>
            <input
              ref={fileInputRef}
              id="resource-media-file"
              type="file"
              className="survey-input"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              disabled={disabled || isBusy}
              onChange={handleFileChange}
            />
          </div>
          <div className="res-field" style={{ flex: '1 1 220px' }}>
            <label className="res-field__label" htmlFor="resource-media-caption">
              Chú thích ảnh / tài liệu (tuỳ chọn)
            </label>
            <input
              id="resource-media-caption"
              type="text"
              className="survey-input"
              maxLength={200}
              placeholder="Ví dụ: Mặt tiền đình làng năm 2026"
              value={captionInput}
              disabled={disabled || isBusy}
              onChange={(e) => setCaptionInput(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="admin-btn--primary"
            disabled={!selectedFile || disabled || isBusy}
            onClick={() => void handleUploadClick()}
          >
            {isBusy ? 'Đang xử lý...' : 'Tải lên'}
          </button>
        </div>
      )}

      {localError && (
        <div className="survey-banner survey-banner--error" role="alert" style={{ marginBottom: '0.75rem' }}>
          <span>{localError}</span>
        </div>
      )}

      {ownMedia.length === 0 ? (
        <p className="res-field__hint">Chưa có ảnh hoặc tài liệu minh chứng riêng cho tài nguyên này.</p>
      ) : (
        <div className="res-media-grid" data-testid="own-media-grid">
          {ownMedia.map((item) => {
            const isCover = item.isCover || coverMediaId === item.id;
            const isImg = isImageKind(item.kind);
            const blobUrl = blobUrls[item.id];
            return (
              <div
                key={item.id}
                className={`res-media-card${isCover ? ' res-media-card--cover' : ''}`}
                data-media-id={item.id}
                data-is-cover={String(isCover)}
              >
                <div className="res-media-card__preview">
                  {isImg ? (
                    blobUrl ? (
                      <img src={blobUrl} alt={item.caption ?? 'Ảnh tài nguyên'} />
                    ) : (
                      <span className="res-media-card__doc">Đang tải ảnh bảo mật...</span>
                    )
                  ) : (
                    <div className="res-media-card__doc">
                      <strong>Tài liệu PDF</strong>
                      <div>{item.caption ?? 'Minh chứng đính kèm'}</div>
                    </div>
                  )}
                </div>
                <div className="res-media-card__body">
                  <div>
                    {isCover && <span className="res-badge res-badge--cover">Ảnh đại diện</span>}
                  </div>
                  <p className="res-media-card__caption">{item.caption || 'Không có chú thích'}</p>
                  <div className="res-media-card__actions">
                    <button
                      type="button"
                      disabled={openingId === item.id}
                      onClick={() => void handleOpenPrivateFile(item.id)}
                    >
                      {openingId === item.id ? 'Đang mở...' : isImg ? 'Xem ảnh' : 'Mở PDF'}
                    </button>
                    {!disabled && isImg && !isCover && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void onSetCover(item.id)}
                      >
                        Đặt ảnh đại diện
                      </button>
                    )}
                    {!disabled && isCover && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void onSetCover(null)}
                      >
                        Bỏ ảnh đại diện
                      </button>
                    )}
                    {!disabled && (
                      <button
                        type="button"
                        className="admin-btn--danger"
                        disabled={isBusy}
                        onClick={() => void onDelete(item.id)}
                      >
                        Xoá
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {entityMedia.length > 0 && (
        <div data-testid="entity-media-section">
          <h3 className="res-media-subhead">
            Ảnh từ dữ liệu gốc (chỉ đọc — {entityMedia.length})
          </h3>
          <div className="res-media-grid">
            {entityMedia.map((item) => {
              const isCover = coverMediaId === item.id;
              const isImg = isImageKind(item.kind);
              return (
                <div
                  key={item.id}
                  className={`res-media-card${isCover ? ' res-media-card--cover' : ''}`}
                  data-entity-media-id={item.id}
                >
                  <div className="res-media-card__preview">
                    {isImg ? (
                      <img src={item.url} alt={item.caption ?? 'Ảnh dữ liệu gốc'} />
                    ) : (
                      <div className="res-media-card__doc">{item.caption ?? 'Tệp dữ liệu gốc'}</div>
                    )}
                  </div>
                  <div className="res-media-card__body">
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                      <span className="res-badge res-badge--readonly">Chỉ đọc (dữ liệu gốc)</span>
                      {isCover && <span className="res-badge res-badge--cover">Ảnh đại diện</span>}
                    </div>
                    <p className="res-media-card__caption">{item.caption || 'Ảnh từ dữ liệu gốc'}</p>
                    <div className="res-media-card__actions">
                      {!disabled && isImg && !isCover && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void onSetCover(item.id)}
                        >
                          Đặt ảnh đại diện
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
