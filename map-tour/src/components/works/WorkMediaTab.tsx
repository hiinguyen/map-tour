import { useMemo, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import {
  AVAILABILITY_LABELS,
  checkMediaAssetFixity,
  formatAdminError,
  getMediaAssetSignedUrl,
  HeritageAdminApiError,
  patchMediaAsset,
  RIGHTS_STATUS_LABELS,
  uploadMediaAssetVersion,
  type AdminMediaLinkDto,
  type MediaRightsStatus,
} from '../../lib/heritageAdminApi';

const RIGHTS_OPTIONS: readonly MediaRightsStatus[] = ['pending', 'granted', 'restricted', 'denied'];

export interface WorkMediaTabProps {
  mediaLinks: AdminMediaLinkDto[];
  highlightedAssetId?: string | null;
  onRefresh: () => Promise<void>;
  onUnauthorized: () => void;
}

interface DistinctAssetEntry {
  asset_id: string;
  asset_code: string;
  media_type: AdminMediaLinkDto['media_type'];
  availability: AdminMediaLinkDto['availability'];
  rights_status: AdminMediaLinkDto['rights_status'];
  title: string | null;
  alt_text: string | null;
  creator: string | null;
  rights_holder: string | null;
  license: string | null;
  current_version: number;
  linkCount: number;
}

function availabilityBadgeClass(avail: AdminMediaLinkDto['availability']): string {
  if (avail === 'available') return 'work-admin__badge work-admin__badge--ok';
  if (avail === 'broken') return 'work-admin__badge work-admin__badge--err';
  return 'work-admin__badge work-admin__badge--warn';
}

function rightsBadgeClass(rights: MediaRightsStatus): string {
  if (rights === 'granted') return 'work-admin__badge work-admin__badge--ok';
  if (rights === 'denied') return 'work-admin__badge work-admin__badge--err';
  return 'work-admin__badge work-admin__badge--warn';
}

export function WorkMediaTab({
  mediaLinks,
  highlightedAssetId,
  onRefresh,
  onUnauthorized,
}: WorkMediaTabProps) {
  const { hasPermission } = useAuth();
  const canUploadOrEditMeta = hasPermission('media.U');
  const canApproveRights = hasPermission('media.A');
  const canViewMedia = hasPermission('media.V');

  const assets = useMemo<DistinctAssetEntry[]>(() => {
    const byId = new Map<string, DistinctAssetEntry>();
    for (const l of mediaLinks) {
      const existing = byId.get(l.asset_id);
      if (existing) {
        existing.linkCount += 1;
      } else {
        byId.set(l.asset_id, {
          asset_id: l.asset_id,
          asset_code: l.asset_code,
          media_type: l.media_type,
          availability: l.availability,
          rights_status: l.rights_status,
          title: l.title,
          alt_text: l.alt_text,
          creator: l.creator,
          rights_holder: l.rights_holder,
          license: l.license,
          current_version: l.current_version,
          linkCount: 1,
        });
      }
    }
    return [...byId.values()];
  }, [mediaLinks]);

  const [busyAssetId, setBusyAssetId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [signedPreviews, setSignedPreviews] = useState<Record<string, string>>({});
  const [fixityResults, setFixityResults] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});

  const [metaDrafts, setMetaDrafts] = useState<
    Record<
      string,
      {
        title: string;
        alt_text: string;
        creator: string;
        rights_holder: string;
        license: string;
        rights_status: MediaRightsStatus;
      }
    >
  >({});

  const getDraft = (asset: DistinctAssetEntry) =>
    metaDrafts[asset.asset_id] ?? {
      title: asset.title ?? '',
      alt_text: asset.alt_text ?? '',
      creator: asset.creator ?? '',
      rights_holder: asset.rights_holder ?? '',
      license: asset.license ?? '',
      rights_status: asset.rights_status,
    };

  const updateDraft = (
    asset: DistinctAssetEntry,
    patch: Partial<ReturnType<typeof getDraft>>,
  ) => {
    setMetaDrafts((prev) => ({
      ...prev,
      [asset.asset_id]: { ...getDraft(asset), ...patch },
    }));
  };

  async function handleUploadFile(asset: DistinctAssetEntry, file: File | null) {
    if (!file) return;
    setBusyAssetId(asset.asset_id);
    setError(null);
    setNotice(null);
    try {
      const res = await uploadMediaAssetVersion(asset.asset_id, file);
      setNotice(`Đã tải lên phiên bản #${res.version.version} cho tư liệu ${asset.asset_code}.`);
      await onRefresh();
    } catch (err) {
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatAdminError(err));
    } finally {
      setBusyAssetId(null);
    }
  }

  async function handleSaveMetadata(asset: DistinctAssetEntry) {
    const draft = getDraft(asset);
    setBusyAssetId(asset.asset_id);
    setError(null);
    setNotice(null);
    try {
      const payload: Parameters<typeof patchMediaAsset>[1] = {};
      if (canUploadOrEditMeta) {
        payload.title = draft.title.trim() || null;
        payload.alt_text = draft.alt_text.trim() || null;
        payload.creator = draft.creator.trim() || null;
        payload.rights_holder = draft.rights_holder.trim() || null;
        payload.license = draft.license.trim() || null;
      }
      if (canApproveRights && draft.rights_status !== asset.rights_status) {
        payload.rights_status = draft.rights_status;
      }
      await patchMediaAsset(asset.asset_id, payload);
      setNotice(`Đã lưu thông tin tư liệu ${asset.asset_code}.`);
      await onRefresh();
    } catch (err) {
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatAdminError(err));
    } finally {
      setBusyAssetId(null);
    }
  }

  async function handleQuickRightsChange(asset: DistinctAssetEntry, nextRights: MediaRightsStatus) {
    updateDraft(asset, { rights_status: nextRights });
    if (!canApproveRights) return;
    setBusyAssetId(asset.asset_id);
    setError(null);
    setNotice(null);
    try {
      await patchMediaAsset(asset.asset_id, { rights_status: nextRights });
      setNotice(
        `Đã cập nhật quyền khai thác của ${asset.asset_code} sang "${RIGHTS_STATUS_LABELS[nextRights]}".`,
      );
      await onRefresh();
    } catch (err) {
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatAdminError(err));
    } finally {
      setBusyAssetId(null);
    }
  }

  async function handleSignedPreview(asset: DistinctAssetEntry) {
    setBusyAssetId(asset.asset_id);
    setError(null);
    try {
      const signed = await getMediaAssetSignedUrl(asset.asset_id, 'web');
      setSignedPreviews((prev) => ({ ...prev, [asset.asset_id]: signed.url }));
    } catch (err) {
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatAdminError(err));
    } finally {
      setBusyAssetId(null);
    }
  }

  async function handleFixityCheck(asset: DistinctAssetEntry) {
    setBusyAssetId(asset.asset_id);
    setError(null);
    try {
      const res = await checkMediaAssetFixity(asset.asset_id);
      setFixityResults((prev) => ({
        ...prev,
        [asset.asset_id]: {
          ok: res.ok,
          text: res.ok
            ? `Khớp toàn vẹn SHA-256 (phiên bản v${res.version})`
            : `Sai lệch / thiếu tệp gốc (${res.reason ?? res.availability})`,
        },
      }));
      if (!res.ok) {
        await onRefresh();
      }
    } catch (err) {
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatAdminError(err));
    } finally {
      setBusyAssetId(null);
    }
  }

  if (assets.length === 0) {
    return (
      <div className="work-admin__card">
        <p className="work-admin__subtitle">Công trình này chưa có tài sản tư liệu nào được liên kết.</p>
      </div>
    );
  }

  return (
    <div data-testid="work-media-tab">
      {error && (
        <div className="work-admin__alert work-admin__alert--error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="work-admin__alert work-admin__alert--success" role="status">
          {notice}
        </div>
      )}

      {assets.map((asset) => {
        const draft = getDraft(asset);
        const busy = busyAssetId === asset.asset_id;
        const highlighted = highlightedAssetId === asset.asset_id;
        const fixity = fixityResults[asset.asset_id];
        const previewUrl = signedPreviews[asset.asset_id];

        return (
          <article
            key={asset.asset_id}
            id={`asset-card-${asset.asset_id}`}
            className="work-admin__card"
            data-testid={`media-asset-card-${asset.asset_code}`}
            style={highlighted ? { borderColor: 'var(--color-primary)', borderWidth: 2 } : undefined}
          >
            <div className="work-admin__header" style={{ marginBottom: '0.75rem' }}>
              <div>
                <strong>
                  <code>{asset.asset_code}</code>
                </strong>{' '}
                · <span className="work-admin__badge">{asset.media_type}</span> ·{' '}
                <span className="work-admin__subtitle">
                  v{asset.current_version} ({asset.linkCount} liên kết)
                </span>
              </div>
              <div className="work-admin__row" style={{ gap: '0.4rem' }}>
                <span
                  className={availabilityBadgeClass(asset.availability)}
                  data-testid="asset-availability-badge"
                >
                  Khả dụng: {AVAILABILITY_LABELS[asset.availability]}
                </span>
                <span
                  className={rightsBadgeClass(asset.rights_status)}
                  data-testid="asset-rights-badge"
                >
                  Quyền: {RIGHTS_STATUS_LABELS[asset.rights_status]}
                </span>
              </div>
            </div>

            <div className="work-admin__grid-3">
              <div className="work-admin__field">
                <label htmlFor={`meta-title-${asset.asset_id}`}>Tiêu đề tư liệu</label>
                <input
                  id={`meta-title-${asset.asset_id}`}
                  className="work-admin__input"
                  value={draft.title}
                  disabled={!canUploadOrEditMeta || busy}
                  onChange={(e) => updateDraft(asset, { title: e.target.value })}
                />
              </div>
              <div className="work-admin__field">
                <label htmlFor={`meta-alt-${asset.asset_id}`}>Mô tả thay thế (Alt text)</label>
                <input
                  id={`meta-alt-${asset.asset_id}`}
                  className="work-admin__input"
                  value={draft.alt_text}
                  disabled={!canUploadOrEditMeta || busy}
                  onChange={(e) => updateDraft(asset, { alt_text: e.target.value })}
                />
              </div>
              <div className="work-admin__field">
                <label htmlFor={`meta-creator-${asset.asset_id}`}>Tác giả</label>
                <input
                  id={`meta-creator-${asset.asset_id}`}
                  className="work-admin__input"
                  value={draft.creator}
                  disabled={!canUploadOrEditMeta || busy}
                  onChange={(e) => updateDraft(asset, { creator: e.target.value })}
                />
              </div>
              <div className="work-admin__field">
                <label htmlFor={`meta-holder-${asset.asset_id}`}>Chủ sở hữu quyền</label>
                <input
                  id={`meta-holder-${asset.asset_id}`}
                  className="work-admin__input"
                  value={draft.rights_holder}
                  disabled={!canUploadOrEditMeta || busy}
                  onChange={(e) => updateDraft(asset, { rights_holder: e.target.value })}
                />
              </div>
              <div className="work-admin__field">
                <label htmlFor={`meta-license-${asset.asset_id}`}>Giấy phép</label>
                <input
                  id={`meta-license-${asset.asset_id}`}
                  className="work-admin__input"
                  placeholder="VD: CC-BY-4.0"
                  value={draft.license}
                  disabled={!canUploadOrEditMeta || busy}
                  onChange={(e) => updateDraft(asset, { license: e.target.value })}
                />
              </div>

              {canApproveRights && (
                <div className="work-admin__field">
                  <label htmlFor={`meta-rights-${asset.asset_id}`}>
                    Trạng thái quyền khai thác
                  </label>
                  <select
                    id={`meta-rights-${asset.asset_id}`}
                    className="work-admin__select"
                    value={draft.rights_status}
                    disabled={busy}
                    onChange={(e) =>
                      void handleQuickRightsChange(asset, e.target.value as MediaRightsStatus)
                    }
                  >
                    {RIGHTS_OPTIONS.map((r) => (
                      <option key={r} value={r}>
                        {RIGHTS_STATUS_LABELS[r]}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="work-admin__row" style={{ marginTop: '0.85rem' }}>
              {canUploadOrEditMeta && (
                <>
                  <button
                    type="button"
                    className="work-admin__btn work-admin__btn--primary"
                    disabled={busy}
                    onClick={() => void handleSaveMetadata(asset)}
                  >
                    Lưu siêu dữ liệu
                  </button>
                  <label className="work-admin__btn" style={{ cursor: busy ? 'not-allowed' : 'pointer' }}>
                    <span>Tải phiên bản tệp gốc</span>
                    <input
                      type="file"
                      aria-label={`Tải tệp gốc cho ${asset.asset_code}`}
                      style={{ display: 'none' }}
                      disabled={busy}
                      onChange={(e) => {
                        const f = e.target.files?.[0] ?? null;
                        e.target.value = '';
                        void handleUploadFile(asset, f);
                      }}
                    />
                  </label>
                </>
              )}

              {canViewMedia && asset.availability === 'available' && (
                <button
                  type="button"
                  className="work-admin__btn"
                  disabled={busy}
                  onClick={() => void handleSignedPreview(asset)}
                >
                  Xem trước (URL ký số)
                </button>
              )}

              {canViewMedia && (
                <button
                  type="button"
                  className="work-admin__btn"
                  disabled={busy}
                  onClick={() => void handleFixityCheck(asset)}
                >
                  Kiểm tra toàn vẹn (Fixity)
                </button>
              )}
            </div>

            {fixity && (
              <p
                className={
                  fixity.ok
                    ? 'work-admin__alert work-admin__alert--success'
                    : 'work-admin__alert work-admin__alert--error'
                }
                style={{ marginTop: '0.65rem', marginBottom: 0 }}
              >
                {fixity.text}
              </p>
            )}

            {previewUrl && (
              <img
                src={previewUrl}
                alt={asset.alt_text || asset.title || `Xem trước ${asset.asset_code}`}
                className="work-admin__preview-img"
                data-testid="signed-media-preview"
              />
            )}
          </article>
        );
      })}
    </div>
  );
}
