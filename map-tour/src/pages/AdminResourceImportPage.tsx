import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AdminNav } from '../components/AdminNav';
import { ResourceAdminGate } from '../components/resources/ResourceAdminGate';
import { RESOURCE_GROUP_LABELS } from '../lib/resourceApi';
import {
  cancelImportBatch,
  commitImportBatch,
  formatImportRowIssue,
  formatResourceDataErrorMessage,
  getImportBatchDetail,
  IMPORT_BATCH_STATUS_LABELS,
  IMPORT_FORMAT_LABELS,
  IMPORT_OUTCOME_LABELS,
  isUnauthorizedError,
  listImportBatches,
  previewResourceImportFile,
  type CommitImportResultDto,
  type ImportBatchDto,
  type ImportRowDto,
  type ImportRowOutcome,
  type PreviewImportResultDto,
} from '../lib/resourceDataApi';

const MAX_CLIENT_FILE_BYTES = 10 * 1024 * 1024;
const BATCH_PAGE_SIZE = 15;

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

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const PREVIEW_OUTCOME_FILTERS: readonly ImportRowOutcome[] = [
  'new',
  'duplicate_suspect',
  'already_imported',
  'needs_review',
  'error',
] as const;

export function AdminResourceImportPage() {
  return (
    <ResourceAdminGate title="Nhập tài nguyên du lịch" requiredPermission="resource.C" requireGlobal>
      {({ onUnauthorized }) => <AdminResourceImportContent onUnauthorized={onUnauthorized} />}
    </ResourceAdminGate>
  );
}

function AdminResourceImportContent({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [activeTab, setActiveTab] = useState<'wizard' | 'history'>('wizard');

  // Step 1: Source & File
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [sourceName, setSourceName] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [wizardError, setWizardError] = useState<string | null>(null);
  const [wizardToast, setWizardToast] = useState<string | null>(null);

  // Step 2: Preview state
  const [previewData, setPreviewData] = useState<PreviewImportResultDto | null>(null);
  const [outcomeFilter, setOutcomeFilter] = useState<ImportRowOutcome | 'all'>('all');
  const [acceptedDuplicates, setAcceptedDuplicates] = useState<Set<number>>(() => new Set());
  const [acceptedReview, setAcceptedReview] = useState<Set<number>>(() => new Set());

  // Step 3: Confirm dialog
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);

  // Step 4: Result state
  const [commitResult, setCommitResult] = useState<CommitImportResultDto | null>(null);

  // History tab state
  const [batches, setBatches] = useState<ImportBatchDto[]>([]);
  const [batchTotal, setBatchTotal] = useState(0);
  const [batchPage, setBatchPage] = useState(1);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [selectedBatchDetail, setSelectedBatchDetail] = useState<{
    batch: ImportBatchDto;
    rows: ImportRowDto[];
  } | null>(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);

  const loadHistory = useCallback(
    async (page = batchPage) => {
      setIsLoadingHistory(true);
      setHistoryError(null);
      try {
        const res = await listImportBatches({ page, pageSize: BATCH_PAGE_SIZE });
        setBatches(res.items);
        setBatchTotal(res.total);
      } catch (error) {
        if (isUnauthorizedError(error)) {
          onUnauthorized();
          return;
        }
        setHistoryError(formatResourceDataErrorMessage(error));
      } finally {
        setIsLoadingHistory(false);
      }
    },
    [batchPage, onUnauthorized],
  );

  useEffect(() => {
    if (activeTab === 'history') {
      void loadHistory(batchPage);
    }
  }, [activeTab, batchPage, loadHistory]);

  // Close confirm dialog on Escape
  useEffect(() => {
    if (!confirmOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !isCommitting) {
        setConfirmOpen(false);
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [confirmOpen, isCommitting]);

  const currentStep: 1 | 2 | 3 | 4 = commitResult
    ? 4
    : confirmOpen && previewData
      ? 3
      : previewData
        ? 2
        : 1;

  // Derived preview counts & commit plan
  const previewRows = previewData?.rows ?? [];
  const previewCounts = useMemo(() => {
    const counts: Record<ImportRowOutcome, number> = {
      new: 0,
      duplicate_suspect: 0,
      already_imported: 0,
      needs_review: 0,
      error: 0,
      imported: 0,
      skipped: 0,
    };
    for (const r of previewRows) {
      counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
    }
    return counts;
  }, [previewRows]);

  const filteredPreviewRows = useMemo(() => {
    if (outcomeFilter === 'all') return previewRows;
    return previewRows.filter((r) => r.outcome === outcomeFilter);
  }, [previewRows, outcomeFilter]);

  const commitPlan = useMemo(() => {
    const newCount = previewCounts.new;
    const acceptedDupCount = previewRows.filter(
      (r) => r.outcome === 'duplicate_suspect' && acceptedDuplicates.has(r.rowNo),
    ).length;
    const acceptedRevCount = previewRows.filter(
      (r) => r.outcome === 'needs_review' && acceptedReview.has(r.rowNo),
    ).length;
    const willImport = newCount + acceptedDupCount + acceptedRevCount;
    const willSkip = Math.max(0, previewRows.length - willImport);
    return { newCount, acceptedDupCount, acceptedRevCount, willImport, willSkip };
  }, [previewCounts.new, previewRows, acceptedDuplicates, acceptedReview]);

  async function handlePreviewSubmit(event: FormEvent) {
    event.preventDefault();
    setWizardError(null);
    setWizardToast(null);

    if (!sourceName.trim()) {
      setWizardError('Vui lòng nhập tên nguồn dữ liệu trước khi kiểm tra tệp.');
      return;
    }
    if (!selectedFile) {
      setWizardError('Vui lòng chọn tệp dữ liệu (.xlsx, .xml hoặc .json).');
      return;
    }
    if (selectedFile.size > MAX_CLIENT_FILE_BYTES) {
      setWizardError('Dung lượng tệp vượt quá giới hạn tối đa 10 MB. Vui lòng chia nhỏ tệp và thử lại.');
      return;
    }

    setIsUploading(true);
    try {
      const result = await previewResourceImportFile(selectedFile, sourceName.trim());
      setPreviewData(result);
      setCommitResult(null);
      setOutcomeFilter('all');
      setAcceptedDuplicates(new Set());
      setAcceptedReview(new Set());
    } catch (error) {
      if (isUnauthorizedError(error)) {
        onUnauthorized();
        return;
      }
      setWizardError(formatResourceDataErrorMessage(error));
    } finally {
      setIsUploading(false);
    }
  }

  function toggleAcceptedDuplicate(rowNo: number) {
    setAcceptedDuplicates((prev) => {
      const next = new Set(prev);
      if (next.has(rowNo)) next.delete(rowNo);
      else next.add(rowNo);
      return next;
    });
  }

  function toggleAcceptedReview(rowNo: number) {
    setAcceptedReview((prev) => {
      const next = new Set(prev);
      if (next.has(rowNo)) next.delete(rowNo);
      else next.add(rowNo);
      return next;
    });
  }

  async function handleConfirmCommit() {
    if (!previewData || isCommitting) return;
    setIsCommitting(true);
    setWizardError(null);
    try {
      const result = await commitImportBatch(previewData.batch.id, {
        acceptDuplicates: Array.from(acceptedDuplicates),
        acceptReview: Array.from(acceptedReview),
      });
      setConfirmOpen(false);
      setCommitResult(result);
      setPreviewData(null);
      setWizardToast(
        `Đã nhập thành công ${result.summary.imported} tài nguyên du lịch mới (trạng thái Chờ kiểm tra).`,
      );
    } catch (error) {
      if (isUnauthorizedError(error)) {
        setConfirmOpen(false);
        onUnauthorized();
        return;
      }
      setConfirmOpen(false);
      setWizardError(formatResourceDataErrorMessage(error));
    } finally {
      setIsCommitting(false);
    }
  }

  async function handleCancelBatch(batchId: string, fromHistory = false) {
    if (isCancelling) return;
    setIsCancelling(true);
    setWizardError(null);
    setHistoryError(null);
    try {
      const { batch } = await cancelImportBatch(batchId);
      if (fromHistory) {
        if (selectedBatchDetail?.batch.id === batch.id) {
          setSelectedBatchDetail({ ...selectedBatchDetail, batch });
        }
        void loadHistory(batchPage);
      } else {
        setPreviewData(null);
        setConfirmOpen(false);
        setAcceptedDuplicates(new Set());
        setAcceptedReview(new Set());
        setWizardToast(`Đã huỷ lô nhập "${batch.fileName}". Không có tài nguyên nào được tạo.`);
      }
    } catch (error) {
      if (isUnauthorizedError(error)) {
        onUnauthorized();
        return;
      }
      const msg = formatResourceDataErrorMessage(error);
      if (fromHistory) setHistoryError(msg);
      else setWizardError(msg);
    } finally {
      setIsCancelling(false);
    }
  }

  async function handleOpenBatchDetail(batchId: string) {
    setIsLoadingDetail(true);
    setHistoryError(null);
    try {
      const detail = await getImportBatchDetail(batchId);
      setSelectedBatchDetail(detail);
    } catch (error) {
      if (isUnauthorizedError(error)) {
        onUnauthorized();
        return;
      }
      setHistoryError(formatResourceDataErrorMessage(error));
    } finally {
      setIsLoadingDetail(false);
    }
  }

  function handleResetWizard() {
    setPreviewData(null);
    setCommitResult(null);
    setConfirmOpen(false);
    setSelectedFile(null);
    setWizardError(null);
    setWizardToast(null);
    setAcceptedDuplicates(new Set());
    setAcceptedReview(new Set());
    setOutcomeFilter('all');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  const batchTotalPages = Math.max(1, Math.ceil(batchTotal / BATCH_PAGE_SIZE));

  return (
    <div className="admin-import survey-page res-page">
      <header className="admin-import__header">
        <h1>Nhập tài nguyên du lịch</h1>
        <p>
          Nhập hàng loạt tài nguyên du lịch từ tệp Excel (.xlsx), XML hoặc JSON qua vùng đệm xem trước từng dòng. Mọi
          tài nguyên mới nhập đều bắt đầu ở trạng thái <strong>Chờ kiểm tra</strong> và không ghi đè dữ liệu hiện có.
        </p>
        <AdminNav current="/admin/resource-import" />
      </header>

      <div className="res-page__top-bar">
        <div className="res-tabs" role="tablist" aria-label="Chế độ nhập tài nguyên">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'wizard'}
            className={`res-tab-btn${activeTab === 'wizard' ? ' res-tab-btn--active' : ''}`}
            onClick={() => setActiveTab('wizard')}
          >
            Nhập tệp mới
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'history'}
            className={`res-tab-btn${activeTab === 'history' ? ' res-tab-btn--active' : ''}`}
            onClick={() => {
              setActiveTab('history');
              setSelectedBatchDetail(null);
            }}
          >
            Lịch sử nhập
          </button>
        </div>

        <div className="res-top-actions">
          <Link to="/admin/resource-templates" className="res-secondary-link">
            Tải mẫu Excel chuẩn
          </Link>
        </div>
      </div>

      {/* =================================================================== */}
      {/* TAB 1: 4-Step Import Stepper                                        */}
      {/* =================================================================== */}
      {activeTab === 'wizard' && (
        <div className="res-detail-sections">
          {/* Stepper Bar */}
          <ol className="res-stepper" aria-label="Các bước nhập dữ liệu" data-testid="import-stepper">
            {[
              { step: 1, label: '1. Chọn nguồn & tệp' },
              { step: 2, label: '2. Kiểm tra & xem trước' },
              { step: 3, label: '3. Xác nhận nhập' },
              { step: 4, label: '4. Kết quả' },
            ].map((s) => (
              <li
                key={s.step}
                className={`res-stepper__item${
                  currentStep === s.step
                    ? ' res-stepper__item--active'
                    : currentStep > s.step
                      ? ' res-stepper__item--done'
                      : ''
                }`}
                aria-current={currentStep === s.step ? 'step' : undefined}
              >
                {s.label}
              </li>
            ))}
          </ol>

          {wizardToast && (
            <div className="survey-banner survey-banner--success" role="status" data-testid="import-toast">
              <span>{wizardToast}</span>
            </div>
          )}

          {wizardError && (
            <div className="survey-banner survey-banner--error" role="alert" data-testid="import-error">
              <span>{wizardError}</span>
            </div>
          )}

          {/* STEP 1: Source & File Upload */}
          {currentStep === 1 && (
            <section className="res-section" data-testid="import-step-1">
              <div className="res-section__head">
                <h2 className="res-section__title">Bước 1: Nguồn dữ liệu và chọn tệp</h2>
              </div>

              <form onSubmit={(e) => void handlePreviewSubmit(e)} noValidate>
                <div className="res-form-grid">
                  <div className="res-field res-form-grid--full">
                    <label className="res-field__label" htmlFor="import-source-name">
                      Nguồn dữ liệu <span className="survey-field__required">*</span>
                    </label>
                    <input
                      id="import-source-name"
                      type="text"
                      className="survey-input"
                      maxLength={200}
                      placeholder="Ví dụ: Sở VHTTDL Hà Nội — Đợt rà soát 2026"
                      value={sourceName}
                      disabled={isUploading}
                      onChange={(e) => setSourceName(e.target.value)}
                    />
                    <span className="res-field__hint">
                      Tên nguồn dữ liệu được lưu gắn với mọi tài nguyên tạo ra và dùng để nhận diện tệp đã nhập trước đó.
                    </span>
                  </div>

                  <div className="res-field res-form-grid--full">
                    <label className="res-field__label" htmlFor="import-file-input">
                      Chọn tệp dữ liệu (.xlsx, .xml, .json) <span className="survey-field__required">*</span>
                    </label>
                    <input
                      ref={fileInputRef}
                      id="import-file-input"
                      type="file"
                      className="survey-input"
                      accept=".xlsx,.xml,.json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/xml,text/xml,application/json"
                      disabled={isUploading}
                      onChange={(e) => {
                        setWizardError(null);
                        setSelectedFile(e.target.files?.[0] ?? null);
                      }}
                    />
                    <span className="res-field__hint">
                      Chấp nhận tệp Excel (.xlsx không macro, không công thức), XML (.xml) hoặc JSON (.json). Dung lượng
                      tối đa <strong>10 MB</strong>, tối đa <strong>2.000 dòng</strong> mỗi lần nhập. Chưa có mẫu?{' '}
                      <Link to="/admin/resource-templates" className="admin-inline-link">
                        Tải mẫu Excel tại đây
                      </Link>
                      .
                    </span>
                  </div>
                </div>

                <div className="res-section__actions">
                  <button
                    type="submit"
                    className="admin-btn--primary"
                    disabled={isUploading}
                    data-testid="import-preview-submit-btn"
                  >
                    {isUploading ? 'Đang kiểm tra tệp...' : 'Kiểm tra dữ liệu'}
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* STEP 2 (& 3): Preview Table & Row Decisions */}
          {previewData && (currentStep === 2 || currentStep === 3) && (
            <section className="res-section" data-testid="import-step-2">
              <div className="res-section__head">
                <h2 className="res-section__title">Bước 2: Kết quả kiểm tra &amp; xem trước từng dòng</h2>
                <span className="res-badge res-badge--readonly">
                  {IMPORT_FORMAT_LABELS[previewData.batch.format]} · {previewData.batch.rowCount} dòng
                </span>
              </div>

              <div className="res-info-box" style={{ marginBottom: '0.85rem' }}>
                <strong>Tệp:</strong> {previewData.batch.fileName} ({formatFileSize(previewData.batch.fileSize)}) ·{' '}
                <strong>Nguồn:</strong> {previewData.batch.sourceName} ·{' '}
                <strong>Kiểm tra lúc:</strong> {formatVnDateTime(previewData.batch.createdAt)}
              </div>

              {previewData.fileWarnings.length > 0 && (
                <div className="res-dup-panel" role="status" style={{ marginBottom: '0.85rem' }}>
                  <strong>Cảnh báo cấp tệp:</strong>
                  <ul className="res-dup-panel__list">
                    {previewData.fileWarnings.map((w, idx) => (
                      <li key={idx}>{w.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Outcome Counters (clickable filters) */}
              <div className="res-outcome-counters" data-testid="import-outcome-counters">
                <button
                  type="button"
                  className={`res-outcome-pill${outcomeFilter === 'all' ? ' res-outcome-pill--active' : ''}`}
                  data-outcome-filter="all"
                  onClick={() => setOutcomeFilter('all')}
                >
                  Tất cả: <strong>{previewRows.length}</strong>
                </button>
                {PREVIEW_OUTCOME_FILTERS.map((oc) => (
                  <button
                    key={oc}
                    type="button"
                    className={`res-outcome-pill res-outcome-pill--${oc}${
                      outcomeFilter === oc ? ' res-outcome-pill--active' : ''
                    }`}
                    data-outcome-filter={oc}
                    data-testid={`outcome-count-${oc}`}
                    onClick={() => setOutcomeFilter(oc)}
                  >
                    {IMPORT_OUTCOME_LABELS[oc]}: <strong>{previewCounts[oc]}</strong>
                  </button>
                ))}
              </div>

              {/* Desktop Table */}
              <div className="res-table-wrap res-table-wrap--responsive" style={{ marginTop: '0.85rem' }}>
                <table className="res-table" data-testid="import-preview-table">
                  <thead>
                    <tr>
                      <th>Dòng</th>
                      <th>Tên tài nguyên</th>
                      <th>Làng</th>
                      <th>Danh mục</th>
                      <th>Kết quả</th>
                      <th>Chi tiết lỗi / cảnh báo / nghi trùng</th>
                      <th>Quyết định</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPreviewRows.map((row) => (
                      <tr key={row.rowNo} data-import-row={row.rowNo} data-import-outcome={row.outcome}>
                        <td>
                          <strong>#{row.rowNo}</strong>
                        </td>
                        <td className="res-table__name-cell">
                          <div>{row.normalized.name || '—'}</div>
                          {row.externalRef && (
                            <div className="res-field__hint">Mã ngoài: {row.externalRef}</div>
                          )}
                          {row.normalized.resourceGroup && (
                            <div className="res-field__hint">
                              {RESOURCE_GROUP_LABELS[row.normalized.resourceGroup]}
                            </div>
                          )}
                        </td>
                        <td>{row.normalized.villageName || row.normalized.villageSlug || '—'}</td>
                        <td>{row.normalized.primaryCategory || '—'}</td>
                        <td>
                          <span className={`res-badge res-badge--outcome-${row.outcome}`}>
                            {IMPORT_OUTCOME_LABELS[row.outcome]}
                          </span>
                        </td>
                        <td className="res-import-issues-cell">
                          {row.errors.length > 0 && (
                            <ul className="res-issue-list res-issue-list--error">
                              {row.errors.map((err, idx) => (
                                <li key={idx}>{formatImportRowIssue(err)}</li>
                              ))}
                            </ul>
                          )}
                          {row.warnings.length > 0 && (
                            <ul className="res-issue-list res-issue-list--warn">
                              {row.warnings.map((warn, idx) => (
                                <li key={idx}>{formatImportRowIssue(warn)}</li>
                              ))}
                            </ul>
                          )}
                          {row.duplicateOf && row.duplicateOf.length > 0 && (
                            <div className="res-dup-links">
                              {row.duplicateOf.map((dupId, idx) => (
                                <Link
                                  key={dupId}
                                  to={`/admin/resources/${dupId}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="res-dup-link"
                                >
                                  Xem tài nguyên hiện có #{idx + 1} ↗
                                </Link>
                              ))}
                            </div>
                          )}
                          {row.errors.length === 0 &&
                            row.warnings.length === 0 &&
                            (!row.duplicateOf || row.duplicateOf.length === 0) && (
                              <span className="res-field__hint">Hợp lệ, sẵn sàng tạo mới</span>
                            )}
                        </td>
                        <td>
                          {row.outcome === 'duplicate_suspect' && (
                            <label className="res-checkbox-label">
                              <input
                                type="checkbox"
                                checked={acceptedDuplicates.has(row.rowNo)}
                                data-testid={`accept-dup-row-${row.rowNo}`}
                                onChange={() => toggleAcceptedDuplicate(row.rowNo)}
                              />
                              <span>Vẫn tạo mới</span>
                            </label>
                          )}
                          {row.outcome === 'needs_review' && (
                            <label className="res-checkbox-label">
                              <input
                                type="checkbox"
                                checked={acceptedReview.has(row.rowNo)}
                                data-testid={`accept-review-row-${row.rowNo}`}
                                onChange={() => toggleAcceptedReview(row.rowNo)}
                              />
                              <span>Vẫn nhập</span>
                            </label>
                          )}
                          {row.outcome === 'new' && (
                            <span className="res-field__hint">Sẽ tạo mới</span>
                          )}
                          {(row.outcome === 'error' || row.outcome === 'already_imported') && (
                            <span className="res-field__hint">Bỏ qua</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards (<= 768px) */}
              <div className="res-cards-list res-cards-list--responsive">
                {filteredPreviewRows.map((row) => (
                  <article key={row.rowNo} className="res-card" data-import-card-row={row.rowNo}>
                    <div className="res-card__head">
                      <strong>Dòng #{row.rowNo}</strong>
                      <span className={`res-badge res-badge--outcome-${row.outcome}`}>
                        {IMPORT_OUTCOME_LABELS[row.outcome]}
                      </span>
                    </div>
                    <h3 className="res-card__title">{row.normalized.name || '(Chưa có tên)'}</h3>
                    <div className="res-card__meta">
                      <span>Làng: {row.normalized.villageName || row.normalized.villageSlug || '—'}</span>
                      <span>Danh mục: {row.normalized.primaryCategory || '—'}</span>
                    </div>
                    {row.errors.length > 0 && (
                      <ul className="res-issue-list res-issue-list--error">
                        {row.errors.map((err, idx) => (
                          <li key={idx}>{formatImportRowIssue(err)}</li>
                        ))}
                      </ul>
                    )}
                    {row.warnings.length > 0 && (
                      <ul className="res-issue-list res-issue-list--warn">
                        {row.warnings.map((warn, idx) => (
                          <li key={idx}>{formatImportRowIssue(warn)}</li>
                        ))}
                      </ul>
                    )}
                    {row.duplicateOf && row.duplicateOf.length > 0 && (
                      <div className="res-dup-links">
                        {row.duplicateOf.map((dupId, idx) => (
                          <Link
                            key={dupId}
                            to={`/admin/resources/${dupId}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="res-dup-link"
                          >
                            Xem tài nguyên hiện có #{idx + 1} ↗
                          </Link>
                        ))}
                      </div>
                    )}
                    {row.outcome === 'duplicate_suspect' && (
                      <label className="res-checkbox-label">
                        <input
                          type="checkbox"
                          checked={acceptedDuplicates.has(row.rowNo)}
                          onChange={() => toggleAcceptedDuplicate(row.rowNo)}
                        />
                        <span>Vẫn tạo mới</span>
                      </label>
                    )}
                    {row.outcome === 'needs_review' && (
                      <label className="res-checkbox-label">
                        <input
                          type="checkbox"
                          checked={acceptedReview.has(row.rowNo)}
                          onChange={() => toggleAcceptedReview(row.rowNo)}
                        />
                        <span>Vẫn nhập</span>
                      </label>
                    )}
                  </article>
                ))}
              </div>

              <div className="res-section__actions" style={{ justifyContent: 'space-between' }}>
                <button
                  type="button"
                  className="admin-btn--danger"
                  disabled={isCancelling || isCommitting}
                  data-testid="import-cancel-batch-btn"
                  onClick={() => void handleCancelBatch(previewData.batch.id, false)}
                >
                  {isCancelling ? 'Đang huỷ...' : 'Huỷ lô nhập'}
                </button>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                  <span className="res-field__hint">
                    Sẽ tạo mới <strong>{commitPlan.willImport}</strong> tài nguyên, bỏ qua{' '}
                    <strong>{commitPlan.willSkip}</strong> dòng
                  </span>
                  <button
                    type="button"
                    className="admin-btn--primary"
                    disabled={commitPlan.willImport === 0 || isCommitting || isCancelling}
                    data-testid="import-open-confirm-btn"
                    onClick={() => setConfirmOpen(true)}
                  >
                    Xác nhận nhập ({commitPlan.willImport})
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* STEP 4: Commit Result */}
          {commitResult && currentStep === 4 && (
            <section className="res-section" data-testid="import-step-4">
              <div className="res-section__head">
                <h2 className="res-section__title">Bước 4: Kết quả nhập dữ liệu</h2>
                <span className="res-badge res-badge--verified">Đã nhập</span>
              </div>

              <div className="res-info-box" style={{ marginBottom: '0.85rem' }}>
                Đã tạo mới <strong>{commitResult.summary.imported}</strong> tài nguyên du lịch (ở trạng thái{' '}
                <strong>Chờ kiểm tra</strong>) và bỏ qua <strong>{commitResult.summary.skipped}</strong> dòng từ tệp{' '}
                <strong>{commitResult.batch.fileName}</strong> (nguồn: {commitResult.batch.sourceName}).
              </div>

              <div className="res-section__actions" style={{ marginTop: 0, paddingTop: 0, borderTop: 'none', marginBottom: '0.85rem' }}>
                <Link to="/admin/resources?status=pending_review" className="res-primary-link">
                  Xem tài nguyên mới trong danh sách
                </Link>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('history');
                    void handleOpenBatchDetail(commitResult.batch.id);
                  }}
                >
                  Xem lô trong Lịch sử nhập
                </button>
                <button type="button" onClick={handleResetWizard}>
                  Nhập tệp khác
                </button>
              </div>

              <div className="res-table-wrap res-table-wrap--responsive">
                <table className="res-table" data-testid="import-result-table">
                  <thead>
                    <tr>
                      <th>Dòng</th>
                      <th>Tên tài nguyên</th>
                      <th>Làng</th>
                      <th>Kết quả</th>
                      <th>Hồ sơ tài nguyên</th>
                    </tr>
                  </thead>
                  <tbody>
                    {commitResult.rows.map((row) => (
                      <tr key={row.rowNo} data-result-row={row.rowNo} data-result-outcome={row.outcome}>
                        <td>#{row.rowNo}</td>
                        <td>{row.normalized.name || '—'}</td>
                        <td>{row.normalized.villageName || row.normalized.villageSlug || '—'}</td>
                        <td>
                          <span className={`res-badge res-badge--outcome-${row.outcome}`}>
                            {IMPORT_OUTCOME_LABELS[row.outcome]}
                          </span>
                        </td>
                        <td>
                          {row.resourceId ? (
                            <Link to={`/admin/resources/${row.resourceId}`} className="res-secondary-link">
                              Mở tài nguyên
                            </Link>
                          ) : (
                            <span className="res-field__hint">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: Import History & Batch Detail                                */}
      {/* =================================================================== */}
      {activeTab === 'history' && (
        <div className="res-detail-sections">
          {historyError && (
            <div className="survey-banner survey-banner--error" role="alert">
              <span>{historyError}</span>
            </div>
          )}

          {selectedBatchDetail && (
            <section className="res-section" data-testid="import-batch-detail">
              <div className="res-section__head">
                <h2 className="res-section__title">Chi tiết lô nhập: {selectedBatchDetail.batch.fileName}</h2>
                <button type="button" onClick={() => setSelectedBatchDetail(null)}>
                  Đóng chi tiết
                </button>
              </div>

              <div className="res-info-box" style={{ marginBottom: '0.85rem' }}>
                <strong>Trạng thái:</strong> {IMPORT_BATCH_STATUS_LABELS[selectedBatchDetail.batch.status]} ·{' '}
                <strong>Định dạng:</strong> {IMPORT_FORMAT_LABELS[selectedBatchDetail.batch.format]} ·{' '}
                <strong>Nguồn:</strong> {selectedBatchDetail.batch.sourceName} ·{' '}
                <strong>Thời điểm:</strong> {formatVnDateTime(selectedBatchDetail.batch.createdAt)} ·{' '}
                <strong>Người thao tác:</strong> {selectedBatchDetail.batch.actorLabel}
              </div>

              {selectedBatchDetail.batch.status === 'previewed' && (
                <div className="res-section__actions" style={{ marginTop: 0, paddingTop: 0, borderTop: 'none', marginBottom: '0.85rem' }}>
                  <button
                    type="button"
                    className="admin-btn--primary"
                    onClick={() => {
                      setPreviewData({
                        batch: selectedBatchDetail.batch,
                        rows: selectedBatchDetail.rows,
                        fileWarnings: [],
                      });
                      setCommitResult(null);
                      setAcceptedDuplicates(new Set());
                      setAcceptedReview(new Set());
                      setOutcomeFilter('all');
                      setActiveTab('wizard');
                    }}
                  >
                    Tiếp tục xem trước &amp; xác nhận
                  </button>
                  <button
                    type="button"
                    className="admin-btn--danger"
                    disabled={isCancelling}
                    onClick={() => void handleCancelBatch(selectedBatchDetail.batch.id, true)}
                  >
                    Huỷ lô nhập
                  </button>
                </div>
              )}

              <div className="res-table-wrap res-table-wrap--responsive">
                <table className="res-table">
                  <thead>
                    <tr>
                      <th>Dòng</th>
                      <th>Tên tài nguyên</th>
                      <th>Làng</th>
                      <th>Kết quả</th>
                      <th>Chi tiết lỗi / cảnh báo</th>
                      <th>Tài nguyên</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedBatchDetail.rows.map((row) => (
                      <tr key={row.rowNo}>
                        <td>#{row.rowNo}</td>
                        <td>{row.normalized.name || '—'}</td>
                        <td>{row.normalized.villageName || row.normalized.villageSlug || '—'}</td>
                        <td>
                          <span className={`res-badge res-badge--outcome-${row.outcome}`}>
                            {IMPORT_OUTCOME_LABELS[row.outcome]}
                          </span>
                        </td>
                        <td className="res-import-issues-cell">
                          {row.errors.length > 0 && (
                            <ul className="res-issue-list res-issue-list--error">
                              {row.errors.map((err, idx) => (
                                <li key={idx}>{formatImportRowIssue(err)}</li>
                              ))}
                            </ul>
                          )}
                          {row.warnings.length > 0 && (
                            <ul className="res-issue-list res-issue-list--warn">
                              {row.warnings.map((warn, idx) => (
                                <li key={idx}>{formatImportRowIssue(warn)}</li>
                              ))}
                            </ul>
                          )}
                          {row.errors.length === 0 && row.warnings.length === 0 && (
                            <span className="res-field__hint">—</span>
                          )}
                        </td>
                        <td>
                          {row.resourceId ? (
                            <Link to={`/admin/resources/${row.resourceId}`} className="res-secondary-link">
                              Mở hồ sơ
                            </Link>
                          ) : (
                            <span className="res-field__hint">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="res-section" data-testid="import-history-section">
            <div className="res-section__head">
              <h2 className="res-section__title">Lịch sử các lô nhập ({batchTotal})</h2>
            </div>

            {isLoadingHistory && <p>Đang tải lịch sử nhập...</p>}
            {!isLoadingHistory && batches.length === 0 && (
              <div className="res-empty">
                <p>Chưa có lô nhập tài nguyên nào được ghi nhận.</p>
              </div>
            )}

            {batches.length > 0 && (
              <>
                <div className="res-table-wrap res-table-wrap--responsive">
                  <table className="res-table" data-testid="import-history-table">
                    <thead>
                      <tr>
                        <th>Tệp dữ liệu</th>
                        <th>Định dạng</th>
                        <th>Nguồn dữ liệu</th>
                        <th>Thời điểm</th>
                        <th>Số dòng &amp; kết quả</th>
                        <th>Trạng thái</th>
                        <th>Thao tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      {batches.map((b) => (
                        <tr key={b.id} data-batch-id={b.id}>
                          <td className="res-table__name-cell">
                            <strong>{b.fileName}</strong>
                            <div className="res-field__hint">{formatFileSize(b.fileSize)}</div>
                          </td>
                          <td>{IMPORT_FORMAT_LABELS[b.format]}</td>
                          <td>{b.sourceName}</td>
                          <td>{formatVnDateTime(b.createdAt)}</td>
                          <td>
                            <div>Tổng: {b.rowCount} dòng</div>
                            <div className="res-field__hint">
                              {b.status === 'committed'
                                ? `Đã nhập: ${b.counts.imported ?? 0} · Bỏ qua: ${b.counts.skipped ?? 0}`
                                : `Mới: ${b.counts.new ?? 0} · Nghi trùng: ${b.counts.duplicate_suspect ?? 0} · Lỗi: ${b.counts.error ?? 0}`}
                            </div>
                          </td>
                          <td>
                            <span className={`res-badge res-badge--batch-${b.status}`}>
                              {IMPORT_BATCH_STATUS_LABELS[b.status]}
                            </span>
                          </td>
                          <td>
                            <button
                              type="button"
                              disabled={isLoadingDetail}
                              onClick={() => void handleOpenBatchDetail(b.id)}
                            >
                              Chi tiết
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards */}
                <div className="res-cards-list res-cards-list--responsive">
                  {batches.map((b) => (
                    <article key={b.id} className="res-card">
                      <div className="res-card__head">
                        <span className="res-badge res-badge--readonly">{IMPORT_FORMAT_LABELS[b.format]}</span>
                        <span className={`res-badge res-badge--batch-${b.status}`}>
                          {IMPORT_BATCH_STATUS_LABELS[b.status]}
                        </span>
                      </div>
                      <h3 className="res-card__title">{b.fileName}</h3>
                      <div className="res-card__meta">
                        <span>Nguồn: {b.sourceName}</span>
                        <span>Thời điểm: {formatVnDateTime(b.createdAt)}</span>
                        <span>Tổng: {b.rowCount} dòng</span>
                      </div>
                      <div className="res-card__actions">
                        <button
                          type="button"
                          disabled={isLoadingDetail}
                          onClick={() => void handleOpenBatchDetail(b.id)}
                        >
                          Xem chi tiết
                        </button>
                      </div>
                    </article>
                  ))}
                </div>

                {batchTotalPages > 1 && (
                  <div className="res-pagination">
                    <span className="res-field__hint">
                      Trang {batchPage} / {batchTotalPages}
                    </span>
                    <div className="res-pagination__btns">
                      <button
                        type="button"
                        disabled={batchPage <= 1}
                        onClick={() => setBatchPage((p) => Math.max(1, p - 1))}
                      >
                        Trang trước
                      </button>
                      <button
                        type="button"
                        disabled={batchPage >= batchTotalPages}
                        onClick={() => setBatchPage((p) => Math.min(batchTotalPages, p + 1))}
                      >
                        Trang sau
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {/* Step 3: Confirmation Dialog */}
      {confirmOpen && previewData && (
        <div
          className="survey-dialog-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !isCommitting) {
              setConfirmOpen(false);
            }
          }}
        >
          <div
            className="survey-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="import-confirm-title"
          >
            <h2 id="import-confirm-title" className="survey-dialog__title">
              Xác nhận nhập tài nguyên du lịch
            </h2>
            <p className="res-field__hint">
              Toàn bộ thao tác nhập sẽ chạy trong một giao dịch duy nhất. Các tài nguyên mới sẽ ở trạng thái{' '}
              <strong>Chờ kiểm tra</strong> và không bao giờ ghi đè tài nguyên hiện có.
            </p>
            <ul className="res-confirm-summary" data-testid="import-confirm-summary">
              <li>
                Tạo mới (hợp lệ): <strong>{commitPlan.newCount}</strong>
              </li>
              <li>
                Chấp nhận nghi trùng (&ldquo;Vẫn tạo mới&rdquo;): <strong>{commitPlan.acceptedDupCount}</strong>
              </li>
              <li>
                Chấp nhận cần kiểm tra (&ldquo;Vẫn nhập&rdquo;): <strong>{commitPlan.acceptedRevCount}</strong>
              </li>
              <li>
                Tổng số tài nguyên sẽ tạo: <strong>{commitPlan.willImport}</strong>
              </li>
              <li>
                Số dòng bỏ qua (lỗi / đã nhập / không chọn): <strong>{commitPlan.willSkip}</strong>
              </li>
            </ul>
            <div className="survey-dialog__actions">
              <button
                type="button"
                disabled={isCommitting}
                onClick={() => setConfirmOpen(false)}
              >
                Quay lại
              </button>
              <button
                type="button"
                className="admin-btn--primary"
                disabled={isCommitting}
                data-testid="import-confirm-commit-btn"
                onClick={() => void handleConfirmCommit()}
              >
                {isCommitting ? 'Đang nhập dữ liệu...' : 'Xác nhận nhập ngay'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
