import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AdminKeyGate } from '../components/AdminKeyGate';
import { AdminNav } from '../components/AdminNav';
import { useAuth } from '../context/AuthContext';
import { HiddenFieldMediaBlock } from '../components/survey/HiddenFieldMediaBlock';
import { ResourceCategoryPickerDialog } from '../components/survey/ResourceCategoryPickerDialog';
import { ReviewDecisionDialog } from '../components/survey/ReviewDecisionDialog';
import { SurveyFieldInput } from '../components/survey/SurveyFieldInput';
import { formatSurveyDateTime, SurveyReview } from '../components/survey/SurveyReview';
import { fetchSites, fetchVillages } from '../lib/api';
import {
  fetchResourceCategories,
  fetchSurveyLinkOptions,
  reviewSurveyRecord,
  setSurveyCategories,
  SurveyApiError,
  type ReviewDecision,
} from '../lib/surveyApi';
import { createAdminSurveyClient, SurveyClientProvider, useSurveyClient } from '../lib/surveyClient';
import {
  buildSaveBuckets,
  clearIncompatibleChildren,
  evaluateVisibleFieldKeys,
  findSectionIndexForField,
  isAnsweredValue,
  isSingleValue,
} from '../lib/surveyFormLogic';
import type {
  CommonSurveyRecord,
  FieldError,
  FormDef,
  GeoPointValue,
  ResourceCategoryNode,
  SurveyEventDto,
  SurveyLinkOptionsDto,
  SurveyLinksDto,
  SurveyRecordDto,
  SurveyStatus,
  UploadSurveyMediaResult,
} from '../lib/surveyTypes';
import { ADMIN_STATUS_LABELS } from './AdminSurveyListPage';

const TIME_FORMATTER = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
});

const EMPTY_LINKS: SurveyLinksDto = {
  heritageBuildingId: null,
  siteId: null,
  intangibleHeritageItemId: null,
  craftProductId: null,
};

interface GroupedErrorBucket {
  key: string;
  title: string;
  errors: FieldError[];
}

function mergeBucketsToFlat(
  answers: Record<string, unknown> | undefined,
  restrictedAnswers: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return {
    ...(answers ?? {}),
    ...(restrictedAnswers ?? {}),
  };
}

function normalizeForDiff(val: unknown): unknown {
  if (val === undefined || val === null || val === '') return undefined;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  if (Array.isArray(val)) {
    const cleaned = val
      .map((item) => normalizeForDiff(item))
      .filter((item) => item !== undefined);
    return cleaned.length === 0 ? undefined : cleaned;
  }
  if (typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>)
      .map(([k, v]) => [k, normalizeForDiff(v)] as const)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    if (entries.length === 0) return undefined;
    return Object.fromEntries(entries);
  }
  return val;
}

function valuesDiffer(current: unknown, original: unknown): boolean {
  return JSON.stringify(normalizeForDiff(current)) !== JSON.stringify(normalizeForDiff(original));
}

function formatEventLabel(event: SurveyEventDto): string {
  const actorLabel = event.actor === 'admin' ? 'Quản trị' : 'Người gửi';
  switch (event.action) {
    case 'created':
      return `${actorLabel} tạo hồ sơ`;
    case 'saved':
      return `${actorLabel} lưu nháp`;
    case 'submitted':
      return `${actorLabel} gửi hồ sơ`;
    case 'admin_edited':
      return 'Quản trị chỉnh sửa hồ sơ';
    case 'returned':
      return 'Quản trị trả lại để bổ sung';
    case 'approved':
      return 'Quản trị duyệt hồ sơ';
    case 'rejected':
      return 'Quản trị từ chối hồ sơ';
    case 'media_added':
      return `${actorLabel} thêm tệp đính kèm`;
    case 'media_removed':
      return `${actorLabel} gỡ tệp đính kèm`;
    case 'categorized':
      return 'Quản trị gán danh mục';
    default:
      return `${actorLabel} cập nhật hồ sơ`;
  }
}

function getReadOnlyBannerCopy(record: SurveyRecordDto): { title: string; subtitle: string } {
  switch (record.status) {
    case 'approved':
      return {
        title: `Hồ sơ đã được duyệt lúc ${formatSurveyDateTime(record.reviewedAt)} — chỉ xem`,
        subtitle:
          'Hồ sơ đã được khoá chỉnh sửa ở cả quản trị viên và người gửi. Duyệt không tự công bố lên trang công khai.',
      };
    case 'returned':
      return {
        title: `Hồ sơ đã trả lại để bổ sung lúc ${formatSurveyDateTime(record.reviewedAt)} — chỉ xem`,
        subtitle:
          'Người gửi đang chỉnh sửa theo yêu cầu. Khi người gửi nộp lại, hồ sơ sẽ quay lại trạng thái Chờ duyệt.',
      };
    case 'rejected':
      return {
        title: `Hồ sơ đã bị từ chối lúc ${formatSurveyDateTime(record.reviewedAt)} — chỉ xem`,
        subtitle: 'Hồ sơ đã đóng và không còn khả năng chỉnh sửa ở cả quản trị viên lẫn người gửi.',
      };
    case 'submitted':
      return {
        title: 'Hồ sơ đang chờ duyệt — chế độ xem',
        subtitle:
          'Bạn có quyền xem và kiểm duyệt hồ sơ này; tài khoản hiện tại không có quyền chỉnh sửa nội dung hồ sơ.',
      };
    case 'draft':
    default:
      return {
        title: 'Hồ sơ đang được người gửi soạn nháp — chỉ xem',
        subtitle: 'Quản trị viên chỉ có thể chỉnh sửa và duyệt sau khi người gửi hoàn tất và bấm gửi hồ sơ.',
      };
  }
}

function groupErrorsBySection(formDef: FormDef, errors: FieldError[]): GroupedErrorBucket[] {
  const generalErrors: FieldError[] = [];
  const sectionMap = new Map<number, FieldError[]>();
  const linkErrors: FieldError[] = [];
  const otherErrors: FieldError[] = [];

  for (const err of errors) {
    if (err.field === 'title' || err.field === 'villageId') {
      generalErrors.push(err);
      continue;
    }
    if (err.field.startsWith('links.')) {
      linkErrors.push(err);
      continue;
    }
    const sectionIdx = findSectionIndexForField(formDef, err.field);
    if (sectionIdx >= 0) {
      const existing = sectionMap.get(sectionIdx) ?? [];
      existing.push(err);
      sectionMap.set(sectionIdx, existing);
    } else {
      otherErrors.push(err);
    }
  }

  const groups: GroupedErrorBucket[] = [];
  if (generalErrors.length > 0) {
    groups.push({ key: 'general', title: 'Thông tin chung', errors: generalErrors });
  }
  formDef.sections.forEach((section, idx) => {
    const sectionErrors = sectionMap.get(idx);
    if (sectionErrors && sectionErrors.length > 0) {
      groups.push({
        key: `section-${section.key}`,
        title: `Mục ${idx + 1}: ${section.title}`,
        errors: sectionErrors,
      });
    }
  });
  if (linkErrors.length > 0) {
    groups.push({ key: 'links', title: 'Liên kết đối tượng trong làng', errors: linkErrors });
  }
  if (otherErrors.length > 0) {
    groups.push({ key: 'other', title: 'Lỗi khác', errors: otherErrors });
  }

  return groups;
}

export function AdminSurveyEditPage() {
  const adminClient = useMemo(() => createAdminSurveyClient(), []);
  return (
    <AdminKeyGate title="Hồ sơ người dân gửi" requiredPermission="contribution.V">
      <SurveyClientProvider client={adminClient}>
        <AdminSurveyEditContent />
      </SurveyClientProvider>
    </AdminKeyGate>
  );
}

function AdminSurveyEditContent() {
  const { surveyId } = useParams<{ surveyId: string }>();
  const client = useSurveyClient();
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('contribution.U');
  const canReview = hasPermission('contribution.A');

  const [formDef, setFormDef] = useState<FormDef | null>(null);
  const [record, setRecord] = useState<SurveyRecordDto | null>(null);
  const [linkOptions, setLinkOptions] = useState<SurveyLinkOptionsDto | null>(null);
  const [defaultMapCenter, setDefaultMapCenter] = useState<GeoPointValue | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Editable state (only active when status === 'submitted')
  const [title, setTitle] = useState('');
  const [valuesByKey, setValuesByKey] = useState<Record<string, unknown>>({});
  const [links, setLinks] = useState<SurveyLinksDto>(EMPTY_LINKS);
  const [isDirty, setIsDirty] = useState(false);

  // Section navigation & original-snapshot toggle
  const [activeSectionIndex, setActiveSectionIndex] = useState(0);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [pendingFocusField, setPendingFocusField] = useState<string | null>(null);
  const [showOriginalSnapshot, setShowOriginalSnapshot] = useState(false);

  // Save & review state
  const [isSaving, setIsSaving] = useState(false);
  const [savedAtLabel, setSavedAtLabel] = useState<string | null>(null);
  const [liveStatusMessage, setLiveStatusMessage] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldError[]>([]);
  const [saveBannerError, setSaveBannerError] = useState<string | null>(null);
  const [hasRevisionConflict, setHasRevisionConflict] = useState(false);

  const [activeDecision, setActiveDecision] = useState<ReviewDecision | null>(null);
  const [isSubmittingReview, setIsSubmittingReview] = useState(false);

  // Tourism resource categories (CR-02)
  const [resourceCatalogue, setResourceCatalogue] = useState<ResourceCategoryNode[]>([]);
  const [isCategoryPickerOpen, setIsCategoryPickerOpen] = useState(false);
  const [isSavingCategories, setIsSavingCategories] = useState(false);
  const [categoryDialogError, setCategoryDialogError] = useState<string | null>(null);

  const statusBannerRef = useRef<HTMLDivElement>(null);

  const loadData = useCallback(async () => {
    if (!surveyId) return;
    setIsLoading(true);
    setLoadError(null);
    setHasRevisionConflict(false);
    setSaveBannerError(null);
    setFieldErrors([]);
    try {
      const [forms, loadedRaw, loadedLinkOptions, loadedCatalogue, villages] = await Promise.all([
        client.fetchForms(),
        client.getRecord(surveyId),
        fetchSurveyLinkOptions(surveyId),
        fetchResourceCategories(),
        fetchVillages().catch(() => []),
      ]);
      const loadedRecord = loadedRaw as SurveyRecordDto;
      const matchedForm = forms.find((f) => f.key === loadedRecord.formKey) ?? null;
      if (!matchedForm) {
        setLoadError('Không tìm thấy định nghĩa biểu mẫu cho hồ sơ này.');
        return;
      }
      setFormDef(matchedForm);
      setRecord(loadedRecord);
      setLinkOptions(loadedLinkOptions);
      setResourceCatalogue(loadedCatalogue.categories);
      setTitle(loadedRecord.title);
      setValuesByKey(mergeBucketsToFlat(loadedRecord.answers, loadedRecord.restrictedAnswers));
      setLinks({ ...(loadedRecord.links ?? EMPTY_LINKS) });
      setIsDirty(false);
      setSavedAtLabel(null);
      setShowOriginalSnapshot(false);

      const targetVillage = villages.find((v) => v.id === loadedRecord.villageId) ?? villages[0];
      if (targetVillage) {
        void fetchSites(targetVillage.slug)
          .then((sites) => {
            const firstPos = sites.find((s) => Array.isArray(s.position) && s.position.length >= 2)?.position;
            if (firstPos) {
              setDefaultMapCenter({ lat: firstPos[0], lng: firstPos[1] });
            }
          })
          .catch(() => undefined);
      }
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Không tải được hồ sơ.');
    } finally {
      setIsLoading(false);
    }
  }, [client, surveyId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Warn before navigating away with unsaved changes
  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  // Focus target field after jumping from grouped error summary
  useEffect(() => {
    if (!pendingFocusField || showOriginalSnapshot) return;
    const fieldKey = pendingFocusField;
    setPendingFocusField(null);

    let elementId = `survey-field-${fieldKey}`;
    if (fieldKey === 'title') {
      elementId = 'survey-title';
    } else if (fieldKey.startsWith('links.')) {
      elementId = `survey-link-${fieldKey.slice('links.'.length)}`;
    }

    const frame = window.requestAnimationFrame(() => {
      const el = document.getElementById(elementId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pendingFocusField, showOriginalSnapshot, activeSectionIndex]);

  const isEditable = record?.status === 'submitted' && canEdit;

  const visibleFieldKeys = useMemo(() => {
    if (!formDef) return new Set<string>();
    return evaluateVisibleFieldKeys(formDef, valuesByKey);
  }, [formDef, valuesByKey]);

  const snapshotValuesByKey = useMemo<Record<string, unknown> | null>(() => {
    if (!record?.submittedSnapshot) return null;
    return mergeBucketsToFlat(
      record.submittedSnapshot.answers,
      record.submittedSnapshot.restrictedAnswers,
    );
  }, [record?.submittedSnapshot]);

  const isTitleModified = useMemo(() => {
    if (!record?.submittedSnapshot) return false;
    return valuesDiffer(title, record.submittedSnapshot.title);
  }, [record?.submittedSnapshot, title]);

  const modifiedFieldKeys = useMemo(() => {
    const modified = new Set<string>();
    if (!formDef || !snapshotValuesByKey) return modified;
    for (const section of formDef.sections) {
      for (const field of section.fields) {
        if (valuesDiffer(valuesByKey[field.key], snapshotValuesByKey[field.key])) {
          modified.add(field.key);
        }
      }
    }
    return modified;
  }, [formDef, snapshotValuesByKey, valuesByKey]);

  const totalModifiedCount = modifiedFieldKeys.size + (isTitleModified ? 1 : 0);

  const snapshotRecord = useMemo<CommonSurveyRecord | null>(() => {
    if (!record || !record.submittedSnapshot) return null;
    const snap = record.submittedSnapshot;
    const referencedIds = new Set<string>();
    const collectIds = (bucket: Record<string, unknown> | undefined) => {
      if (!bucket) return;
      for (const value of Object.values(bucket)) {
        if (Array.isArray(value)) {
          for (const item of value) {
            if (typeof item === 'string') referencedIds.add(item);
          }
        }
      }
    };
    collectIds(snap.answers);
    collectIds(snap.restrictedAnswers);
    return {
      ...record,
      title: snap.title,
      answers: snap.answers ?? {},
      restrictedAnswers: snap.restrictedAnswers ?? {},
      submittedAt: snap.createdAt,
      media: record.media.filter((m) => referencedIds.has(m.id)),
    };
  }, [record]);

  const errorByField = useMemo(() => {
    const map = new Map<string, string>();
    for (const err of fieldErrors) {
      if (!map.has(err.field)) {
        map.set(err.field, err.message);
      }
    }
    return map;
  }, [fieldErrors]);

  const groupedErrors = useMemo(() => {
    if (!formDef || fieldErrors.length === 0) return [];
    return groupErrorsBySection(formDef, fieldErrors);
  }, [formDef, fieldErrors]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!surveyId || !record || !formDef || isSaving || !isEditable) return false;

    setIsSaving(true);
    setSaveBannerError(null);
    setHasRevisionConflict(false);
    setFieldErrors([]);

    try {
      const { answers, restrictedAnswers } = buildSaveBuckets(formDef, valuesByKey);
      const updated = (await client.save(surveyId, {
        revision: record.revision,
        title,
        villageId: record.villageId,
        links,
        answers,
        restrictedAnswers,
      })) as SurveyRecordDto;
      const timeText = TIME_FORMATTER.format(new Date());
      setRecord(updated);
      setTitle(updated.title);
      setValuesByKey(mergeBucketsToFlat(updated.answers, updated.restrictedAnswers));
      setLinks({ ...(updated.links ?? EMPTY_LINKS) });
      setIsDirty(false);
      setSavedAtLabel(`Đã lưu chỉnh sửa lúc ${timeText}`);
      setLiveStatusMessage(`Đã lưu chỉnh sửa lúc ${timeText}.`);
      return true;
    } catch (error) {
      if (error instanceof SurveyApiError) {
        if (error.status === 409 && error.code === 'revision_conflict') {
          setHasRevisionConflict(true);
          setLiveStatusMessage('Hồ sơ đã được thay đổi ở nơi khác — tải lại để tiếp tục.');
        } else if (error.status === 409) {
          setSaveBannerError(error.message);
          setLiveStatusMessage(error.message);
        } else if (error.status === 400 && error.errors && error.errors.length > 0) {
          setFieldErrors(error.errors);
          setSaveBannerError(error.message);
          setLiveStatusMessage(`Không lưu được: có ${error.errors.length} lỗi cần chỉnh sửa.`);
        } else if (error.status === 413) {
          const msg = 'Hồ sơ quá lớn để lưu một lần — hãy rút gọn nội dung dài';
          setSaveBannerError(msg);
          setLiveStatusMessage(msg);
        } else if (error.status >= 500) {
          setSaveBannerError('Không lưu được — dữ liệu bạn nhập vẫn còn trên trang');
          setLiveStatusMessage('Không lưu được — dữ liệu bạn nhập vẫn còn trên trang.');
        } else {
          setSaveBannerError(error.message);
          setLiveStatusMessage(error.message);
        }
      } else {
        setSaveBannerError('Không lưu được — dữ liệu bạn nhập vẫn còn trên trang');
        setLiveStatusMessage('Không lưu được — dữ liệu bạn nhập vẫn còn trên trang.');
      }
      return false;
    } finally {
      setIsSaving(false);
    }
  }, [client, surveyId, record, formDef, isSaving, isEditable, valuesByKey, title, links]);

  // Ctrl+S / Cmd+S shortcut while editing
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isEditable || showOriginalSnapshot || activeDecision !== null || isCategoryPickerOpen) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSave, isEditable, showOriginalSnapshot, activeDecision, isCategoryPickerOpen]);

  async function handleSaveCategories(selection: { primary: string | null; secondary: string[] }) {
    if (!surveyId || !record || isSavingCategories) return;
    setIsSavingCategories(true);
    setCategoryDialogError(null);
    setHasRevisionConflict(false);

    try {
      const updated = await setSurveyCategories(surveyId, {
        revision: record.revision,
        primary: selection.primary,
        secondary: selection.secondary,
      });
      // Update record metadata (categories, revision, events, updatedAt) without touching
      // unsaved field edits (`title`, `valuesByKey`, `links`, `isDirty`).
      setRecord(updated);
      setIsCategoryPickerOpen(false);
      setSaveBannerError(null);
      setLiveStatusMessage(
        updated.categories.primary
          ? `Đã lưu danh mục tài nguyên: ${updated.categories.primary.name}.`
          : 'Đã cập nhật danh mục tài nguyên.',
      );
    } catch (error) {
      if (error instanceof SurveyApiError) {
        if (error.status === 409 && error.code === 'revision_conflict') {
          setIsCategoryPickerOpen(false);
          setHasRevisionConflict(true);
          setLiveStatusMessage('Hồ sơ đã được thay đổi ở nơi khác — tải lại để tiếp tục.');
        } else {
          const detail =
            error.errors && error.errors.length > 0
              ? error.errors.map((e) => e.message).join(' · ')
              : error.message;
          setCategoryDialogError(detail);
          setLiveStatusMessage(detail);
        }
      } else {
        const msg = 'Không thể lưu danh mục tài nguyên — vui lòng thử lại.';
        setCategoryDialogError(msg);
        setLiveStatusMessage(msg);
      }
    } finally {
      setIsSavingCategories(false);
    }
  }

  async function handleConfirmReview(note: string) {
    if (!surveyId || !record || !activeDecision || isSubmittingReview) return;
    setIsSubmittingReview(true);
    setSaveBannerError(null);
    setHasRevisionConflict(false);
    setFieldErrors([]);

    try {
      const updated = await reviewSurveyRecord(surveyId, {
        revision: record.revision,
        decision: activeDecision,
        ...(note ? { note } : {}),
      });
      setRecord(updated);
      setTitle(updated.title);
      setValuesByKey(mergeBucketsToFlat(updated.answers, updated.restrictedAnswers));
      setLinks({ ...(updated.links ?? EMPTY_LINKS) });
      setIsDirty(false);
      setActiveDecision(null);
      setShowOriginalSnapshot(false);

      const actionDoneLabel: Record<ReviewDecision, string> = {
        approve: 'Đã duyệt hồ sơ. Hồ sơ đã chuyển sang chế độ chỉ xem.',
        return: 'Đã trả lại hồ sơ để người gửi bổ sung.',
        reject: 'Đã từ chối hồ sơ. Hồ sơ đã chuyển sang chế độ chỉ xem.',
      };
      setLiveStatusMessage(actionDoneLabel[activeDecision]);
      window.requestAnimationFrame(() => {
        statusBannerRef.current?.focus();
      });
    } catch (error) {
      setActiveDecision(null);
      if (error instanceof SurveyApiError) {
        if (error.status === 409 && error.code === 'revision_conflict') {
          setHasRevisionConflict(true);
          setLiveStatusMessage('Hồ sơ đã được thay đổi ở nơi khác — tải lại để tiếp tục.');
        } else if (error.status === 409 && error.code === 'return_disabled_public') {
          setSaveBannerError(error.message);
          setLiveStatusMessage(error.message);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        } else if ((error.status === 422 || error.status === 400) && error.errors && error.errors.length > 0) {
          setFieldErrors(error.errors);
          setSaveBannerError(error.message);
          setShowOriginalSnapshot(false);
          setLiveStatusMessage(`Chưa thể thực hiện: có ${error.errors.length} mục cần chỉnh sửa.`);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
          setSaveBannerError(error.message);
          setLiveStatusMessage(error.message);
        }
      } else {
        setSaveBannerError('Không thể cập nhật trạng thái duyệt — vui lòng thử lại.');
        setLiveStatusMessage('Không thể cập nhật trạng thái duyệt — vui lòng thử lại.');
      }
    } finally {
      setIsSubmittingReview(false);
    }
  }

  function handleFieldChange(fieldKey: string, nextValue: unknown) {
    if (!formDef) return;
    setValuesByKey((prev) => {
      const updated = { ...prev };
      if (nextValue === undefined) {
        delete updated[fieldKey];
      } else {
        updated[fieldKey] = nextValue;
      }
      return clearIncompatibleChildren(formDef, updated, fieldKey);
    });
    setIsDirty(true);
    setFieldErrors((prev) => prev.filter((e) => e.field !== fieldKey));
  }

  function handleMediaAdded(result: UploadSurveyMediaResult) {
    setRecord((prev) =>
      prev
        ? {
            ...prev,
            revision: result.revision,
            media: [...prev.media, result.media],
          }
        : prev,
    );
    setValuesByKey((prev) => {
      const existing = Array.isArray(prev[result.media.field])
        ? (prev[result.media.field] as string[])
        : [];
      return {
        ...prev,
        [result.media.field]: [...existing, result.media.id],
      };
    });
    setFieldErrors((prev) => prev.filter((e) => e.field !== result.media.field));
  }

  function handleMediaRemoved(fieldKey: string, mediaId: string, newRevision: number) {
    setRecord((prev) =>
      prev
        ? {
            ...prev,
            revision: newRevision,
            media: prev.media.filter((m) => m.id !== mediaId),
          }
        : prev,
    );
    setValuesByKey((prev) => {
      const existing = Array.isArray(prev[fieldKey]) ? (prev[fieldKey] as string[]) : [];
      const nextIds = existing.filter((id) => id !== mediaId);
      const next = { ...prev };
      if (nextIds.length > 0) {
        next[fieldKey] = nextIds;
      } else {
        delete next[fieldKey];
      }
      return next;
    });
  }

  function jumpToField(fieldKey: string) {
    if (!formDef) return;
    if (showOriginalSnapshot) {
      setShowOriginalSnapshot(false);
    }
    if (fieldKey !== 'title' && !fieldKey.startsWith('links.')) {
      const targetSectionIdx = findSectionIndexForField(formDef, fieldKey);
      if (targetSectionIdx >= 0) {
        setActiveSectionIndex(targetSectionIdx);
        setMobileNavOpen(false);
      }
    }
    setPendingFocusField(fieldKey);
  }

  const activeSection = formDef ? formDef.sections[activeSectionIndex] : null;
  const sectionCount = formDef?.sections.length ?? 0;

  const statusLabel = (status: SurveyStatus) => ADMIN_STATUS_LABELS[status] ?? status;
  const contributorDisplayName =
    record?.source === 'admin'
      ? record.contributorName?.trim() || 'Quản trị viên'
      : record?.contributorName?.trim() || '—';

  return (
    <div className="admin-import survey-page survey-page--wide">
      <div className="survey-sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveStatusMessage}
      </div>

      <header className="admin-import__header">
        <div className="survey-breadcrumb">
          <Link to="/admin/surveys">← Quay lại danh sách hồ sơ người dân gửi</Link>
        </div>
        <h1>{record ? record.title : 'Hồ sơ người dân gửi'}</h1>
        {record && formDef && (
          <dl className="survey-header-meta" aria-label="Thông tin tóm tắt hồ sơ">
            <div>
              <dt>Nhóm</dt>
              <dd>{formDef.displayName}</dd>
            </div>
            <div>
              <dt>Làng</dt>
              <dd>{record.villageName}</dd>
            </div>
            <div>
              <dt>Trạng thái</dt>
              <dd>
                <span className={`survey-status-badge survey-status-badge--${record.status}`}>
                  {statusLabel(record.status)}
                </span>
              </dd>
            </div>
            <div>
              <dt>Gửi lúc</dt>
              <dd>{record.submittedAt ? formatSurveyDateTime(record.submittedAt) : 'Chưa gửi'}</dd>
            </div>
            <div>
              <dt>Phiên bản</dt>
              <dd>#{record.revision}</dd>
            </div>
          </dl>
        )}
        <AdminNav current="/admin/surveys" />
      </header>

      {isLoading && <p className="survey-state">Đang tải hồ sơ...</p>}

      {!isLoading && loadError && (
        <div className="survey-banner survey-banner--error" role="alert">
          <span>{loadError}</span>
          <button type="button" onClick={() => void loadData()}>
            Thử lại
          </button>
        </div>
      )}

      {!isLoading && !loadError && record && formDef && (
        <div className="survey-admin-shell">
          <div className="survey-admin-primary">
            {hasRevisionConflict && (
              <div className="survey-banner survey-banner--warning" role="alert">
                <span>Hồ sơ đã được thay đổi ở nơi khác — tải lại để tiếp tục</span>
                <button type="button" onClick={() => void loadData()}>
                  Tải lại hồ sơ
                </button>
              </div>
            )}

            {saveBannerError && (
              <div className="survey-banner survey-banner--error" role="alert">
                <span>{saveBannerError}</span>
              </div>
            )}

            {groupedErrors.length > 0 && (
              <div className="survey-error-summary survey-error-summary--grouped" role="alert">
                <h2>Có {fieldErrors.length} mục cần chỉnh sửa:</h2>
                <div className="survey-error-groups">
                  {groupedErrors.map((group) => (
                    <div key={group.key} className="survey-error-group">
                      <h3>{group.title}</h3>
                      <ul>
                        {group.errors.map((err, idx) => (
                          <li key={`${err.field}-${err.code}-${idx}`} className="survey-error-group__item">
                            <span>{err.message}</span>
                            {isEditable && (
                              <button
                                type="button"
                                className="survey-link-btn"
                                onClick={() => jumpToField(err.field)}
                              >
                                Sửa
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {showOriginalSnapshot && snapshotRecord ? (
              <main className="survey-readonly-main">
                <div className="survey-banner survey-snapshot-banner" role="status">
                  <div>
                    <strong>
                      Đang xem Bản gốc người gửi lúc {formatSurveyDateTime(record.submittedSnapshot?.createdAt)} (chỉ
                      đọc)
                    </strong>
                    <p className="survey-banner__subtext">
                      Đây là nội dung nguyên bản người gửi đã nộp để đối chiếu với các chỉnh sửa của quản trị viên.
                    </p>
                  </div>
                  <button type="button" onClick={() => setShowOriginalSnapshot(false)}>
                    Quay lại bản hiện tại
                  </button>
                </div>

                <SurveyReview
                  formDef={formDef}
                  record={snapshotRecord}
                  hideLinks={true}
                  heading="Bản gốc người gửi"
                  statusLabels={ADMIN_STATUS_LABELS}
                />
              </main>
            ) : !isEditable ? (
              <main className="survey-readonly-main">
                {(() => {
                  const banner = getReadOnlyBannerCopy(record);
                  return (
                    <div
                      ref={statusBannerRef}
                      tabIndex={-1}
                      className={`survey-banner survey-banner--status-${record.status}`}
                      role="status"
                    >
                      <div>
                        <strong>{banner.title}</strong>
                        <p className="survey-banner__subtext">{banner.subtitle}</p>
                      </div>
                    </div>
                  );
                })()}

                <SurveyReview
                  formDef={formDef}
                  record={record}
                  linkOptions={linkOptions}
                  heading="Chi tiết hồ sơ"
                  statusLabels={ADMIN_STATUS_LABELS}
                />
              </main>
            ) : (
              activeSection && (
                <>
                  <section className="survey-card survey-record-header">
                    <div className="survey-record-header__title-row">
                      <div className="survey-record-header__title-input">
                        <label htmlFor="survey-title" className="survey-field__label">
                          <span className="survey-field__label-text">Tiêu đề hồ sơ</span>
                          <span className="survey-field__required" title="Bắt buộc">
                            *
                          </span>
                          {isTitleModified && <span className="survey-badge survey-badge--modified">đã sửa</span>}
                        </label>
                        <input
                          id="survey-title"
                          type="text"
                          className="survey-input"
                          maxLength={200}
                          value={title}
                          aria-invalid={errorByField.has('title')}
                          aria-describedby={errorByField.has('title') ? 'survey-title-error' : undefined}
                          onChange={(event) => {
                            setTitle(event.target.value);
                            setIsDirty(true);
                            setFieldErrors((prev) => prev.filter((e) => e.field !== 'title'));
                          }}
                        />
                        {errorByField.has('title') && (
                          <p className="survey-field__error" id="survey-title-error" role="alert">
                            {errorByField.get('title')}
                          </p>
                        )}
                      </div>

                      <div className="survey-record-header__actions">
                        <div className="survey-record-header__btn-row">
                          <button
                            type="button"
                            className="admin-btn--primary"
                            disabled={isSaving}
                            onClick={() => void handleSave()}
                          >
                            {isSaving ? 'Đang lưu...' : 'Lưu chỉnh sửa'}
                          </button>
                        </div>
                        <div className="survey-save-status" aria-live="polite">
                          {isDirty && <span className="survey-save-status__dirty">Có chỉnh sửa chưa lưu</span>}
                          {savedAtLabel && !isDirty && <span className="survey-save-status__ok">{savedAtLabel}</span>}
                        </div>
                      </div>
                    </div>
                  </section>

                  <div className="survey-edit-layout">
                    <aside className="survey-sections-nav" aria-label="Danh sách mục khảo sát">
                      <button
                        type="button"
                        className="survey-sections-nav__mobile-toggle"
                        aria-expanded={mobileNavOpen}
                        onClick={() => setMobileNavOpen((prev) => !prev)}
                      >
                        <span>
                          Mục {activeSectionIndex + 1}/{sectionCount}: {activeSection.title}
                        </span>
                        <span>{mobileNavOpen ? '▲' : '▼'}</span>
                      </button>

                      <ol
                        className={`survey-sections-nav__list${mobileNavOpen ? ' survey-sections-nav__list--open' : ''}`}
                      >
                        {formDef.sections.map((section, idx) => {
                          const visibleInSection = section.fields.filter((f) => visibleFieldKeys.has(f.key));
                          const answeredInSection = visibleInSection.filter((f) =>
                            isAnsweredValue(f, valuesByKey[f.key]),
                          ).length;
                          const errCount = section.fields.filter((f) => errorByField.has(f.key)).length;
                          const isActive = idx === activeSectionIndex;

                          return (
                            <li key={section.key}>
                              <button
                                type="button"
                                className={`survey-sections-nav__item${isActive ? ' survey-sections-nav__item--active' : ''}`}
                                aria-current={isActive ? 'step' : undefined}
                                onClick={() => {
                                  setActiveSectionIndex(idx);
                                  setMobileNavOpen(false);
                                }}
                              >
                                <span className="survey-sections-nav__title">
                                  {idx + 1}. {section.title}
                                </span>
                                <span className="survey-sections-nav__counts">
                                  {answeredInSection}/{visibleInSection.length}
                                  {errCount > 0 && (
                                    <span className="survey-sections-nav__err-badge" title={`${errCount} lỗi`}>
                                      {errCount} lỗi
                                    </span>
                                  )}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ol>
                    </aside>

                    <main className="survey-edit-main">
                      <section className="survey-card" aria-labelledby="active-section-heading">
                        <div className="survey-section-header">
                          <p className="survey-section-header__step">
                            Mục {activeSectionIndex + 1} / {sectionCount}
                          </p>
                          <h2 id="active-section-heading" className="survey-card__title">
                            {activeSection.title}
                          </h2>
                        </div>

                        <div className="survey-fields-stack">
                          {activeSection.fields.map((field) => {
                            if (!visibleFieldKeys.has(field.key)) return null;
                            const rawParent = field.optionsFrom ? valuesByKey[field.optionsFrom] : undefined;
                            const parentValue = isSingleValue(rawParent) ? rawParent.value : undefined;

                            return (
                              <SurveyFieldInput
                                key={field.key}
                                field={field}
                                value={valuesByKey[field.key]}
                                parentValue={parentValue}
                                error={errorByField.get(field.key)}
                                isModified={modifiedFieldKeys.has(field.key)}
                                disabled={false}
                                audience="admin"
                                onChange={(nextVal) => handleFieldChange(field.key, nextVal)}
                                recordId={record.id}
                                mediaItems={record.media.filter((m) => m.field === field.key)}
                                defaultMapCenter={defaultMapCenter}
                                onMediaAdded={handleMediaAdded}
                                onMediaRemoved={(mediaId, newRevision) =>
                                  handleMediaRemoved(field.key, mediaId, newRevision)
                                }
                              />
                            );
                          })}
                        </div>

                        <div className="survey-section-pager">
                          <button
                            type="button"
                            disabled={activeSectionIndex <= 0}
                            onClick={() => setActiveSectionIndex((i) => Math.max(0, i - 1))}
                          >
                            ← Mục trước
                          </button>
                          <button
                            type="button"
                            className="admin-btn--primary"
                            disabled={isSaving}
                            onClick={() => void handleSave()}
                          >
                            {isSaving ? 'Đang lưu...' : 'Lưu chỉnh sửa'}
                          </button>
                          <button
                            type="button"
                            disabled={activeSectionIndex >= sectionCount - 1}
                            onClick={() => setActiveSectionIndex((i) => Math.min(sectionCount - 1, i + 1))}
                          >
                            Mục tiếp theo →
                          </button>
                        </div>
                      </section>

                      <section className="survey-card" aria-labelledby="survey-links-heading">
                        <h2 id="survey-links-heading" className="survey-card__title">
                          Liên kết với đối tượng đã có trong làng (tuỳ chọn)
                        </h2>
                        <p className="survey-field__help">
                          Hồ sơ khảo sát chỉ liên kết tham chiếu tới bản ghi cùng làng, không ghi đè dữ liệu đã biên tập.
                        </p>
                        <div className="survey-links-grid">
                          <div className="survey-field">
                            <label className="survey-field__label" htmlFor="survey-link-heritageBuildingId">
                              Công trình di sản
                            </label>
                            <select
                              id="survey-link-heritageBuildingId"
                              className="survey-select"
                              value={links.heritageBuildingId ?? ''}
                              aria-invalid={errorByField.has('links.heritageBuildingId')}
                              onChange={(e) => {
                                setLinks((prev) => ({ ...prev, heritageBuildingId: e.target.value || null }));
                                setIsDirty(true);
                              }}
                            >
                              <option value="">— Không liên kết —</option>
                              {linkOptions?.buildings.map((b) => (
                                <option key={b.id} value={b.id}>
                                  {b.name}
                                </option>
                              ))}
                            </select>
                            {errorByField.has('links.heritageBuildingId') && (
                              <p className="survey-field__error" role="alert">
                                {errorByField.get('links.heritageBuildingId')}
                              </p>
                            )}
                          </div>

                          <div className="survey-field">
                            <label className="survey-field__label" htmlFor="survey-link-siteId">
                              Điểm / khu vực trên bản đồ
                            </label>
                            <select
                              id="survey-link-siteId"
                              className="survey-select"
                              value={links.siteId ?? ''}
                              aria-invalid={errorByField.has('links.siteId')}
                              onChange={(e) => {
                                setLinks((prev) => ({ ...prev, siteId: e.target.value || null }));
                                setIsDirty(true);
                              }}
                            >
                              <option value="">— Không liên kết —</option>
                              {linkOptions?.sites.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                </option>
                              ))}
                            </select>
                            {errorByField.has('links.siteId') && (
                              <p className="survey-field__error" role="alert">
                                {errorByField.get('links.siteId')}
                              </p>
                            )}
                          </div>

                          <div className="survey-field">
                            <label className="survey-field__label" htmlFor="survey-link-intangibleHeritageItemId">
                              Di sản văn hóa phi vật thể
                            </label>
                            <select
                              id="survey-link-intangibleHeritageItemId"
                              className="survey-select"
                              value={links.intangibleHeritageItemId ?? ''}
                              aria-invalid={errorByField.has('links.intangibleHeritageItemId')}
                              onChange={(e) => {
                                setLinks((prev) => ({ ...prev, intangibleHeritageItemId: e.target.value || null }));
                                setIsDirty(true);
                              }}
                            >
                              <option value="">— Không liên kết —</option>
                              {linkOptions?.intangibleItems.map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.name}
                                </option>
                              ))}
                            </select>
                            {errorByField.has('links.intangibleHeritageItemId') && (
                              <p className="survey-field__error" role="alert">
                                {errorByField.get('links.intangibleHeritageItemId')}
                              </p>
                            )}
                          </div>

                          <div className="survey-field">
                            <label className="survey-field__label" htmlFor="survey-link-craftProductId">
                              Sản phẩm làng nghề
                            </label>
                            <select
                              id="survey-link-craftProductId"
                              className="survey-select"
                              value={links.craftProductId ?? ''}
                              aria-invalid={errorByField.has('links.craftProductId')}
                              onChange={(e) => {
                                setLinks((prev) => ({ ...prev, craftProductId: e.target.value || null }));
                                setIsDirty(true);
                              }}
                            >
                              <option value="">— Không liên kết —</option>
                              {linkOptions?.craftProducts.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                </option>
                              ))}
                            </select>
                            {errorByField.has('links.craftProductId') && (
                              <p className="survey-field__error" role="alert">
                                {errorByField.get('links.craftProductId')}
                              </p>
                            )}
                          </div>
                        </div>
                      </section>

                      <HiddenFieldMediaBlock
                        formDef={formDef}
                        recordId={record.id}
                        mediaItems={record.media}
                        visibleFieldKeys={visibleFieldKeys}
                        canRemove={true}
                        headingTag="h2"
                        onMediaRemoved={handleMediaRemoved}
                      />
                    </main>
                  </div>
                </>
              )
            )}
          </div>

          <aside className="survey-review-panel" aria-label="Bảng duyệt hồ sơ">
            <section className="survey-card survey-panel-card" aria-labelledby="panel-contributor-heading">
              <h2 id="panel-contributor-heading" className="survey-panel-card__title">
                Người gửi
              </h2>
              <dl className="survey-panel-dl">
                <div>
                  <dt>Họ tên</dt>
                  <dd>{contributorDisplayName}</dd>
                </div>
                <div>
                  <dt>
                    Liên hệ <span className="survey-nonpublic-tag">Không công khai</span>
                  </dt>
                  <dd>{record.contributorContact?.trim() || 'Không cung cấp'}</dd>
                </div>
                <div>
                  <dt>Đồng ý gửi lúc</dt>
                  <dd>{record.consentAt ? formatSurveyDateTime(record.consentAt) : '—'}</dd>
                </div>
              </dl>
            </section>

            <section
              className="survey-card survey-panel-card survey-category-card"
              aria-labelledby="panel-category-heading"
            >
              <h2 id="panel-category-heading" className="survey-panel-card__title">
                Danh mục tài nguyên
              </h2>
              {record.categories?.primary ? (
                <div className="survey-category-card__content">
                  <div className="survey-category-card__group">
                    <span className="survey-category-card__label">Mục chính</span>
                    <p
                      className="survey-category-card__path"
                      data-testid="primary-category-path"
                      data-category-code={record.categories.primary.code}
                    >
                      {record.categories.primary.path.join(' › ')}
                    </p>
                    {(() => {
                      const primaryCatNode = resourceCatalogue.find(
                        (n) => n.code === record.categories.primary?.code,
                      );
                      return primaryCatNode && !primaryCatNode.selectable ? (
                        <div className="survey-category-card__inactive-note">
                          <span className="survey-cat-badge survey-cat-badge--inactive">Ngừng sử dụng</span>
                          <span>Danh mục đã ngừng sử dụng nhưng vẫn giữ nguyên trên hồ sơ cũ.</span>
                        </div>
                      ) : null;
                    })()}
                  </div>
                  {record.categories.secondary.length > 0 && (
                    <div className="survey-category-card__group">
                      <span className="survey-category-card__label">Mục phụ</span>
                      <div className="survey-cat-chips" data-testid="secondary-category-chips">
                        {record.categories.secondary.map((sec) => {
                          const secNode = resourceCatalogue.find((n) => n.code === sec.code);
                          return (
                            <span
                              key={sec.code}
                              className="survey-cat-chip survey-cat-chip--readonly"
                              title={sec.path.join(' › ')}
                              data-category-code={sec.code}
                            >
                              <span>{sec.name}</span>
                              {secNode && !secNode.selectable && (
                                <span className="survey-cat-badge survey-cat-badge--inactive">Ngừng sử dụng</span>
                              )}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="survey-category-card__empty">
                  <p className="survey-category-card__empty-title">Chưa chọn danh mục</p>
                  <p className="survey-panel-card__hint">
                    {record.status === 'draft'
                      ? 'Hồ sơ đang soạn nháp — chỉ có thể gán danh mục sau khi người gửi nộp hồ sơ.'
                      : 'Cần chọn danh mục tài nguyên chính trước khi duyệt.'}
                  </p>
                </div>
              )}

              {record.status !== 'draft' && canEdit && (
                <button
                  type="button"
                  className={
                    record.categories?.primary
                      ? 'survey-panel-fullbtn'
                      : 'admin-btn--primary survey-panel-fullbtn'
                  }
                  disabled={isSaving || isSubmittingReview || isSavingCategories}
                  onClick={() => {
                    setCategoryDialogError(null);
                    setIsCategoryPickerOpen(true);
                  }}
                >
                  {record.categories?.primary ? 'Đổi danh mục' : 'Chọn danh mục'}
                </button>
              )}
            </section>

            <section className="survey-card survey-panel-card" aria-labelledby="panel-decision-heading">
              <h2 id="panel-decision-heading" className="survey-panel-card__title">
                Quyết định duyệt
              </h2>
              {record.status === 'submitted' ? (
                canReview ? (
                  <div className="survey-review-actions">
                    <p className="survey-panel-card__hint">
                      Kiểm tra nội dung, chỉnh sửa nếu cần rồi chọn quyết định. Duyệt không tự công bố lên trang công
                      khai.
                    </p>
                    <button
                      type="button"
                      className="admin-btn--primary"
                      disabled={isSaving || isSubmittingReview}
                      onClick={() => setActiveDecision('approve')}
                    >
                      Duyệt
                    </button>
                    {record.returnAllowed && (
                      <button
                        type="button"
                        disabled={isSaving || isSubmittingReview}
                        onClick={() => setActiveDecision('return')}
                      >
                        Trả lại để bổ sung
                      </button>
                    )}
                    <button
                      type="button"
                      className="admin-btn--danger"
                      disabled={isSaving || isSubmittingReview}
                      onClick={() => setActiveDecision('reject')}
                    >
                      Từ chối
                    </button>
                    {!record.returnAllowed && (
                      <p className="survey-panel-card__note-muted" data-testid="return-disabled-note">
                        Hồ sơ của người dân gửi không trả lại được để sửa; Ban quản lý có thể tự chỉnh sửa trước khi duyệt
                        hoặc từ chối.
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="survey-panel-card__hint">
                    Tài khoản hiện tại không có quyền ra quyết định duyệt hồ sơ.
                  </p>
                )
              ) : record.status === 'draft' ? (
                <p className="survey-panel-card__hint">
                  Người gửi đang soạn nháp — chỉ có thể duyệt sau khi hồ sơ được gửi.
                </p>
              ) : (
                <dl className="survey-panel-dl">
                  <div>
                    <dt>Kết quả</dt>
                    <dd>
                      <span className={`survey-status-badge survey-status-badge--${record.status}`}>
                        {statusLabel(record.status)}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>Thời điểm duyệt</dt>
                    <dd>{formatSurveyDateTime(record.reviewedAt)}</dd>
                  </div>
                  {record.reviewNote && (
                    <div>
                      <dt>Lý do / ghi chú</dt>
                      <dd className="survey-panel-note">{record.reviewNote}</dd>
                    </div>
                  )}
                </dl>
              )}
            </section>

            {record.submittedSnapshot && (
              <section className="survey-card survey-panel-card" aria-labelledby="panel-snapshot-heading">
                <h2 id="panel-snapshot-heading" className="survey-panel-card__title">
                  Bản gốc người gửi
                </h2>
                <p className="survey-panel-card__hint">
                  Nộp lúc {formatSurveyDateTime(record.submittedSnapshot.createdAt)}.{' '}
                  {totalModifiedCount > 0
                    ? `Hiện có ${totalModifiedCount} mục đã sửa so với bản gốc.`
                    : 'Chưa có chỉnh sửa so với bản gốc.'}
                </p>
                <button
                  type="button"
                  className={showOriginalSnapshot ? 'admin-btn--primary survey-panel-fullbtn' : 'survey-panel-fullbtn'}
                  aria-pressed={showOriginalSnapshot}
                  onClick={() => setShowOriginalSnapshot((prev) => !prev)}
                >
                  {showOriginalSnapshot ? 'Quay lại bản hiện tại' : 'Xem bản gốc người gửi'}
                </button>
              </section>
            )}

            <section className="survey-card survey-panel-card" aria-labelledby="panel-history-heading">
              <h2 id="panel-history-heading" className="survey-panel-card__title">
                Lịch sử
              </h2>
              {record.events.length === 0 ? (
                <p className="survey-panel-card__hint">Chưa có sự kiện nào được ghi nhận.</p>
              ) : (
                <ol className="survey-history-list">
                  {record.events.map((ev) => (
                    <li key={ev.id} className="survey-history-item">
                      <div className="survey-history-item__head">
                        <strong className="survey-history-item__action">{formatEventLabel(ev)}</strong>
                        <time className="survey-history-item__time" dateTime={ev.createdAt}>
                          {formatSurveyDateTime(ev.createdAt)}
                        </time>
                      </div>
                      {ev.note && <p className="survey-history-item__note">{ev.note}</p>}
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </aside>
        </div>
      )}

      <ReviewDecisionDialog
        decision={activeDecision}
        recordTitle={record?.title ?? title}
        isDirty={isDirty}
        isSubmitting={isSubmittingReview}
        hasPrimaryCategory={Boolean(record?.categories?.primary)}
        onOpenCategoryPicker={() => {
          setCategoryDialogError(null);
          setIsCategoryPickerOpen(true);
        }}
        onCancel={() => {
          if (!isSubmittingReview) setActiveDecision(null);
        }}
        onConfirm={(note) => void handleConfirmReview(note)}
      />

      {record && formDef && (
        <ResourceCategoryPickerDialog
          isOpen={isCategoryPickerOpen}
          catalogue={resourceCatalogue}
          suggestedCodes={record.suggestedCategoryCodes ?? []}
          formTitle={formDef.displayName}
          recordStatus={record.status}
          initialCategories={record.categories ?? { primary: null, secondary: [] }}
          isDirty={isDirty}
          isSaving={isSavingCategories}
          errorMessage={categoryDialogError}
          onCancel={() => {
            if (!isSavingCategories) {
              setIsCategoryPickerOpen(false);
              setCategoryDialogError(null);
            }
          }}
          onSave={(selection) => void handleSaveCategories(selection)}
        />
      )}
    </div>
  );
}
