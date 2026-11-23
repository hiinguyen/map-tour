import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ConfirmSubmitDialog } from '../components/survey/ConfirmSubmitDialog';
import { HiddenFieldMediaBlock } from '../components/survey/HiddenFieldMediaBlock';
import { SurveyFieldInput } from '../components/survey/SurveyFieldInput';
import { formatSurveyDateTime, SurveyReview } from '../components/survey/SurveyReview';
import { useSites } from '../context/SitesContext';
import { useVillage } from '../context/VillageContext';
import { getContributeGroup } from '../lib/contributeGroups';
import {
  getSessionContributionToken,
  removeSessionContributionToken,
  setSessionContributionToken,
} from '../lib/contributionStorage';
import {
  createPublicSurveyClient,
  SurveyApiError,
  SurveyClientProvider,
  useSurveyClient,
} from '../lib/surveyClient';
import {
  buildSaveBuckets,
  clearIncompatibleChildren,
  evaluateVisibleFieldKeys,
  findSectionIndexForField,
  isAnsweredValue,
  isSingleValue,
} from '../lib/surveyFormLogic';
import type {
  ContributionRecordDto,
  FieldError,
  FormDef,
  GeoPointValue,
  UploadSurveyMediaResult,
} from '../lib/surveyTypes';
import { villageContributePath, villageHomePath } from '../routes';

const TIME_FORMATTER = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
});

interface LocationTokenState {
  token?: string;
}

interface GroupedErrorBucket {
  key: string;
  title: string;
  errors: FieldError[];
}

function mergeBucketsToFlat(record: ContributionRecordDto): Record<string, unknown> {
  return {
    ...(record.answers ?? {}),
    ...(record.restrictedAnswers ?? {}),
  };
}

function groupErrorsBySection(formDef: FormDef, errors: FieldError[]): GroupedErrorBucket[] {
  const generalErrors: FieldError[] = [];
  const sectionMap = new Map<number, FieldError[]>();
  const otherErrors: FieldError[] = [];

  for (const err of errors) {
    if (err.field === 'title') {
      generalErrors.push(err);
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
    groups.push({ key: 'general', title: 'Tiêu đề hồ sơ', errors: generalErrors });
  }
  formDef.sections.forEach((section, idx) => {
    const sectionErrors = sectionMap.get(idx);
    if (sectionErrors && sectionErrors.length > 0) {
      groups.push({
        key: `section-${section.key}`,
        title: `Bước ${idx + 1}: ${section.title}`,
        errors: sectionErrors,
      });
    }
  });
  if (otherErrors.length > 0) {
    groups.push({ key: 'other', title: 'Lỗi khác', errors: otherErrors });
  }
  return groups;
}

function SessionEndedView({ villageSlug }: { villageSlug: string }) {
  return (
    <div className="contrib-page">
      <div className="contrib-shell contrib-shell--narrow">
        <section className="contrib-sheet" aria-labelledby="contrib-session-ended-heading">
          <h1 id="contrib-session-ended-heading" className="contrib-sheet__title">
            Phiên đóng góp đã kết thúc
          </h1>
          <p className="contrib-sheet__lead">
            Vì lý do bảo mật, hồ sơ chỉ mở được trong phiên bạn đang điền. Bạn có thể bắt đầu một đóng góp mới.
          </p>
          <div className="contrib-sheet__actions">
            <Link className="contrib-btn contrib-btn--primary contrib-btn--lg" to={villageContributePath(villageSlug)}>
              Bắt đầu đóng góp mới
            </Link>
            <Link className="contrib-btn contrib-btn--ghost contrib-btn--lg" to={villageHomePath(villageSlug)}>
              Về trang làng
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}

export function ContributeWizardPage() {
  const { villageSlug = '', recordId = '' } = useParams<{ villageSlug: string; recordId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const stateToken = (location.state as LocationTokenState | null)?.token;

  const [token, setToken] = useState<string | null>(() => {
    if (stateToken && recordId) {
      setSessionContributionToken(recordId, stateToken);
      return stateToken;
    }
    return recordId ? getSessionContributionToken(recordId) : null;
  });

  // Persist router state token into tab sessionStorage and immediately scrub router history state
  useEffect(() => {
    if (stateToken && recordId) {
      setSessionContributionToken(recordId, stateToken);
      setToken(stateToken);
      navigate(location.pathname, { replace: true, state: null });
      return;
    }
    setToken(recordId ? getSessionContributionToken(recordId) : null);
  }, [recordId, stateToken, location.pathname, navigate]);

  const publicClient = useMemo(() => (token ? createPublicSurveyClient(token) : null), [token]);

  if (!token || !publicClient) {
    return <SessionEndedView villageSlug={villageSlug} />;
  }

  return (
    <SurveyClientProvider client={publicClient}>
      <ContributeWizardContent recordId={recordId} villageSlug={villageSlug} />
    </SurveyClientProvider>
  );
}

function ContributeWizardContent({ recordId, villageSlug }: { recordId: string; villageSlug: string }) {
  const navigate = useNavigate();
  const client = useSurveyClient();
  const { village } = useVillage();
  const { sites } = useSites();

  const [formDef, setFormDef] = useState<FormDef | null>(null);
  const [record, setRecord] = useState<ContributionRecordDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isSessionEnded, setIsSessionEnded] = useState(false);

  // Editable wizard state
  const [title, setTitle] = useState('');
  const [valuesByKey, setValuesByKey] = useState<Record<string, unknown>>({});
  const [isDirty, setIsDirty] = useState(false);

  // Step / review / returned-gate state
  const [viewMode, setViewMode] = useState<'edit' | 'review'>('edit');
  const [activeStep, setActiveStep] = useState(0);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [pendingFocusField, setPendingFocusField] = useState<string | null>(null);
  const [editingReturned, setEditingReturned] = useState(false);

  // Save & submit state
  const [isSaving, setIsSaving] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [savedAtLabel, setSavedAtLabel] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldError[]>([]);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [hasRevisionConflict, setHasRevisionConflict] = useState(false);

  const statusHeadingRef = useRef<HTMLHeadingElement>(null);

  const defaultMapCenter = useMemo<GeoPointValue | undefined>(() => {
    const firstPos = sites.find((s) => Array.isArray(s.position) && s.position.length >= 2)?.position;
    return firstPos ? { lat: firstPos[0], lng: firstPos[1] } : undefined;
  }, [sites]);

  const loadData = useCallback(async () => {
    if (!recordId) return;
    setIsLoading(true);
    setLoadError(null);
    setIsSessionEnded(false);
    setHasRevisionConflict(false);
    setBannerError(null);
    setFieldErrors([]);
    setIsConfirmOpen(false);
    try {
      const [forms, loaded] = await Promise.all([client.fetchForms(), client.getRecord(recordId)]);
      const matched = forms.find((f) => f.key === loaded.formKey) ?? null;
      if (!matched) {
        setLoadError('Không tìm thấy định nghĩa biểu mẫu cho hồ sơ này.');
        return;
      }
      setFormDef(matched);
      setRecord(loaded);
      setTitle(loaded.title);
      setValuesByKey(mergeBucketsToFlat(loaded));
      setIsDirty(false);
      setSavedAtLabel(null);
      setViewMode('edit');
      setEditingReturned(false);
    } catch (err) {
      if (err instanceof SurveyApiError && err.status === 404) {
        removeSessionContributionToken(recordId);
        setIsSessionEnded(true);
      } else {
        setLoadError(
          err instanceof SurveyApiError
            ? err.message
            : 'Không tải được hồ sơ lúc này. Vui lòng thử lại sau.',
        );
      }
    } finally {
      setIsLoading(false);
    }
  }, [client, recordId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Warn before browser tab close / reload when unsaved edits exist
  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  // Scroll & focus target field reliably after jumping from validation summary or review
  useEffect(() => {
    if (!pendingFocusField || viewMode !== 'edit') return;
    const targetKey = pendingFocusField;
    setPendingFocusField(null);

    const elementId = targetKey === 'title' ? 'contrib-record-title' : `survey-field-${targetKey}`;
    const frame = window.requestAnimationFrame(() => {
      const el = document.getElementById(elementId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pendingFocusField, viewMode, activeStep]);

  const visibleFieldKeys = useMemo(() => {
    if (!formDef) return new Set<string>();
    return evaluateVisibleFieldKeys(formDef, valuesByKey);
  }, [formDef, valuesByKey]);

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

  const canEdit = record?.status === 'draft' || record?.status === 'returned';
  const showReturnedOverview = record?.status === 'returned' && !editingReturned;

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!record || !formDef || isSaving || isSubmitting || !canEdit) return false;

    setIsSaving(true);
    setBannerError(null);
    setHasRevisionConflict(false);
    setFieldErrors([]);

    try {
      const { answers, restrictedAnswers } = buildSaveBuckets(formDef, valuesByKey);
      const updated = (await client.save(record.id, {
        revision: record.revision,
        title,
        answers,
        restrictedAnswers,
      })) as ContributionRecordDto;

      const timeText = TIME_FORMATTER.format(new Date());
      setRecord(updated);
      setTitle(updated.title);
      setValuesByKey(mergeBucketsToFlat(updated));
      setIsDirty(false);
      setSavedAtLabel(`Đã lưu tạm lúc ${timeText}`);
      setLiveStatus(`Đã lưu tạm lúc ${timeText}.`);
      return true;
    } catch (error) {
      if (error instanceof SurveyApiError) {
        if (error.status === 409 && error.code === 'revision_conflict') {
          setHasRevisionConflict(true);
          setLiveStatus('Hồ sơ đã được cập nhật ở nơi khác — tải lại để tiếp tục.');
        } else if (error.status === 400 && error.errors && error.errors.length > 0) {
          setFieldErrors(error.errors);
          setBannerError(error.message);
          setLiveStatus(`Chưa lưu được: có ${error.errors.length} mục cần chỉnh sửa.`);
          jumpToField(error.errors[0].field);
        } else if (error.status === 413) {
          const msg = 'Hồ sơ quá lớn để lưu một lần — hãy rút gọn nội dung dài.';
          setBannerError(msg);
          setLiveStatus(msg);
        } else {
          setBannerError(error.message);
          setLiveStatus(error.message);
        }
      } else {
        const msg = 'Không lưu được lúc này — dữ liệu bạn nhập vẫn còn trên trang.';
        setBannerError(msg);
        setLiveStatus(msg);
      }
      return false;
    } finally {
      setIsSaving(false);
    }
  }, [record, formDef, isSaving, isSubmitting, canEdit, valuesByKey, client, title]);

  // Ctrl+S / Cmd+S shortcut
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!canEdit || showReturnedOverview || viewMode !== 'edit') return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [canEdit, showReturnedOverview, viewMode, handleSave]);

  function handleGuardedNavigate(path: string) {
    if (isDirty) {
      const leave = window.confirm('Bạn có thay đổi chưa lưu. Rời khỏi trang này và bỏ qua thay đổi chưa lưu?');
      if (!leave) return;
    }
    navigate(path);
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
    if (record?.status === 'returned' && !editingReturned) {
      setEditingReturned(true);
    }
    if (viewMode !== 'edit') {
      setViewMode('edit');
    }
    if (fieldKey !== 'title') {
      const targetIdx = findSectionIndexForField(formDef, fieldKey);
      if (targetIdx >= 0) {
        setActiveStep(targetIdx);
        setMobileSheetOpen(false);
      }
    }
    setPendingFocusField(fieldKey);
  }

  function handleEditSectionFromReview(sectionIndex: number) {
    setActiveStep(sectionIndex);
    setMobileSheetOpen(false);
    setViewMode('edit');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function handleEnterReview() {
    if (!canEdit || isSaving || isSubmitting) return;
    if (isDirty) {
      const saved = await handleSave();
      if (!saved) return;
    }
    setBannerError(null);
    setHasRevisionConflict(false);
    setViewMode('review');
    setLiveStatus('Đã chuyển sang màn hình xem lại trước khi gửi.');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function handleConfirmSubmit() {
    if (!record || !client.submit || isSubmitting || !canEdit) return;

    setIsSubmitting(true);
    setBannerError(null);
    setHasRevisionConflict(false);

    try {
      const submitted = await client.submit(record.id, record.revision);
      // Drop the in-session write credential immediately after a successful submit
      removeSessionContributionToken(record.id);
      setIsConfirmOpen(false);
      setRecord(submitted);
      setTitle(submitted.title);
      setValuesByKey(mergeBucketsToFlat(submitted));
      setIsDirty(false);
      setFieldErrors([]);
      setViewMode('edit');
      setEditingReturned(false);
      setLiveStatus('Cảm ơn bạn! Thông tin đã được gửi tới Ban quản lý.');
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        statusHeadingRef.current?.focus();
      });
    } catch (error) {
      setIsConfirmOpen(false);
      if (error instanceof SurveyApiError) {
        if (error.status === 422 && error.errors && error.errors.length > 0) {
          setFieldErrors(error.errors);
          setBannerError(null);
          setLiveStatus(`Chưa thể gửi: còn ${error.errors.length} mục bắt buộc cần bổ sung.`);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        } else if (error.status === 409 && error.code === 'revision_conflict') {
          setHasRevisionConflict(true);
          setLiveStatus('Hồ sơ đã được cập nhật ở nơi khác — tải lại để tiếp tục.');
        } else {
          setBannerError(error.message);
          setLiveStatus(error.message);
        }
      } else {
        setBannerError('Không gửi được hồ sơ lúc này. Vui lòng thử lại.');
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  const groupMeta = getContributeGroup(record?.formKey);

  if (isLoading) {
    return (
      <div className="contrib-page">
        <div className="contrib-shell contrib-shell--narrow">
          <p className="contrib-loading" role="status">
            Đang mở hồ sơ của bạn...
          </p>
        </div>
      </div>
    );
  }

  if (isSessionEnded) {
    return <SessionEndedView villageSlug={villageSlug} />;
  }

  if (loadError || !record || !formDef) {
    return (
      <div className="contrib-page">
        <div className="contrib-shell contrib-shell--narrow">
          <section className="contrib-sheet">
            <h1 className="contrib-sheet__title">Không mở được hồ sơ</h1>
            <p className="contrib-sheet__lead">{loadError ?? 'Không tìm thấy dữ liệu hồ sơ.'}</p>
            <div className="contrib-sheet__actions">
              <button type="button" className="contrib-btn contrib-btn--primary" onClick={() => void loadData()}>
                Thử lại
              </button>
              <Link className="contrib-btn contrib-btn--secondary" to={villageContributePath(villageSlug)}>
                Bắt đầu đóng góp mới
              </Link>
            </div>
          </section>
        </div>
      </div>
    );
  }

  // ---- Status views: submitted / approved / rejected / returned overview ----

  if (record.status === 'submitted') {
    return (
      <div className="contrib-page">
        <div className="contrib-shell contrib-shell--medium">
          <section className="contrib-sheet contrib-status-sheet" aria-labelledby="contrib-submitted-heading">
            <div className="contrib-status-stamp" aria-label="Trạng thái hồ sơ">
              <span className="contrib-status-stamp__seal">Đang chờ duyệt</span>
            </div>
            <h1
              id="contrib-submitted-heading"
              ref={statusHeadingRef}
              tabIndex={-1}
              className="contrib-status-sheet__title"
            >
              Cảm ơn bạn! Thông tin đã được gửi tới Ban quản lý.
            </h1>
            <p className="contrib-status-sheet__record">
              <strong>{record.title}</strong>
              {groupMeta ? ` · ${groupMeta.name}` : ''}
            </p>
            {record.submittedAt && (
              <p className="contrib-status-sheet__meta">
                Thời điểm gửi: {formatSurveyDateTime(record.submittedAt)}
              </p>
            )}
            <p className="contrib-sheet__lead">
              Ban quản lý {village?.name ?? 'làng'} sẽ đọc, kiểm tra và xếp vào danh mục phù hợp trước khi sử dụng;
              thông tin không tự động công bố công khai.
            </p>

            <div className="contrib-sheet__actions">
              <Link className="contrib-btn contrib-btn--primary contrib-btn--lg" to={villageContributePath(villageSlug)}>
                Gửi thêm một đóng góp
              </Link>
              <Link className="contrib-btn contrib-btn--secondary contrib-btn--lg" to={villageHomePath(villageSlug)}>
                Về trang làng
              </Link>
            </div>
          </section>
        </div>
      </div>
    );
  }

  if (record.status === 'approved') {
    return (
      <div className="contrib-page">
        <div className="contrib-shell contrib-shell--medium">
          <div className="contrib-back-row">
            <Link className="contrib-back-link" to={villageContributePath(villageSlug)}>
              Quay về trang đóng góp
            </Link>
          </div>
          <section className="contrib-sheet contrib-status-sheet" aria-labelledby="contrib-approved-heading">
            <div className="contrib-status-stamp contrib-status-stamp--approved">
              <span className="contrib-status-stamp__seal">Đã tiếp nhận</span>
            </div>
            <h1 id="contrib-approved-heading" className="contrib-status-sheet__title">
              Đã được Ban quản lý tiếp nhận
            </h1>
            <p className="contrib-status-sheet__record">
              <strong>{record.title}</strong>
              {groupMeta ? ` · ${groupMeta.name}` : ''}
            </p>
            {record.reviewedAt && (
              <p className="contrib-status-sheet__meta">
                Thời điểm tiếp nhận: {formatSurveyDateTime(record.reviewedAt)}
              </p>
            )}
            <p className="contrib-sheet__lead">
              Cảm ơn sự đóng góp của bạn. Hồ sơ đã được Ban quản lý lưu vào kho tư liệu nội bộ của làng và chuyển sang
              chế độ chỉ đọc.
            </p>
          </section>

          <div className="contrib-review contrib-review--readonly">
            <SurveyReview
              formDef={formDef}
              record={record}
              hideLinks
              audience="public"
              groupDisplayName={groupMeta?.name}
              heading="Chi tiết hồ sơ đã tiếp nhận"
            />
          </div>
        </div>
      </div>
    );
  }

  if (record.status === 'rejected') {
    return (
      <div className="contrib-page">
        <div className="contrib-shell contrib-shell--medium">
          <div className="contrib-back-row">
            <Link className="contrib-back-link" to={villageContributePath(villageSlug)}>
              Quay về trang đóng góp
            </Link>
          </div>
          <section className="contrib-sheet contrib-status-sheet" aria-labelledby="contrib-rejected-heading">
            <div className="contrib-status-stamp contrib-status-stamp--muted">
              <span className="contrib-status-stamp__seal">Không tiếp nhận</span>
            </div>
            <h1 id="contrib-rejected-heading" className="contrib-status-sheet__title">
              Hồ sơ chưa được tiếp nhận
            </h1>
            <p className="contrib-status-sheet__record">
              <strong>{record.title}</strong>
              {groupMeta ? ` · ${groupMeta.name}` : ''}
            </p>
            {record.reviewNote && (
              <div className="contrib-review-note-box" role="note">
                <strong className="contrib-review-note-box__label">Lý do từ Ban quản lý</strong>
                <p>{record.reviewNote}</p>
              </div>
            )}
            <p className="contrib-sheet__lead">Hồ sơ này đã đóng và ở chế độ chỉ đọc.</p>
          </section>

          <div className="contrib-review contrib-review--readonly">
            <SurveyReview
              formDef={formDef}
              record={record}
              hideLinks
              audience="public"
              groupDisplayName={groupMeta?.name}
              heading="Chi tiết hồ sơ"
            />
          </div>
        </div>
      </div>
    );
  }

  if (showReturnedOverview) {
    return (
      <div className="contrib-page">
        <div className="contrib-shell contrib-shell--medium">
          <div className="contrib-back-row">
            <Link className="contrib-back-link" to={villageContributePath(villageSlug)}>
              Quay về trang đóng góp
            </Link>
          </div>

          <section className="contrib-sheet contrib-status-sheet" aria-labelledby="contrib-returned-heading">
            <div className="contrib-status-stamp contrib-status-stamp--returned">
              <span className="contrib-status-stamp__seal">Cần bổ sung</span>
            </div>
            <h1 id="contrib-returned-heading" className="contrib-status-sheet__title">
              Ban quản lý đề nghị bổ sung thông tin
            </h1>
            <p className="contrib-status-sheet__record">
              <strong>{record.title}</strong>
              {groupMeta ? ` · ${groupMeta.name}` : ''}
            </p>

            {record.reviewNote && (
              <div className="contrib-review-note-box" role="note" data-testid="returned-review-note">
                <strong className="contrib-review-note-box__label">Góp ý từ Ban quản lý</strong>
                <p>{record.reviewNote}</p>
              </div>
            )}

            <p className="contrib-sheet__lead">
              Bạn có thể chỉnh sửa lại các mục còn thiếu, tải thêm ảnh hoặc tài liệu rồi gửi lại cho Ban quản lý xem
              xét.
            </p>

            <div className="contrib-sheet__actions">
              <button
                type="button"
                className="contrib-btn contrib-btn--primary contrib-btn--lg"
                onClick={() => {
                  setEditingReturned(true);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
              >
                Bổ sung và gửi lại
              </button>
            </div>
          </section>
        </div>
      </div>
    );
  }

  // ---- Editable wizard (draft or returned while editing) ----

  const sectionCount = formDef.sections.length;
  const activeSection = formDef.sections[activeStep] ?? formDef.sections[0];
  const visibleActiveFields = activeSection.fields.filter((f) => visibleFieldKeys.has(f.key));
  const allVisibleRestricted =
    visibleActiveFields.length > 0 && visibleActiveFields.every((f) => Boolean(f.restricted));
  const progressPercent = sectionCount > 0 ? Math.round(((activeStep + 1) / sectionCount) * 100) : 0;

  return (
    <div className="contrib-page contrib-page--wizard">
      <div className="u-sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveStatus}
      </div>

      <div className="contrib-shell contrib-shell--wizard">
        <div className="contrib-back-row">
          <button
            type="button"
            className="contrib-back-link"
            onClick={() => handleGuardedNavigate(villageContributePath(villageSlug))}
          >
            Quay về trang đóng góp
          </button>
        </div>

        <header className="contrib-wizard-header">
          <div className="contrib-wizard-header__top">
            <span className="motif-seal contrib-wizard-header__seal" aria-hidden="true">
              {groupMeta?.seal ?? 'Sổ'}
            </span>
            <div className="contrib-wizard-header__titles">
              <p className="contrib-wizard-header__group">
                {groupMeta ? groupMeta.name : formDef.displayName} · {record.villageName}
              </p>
              <h1 className="contrib-wizard-header__h1">
                {viewMode === 'review' ? 'Xem lại trước khi gửi' : title || record.title}
              </h1>
            </div>
          </div>

          {record.status === 'returned' && record.reviewNote && (
            <div className="contrib-review-note-box contrib-review-note-box--inline" role="note">
              <strong className="contrib-review-note-box__label">Góp ý cần bổ sung từ Ban quản lý</strong>
              <p>{record.reviewNote}</p>
            </div>
          )}

          {viewMode === 'edit' && (
            <div className="contrib-progress">
              <div
                className="contrib-progress__bar"
                role="progressbar"
                aria-label="Tiến độ điền biểu mẫu"
                aria-valuenow={activeStep + 1}
                aria-valuemin={1}
                aria-valuemax={sectionCount}
              >
                <div className="contrib-progress__fill" style={{ width: `${progressPercent}%` }} />
              </div>

              {/* Mobile step selector */}
              <div className="contrib-mobile-stepper">
                <button
                  type="button"
                  className="contrib-mobile-stepper__toggle"
                  aria-expanded={mobileSheetOpen}
                  onClick={() => setMobileSheetOpen((prev) => !prev)}
                >
                  <span>
                    Bước {activeStep + 1}/{sectionCount} · {activeSection.title}
                  </span>
                  <span aria-hidden="true">{mobileSheetOpen ? 'Thu gọn' : 'Chọn phần'}</span>
                </button>
                {mobileSheetOpen && (
                  <ol className="contrib-mobile-stepper__sheet">
                    {formDef.sections.map((section, idx) => {
                      const errCount = section.fields.filter((f) => errorByField.has(f.key)).length;
                      const isCurrent = idx === activeStep;
                      return (
                        <li key={section.key}>
                          <button
                            type="button"
                            className={`contrib-mobile-stepper__item${isCurrent ? ' contrib-mobile-stepper__item--active' : ''}`}
                            aria-current={isCurrent ? 'step' : undefined}
                            onClick={() => {
                              setActiveStep(idx);
                              setMobileSheetOpen(false);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                          >
                            <span>
                              {idx + 1}. {section.title}
                            </span>
                            {errCount > 0 && <span className="contrib-step-err">{errCount} lỗi</span>}
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>

              {/* Desktop clickable step rail */}
              <nav className="contrib-steps-rail" aria-label="Các phần của biểu mẫu">
                <ol className="contrib-steps-rail__list">
                  {formDef.sections.map((section, idx) => {
                    const visibleInSection = section.fields.filter((f) => visibleFieldKeys.has(f.key));
                    const answeredCount = visibleInSection.filter((f) =>
                      isAnsweredValue(f, valuesByKey[f.key]),
                    ).length;
                    const errCount = section.fields.filter((f) => errorByField.has(f.key)).length;
                    const isCurrent = idx === activeStep;

                    return (
                      <li key={section.key}>
                        <button
                          type="button"
                          className={`contrib-step-tab${isCurrent ? ' contrib-step-tab--active' : ''}${
                            errCount > 0 ? ' contrib-step-tab--error' : ''
                          }`}
                          aria-current={isCurrent ? 'step' : undefined}
                          onClick={() => {
                            setActiveStep(idx);
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }}
                        >
                          <span className="contrib-step-tab__num">{idx + 1}</span>
                          <span className="contrib-step-tab__label">{section.title}</span>
                          <span className="contrib-step-tab__meta">
                            {errCount > 0 ? `${errCount} lỗi` : `${answeredCount}/${visibleInSection.length}`}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </nav>
            </div>
          )}
        </header>

        {hasRevisionConflict && (
          <div className="contrib-alert contrib-alert--warning" role="alert">
            <span>Hồ sơ đã được cập nhật ở nơi khác — hãy tải lại để tránh mất dữ liệu.</span>
            <button type="button" className="contrib-btn contrib-btn--secondary" onClick={() => void loadData()}>
              Tải lại hồ sơ
            </button>
          </div>
        )}

        {bannerError && (
          <div className="contrib-alert contrib-alert--error" role="alert">
            <span>{bannerError}</span>
          </div>
        )}

        {groupedErrors.length > 0 && (
          <div className="contrib-error-summary" role="alert">
            <h2>Có {fieldErrors.length} mục cần kiểm tra lại:</h2>
            <div className="contrib-error-summary__groups">
              {groupedErrors.map((group) => (
                <div key={group.key} className="contrib-error-summary__group">
                  <h3>{group.title}</h3>
                  <ul>
                    {group.errors.map((err, idx) => (
                      <li key={`${err.field}-${err.code}-${idx}`}>
                        <span>{err.message}</span>
                        <button
                          type="button"
                          className="contrib-link-btn"
                          onClick={() => jumpToField(err.field)}
                        >
                          Đi tới mục này
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        )}

        {viewMode === 'review' ? (
          <div className="contrib-review">
            <div className="contrib-review__intro">
              <p>
                Kiểm tra lại toàn bộ thông tin đã lưu trước khi gửi cho Ban quản lý. Bạn có thể bấm{' '}
                <strong>Sửa mục này</strong> ở từng phần để điều chỉnh.
              </p>
            </div>

            <SurveyReview
              formDef={formDef}
              record={record}
              hideLinks
              audience="public"
              groupDisplayName={groupMeta?.name}
              heading="Tóm tắt hồ sơ của bạn"
              errorByField={errorByField}
              onEditField={jumpToField}
              onEditSection={handleEditSectionFromReview}
              onMediaRemoved={handleMediaRemoved}
            />

            <div className="contrib-review__actions">
              <button
                type="button"
                className="contrib-btn contrib-btn--secondary contrib-btn--lg"
                disabled={isSubmitting}
                onClick={() => setViewMode('edit')}
              >
                Quay lại chỉnh sửa
              </button>
              <button
                type="button"
                className="contrib-btn contrib-btn--primary contrib-btn--lg"
                disabled={isSubmitting}
                onClick={() => setIsConfirmOpen(true)}
              >
                {isSubmitting ? 'Đang gửi...' : 'Gửi hồ sơ'}
              </button>
            </div>

            <ConfirmSubmitDialog
              open={isConfirmOpen}
              recordTitle={record.title}
              isSubmitting={isSubmitting}
              variant="public"
              onCancel={() => setIsConfirmOpen(false)}
              onConfirm={() => void handleConfirmSubmit()}
            />
          </div>
        ) : (
          <div className="contrib-wizard">
            <div className="contrib-sheet contrib-wizard__card">
              {activeStep === 0 && (
                <div className={`contrib-field contrib-title-edit${errorByField.has('title') ? ' contrib-field--error' : ''}`}>
                  <label htmlFor="contrib-record-title" className="contrib-field__label">
                    Tiêu đề hồ sơ <span className="contrib-required">*</span>
                  </label>
                  <input
                    id="contrib-record-title"
                    type="text"
                    className="contrib-input"
                    maxLength={200}
                    value={title}
                    aria-invalid={errorByField.has('title')}
                    aria-describedby={errorByField.has('title') ? 'contrib-record-title-err' : undefined}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      setIsDirty(true);
                      setFieldErrors((prev) => prev.filter((err) => err.field !== 'title'));
                    }}
                  />
                  {errorByField.has('title') && (
                    <p id="contrib-record-title-err" className="contrib-field__error" role="alert">
                      {errorByField.get('title')}
                    </p>
                  )}
                </div>
              )}

              <div className="contrib-wizard__section-head">
                <span className="contrib-wizard__step-count">
                  Bước {activeStep + 1} / {sectionCount}
                </span>
                <h2 className="contrib-wizard__section-title">{activeSection.title}</h2>
                {allVisibleRestricted && (
                  <p className="contrib-wizard__section-privacy">Những thông tin này không hiển thị công khai.</p>
                )}
                <div className="motif-rule-start" aria-hidden="true" />
              </div>

              <div className="contrib-fields-stack">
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
                      disabled={false}
                      audience="public"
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
            </div>

            <HiddenFieldMediaBlock
              formDef={formDef}
              recordId={record.id}
              mediaItems={record.media}
              visibleFieldKeys={visibleFieldKeys}
              canRemove={true}
              audience="public"
              headingTag="h2"
              onMediaRemoved={handleMediaRemoved}
            />

            <div className="contrib-actionbar-wrap">
              {(isSaving || isDirty || savedAtLabel) && (
                <div className="contrib-actionbar__status-strip" aria-live="polite">
                  {isSaving ? (
                    <span className="contrib-save-indicator">Đang lưu...</span>
                  ) : isDirty ? (
                    <span className="contrib-save-indicator contrib-save-indicator--dirty">Chưa lưu</span>
                  ) : (
                    <span className="contrib-save-indicator contrib-save-indicator--saved">{savedAtLabel}</span>
                  )}
                </div>
              )}

              <div className="contrib-actionbar" role="region" aria-label="Thao tác lưu và chuyển bước">
                <div className="contrib-actionbar__inner">
                  <div className="contrib-actionbar__status" aria-live="polite">
                    {isSaving ? (
                      <span className="contrib-save-indicator">Đang lưu...</span>
                    ) : isDirty ? (
                      <span className="contrib-save-indicator contrib-save-indicator--dirty">Chưa lưu</span>
                    ) : savedAtLabel ? (
                      <span className="contrib-save-indicator contrib-save-indicator--saved">{savedAtLabel}</span>
                    ) : (
                      <span className="contrib-save-indicator">
                        Lưu tạm để không mất nội dung khi tải lại trang.
                      </span>
                    )}
                  </div>

                  <div className="contrib-actionbar__buttons">
                    <button
                      type="button"
                      className={`contrib-btn contrib-btn--ghost contrib-actionbar__prev${
                        activeStep <= 0 ? ' contrib-actionbar__prev--first' : ''
                      }`}
                      disabled={activeStep <= 0}
                      onClick={() => {
                        setActiveStep((i) => Math.max(0, i - 1));
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                    >
                      Phần trước
                    </button>

                    <button
                      type="button"
                      className="contrib-btn contrib-btn--secondary contrib-actionbar__save"
                      title="Lưu tạm để không mất nội dung khi tải lại trang."
                      disabled={isSaving}
                      onClick={() => void handleSave()}
                    >
                      {isSaving ? 'Đang lưu...' : 'Lưu tạm'}
                    </button>

                    {activeStep < sectionCount - 1 ? (
                      <button
                        type="button"
                        className="contrib-btn contrib-btn--primary contrib-actionbar__next"
                        onClick={() => {
                          setActiveStep((i) => Math.min(sectionCount - 1, i + 1));
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                      >
                        Phần tiếp theo
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="contrib-btn contrib-btn--primary contrib-actionbar__next"
                        disabled={isSaving}
                        onClick={() => void handleEnterReview()}
                      >
                        Xem lại trước khi gửi
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
