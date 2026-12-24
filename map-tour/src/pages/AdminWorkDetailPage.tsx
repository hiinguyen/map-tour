import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { AdminNav } from '../components/AdminNav';
import { ResourceAdminGate } from '../components/resources/ResourceAdminGate';
import { WorkAdminSubnav } from '../components/works/WorkAdminSubnav';
import { WorkMediaTab } from '../components/works/WorkMediaTab';
import { WorkQualityPanel, WorkViolationsList } from '../components/works/WorkQualityPanel';
import { useAuth } from '../context/AuthContext';
import {
  approveWorkRevision,
  formatAdminError,
  getAdminWorkDetail,
  getAdminWorkQuality,
  HeritageAdminApiError,
  MEDIA_ROLE_LABELS,
  openNewDraftRevision,
  patchAdminWorkDraft,
  publishWorkRevision,
  rejectWorkRevision,
  returnWorkRevision,
  REVISION_STATE_LABELS,
  SECTION_TYPE_LABELS,
  startReviewWorkRevision,
  submitWorkRevision,
  unpublishAdminWork,
  withdrawWorkRevision,
  type AdminSectionNodeDto,
  type AdminWorkDetailDto,
  type AdminWorkQualityDto,
  type GeoDisplayPermission,
  type GeoVerification,
  type PublicationViolationDto,
  type WorkMediaLinkRole,
  type WorkSectionType,
} from '../lib/heritageAdminApi';
import { villageWorkPath } from '../routes';
import '../styles/work-admin.css';

type EditorTab = 'sections' | 'links' | 'geo' | 'media' | 'quality';

const SECTION_TYPES = Object.keys(SECTION_TYPE_LABELS) as WorkSectionType[];
const MEDIA_ROLES = Object.keys(MEDIA_ROLE_LABELS) as WorkMediaLinkRole[];

function flattenAdminSections(nodes: AdminSectionNodeDto[]): AdminSectionNodeDto[] {
  const out: AdminSectionNodeDto[] = [];
  const walk = (list: AdminSectionNodeDto[]) => {
    for (const n of list) {
      out.push(n);
      if (n.children.length > 0) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

export function AdminWorkDetailPage() {
  return (
    <ResourceAdminGate title="Chi tiết hồ sơ công trình" requiredPermission="resource.V" bearerOnly>
      {({ onUnauthorized }) => <AdminWorkDetailContent onUnauthorized={onUnauthorized} />}
    </ResourceAdminGate>
  );
}

function AdminWorkDetailContent({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { workId = '' } = useParams<{ workId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, hasPermission } = useAuth();

  const canEdit = hasPermission('resource.U');
  const canApprove = hasPermission('resource.A');
  const canPublish = hasPermission('resource.P');

  const initialTab = (searchParams.get('tab') as EditorTab | null) ?? 'sections';
  const [activeTab, setActiveTab] = useState<EditorTab>(
    ['sections', 'links', 'geo', 'media', 'quality'].includes(initialTab) ? initialTab : 'sections',
  );
  const [highlightedSectionId, setHighlightedSectionId] = useState<string | null>(null);
  const [highlightedAssetId, setHighlightedAssetId] = useState<string | null>(null);

  const [detail, setDetail] = useState<AdminWorkDetailDto | null>(null);
  const [quality, setQuality] = useState<AdminWorkQualityDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [approveWarnings, setApproveWarnings] = useState<PublicationViolationDto[]>([]);
  const [publishViolations, setPublishViolations] = useState<PublicationViolationDto[]>([]);

  // Section creation form
  const [newSecCode, setNewSecCode] = useState('');
  const [newSecTitle, setNewSecTitle] = useState('');
  const [newSecType, setNewSecType] = useState<WorkSectionType>('detail');

  // Narrative drafts keyed by `${sectionId}:${language}`
  const [narrativeDrafts, setNarrativeDrafts] = useState<
    Record<string, { verifiedText: string; citation: string }>
  >({});

  // Link drafts keyed by linkId
  const [linkDrafts, setLinkDrafts] = useState<
    Record<string, { role: WorkMediaLinkRole; caption: string; sortOrder: number }>
  >({});

  // Geo creation form
  const [geoLat, setGeoLat] = useState('');
  const [geoLng, setGeoLng] = useState('');
  const [geoSource, setGeoSource] = useState('');
  const [geoPrecision, setGeoPrecision] = useState('');
  const [geoVerification, setGeoVerification] = useState<GeoVerification>('verified');
  const [geoDisplay, setGeoDisplay] = useState<GeoDisplayPermission>('public');

  // Review decision reason
  const [decisionReason, setDecisionReason] = useState('');

  const loadWork = useCallback(async () => {
    if (!workId) return;
    setLoading(true);
    setError(null);
    try {
      const [det, qual] = await Promise.all([
        getAdminWorkDetail(workId),
        getAdminWorkQuality(workId),
      ]);
      setDetail(det);
      setQuality(qual);
    } catch (err) {
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatAdminError(err));
    } finally {
      setLoading(false);
    }
  }, [workId, onUnauthorized]);

  useEffect(() => {
    void loadWork();
  }, [loadWork]);

  const flatSections = useMemo(
    () => (detail ? flattenAdminSections(detail.sections) : []),
    [detail],
  );

  const openRev = detail?.openRevision ?? null;
  const isDraftEditable = Boolean(openRev && openRev.state === 'draft' && canEdit);
  const isLocked = Boolean(
    openRev && (openRev.state === 'submitted' || openRev.state === 'in_review'),
  );

  const switchTab = (next: EditorTab) => {
    setActiveTab(next);
    setSearchParams({ tab: next }, { replace: true });
  };

  const jumpToSection = (sectionId: string) => {
    setHighlightedSectionId(sectionId);
    switchTab('sections');
    setTimeout(() => {
      document.getElementById(`section-editor-${sectionId}`)?.scrollIntoView({ behavior: 'smooth' });
    }, 60);
  };

  const jumpToAsset = (assetId: string) => {
    setHighlightedAssetId(assetId);
    switchTab('media');
    setTimeout(() => {
      document.getElementById(`asset-card-${assetId}`)?.scrollIntoView({ behavior: 'smooth' });
    }, 60);
  };

  async function runAction(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      await loadWork();
    } catch (err) {
      if (err instanceof HeritageAdminApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      if (err instanceof HeritageAdminApiError && err.code === 'publication_blocked') {
        setPublishViolations(err.violations);
      }
      setError(formatAdminError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleAddSection() {
    if (!newSecCode.trim() || !newSecTitle.trim()) {
      setError('Vui lòng nhập mã mục (chữ in hoa/số) và tên hạng mục.');
      return;
    }
    await runAction(async () => {
      await patchAdminWorkDraft(workId, {
        sections: {
          add: [
            {
              sectionCode: newSecCode.trim().toUpperCase(),
              sectionType: newSecType,
              title: newSecTitle.trim(),
              sortOrder: flatSections.length + 1,
            },
          ],
        },
      });
      setNewSecCode('');
      setNewSecTitle('');
      setNotice('Đã thêm hạng mục mới vào bản nháp.');
    });
  }

  async function handleReorderSection(sec: AdminSectionNodeDto, direction: -1 | 1) {
    const siblings = flatSections.filter((s) => s.parent_id === sec.parent_id);
    const idx = siblings.findIndex((s) => s.id === sec.id);
    const swapIdx = idx + direction;
    if (swapIdx < 0 || swapIdx >= siblings.length) return;
    const other = siblings[swapIdx];
    await runAction(async () => {
      await patchAdminWorkDraft(workId, {
        sections: {
          reorder: [
            { id: sec.id, sortOrder: other.sort_order, parentId: sec.parent_id },
            { id: other.id, sortOrder: sec.sort_order, parentId: other.parent_id },
          ],
        },
      });
      setNotice(`Đã cập nhật thứ tự hạng mục "${sec.title}".`);
    });
  }

  async function handleDeleteSection(sec: AdminSectionNodeDto) {
    await runAction(async () => {
      await patchAdminWorkDraft(workId, {
        sections: { delete: [sec.id] },
      });
      setNotice(`Đã xóa hạng mục "${sec.title}".`);
    });
  }

  async function handleSaveNarrative(sectionId: string, language = 'vi') {
    const key = `${sectionId}:${language}`;
    const existing = detail?.narratives.find(
      (n) => n.section_id === sectionId && n.language === language,
    );
    const draft = narrativeDrafts[key] ?? {
      verifiedText: existing?.verified_text ?? '',
      citation: existing?.citation ?? '',
    };
    await runAction(async () => {
      await patchAdminWorkDraft(workId, {
        narratives: [
          {
            sectionId,
            language,
            verifiedText: draft.verifiedText.trim() || null,
            citation: draft.citation.trim() || null,
          },
        ],
      });
      setNotice('Đã lưu văn bản thuyết minh đã kiểm chứng.');
    });
  }

  async function handleSaveLink(linkId: string) {
    const existing = detail?.mediaLinks.find((l) => l.id === linkId);
    if (!existing) return;
    const draft = linkDrafts[linkId] ?? {
      role: existing.role,
      caption: existing.caption ?? '',
      sortOrder: existing.sort_order,
    };
    await runAction(async () => {
      await patchAdminWorkDraft(workId, {
        links: {
          update: [
            {
              id: linkId,
              role: draft.role,
              caption: draft.caption.trim().slice(0, 300) || null,
              sortOrder: draft.sortOrder,
            },
          ],
        },
      });
      setNotice('Đã cập nhật liên kết tư liệu.');
    });
  }

  async function handleRemoveLink(linkId: string) {
    await runAction(async () => {
      await patchAdminWorkDraft(workId, { links: { remove: [linkId] } });
      setNotice('Đã gỡ liên kết tư liệu khỏi hạng mục.');
    });
  }

  async function handleAddGeo() {
    const lat = Number(geoLat);
    const lng = Number(geoLng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !geoSource.trim()) {
      setError('Vui lòng nhập kinh độ, vĩ độ hợp lệ và nguồn đo đạc.');
      return;
    }
    await runAction(async () => {
      await patchAdminWorkDraft(workId, {
        geoFeatures: {
          add: [
            {
              geometry: { type: 'Point', coordinates: [lng, lat] },
              source: geoSource.trim(),
              precisionM: geoPrecision.trim() ? Number(geoPrecision) : null,
              verification: geoVerification,
              displayPermission: geoDisplay,
            },
          ],
        },
      });
      setGeoLat('');
      setGeoLng('');
      setGeoSource('');
      setGeoPrecision('');
      setNotice('Đã thêm tọa độ địa lý cho hồ sơ.');
    });
  }

  if (loading && !detail) {
    return (
      <div className="work-admin">
        <AdminNav current="/admin/cong-trinh" />
        <p>Đang tải hồ sơ công trình...</p>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="work-admin">
        <AdminNav current="/admin/cong-trinh" />
        <WorkAdminSubnav current="detail" />
        <div className="work-admin__alert work-admin__alert--error" role="alert">
          {error || 'Không tìm thấy hồ sơ công trình.'}
        </div>
        <Link to="/admin/cong-trinh" className="work-admin__btn">
          ← Về danh sách hồ sơ
        </Link>
      </div>
    );
  }

  const canOpenNewDraft = !openRev && canEdit;
  const canSubmit = openRev?.state === 'draft' && canEdit;
  const canWithdraw =
    openRev?.state === 'submitted' && canEdit && openRev.submitted_by === user?.id;
  const canStartReview = openRev?.state === 'submitted' && canApprove;
  const canDecideReview =
    openRev?.state === 'in_review' && canApprove && openRev.review_started_by === user?.id;
  const canPublishRev = openRev?.state === 'approved' && canPublish;
  const canUnpublish = Boolean(detail.work.publishedRevisionId) && canPublish;

  return (
    <div className="work-admin" data-testid="admin-work-detail-page">
      <AdminNav current="/admin/cong-trinh" />

      <header className="work-admin__header">
        <div>
          <h1 className="work-admin__title">
            {detail.work.title}{' '}
            <code style={{ fontSize: 'var(--text-sm)' }}>{detail.work.workCode}</code>
          </h1>
          <p className="work-admin__subtitle">
            Làng {detail.work.village.name}
            {detail.work.shortDescription ? ` · ${detail.work.shortDescription}` : ''}
          </p>
        </div>
        <div className="work-admin__row">
          {openRev && (
            <span className="work-admin__badge work-admin__badge--warn" data-testid="open-revision-badge">
              Phiên bản mở #{openRev.revision_no}: {REVISION_STATE_LABELS[openRev.state]}
            </span>
          )}
          {detail.publishedRevision && (
            <Link
              to={villageWorkPath(detail.work.village.slug, detail.work.id)}
              className="work-admin__btn work-admin__btn--secondary"
              data-testid="public-work-link"
            >
              Xem trang công khai (v#{detail.publishedRevision.revision_no})
            </Link>
          )}
        </div>
      </header>

      <WorkAdminSubnav current="detail" />

      {isLocked && (
        <div className="work-admin__alert work-admin__alert--warn" data-testid="revision-locked-banner">
          Phiên bản #{openRev!.revision_no} đang ở trạng thái{' '}
          <strong>{REVISION_STATE_LABELS[openRev!.state]}</strong> — chế độ biên tập nháp tạm khóa.
        </div>
      )}

      {error && (
        <div className="work-admin__alert work-admin__alert--error" role="alert" data-testid="work-admin-error">
          {error}
        </div>
      )}
      {notice && (
        <div className="work-admin__alert work-admin__alert--success" role="status" data-testid="work-admin-notice">
          {notice}
        </div>
      )}

      <WorkViolationsList
        violations={approveWarnings}
        tone="warn"
        title="Cảnh báo sau khi phê duyệt (cần hoàn thiện trước khi công bố)"
        onJumpToSection={jumpToSection}
        onJumpToAsset={jumpToAsset}
      />
      <WorkViolationsList
        violations={publishViolations}
        tone="error"
        title="Công bố bị chặn do chưa đạt điều kiện bắt buộc"
        onJumpToSection={jumpToSection}
        onJumpToAsset={jumpToAsset}
      />

      {/* Workflow Action Bar */}
      <section className="work-admin__card" data-testid="work-workflow-bar">
        <div className="work-admin__row">
          {canOpenNewDraft && (
            <button
              type="button"
              className="work-admin__btn work-admin__btn--primary"
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  await openNewDraftRevision(workId);
                  setPublishViolations([]);
                  setApproveWarnings([]);
                  setNotice('Đã mở phiên bản bản nháp mới.');
                })
              }
            >
              Mở bản nháp mới
            </button>
          )}

          {canSubmit && (
            <button
              type="button"
              className="work-admin__btn work-admin__btn--primary"
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  await submitWorkRevision(openRev!.id);
                  setNotice('Đã đóng băng bản chụp và gửi duyệt phiên bản.');
                })
              }
            >
              Gửi duyệt
            </button>
          )}

          {canWithdraw && (
            <button
              type="button"
              className="work-admin__btn"
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  await withdrawWorkRevision(openRev!.id);
                  setNotice('Đã rút lại phiên bản về trạng thái bản nháp.');
                })
              }
            >
              Rút lại về nháp
            </button>
          )}

          {canStartReview && (
            <button
              type="button"
              className="work-admin__btn work-admin__btn--primary"
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  await startReviewWorkRevision(openRev!.id);
                  setNotice('Đã nhận kiểm duyệt phiên bản.');
                })
              }
            >
              Nhận kiểm duyệt
            </button>
          )}

          {canPublishRev && (
            <button
              type="button"
              className="work-admin__btn work-admin__btn--primary"
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  setPublishViolations([]);
                  await publishWorkRevision(openRev!.id);
                  setApproveWarnings([]);
                  setNotice('Đã công bố hồ sơ công trình ra trang công khai.');
                })
              }
            >
              Công bố hồ sơ
            </button>
          )}

          {canUnpublish && (
            <button
              type="button"
              className="work-admin__btn work-admin__btn--danger"
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  await unpublishAdminWork(workId, 'Gỡ công bố từ trang quản trị');
                  setNotice('Đã gỡ công bố hồ sơ công trình.');
                })
              }
            >
              Gỡ công bố
            </button>
          )}
        </div>

        {canDecideReview && (
          <div style={{ marginTop: '1rem', paddingTop: '0.85rem', borderTop: '1px solid var(--color-outline-variant)' }}>
            <div className="work-admin__field" style={{ marginBottom: '0.65rem' }}>
              <label htmlFor="work-decision-reason">
                Ghi chú / Lý do quyết định (bắt buộc 3–2000 ký tự khi Trả lại hoặc Từ chối)
              </label>
              <textarea
                id="work-decision-reason"
                className="work-admin__textarea"
                value={decisionReason}
                onChange={(e) => setDecisionReason(e.target.value)}
                placeholder="Nhập nhận xét hoặc yêu cầu chỉnh sửa cụ thể..."
              />
            </div>
            <div className="work-admin__row">
              <button
                type="button"
                className="work-admin__btn work-admin__btn--secondary"
                disabled={busy}
                onClick={() =>
                  void runAction(async () => {
                    const res = await approveWorkRevision(openRev!.id, decisionReason.trim() || undefined);
                    setApproveWarnings(res.warnings ?? []);
                    setDecisionReason('');
                    setNotice('Đã phê duyệt phiên bản.');
                  })
                }
              >
                Phê duyệt
              </button>
              <button
                type="button"
                className="work-admin__btn"
                disabled={busy}
                onClick={() =>
                  void runAction(async () => {
                    await returnWorkRevision(openRev!.id, decisionReason);
                    setDecisionReason('');
                    setNotice('Đã trả lại phiên bản để biên tập viên chỉnh sửa.');
                  })
                }
              >
                Trả lại chỉnh sửa
              </button>
              <button
                type="button"
                className="work-admin__btn work-admin__btn--danger"
                disabled={busy}
                onClick={() =>
                  void runAction(async () => {
                    await rejectWorkRevision(openRev!.id, decisionReason);
                    setDecisionReason('');
                    setNotice('Đã từ chối phiên bản.');
                  })
                }
              >
                Từ chối
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Tabs */}
      <div className="work-admin__tabs" role="tablist" aria-label="Các mục biên tập hồ sơ">
        {(
          [
            ['sections', `Hạng mục & Thuyết minh (${flatSections.length})`],
            ['links', `Liên kết tư liệu (${detail.mediaLinks.length})`],
            ['geo', `Tọa độ địa lý (${detail.geoFeatures.length})`],
            ['media', 'Tư liệu & Bản quyền'],
            ['quality', 'Chất lượng & Lịch sử'],
          ] as Array<[EditorTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            className={
              activeTab === key
                ? 'work-admin__btn work-admin__btn--active'
                : 'work-admin__btn'
            }
            onClick={() => switchTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tab 1: Sections & Narratives */}
      {activeTab === 'sections' && (
        <div data-testid="work-sections-tab">
          {isDraftEditable && (
            <div className="work-admin__card">
              <h2 className="work-admin__card-title">Thêm hạng mục mới</h2>
              <div className="work-admin__grid-3">
                <div className="work-admin__field">
                  <label htmlFor="new-sec-code">Mã hạng mục (VD: CT_VINACH)</label>
                  <input
                    id="new-sec-code"
                    className="work-admin__input"
                    value={newSecCode}
                    onChange={(e) => setNewSecCode(e.target.value)}
                  />
                </div>
                <div className="work-admin__field">
                  <label htmlFor="new-sec-title">Tên hạng mục</label>
                  <input
                    id="new-sec-title"
                    className="work-admin__input"
                    value={newSecTitle}
                    onChange={(e) => setNewSecTitle(e.target.value)}
                  />
                </div>
                <div className="work-admin__field">
                  <label htmlFor="new-sec-type">Loại hạng mục</label>
                  <select
                    id="new-sec-type"
                    className="work-admin__select"
                    value={newSecType}
                    onChange={(e) => setNewSecType(e.target.value as WorkSectionType)}
                  >
                    {SECTION_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {SECTION_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div style={{ marginTop: '0.75rem' }}>
                <button
                  type="button"
                  className="work-admin__btn work-admin__btn--primary"
                  disabled={busy}
                  onClick={() => void handleAddSection()}
                >
                  + Thêm hạng mục
                </button>
              </div>
            </div>
          )}

          {flatSections.map((sec) => {
            const nar = detail.narratives.find(
              (n) => n.section_id === sec.id && n.language === 'vi',
            );
            const draftKey = `${sec.id}:vi`;
            const draft = narrativeDrafts[draftKey] ?? {
              verifiedText: nar?.verified_text ?? '',
              citation: nar?.citation ?? '',
            };
            const isHighlighted = highlightedSectionId === sec.id;

            return (
              <article
                key={sec.id}
                id={`section-editor-${sec.id}`}
                className="work-admin__card"
                data-testid={`section-editor-${sec.section_code}`}
                style={isHighlighted ? { borderColor: 'var(--color-primary)', borderWidth: 2 } : undefined}
              >
                <div className="work-admin__header" style={{ marginBottom: '0.65rem' }}>
                  <div>
                    <strong>{sec.title}</strong> · <code>{sec.section_code}</code> ·{' '}
                    <span className="work-admin__badge">
                      {SECTION_TYPE_LABELS[sec.section_type]}
                    </span>
                  </div>
                  {isDraftEditable && (
                    <div className="work-admin__row" style={{ gap: '0.35rem' }}>
                      <button
                        type="button"
                        className="work-admin__btn"
                        disabled={busy}
                        onClick={() => void handleReorderSection(sec, -1)}
                        aria-label={`Đưa ${sec.title} lên trên`}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="work-admin__btn"
                        disabled={busy}
                        onClick={() => void handleReorderSection(sec, 1)}
                        aria-label={`Đưa ${sec.title} xuống dưới`}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="work-admin__btn work-admin__btn--danger"
                        disabled={busy}
                        onClick={() => void handleDeleteSection(sec)}
                      >
                        Xóa mục
                      </button>
                    </div>
                  )}
                </div>

                {sec.survey_prompt && (
                  <p className="work-admin__subtitle" style={{ marginBottom: '0.75rem' }}>
                    <em>Câu hỏi khảo sát (không công bố):</em> {sec.survey_prompt}
                  </p>
                )}

                <div className="work-admin__grid-2">
                  <div className="work-admin__field">
                    <label>Văn bản gốc nhập từ nguồn (chỉ đọc)</label>
                    <div className="work-admin__readonly" data-testid={`original-text-${sec.section_code}`}>
                      {nar?.original_text || 'Chưa có văn bản gốc từ tệp nhập.'}
                    </div>
                  </div>
                  <div className="work-admin__field">
                    <label htmlFor={`verified-${sec.id}`}>
                      Văn bản thuyết minh đã kiểm chứng (hiển thị công khai)
                    </label>
                    <textarea
                      id={`verified-${sec.id}`}
                      className="work-admin__textarea"
                      value={draft.verifiedText}
                      disabled={!isDraftEditable || busy}
                      onChange={(e) =>
                        setNarrativeDrafts((prev) => ({
                          ...prev,
                          [draftKey]: { ...draft, verifiedText: e.target.value },
                        }))
                      }
                    />
                  </div>
                </div>

                <div className="work-admin__row" style={{ marginTop: '0.75rem' }}>
                  <div className="work-admin__field" style={{ flex: 1 }}>
                    <label htmlFor={`citation-${sec.id}`}>Nguồn trích dẫn</label>
                    <input
                      id={`citation-${sec.id}`}
                      className="work-admin__input"
                      value={draft.citation}
                      disabled={!isDraftEditable || busy}
                      placeholder="VD: Hồ sơ kiểm kê di tích Sở Văn hóa Hà Nội, 2024"
                      onChange={(e) =>
                        setNarrativeDrafts((prev) => ({
                          ...prev,
                          [draftKey]: { ...draft, citation: e.target.value },
                        }))
                      }
                    />
                  </div>
                  {isDraftEditable && (
                    <button
                      type="button"
                      className="work-admin__btn work-admin__btn--primary"
                      disabled={busy}
                      onClick={() => void handleSaveNarrative(sec.id, 'vi')}
                    >
                      Lưu thuyết minh
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Tab 2: Media Links */}
      {activeTab === 'links' && (
        <div className="work-admin__card" data-testid="work-links-tab">
          <h2 className="work-admin__card-title">Liên kết tư liệu theo hạng mục</h2>
          {detail.mediaLinks.length === 0 ? (
            <p className="work-admin__subtitle">Chưa có liên kết tư liệu nào.</p>
          ) : (
            <div className="work-admin__table-wrap">
              <table className="work-admin__table">
                <thead>
                  <tr>
                    <th>Mã tư liệu</th>
                    <th>Hạng mục</th>
                    <th>Vai trò</th>
                    <th>Chú thích (≤ 300 ký tự)</th>
                    <th>Thứ tự</th>
                    <th>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.mediaLinks.map((lnk) => {
                    const secTitle =
                      flatSections.find((s) => s.id === lnk.section_id)?.title ?? lnk.section_id;
                    const draft = linkDrafts[lnk.id] ?? {
                      role: lnk.role,
                      caption: lnk.caption ?? '',
                      sortOrder: lnk.sort_order,
                    };
                    return (
                      <tr key={lnk.id}>
                        <td>
                          <code>{lnk.asset_code}</code>
                          {lnk.source_cell && (
                            <div className="work-admin__subtitle">Ô {lnk.source_cell}</div>
                          )}
                        </td>
                        <td>{secTitle}</td>
                        <td>
                          <select
                            className="work-admin__select"
                            aria-label={`Vai trò liên kết ${lnk.asset_code}`}
                            value={draft.role}
                            disabled={!isDraftEditable || busy}
                            onChange={(e) =>
                              setLinkDrafts((prev) => ({
                                ...prev,
                                [lnk.id]: { ...draft, role: e.target.value as WorkMediaLinkRole },
                              }))
                            }
                          >
                            {MEDIA_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {MEDIA_ROLE_LABELS[r]}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input
                            className="work-admin__input"
                            maxLength={300}
                            aria-label={`Chú thích cho ${lnk.asset_code}`}
                            value={draft.caption}
                            disabled={!isDraftEditable || busy}
                            onChange={(e) =>
                              setLinkDrafts((prev) => ({
                                ...prev,
                                [lnk.id]: { ...draft, caption: e.target.value },
                              }))
                            }
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            className="work-admin__input"
                            style={{ width: 78 }}
                            value={draft.sortOrder}
                            disabled={!isDraftEditable || busy}
                            onChange={(e) =>
                              setLinkDrafts((prev) => ({
                                ...prev,
                                [lnk.id]: { ...draft, sortOrder: Number(e.target.value) || 0 },
                              }))
                            }
                          />
                        </td>
                        <td>
                          {isDraftEditable ? (
                            <div className="work-admin__row" style={{ gap: '0.35rem' }}>
                              <button
                                type="button"
                                className="work-admin__btn work-admin__btn--primary"
                                disabled={busy}
                                onClick={() => void handleSaveLink(lnk.id)}
                              >
                                Lưu
                              </button>
                              <button
                                type="button"
                                className="work-admin__btn work-admin__btn--danger"
                                disabled={busy}
                                onClick={() => void handleRemoveLink(lnk.id)}
                              >
                                Gỡ
                              </button>
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Geo Features */}
      {activeTab === 'geo' && (
        <div data-testid="work-geo-tab">
          {isDraftEditable && (
            <div className="work-admin__card">
              <h2 className="work-admin__card-title">Thêm tọa độ địa lý (WGS84)</h2>
              <div className="work-admin__grid-3">
                <div className="work-admin__field">
                  <label htmlFor="geo-lat">Vĩ độ (Lat)</label>
                  <input
                    id="geo-lat"
                    className="work-admin__input"
                    placeholder="20.9315"
                    value={geoLat}
                    onChange={(e) => setGeoLat(e.target.value)}
                  />
                </div>
                <div className="work-admin__field">
                  <label htmlFor="geo-lng">Kinh độ (Lng)</label>
                  <input
                    id="geo-lng"
                    className="work-admin__input"
                    placeholder="105.7885"
                    value={geoLng}
                    onChange={(e) => setGeoLng(e.target.value)}
                  />
                </div>
                <div className="work-admin__field">
                  <label htmlFor="geo-source">Nguồn đo đạc</label>
                  <input
                    id="geo-source"
                    className="work-admin__input"
                    placeholder="VD: Đo GPS thực địa 2026"
                    value={geoSource}
                    onChange={(e) => setGeoSource(e.target.value)}
                  />
                </div>
                <div className="work-admin__field">
                  <label htmlFor="geo-prec">Sai số (m, tuỳ chọn)</label>
                  <input
                    id="geo-prec"
                    className="work-admin__input"
                    placeholder="2.5"
                    value={geoPrecision}
                    onChange={(e) => setGeoPrecision(e.target.value)}
                  />
                </div>
                <div className="work-admin__field">
                  <label htmlFor="geo-ver">Xác minh tọa độ</label>
                  <select
                    id="geo-ver"
                    className="work-admin__select"
                    value={geoVerification}
                    onChange={(e) => setGeoVerification(e.target.value as GeoVerification)}
                  >
                    <option value="verified">Đã xác minh</option>
                    <option value="unverified">Chưa xác minh</option>
                  </select>
                </div>
                <div className="work-admin__field">
                  <label htmlFor="geo-disp">Quyền hiển thị bản đồ</label>
                  <select
                    id="geo-disp"
                    className="work-admin__select"
                    value={geoDisplay}
                    onChange={(e) => setGeoDisplay(e.target.value as GeoDisplayPermission)}
                  >
                    <option value="public">Công khai</option>
                    <option value="restricted">Hạn chế nội bộ</option>
                    <option value="hidden">Ẩn</option>
                  </select>
                </div>
              </div>
              <div style={{ marginTop: '0.75rem' }}>
                <button
                  type="button"
                  className="work-admin__btn work-admin__btn--primary"
                  disabled={busy}
                  onClick={() => void handleAddGeo()}
                >
                  + Thêm tọa độ
                </button>
              </div>
            </div>
          )}

          <div className="work-admin__card">
            <h2 className="work-admin__card-title">Danh sách tọa độ của công trình</h2>
            {detail.geoFeatures.length === 0 ? (
              <p className="work-admin__subtitle">Chưa có tọa độ nào được ghi nhận.</p>
            ) : (
              <div className="work-admin__table-wrap">
                <table className="work-admin__table">
                  <thead>
                    <tr>
                      <th>Hình học</th>
                      <th>Nguồn</th>
                      <th>Độ chính xác</th>
                      <th>Xác minh</th>
                      <th>Hiển thị</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.geoFeatures.map((g) => (
                      <tr key={g.id}>
                        <td>
                          <code>
                            {g.geometry.type === 'Point'
                              ? `${g.geometry.coordinates[1]}, ${g.geometry.coordinates[0]}`
                              : 'Polygon'}
                          </code>
                        </td>
                        <td>{g.source}</td>
                        <td>{g.precision_m != null ? `${g.precision_m} m` : '—'}</td>
                        <td>
                          <span className="work-admin__badge">{g.verification}</span>
                        </td>
                        <td>
                          <span className="work-admin__badge">{g.display_permission}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 4: Media Assets & Rights */}
      {activeTab === 'media' && (
        <WorkMediaTab
          mediaLinks={detail.mediaLinks}
          highlightedAssetId={highlightedAssetId}
          onRefresh={loadWork}
          onUnauthorized={onUnauthorized}
        />
      )}

      {/* Tab 5: Quality & Revision History */}
      {activeTab === 'quality' && (
        <div>
          <WorkQualityPanel
            quality={quality}
            loading={loading}
            onJumpToSection={jumpToSection}
            onJumpToAsset={jumpToAsset}
          />

          <section className="work-admin__card" data-testid="work-revisions-history">
            <h2 className="work-admin__card-title">Lịch sử phiên bản biên tập &amp; công bố</h2>
            <div className="work-admin__table-wrap">
              <table className="work-admin__table">
                <thead>
                  <tr>
                    <th>Phiên bản</th>
                    <th>Trạng thái</th>
                    <th>Gửi duyệt</th>
                    <th>Nhận duyệt</th>
                    <th>Quyết định / Lý do</th>
                    <th>Công bố</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.revisions.map((rev) => (
                    <tr key={rev.id}>
                      <td>#{rev.revision_no}</td>
                      <td>
                        <span className="work-admin__badge">
                          {REVISION_STATE_LABELS[rev.state]}
                        </span>
                      </td>
                      <td>{rev.submitted_at ? new Date(rev.submitted_at).toLocaleString('vi-VN') : '—'}</td>
                      <td>
                        {rev.review_started_at
                          ? new Date(rev.review_started_at).toLocaleString('vi-VN')
                          : '—'}
                      </td>
                      <td>{rev.decision_reason || '—'}</td>
                      <td>
                        {rev.published_at ? new Date(rev.published_at).toLocaleString('vi-VN') : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
