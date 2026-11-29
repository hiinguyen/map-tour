import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { AdminNav } from '../components/AdminNav';
import { ResourceMediaSection } from '../components/resources/AuthenticatedResourceMedia';
import { DuplicateWarningsPanel } from '../components/resources/DuplicateWarningsPanel';
import { ResourceAdminGate } from '../components/resources/ResourceAdminGate';
import {
  ResourceAttributesSection,
  serializeResourceAttributes,
} from '../components/resources/ResourceAttributesSection';
import { GeoPointPicker } from '../components/survey/GeoPointPicker';
import { ResourceCategoryPickerDialog } from '../components/survey/ResourceCategoryPickerDialog';
import { useAuth } from '../context/AuthContext';
import { fetchSites } from '../lib/api';
import {
  deleteResourceMedia,
  formatResourceErrorMessage,
  getResource,
  isRevisionConflictError,
  isUnauthorizedError,
  LINKED_ENTITY_TYPE_LABELS,
  linkSurveyToResource,
  listResourceEvents,
  patchResource,
  RESOURCE_EVENT_ACTION_LABELS,
  RESOURCE_GROUP_LABELS,
  RESOURCE_NATURE_LABELS,
  RESOURCE_SOURCE_TYPE_LABELS,
  RESOURCE_STATUS_LABELS,
  setResourceCategories,
  setResourceCover,
  transitionResourceStatus,
  unlinkSurveyFromResource,
  uploadResourceMedia,
  type OverridableField,
  type ResourceDetailDto,
  type ResourceEventDto,
  type ResourceStatusAction,
} from '../lib/resourceApi';
import { fetchResourceCategories, fetchSurveyForms, fetchSurveys, SurveyApiError } from '../lib/surveyApi';
import type {
  FormDef,
  FormKey,
  GeoPointValue,
  ResourceCategoryNode,
  SurveySummaryDto,
} from '../lib/surveyTypes';
import { ADMIN_STATUS_LABELS } from './AdminSurveyListPage';

const DETAIL_SECTION_INDEX = [
  { id: 'sec-status', label: 'Trạng thái' },
  { id: 'sec-general', label: 'Thông tin chung' },
  { id: 'sec-position', label: 'Vị trí' },
  { id: 'sec-categories', label: 'Danh mục' },
  { id: 'sec-attributes', label: 'Thông tin chuyên ngành' },
  { id: 'sec-media', label: 'Ảnh và minh chứng' },
  { id: 'sec-surveys', label: 'Hồ sơ khảo sát' },
  { id: 'sec-source', label: 'Nguồn' },
  { id: 'sec-duplicates', label: 'Cảnh báo trùng' },
  { id: 'sec-events', label: 'Lịch sử' },
] as const;

const DATE_TIME_VN = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function formatVnDateTime(iso: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  return Number.isNaN(dt.getTime()) ? iso : DATE_TIME_VN.format(dt);
}

function formatEventNote(ev: ResourceEventDto): string | null {
  const parts: string[] = [];
  if (ev.action === 'status_changed' || ev.action === 'archived' || ev.action === 'restored') {
    const beforeStatus = typeof ev.before?.status === 'string' ? ev.before.status : null;
    const afterStatus = typeof ev.after?.status === 'string' ? ev.after.status : null;
    if (beforeStatus && afterStatus && beforeStatus !== afterStatus) {
      const fromLabel =
        RESOURCE_STATUS_LABELS[beforeStatus as keyof typeof RESOURCE_STATUS_LABELS] ?? beforeStatus;
      const toLabel =
        RESOURCE_STATUS_LABELS[afterStatus as keyof typeof RESOURCE_STATUS_LABELS] ?? afterStatus;
      parts.push(`${fromLabel} → ${toLabel}`);
    }
  }
  if (ev.note) {
    let cleaned = ev.note;
    for (const [key, label] of Object.entries(LINKED_ENTITY_TYPE_LABELS)) {
      cleaned = cleaned.replace(new RegExp(`\\(${key}\\)`, 'g'), `(${label})`);
    }
    parts.push(cleaned);
  }
  return parts.length > 0 ? parts.join(' — ') : null;
}

function isGeoPointValue(val: unknown): val is GeoPointValue {
  return (
    typeof val === 'object' &&
    val !== null &&
    !Array.isArray(val) &&
    typeof (val as GeoPointValue).lat === 'number' &&
    typeof (val as GeoPointValue).lng === 'number'
  );
}

export function AdminResourceDetailPage() {
  return (
    <ResourceAdminGate title="Chi tiết tài nguyên du lịch" requiredPermission="resource.V">
      {({ onUnauthorized }) => <AdminResourceDetailContent onUnauthorized={onUnauthorized} />}
    </ResourceAdminGate>
  );
}

function AdminResourceDetailContent({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { hasPermission } = useAuth();
  const canUpdateResource = hasPermission('resource.U');
  const canApproveResource = hasPermission('resource.A');
  const { resourceId } = useParams<{ resourceId: string }>();
  const location = useLocation();

  const [resource, setResource] = useState<ResourceDetailDto | null>(null);
  const [events, setEvents] = useState<ResourceEventDto[]>([]);
  const [forms, setForms] = useState<FormDef[]>([]);
  const [catalogue, setCatalogue] = useState<ResourceCategoryNode[]>([]);
  const [suggestions, setSuggestions] = useState<Record<FormKey, string[]> | null>(null);
  const [villageSurveys, setVillageSurveys] = useState<SurveySummaryDto[]>([]);
  const [defaultMapCenter, setDefaultMapCenter] = useState<GeoPointValue | undefined>(undefined);

  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [revisionConflict, setRevisionConflict] = useState(false);
  const [toast, setToast] = useState<string | null>(() => {
    const state = location.state as { toast?: string } | null;
    return state?.toast ?? null;
  });

  // Editable form states
  const [nameInput, setNameInput] = useState('');
  const [shortDescInput, setShortDescInput] = useState('');
  const [descInput, setDescInput] = useState('');
  const [addressInput, setAddressInput] = useState('');
  const [positionInput, setPositionInput] = useState<GeoPointValue | undefined>(undefined);
  const [attrValues, setAttrValues] = useState<Record<string, unknown>>({});
  const [attrFieldErrors, setAttrFieldErrors] = useState<Record<string, string>>({});
  const [sourceNameInput, setSourceNameInput] = useState('');
  const [externalRefInput, setExternalRefInput] = useState('');
  const [sourceNoteInput, setSourceNoteInput] = useState('');

  // Busy flags & dialogs
  const [isSavingGeneral, setIsSavingGeneral] = useState(false);
  const [isSavingPosition, setIsSavingPosition] = useState(false);
  const [isSavingAttributes, setIsSavingAttributes] = useState(false);
  const [isSavingSource, setIsSavingSource] = useState(false);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [isMediaBusy, setIsMediaBusy] = useState(false);

  // Category picker dialog
  const [catDialogOpen, setCatDialogOpen] = useState(false);
  const [isSavingCategories, setIsSavingCategories] = useState(false);
  const [catDialogError, setCatDialogError] = useState<string | null>(null);

  // Archive dialog
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);
  const [archiveReasonInput, setArchiveReasonInput] = useState('');
  const [archiveDialogError, setArchiveDialogError] = useState<string | null>(null);

  // Survey linking
  const [selectedSurveyId, setSelectedSurveyId] = useState('');
  const [isLinkingSurvey, setIsLinkingSurvey] = useState(false);
  const [surveyLinkError, setSurveyLinkError] = useState<string | null>(null);

  const syncFormFromResource = useCallback((data: ResourceDetailDto) => {
    setNameInput(data.name ?? '');
    setShortDescInput(data.shortDescription ?? '');
    setDescInput(data.description ?? '');
    setAddressInput(data.addressText ?? '');
    setPositionInput(
      data.positionLat !== null && data.positionLng !== null
        ? { lat: data.positionLat, lng: data.positionLng }
        : undefined,
    );
    setAttrValues(data.attributes ?? {});
    setAttrFieldErrors({});
    setSourceNameInput(data.sourceName ?? '');
    setExternalRefInput(data.externalRef ?? '');
    setSourceNoteInput(data.sourceNote ?? '');
  }, []);

  const refreshEvents = useCallback(
    async (id: string) => {
      try {
        const list = await listResourceEvents(id);
        setEvents(list);
      } catch {
        // Non-blocking
      }
    },
    [],
  );

  const loadAll = useCallback(async () => {
    if (!resourceId) return;
    setIsLoading(true);
    setLoadError(null);
    setRevisionConflict(false);
    try {
      const [detail, eventList, loadedForms, catCatalogue] = await Promise.all([
        getResource(resourceId),
        listResourceEvents(resourceId),
        fetchSurveyForms(),
        fetchResourceCategories(),
      ]);
      setResource(detail);
      syncFormFromResource(detail);
      setEvents(eventList);
      setForms(loadedForms);
      setCatalogue(catCatalogue.categories);
      setSuggestions(catCatalogue.suggestions);

      // Load same-village surveys & default map center asynchronously
      void fetchSurveys({ villageId: detail.villageId })
        .then((list) => setVillageSurveys(list))
        .catch(() => setVillageSurveys([]));

      if (detail.villageSlug) {
        void fetchSites(detail.villageSlug)
          .then((sites) => {
            if (sites.length > 0) {
              const [lat, lng] = sites[0].position;
              if (Number.isFinite(lat) && Number.isFinite(lng)) {
                setDefaultMapCenter({ lat, lng });
              }
            }
          })
          .catch(() => {});
      }
    } catch (error) {
      if (isUnauthorizedError(error)) {
        onUnauthorized();
        return;
      }
      setLoadError(formatResourceErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  }, [resourceId, syncFormFromResource, onUnauthorized]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function handleMutationError(error: unknown, fallbackSetter?: (msg: string) => void) {
    if (isUnauthorizedError(error)) {
      onUnauthorized();
      return;
    }
    if (isRevisionConflictError(error) && error instanceof SurveyApiError && error.code === 'revision_conflict') {
      setRevisionConflict(true);
    }
    const msg = formatResourceErrorMessage(error);
    if (fallbackSetter) {
      fallbackSetter(msg);
    } else {
      setActionError(msg);
    }
  }

  function applyUpdatedResource(updated: ResourceDetailDto, successMessage: string) {
    setResource(updated);
    syncFormFromResource(updated);
    setActionError(null);
    setRevisionConflict(false);
    setToast(successMessage);
    void refreshEvents(updated.id);
  }

  const groupForm = useMemo(() => {
    if (!resource || resource.resourceGroup === 'tu_nhien') return null;
    return forms.find((f) => f.key === resource.resourceGroup) ?? null;
  }, [forms, resource]);

  const categoryByCode = useMemo(
    () => new Map<string, ResourceCategoryNode>(catalogue.map((n) => [n.code, n])),
    [catalogue],
  );

  // Surveys in same village not yet linked; sort approved first so valid choices appear at top
  const linkableSurveyOptions = useMemo(() => {
    if (!resource) return [];
    const linkedSet = new Set(resource.linkedSurveys.map((s) => s.id));
    return villageSurveys
      .filter((s) => !linkedSet.has(s.id))
      .sort((a, b) => {
        const aApproved = a.status === 'approved' ? 0 : 1;
        const bApproved = b.status === 'approved' ? 0 : 1;
        if (aApproved !== bApproved) return aApproved - bApproved;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }, [resource, villageSurveys]);

  if (isLoading) {
    return (
      <div className="admin-import survey-page res-page">
        <header className="admin-import__header">
          <h1>Chi tiết tài nguyên du lịch</h1>
          <AdminNav current="/admin/resources" />
        </header>
        <p style={{ marginTop: '1.25rem' }}>Đang tải hồ sơ tài nguyên...</p>
      </div>
    );
  }

  if (loadError || !resource) {
    return (
      <div className="admin-import survey-page res-page">
        <header className="admin-import__header">
          <h1>Chi tiết tài nguyên du lịch</h1>
          <AdminNav current="/admin/resources" />
        </header>
        <div className="survey-banner survey-banner--error" role="alert" style={{ marginTop: '1.25rem' }}>
          <span>{loadError ?? 'Không tìm thấy tài nguyên du lịch.'}</span>
        </div>
        <div style={{ marginTop: '1rem' }}>
          <Link to="/admin/resources" className="res-secondary-link">
            Quay lại danh sách tài nguyên
          </Link>
        </div>
      </div>
    );
  }

  const isArchived = resource.status === 'archived';
  const isLinked = resource.linkedEntity !== null;
  const overridesSet = new Set<OverridableField>(resource.overrides);

  // --- General info save ---
  async function handleSaveGeneral() {
    if (!resource || isArchived) return;
    setIsSavingGeneral(true);
    setActionError(null);
    try {
      const payload: Parameters<typeof patchResource>[1] = { revision: resource.revision };
      if (nameInput.trim() !== (resource.name ?? '')) {
        payload.name = nameInput.trim();
      }
      if (shortDescInput.trim() !== (resource.shortDescription ?? '')) {
        payload.shortDescription = shortDescInput.trim() || null;
      }
      if (descInput.trim() !== (resource.description ?? '')) {
        payload.description = descInput.trim() || null;
      }
      if (addressInput.trim() !== (resource.addressText ?? '')) {
        payload.addressText = addressInput.trim() || null;
      }

      if (Object.keys(payload).length === 1) {
        setToast('Không có thay đổi mới ở thông tin chung.');
        setIsSavingGeneral(false);
        return;
      }

      const wasVerified = resource.status === 'verified';
      const updated = await patchResource(resource.id, payload);
      applyUpdatedResource(
        updated,
        wasVerified && updated.status === 'pending_review'
          ? 'Đã lưu thông tin chung. Hồ sơ đã tự chuyển về trạng thái Chờ kiểm tra.'
          : 'Đã lưu thông tin chung.',
      );
    } catch (error) {
      handleMutationError(error);
    } finally {
      setIsSavingGeneral(false);
    }
  }

  // --- Clear single override back to linked entity value ---
  async function handleClearOverride(field: OverridableField) {
    if (!resource || !isLinked || isArchived) return;
    setActionError(null);
    try {
      const updated = await patchResource(resource.id, {
        revision: resource.revision,
        clear: [field],
      });
      applyUpdatedResource(updated, 'Đã khôi phục trường về giá trị của dữ liệu gốc.');
    } catch (error) {
      handleMutationError(error);
    }
  }

  // --- Save position ---
  async function handleSavePosition() {
    if (!resource || isArchived) return;
    setIsSavingPosition(true);
    setActionError(null);
    try {
      const updated = await patchResource(resource.id, {
        revision: resource.revision,
        positionLat: positionInput?.lat ?? null,
        positionLng: positionInput?.lng ?? null,
      });
      applyUpdatedResource(updated, 'Đã lưu vị trí trên bản đồ.');
    } catch (error) {
      handleMutationError(error);
    } finally {
      setIsSavingPosition(false);
    }
  }

  // --- Save specialized attributes ---
  async function handleSaveAttributes() {
    if (!resource || isArchived || resource.resourceGroup === 'tu_nhien') return;
    setIsSavingAttributes(true);
    setActionError(null);
    setAttrFieldErrors({});
    try {
      const serialized = serializeResourceAttributes(groupForm, attrValues);
      const updated = await patchResource(resource.id, {
        revision: resource.revision,
        attributes: serialized,
      });
      applyUpdatedResource(updated, 'Đã lưu thông tin chuyên ngành.');
    } catch (error) {
      if (error instanceof SurveyApiError && error.errors && error.errors.length > 0) {
        const nextErrs: Record<string, string> = {};
        for (const e of error.errors) {
          nextErrs[e.field] = e.message;
        }
        setAttrFieldErrors(nextErrs);
      }
      handleMutationError(error);
    } finally {
      setIsSavingAttributes(false);
    }
  }

  // --- Save source provenance ---
  async function handleSaveSource() {
    if (!resource || isArchived) return;
    setIsSavingSource(true);
    setActionError(null);
    try {
      const updated = await patchResource(resource.id, {
        revision: resource.revision,
        sourceName: sourceNameInput.trim() || null,
        externalRef: externalRefInput.trim() || null,
        sourceNote: sourceNoteInput.trim() || null,
      });
      applyUpdatedResource(updated, 'Đã lưu thông tin nguồn dữ liệu.');
    } catch (error) {
      handleMutationError(error);
    } finally {
      setIsSavingSource(false);
    }
  }

  // --- Status transitions ---
  async function handleStatusAction(action: ResourceStatusAction, reason?: string) {
    if (!resource) return;
    setIsTransitioning(true);
    setActionError(null);
    try {
      const updated = await transitionResourceStatus(resource.id, {
        action,
        reason,
        revision: resource.revision,
      });
      setArchiveDialogOpen(false);
      setArchiveReasonInput('');
      setArchiveDialogError(null);
      const actionMsg: Record<ResourceStatusAction, string> = {
        submit: 'Đã chuyển tài nguyên sang trạng thái Chờ kiểm tra.',
        return: 'Đã trả tài nguyên về trạng thái Hồ sơ mới.',
        verify: 'Đã xác minh tài nguyên thành công.',
        archive: 'Đã chuyển tài nguyên vào trạng thái Lưu trữ.',
        restore: `Đã khôi phục tài nguyên về trạng thái ${RESOURCE_STATUS_LABELS[updated.status]}.`,
      };
      applyUpdatedResource(updated, actionMsg[action]);
    } catch (error) {
      if (action === 'archive') {
        handleMutationError(error, setArchiveDialogError);
      } else {
        handleMutationError(error);
      }
    } finally {
      setIsTransitioning(false);
    }
  }

  // --- Categories save ---
  async function handleSaveCategories(selection: { primary: string | null; secondary: string[] }) {
    if (!resource) return;
    setIsSavingCategories(true);
    setCatDialogError(null);
    try {
      const updated = await setResourceCategories(resource.id, {
        primary: selection.primary,
        secondary: selection.secondary,
        revision: resource.revision,
      });
      setCatDialogOpen(false);
      applyUpdatedResource(updated, 'Đã cập nhật danh mục tài nguyên.');
    } catch (error) {
      handleMutationError(error, setCatDialogError);
    } finally {
      setIsSavingCategories(false);
    }
  }

  // --- Media actions ---
  async function handleUploadMedia(file: File, caption: string) {
    if (!resource) return;
    setIsMediaBusy(true);
    setActionError(null);
    try {
      await uploadResourceMedia(resource.id, file, { caption, revision: resource.revision });
      const refreshed = await getResource(resource.id);
      applyUpdatedResource(refreshed, 'Đã tải lên tệp minh chứng.');
    } catch (error) {
      handleMutationError(error);
      throw error;
    } finally {
      setIsMediaBusy(false);
    }
  }

  async function handleSetCover(mediaId: string | null) {
    if (!resource) return;
    setIsMediaBusy(true);
    setActionError(null);
    try {
      const updated = await setResourceCover(resource.id, mediaId, resource.revision);
      applyUpdatedResource(
        updated,
        mediaId ? 'Đã đặt làm ảnh đại diện.' : 'Đã bỏ chọn ảnh đại diện.',
      );
    } catch (error) {
      handleMutationError(error);
    } finally {
      setIsMediaBusy(false);
    }
  }

  async function handleDeleteMedia(mediaId: string) {
    if (!resource) return;
    setIsMediaBusy(true);
    setActionError(null);
    try {
      await deleteResourceMedia(resource.id, mediaId, resource.revision);
      const refreshed = await getResource(resource.id);
      applyUpdatedResource(refreshed, 'Đã xoá tệp minh chứng.');
    } catch (error) {
      handleMutationError(error);
    } finally {
      setIsMediaBusy(false);
    }
  }

  // --- Survey link/unlink ---
  async function handleLinkSurvey() {
    if (!resource || !selectedSurveyId) return;
    setIsLinkingSurvey(true);
    setSurveyLinkError(null);
    try {
      const updated = await linkSurveyToResource(resource.id, {
        surveyRecordId: selectedSurveyId,
        revision: resource.revision,
      });
      setSelectedSurveyId('');
      applyUpdatedResource(updated, 'Đã liên kết hồ sơ khảo sát với tài nguyên.');
    } catch (error) {
      handleMutationError(error, setSurveyLinkError);
    } finally {
      setIsLinkingSurvey(false);
    }
  }

  async function handleUnlinkSurvey(surveyId: string) {
    if (!resource) return;
    setIsLinkingSurvey(true);
    setSurveyLinkError(null);
    try {
      const updated = await unlinkSurveyFromResource(resource.id, surveyId, resource.revision);
      applyUpdatedResource(updated, 'Đã gỡ liên kết hồ sơ khảo sát.');
    } catch (error) {
      handleMutationError(error, setSurveyLinkError);
    } finally {
      setIsLinkingSurvey(false);
    }
  }

  function renderOverrideIndicator(field: OverridableField) {
    if (!isLinked) return null;
    const isOverridden = overridesSet.has(field);
    return (
      <span className="res-field__label-meta">
        <span className={`res-badge ${isOverridden ? 'res-badge--override' : 'res-badge--origin'}`}>
          {isOverridden ? 'Đã chỉnh riêng' : 'Theo dữ liệu gốc'}
        </span>
        {isOverridden && !isArchived && (
          <button
            type="button"
            className="res-reset-btn"
            onClick={() => void handleClearOverride(field)}
          >
            Dùng lại dữ liệu gốc
          </button>
        )}
      </span>
    );
  }

  const suggestedCodesForGroup =
    suggestions && resource.resourceGroup !== 'tu_nhien'
      ? (suggestions[resource.resourceGroup] ?? [])
      : [];

  return (
    <div className="admin-import survey-page res-page">
      <header className="admin-import__header">
        <div className="res-breadcrumb">
          <Link to="/admin/resources">Quản lý tài nguyên</Link>
          <span aria-hidden="true">/</span>
          <span>{resource.code}</span>
        </div>
        <AdminNav current="/admin/resources" />

        <div className="res-detail-header">
          <div className="res-detail-header__main">
            <div className="res-detail-header__badges">
              <span className="res-badge res-badge--code">{resource.code}</span>
              <span className={`res-badge res-badge--${resource.status}`} data-testid="resource-status-badge">
                {RESOURCE_STATUS_LABELS[resource.status]}
              </span>
              <span className={`res-badge res-badge--${resource.nature}`}>
                {RESOURCE_NATURE_LABELS[resource.nature]}
              </span>
              {resource.linkedEntity && (
                <span className="res-badge res-badge--origin">
                  Liên kết: {LINKED_ENTITY_TYPE_LABELS[resource.linkedEntity.type]}
                </span>
              )}
            </div>
            <h1 className="res-detail-header__title" data-testid="resource-detail-title">
              {resource.name}
            </h1>
            <p className="res-detail-header__sub">
              {resource.villageName} · {RESOURCE_GROUP_LABELS[resource.resourceGroup]} · Cập nhật:{' '}
              {formatVnDateTime(resource.updatedAt)}
            </p>
          </div>
          <Link to="/admin/resources" className="res-secondary-link">
            ← Quay lại danh sách
          </Link>
        </div>
      </header>

      <div className="res-detail-layout">
        <nav className="res-section-toc" aria-label="Mục lục hồ sơ" data-testid="resource-section-toc">
          <p className="res-section-toc__heading">Mục lục hồ sơ</p>
          <ul className="res-section-toc__list">
            {DETAIL_SECTION_INDEX.map((item) => (
              <li key={item.id} className="res-section-toc__item">
                <a href={`#${item.id}`} className="res-section-toc__link">
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="res-detail-sections">
        {toast && (
          <div className="survey-banner survey-banner--success" role="status" data-testid="resource-toast">
            <span>{toast}</span>
          </div>
        )}

        {revisionConflict && (
          <div
            className="survey-banner survey-banner--error res-conflict-banner"
            role="alert"
            data-testid="revision-conflict-banner"
          >
            <span>
              Hồ sơ tài nguyên đã được thay đổi ở một phiên làm việc khác. Vui lòng tải lại dữ liệu mới nhất trước khi
              lưu tiếp.
            </span>
            <button type="button" className="admin-btn--primary" onClick={() => void loadAll()}>
              Tải lại dữ liệu mới nhất
            </button>
          </div>
        )}

        {actionError && !revisionConflict && (
          <div className="survey-banner survey-banner--error" role="alert" data-testid="resource-error-banner">
            <span>{actionError}</span>
          </div>
        )}

        {/* 1. Trạng thái & Vòng đời */}
        <section id="sec-status" className="res-section" data-testid="resource-status-section">
          <div className="res-section__head">
            <h2 className="res-section__title">Trạng thái hồ sơ</h2>
          </div>

          <div className="res-status-bar">
            <div className="res-status-bar__info">
              <span>Trạng thái hiện tại:</span>
              <span className={`res-badge res-badge--${resource.status}`}>
                {RESOURCE_STATUS_LABELS[resource.status]}
              </span>
              {resource.status === 'verified' && (
                <span className="res-field__hint">
                  (Chỉnh sửa nội dung khi đã xác minh sẽ đưa hồ sơ về Chờ kiểm tra.)
                </span>
              )}
              {isArchived && resource.archiveReason && (
                <span className="res-field__hint">Lý do lưu trữ: {resource.archiveReason}</span>
              )}
            </div>

            <div className="res-status-bar__actions">
              {resource.status === 'draft' && (
                <>
                  {canUpdateResource && (
                    <button
                      type="button"
                      className="admin-btn--primary"
                      disabled={isTransitioning}
                      onClick={() => void handleStatusAction('submit')}
                    >
                      Gửi kiểm tra
                    </button>
                  )}
                  {canApproveResource && (
                    <button
                      type="button"
                      className="admin-btn--danger"
                      disabled={isTransitioning}
                      onClick={() => {
                        setArchiveDialogError(null);
                        setArchiveReasonInput('');
                        setArchiveDialogOpen(true);
                      }}
                    >
                      Lưu trữ
                    </button>
                  )}
                </>
              )}

              {resource.status === 'pending_review' && canApproveResource && (
                <>
                  <button
                    type="button"
                    className="admin-btn--primary"
                    disabled={isTransitioning}
                    onClick={() => void handleStatusAction('verify')}
                  >
                    Xác minh
                  </button>
                  <button
                    type="button"
                    disabled={isTransitioning}
                    onClick={() => void handleStatusAction('return')}
                  >
                    Trả lại hồ sơ mới
                  </button>
                  <button
                    type="button"
                    className="admin-btn--danger"
                    disabled={isTransitioning}
                    onClick={() => {
                      setArchiveDialogError(null);
                      setArchiveReasonInput('');
                      setArchiveDialogOpen(true);
                    }}
                  >
                    Lưu trữ
                  </button>
                </>
              )}

              {resource.status === 'verified' && canApproveResource && (
                <button
                  type="button"
                  className="admin-btn--danger"
                  disabled={isTransitioning}
                  onClick={() => {
                    setArchiveDialogError(null);
                    setArchiveReasonInput('');
                    setArchiveDialogOpen(true);
                  }}
                >
                  Lưu trữ
                </button>
              )}

              {resource.status === 'archived' && canApproveResource && (
                <button
                  type="button"
                  className="admin-btn--primary"
                  disabled={isTransitioning}
                  onClick={() => void handleStatusAction('restore')}
                >
                  Khôi phục
                </button>
              )}
            </div>
          </div>
        </section>

        {/* 2. Thông tin chung */}
        <section id="sec-general" className="res-section" data-testid="resource-general-section">
          <div className="res-section__head">
            <h2 className="res-section__title">Thông tin chung</h2>
          </div>

          {resource.linkedEntity && (
            <div className="res-info-box" style={{ marginBottom: '0.85rem' }}>
              Đang liên kết tới dữ liệu gốc:{' '}
              <strong>
                {LINKED_ENTITY_TYPE_LABELS[resource.linkedEntity.type]} — {resource.linkedEntity.name}
              </strong>
              . Chỉnh sửa tại đây chỉ lưu ghi đè riêng cho hồ sơ tài nguyên và không thay đổi dữ liệu gốc.
            </div>
          )}

          <div className="res-form-grid">
            <div className="res-field">
              <span className="res-field__label">Làng</span>
              <input type="text" className="survey-input" value={resource.villageName} disabled />
            </div>

            <div className="res-field">
              <span className="res-field__label">Nhóm tài nguyên</span>
              <input
                type="text"
                className="survey-input"
                value={RESOURCE_GROUP_LABELS[resource.resourceGroup]}
                disabled
              />
            </div>

            <div className="res-field res-form-grid--full" data-field-override="name">
              <div className="res-field__label-row">
                <label className="res-field__label" htmlFor="detail-name">
                  Tên tài nguyên
                </label>
                {renderOverrideIndicator('name')}
              </div>
              <input
                id="detail-name"
                type="text"
                className="survey-input"
                maxLength={300}
                value={nameInput}
                disabled={isArchived || isSavingGeneral}
                onChange={(e) => setNameInput(e.target.value)}
              />
            </div>

            <div className="res-field res-form-grid--full" data-field-override="shortDescription">
              <div className="res-field__label-row">
                <label className="res-field__label" htmlFor="detail-short-desc">
                  Mô tả ngắn
                </label>
                {renderOverrideIndicator('shortDescription')}
              </div>
              <input
                id="detail-short-desc"
                type="text"
                className="survey-input"
                maxLength={500}
                value={shortDescInput}
                disabled={isArchived || isSavingGeneral}
                onChange={(e) => setShortDescInput(e.target.value)}
              />
            </div>

            <div className="res-field res-form-grid--full" data-field-override="description">
              <div className="res-field__label-row">
                <label className="res-field__label" htmlFor="detail-desc">
                  Mô tả chi tiết
                </label>
                {renderOverrideIndicator('description')}
              </div>
              <textarea
                id="detail-desc"
                className="survey-textarea"
                rows={3}
                maxLength={20000}
                value={descInput}
                disabled={isArchived || isSavingGeneral}
                onChange={(e) => setDescInput(e.target.value)}
              />
            </div>

            <div className="res-field res-form-grid--full" data-field-override="addressText">
              <div className="res-field__label-row">
                <label className="res-field__label" htmlFor="detail-address">
                  Địa chỉ
                </label>
                {renderOverrideIndicator('addressText')}
              </div>
              <input
                id="detail-address"
                type="text"
                className="survey-input"
                maxLength={500}
                value={addressInput}
                disabled={isArchived || isSavingGeneral}
                onChange={(e) => setAddressInput(e.target.value)}
              />
            </div>
          </div>

          {!isArchived && (
            <div className="res-section__actions">
              <button
                type="button"
                className="admin-btn--primary"
                disabled={isSavingGeneral}
                onClick={() => void handleSaveGeneral()}
              >
                {isSavingGeneral ? 'Đang lưu...' : 'Lưu thông tin chung'}
              </button>
            </div>
          )}
        </section>

        {/* 3. Vị trí trên bản đồ */}
        <section id="sec-position" className="res-section" data-testid="resource-position-section">
          <div className="res-section__head">
            <h2 className="res-section__title">Vị trí trên bản đồ</h2>
            {renderOverrideIndicator('position')}
          </div>

          {isLinked && (
            <p className="res-field__hint" style={{ marginBottom: '0.65rem' }}>
              Điều chỉnh vị trí tại đây chỉ lưu riêng cho hồ sơ tài nguyên, không thay đổi toạ độ hay ranh giới của điểm
              bản đồ gốc.
            </p>
          )}

          {resource.coordinateWarning && (
            <div className="res-dup-panel" role="status" style={{ marginBottom: '0.75rem' }}>
              Toạ độ hiện tại nằm ngoài khu vực Đồng bằng sông Hồng. Vui lòng kiểm tra lại vị trí trên bản đồ.
            </div>
          )}

          <GeoPointPicker
            id="detail-resource-position"
            mode="single"
            value={positionInput}
            defaultCenter={defaultMapCenter}
            disabled={isArchived || isSavingPosition}
            onChange={(nextVal) => setPositionInput(isGeoPointValue(nextVal) ? nextVal : undefined)}
          />

          {!isArchived && (
            <div className="res-section__actions">
              <button
                type="button"
                className="admin-btn--primary"
                disabled={isSavingPosition}
                onClick={() => void handleSavePosition()}
              >
                {isSavingPosition ? 'Đang lưu vị trí...' : 'Lưu vị trí'}
              </button>
            </div>
          )}
        </section>

        {/* 4. Danh mục phân loại */}
        <section id="sec-categories" className="res-section" data-testid="resource-categories-section">
          <div className="res-section__head">
            <h2 className="res-section__title">Danh mục tài nguyên</h2>
            {!isArchived && (
              <button
                type="button"
                className="admin-btn--primary"
                onClick={() => {
                  setCatDialogError(null);
                  setCatDialogOpen(true);
                }}
              >
                {resource.categories.primary ? 'Đổi danh mục' : 'Chọn danh mục'}
              </button>
            )}
          </div>

          <div className="res-field" style={{ gap: '0.55rem' }}>
            <div>
              <span className="res-field__label">Danh mục chính: </span>
              {resource.categories.primary ? (
                <span data-testid="resource-primary-category" data-category-code={resource.categories.primary.code}>
                  {resource.categories.primary.code} — {resource.categories.primary.path.join(' › ')}
                  {categoryByCode.get(resource.categories.primary.code)?.selectable === false && (
                    <>
                      {' '}
                      <span className="survey-cat-badge survey-cat-badge--inactive">Ngừng sử dụng</span>
                    </>
                  )}
                </span>
              ) : (
                <span className="res-field__hint" data-testid="resource-primary-category">
                  Chưa chọn danh mục chính (bắt buộc trước khi xác minh)
                </span>
              )}
            </div>

            <div>
              <span className="res-field__label">Danh mục phụ: </span>
              {resource.categories.secondary.length > 0 ? (
                <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                  {resource.categories.secondary.map((sec) => (
                    <span key={sec.code} className="res-badge res-badge--readonly">
                      {sec.code} — {sec.name}
                      {categoryByCode.get(sec.code)?.selectable === false && ' (Ngừng sử dụng)'}
                    </span>
                  ))}
                </span>
              ) : (
                <span className="res-field__hint">Không có danh mục phụ</span>
              )}
            </div>
          </div>
        </section>

        {/* 5. Thông tin chuyên ngành */}
        <section id="sec-attributes" className="res-section" data-testid="resource-attributes-section">
          <div className="res-section__head">
            <h2 className="res-section__title">Thông tin chuyên ngành</h2>
          </div>

          <ResourceAttributesSection
            resourceGroup={resource.resourceGroup}
            form={groupForm}
            values={attrValues}
            fieldErrors={attrFieldErrors}
            disabled={isArchived || isSavingAttributes}
            onChange={setAttrValues}
          />

          {!isArchived && resource.resourceGroup !== 'tu_nhien' && (
            <div className="res-section__actions res-attr-save-bar">
              <button
                type="button"
                className="admin-btn--primary"
                disabled={isSavingAttributes}
                onClick={() => void handleSaveAttributes()}
              >
                {isSavingAttributes ? 'Đang lưu...' : 'Lưu thông tin chuyên ngành'}
              </button>
            </div>
          )}
        </section>

        {/* 6. Ảnh và minh chứng */}
        <section id="sec-media" className="res-section" data-testid="resource-media-wrapper">
          <div className="res-section__head">
            <h2 className="res-section__title">Ảnh và minh chứng</h2>
          </div>

          <ResourceMediaSection
            resourceId={resource.id}
            ownMedia={resource.media}
            entityMedia={resource.entityMedia}
            coverMediaId={resource.coverMediaId}
            disabled={isArchived}
            isBusy={isMediaBusy}
            onUpload={handleUploadMedia}
            onSetCover={handleSetCover}
            onDelete={handleDeleteMedia}
          />
        </section>

        {/* 7. Hồ sơ khảo sát liên kết */}
        <section id="sec-surveys" className="res-section" data-testid="resource-surveys-section">
          <div className="res-section__head">
            <h2 className="res-section__title">Hồ sơ khảo sát liên kết</h2>
          </div>

          <p className="res-field__hint" style={{ marginBottom: '0.65rem' }}>
            Chỉ cho phép liên kết các hồ sơ khảo sát đã được duyệt và thuộc cùng làng ({resource.villageName}).
          </p>

          {surveyLinkError && (
            <div
              className="survey-banner survey-banner--error"
              role="alert"
              data-testid="survey-link-error"
              style={{ marginBottom: '0.75rem' }}
            >
              <span>{surveyLinkError}</span>
            </div>
          )}

          {!isArchived && (
            <div className="res-survey-link-row">
              <label htmlFor="link-survey-select" className="survey-sr-only">
                Chọn hồ sơ khảo sát cùng làng để liên kết
              </label>
              <select
                id="link-survey-select"
                className="survey-select"
                value={selectedSurveyId}
                disabled={isLinkingSurvey}
                onChange={(e) => {
                  setSelectedSurveyId(e.target.value);
                  setSurveyLinkError(null);
                }}
              >
                <option value="">— Chọn hồ sơ khảo sát thuộc {resource.villageName} —</option>
                {linkableSurveyOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    [{ADMIN_STATUS_LABELS[s.status]}] {s.title}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="admin-btn--primary"
                disabled={!selectedSurveyId || isLinkingSurvey}
                onClick={() => void handleLinkSurvey()}
              >
                {isLinkingSurvey ? 'Đang liên kết...' : 'Liên kết hồ sơ'}
              </button>
            </div>
          )}

          {resource.linkedSurveys.length === 0 ? (
            <p className="res-field__hint">Chưa có hồ sơ khảo sát nào được liên kết.</p>
          ) : (
            <ul className="res-survey-list" data-testid="linked-surveys-list">
              {resource.linkedSurveys.map((srv) => (
                <li key={srv.id} className="res-survey-item" data-linked-survey-id={srv.id}>
                  <div className="res-survey-item__info">
                    <Link to={`/admin/surveys/${srv.id}`}>{srv.title}</Link>
                    <div className="res-survey-item__meta">
                      Liên kết lúc: {formatVnDateTime(srv.linkedAt)}
                      {srv.reviewedAt ? ` · Duyệt lúc: ${formatVnDateTime(srv.reviewedAt)}` : ''}
                    </div>
                  </div>
                  {!isArchived && (
                    <button
                      type="button"
                      className="admin-btn--danger"
                      disabled={isLinkingSurvey}
                      onClick={() => void handleUnlinkSurvey(srv.id)}
                    >
                      Gỡ liên kết
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* 8. Nguồn dữ liệu */}
        <section id="sec-source" className="res-section" data-testid="resource-source-section">
          <div className="res-section__head">
            <h2 className="res-section__title">Nguồn dữ liệu</h2>
            <span className="res-badge res-badge--readonly">
              {RESOURCE_SOURCE_TYPE_LABELS[resource.sourceType]}
            </span>
          </div>

          <div className="res-form-grid">
            <div className="res-field">
              <label className="res-field__label" htmlFor="detail-source-name">
                Tên nguồn dữ liệu
              </label>
              <input
                id="detail-source-name"
                type="text"
                className="survey-input"
                maxLength={200}
                value={sourceNameInput}
                disabled={isArchived || isSavingSource}
                onChange={(e) => setSourceNameInput(e.target.value)}
              />
            </div>

            <div className="res-field">
              <label className="res-field__label" htmlFor="detail-external-ref">
                Mã tham chiếu ngoài
              </label>
              <input
                id="detail-external-ref"
                type="text"
                className="survey-input"
                maxLength={200}
                value={externalRefInput}
                disabled={isArchived || isSavingSource}
                onChange={(e) => setExternalRefInput(e.target.value)}
              />
            </div>

            <div className="res-field res-form-grid--full">
              <label className="res-field__label" htmlFor="detail-source-note">
                Ghi chú nguồn
              </label>
              <textarea
                id="detail-source-note"
                className="survey-textarea"
                rows={2}
                maxLength={2000}
                value={sourceNoteInput}
                disabled={isArchived || isSavingSource}
                onChange={(e) => setSourceNoteInput(e.target.value)}
              />
            </div>
          </div>

          {!isArchived && (
            <div className="res-section__actions">
              <button
                type="button"
                className="admin-btn--primary"
                disabled={isSavingSource}
                onClick={() => void handleSaveSource()}
              >
                {isSavingSource ? 'Đang lưu...' : 'Lưu thông tin nguồn'}
              </button>
            </div>
          )}
        </section>

        {/* 9. Cảnh báo trùng */}
        <section id="sec-duplicates" className="res-section" data-testid="resource-duplicates-section">
          <div className="res-section__head">
            <h2 className="res-section__title">Cảnh báo trùng lặp</h2>
          </div>

          {resource.duplicateWarnings.length > 0 ? (
            <DuplicateWarningsPanel warnings={resource.duplicateWarnings} />
          ) : (
            <p className="res-field__hint">Không phát hiện tài nguyên nào nghi trùng tên hoặc vị trí gần kề.</p>
          )}
        </section>

        {/* 10. Lịch sử thay đổi */}
        <section id="sec-events" className="res-section" data-testid="resource-events-section">
          <div className="res-section__head">
            <h2 className="res-section__title">Lịch sử thay đổi ({events.length})</h2>
          </div>

          {events.length === 0 ? (
            <p className="res-field__hint">Chưa có sự kiện nào được ghi nhận.</p>
          ) : (
            <ul className="res-events-list">
              {events.map((ev) => {
                const displayNote = formatEventNote(ev);
                return (
                  <li key={ev.id} className="res-event-item" data-event-action={ev.action}>
                    <div className="res-event-item__head">
                      <span className="res-event-item__action">
                        {RESOURCE_EVENT_ACTION_LABELS[ev.action] ?? ev.action}
                      </span>
                      <span className="res-event-item__meta">
                        {ev.actorLabel} · {formatVnDateTime(ev.createdAt)}
                      </span>
                    </div>
                    {displayNote && <p className="res-event-item__note">{displayNote}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        </div>
      </div>

      {/* Category Picker Dialog (reused from Module 4.1 / 4.3) */}
      <ResourceCategoryPickerDialog
        isOpen={catDialogOpen}
        catalogue={catalogue}
        suggestedCodes={suggestedCodesForGroup}
        formTitle={RESOURCE_GROUP_LABELS[resource.resourceGroup]}
        recordStatus={resource.status === 'verified' ? 'approved' : 'draft'}
        initialCategories={resource.categories}
        isDirty={false}
        isSaving={isSavingCategories}
        errorMessage={catDialogError}
        onCancel={() => setCatDialogOpen(false)}
        onSave={(sel) => void handleSaveCategories(sel)}
      />

      {/* Archive Reason Dialog */}
      {archiveDialogOpen && (
        <div
          className="survey-dialog-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !isTransitioning) {
              setArchiveDialogOpen(false);
            }
          }}
        >
          <div
            className="survey-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="archive-dialog-title"
          >
            <h2 id="archive-dialog-title" className="survey-dialog__title">
              Chuyển tài nguyên vào lưu trữ
            </h2>
            <p className="res-field__hint">
              Tài nguyên sẽ không bị xoá vĩnh viễn và luôn có thể khôi phục sau. Vui lòng ghi rõ lý do lưu trữ:
            </p>
            {archiveDialogError && (
              <div className="survey-banner survey-banner--error" role="alert" style={{ marginTop: '0.6rem' }}>
                <span>{archiveDialogError}</span>
              </div>
            )}
            <div className="res-field" style={{ marginTop: '0.75rem' }}>
              <label className="res-field__label" htmlFor="archive-reason-input">
                Lý do lưu trữ <span className="survey-field__required">*</span>
              </label>
              <textarea
                id="archive-reason-input"
                className="survey-textarea"
                rows={3}
                maxLength={1000}
                placeholder="Ví dụ: Tạm ngừng khai thác hoặc trùng với hồ sơ chính thức khác..."
                value={archiveReasonInput}
                disabled={isTransitioning}
                onChange={(e) => setArchiveReasonInput(e.target.value)}
                autoFocus
              />
            </div>
            <div className="survey-dialog__actions">
              <button
                type="button"
                disabled={isTransitioning}
                onClick={() => setArchiveDialogOpen(false)}
              >
                Huỷ
              </button>
              <button
                type="button"
                className="admin-btn--danger"
                disabled={isTransitioning || !archiveReasonInput.trim()}
                onClick={() => void handleStatusAction('archive', archiveReasonInput.trim())}
              >
                {isTransitioning ? 'Đang lưu trữ...' : 'Xác nhận lưu trữ'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
