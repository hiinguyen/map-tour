import { useEffect, useState } from 'react';
import { countWords, filterOptionsForParent, isMultiValue, isSingleValue } from '../../lib/surveyFormLogic';
import type {
  FieldDef,
  GeoPointValue,
  SurveyMediaItemDto,
  UploadSurveyMediaResult,
} from '../../lib/surveyTypes';
import { GeoPointPicker } from './GeoPointPicker';
import { MediaFieldInput } from './MediaFieldInput';

export interface SurveyFieldInputProps {
  field: FieldDef;
  value: unknown;
  parentValue?: string;
  error?: string;
  disabled?: boolean;
  isModified?: boolean;
  audience?: 'public' | 'admin';
  onChange: (nextValue: unknown) => void;
  recordId?: string;
  mediaItems?: SurveyMediaItemDto[];
  defaultMapCenter?: GeoPointValue;
  restrictedBadgeText?: string;
  onMediaAdded?: (result: UploadSurveyMediaResult) => void;
  onMediaRemoved?: (mediaId: string, newRevision: number) => void;
}

const DEFAULT_TEXT_MAX_LENGTH = 500;
const DEFAULT_TEXTAREA_MAX_LENGTH = 5000;
const DETAIL_MAX_LENGTH = 500;

function NumberFieldControl({
  id,
  field,
  value,
  disabled,
  describedBy,
  hasError,
  onChange,
}: {
  id: string;
  field: FieldDef;
  value: unknown;
  disabled: boolean;
  describedBy?: string;
  hasError: boolean;
  onChange: (nextValue: unknown) => void;
}) {
  const [text, setText] = useState<string>(() => (typeof value === 'number' ? String(value) : ''));

  useEffect(() => {
    if (value === undefined || value === null) {
      setText('');
    } else if (typeof value === 'number') {
      setText((prev) => (prev !== '' && Number(prev) === value ? prev : String(value)));
    }
  }, [value]);

  const minAttr =
    field.type === 'year'
      ? (field.min ?? 1000)
      : field.type === 'decimal'
        ? (field.min ?? 0)
        : field.min;
  const maxAttr = field.type === 'year' ? (field.max ?? new Date().getFullYear()) : field.max;

  return (
    <div className="survey-number-row">
      <input
        id={id}
        type="number"
        className="survey-input survey-input--number"
        step={field.type === 'decimal' ? 'any' : '1'}
        min={minAttr}
        max={maxAttr}
        value={text}
        disabled={disabled}
        aria-invalid={hasError}
        aria-describedby={describedBy}
        onChange={(event) => {
          const raw = event.target.value;
          setText(raw);
          if (raw.trim() === '') {
            onChange(undefined);
            return;
          }
          const parsed = Number(raw);
          if (Number.isFinite(parsed)) {
            onChange(parsed);
          }
        }}
      />
      {field.unit && <span className="survey-field__unit">{field.unit}</span>}
    </div>
  );
}

export function SurveyFieldInput({
  field,
  value,
  parentValue,
  error,
  disabled = false,
  isModified = false,
  audience = 'admin',
  onChange,
  recordId,
  mediaItems = [],
  defaultMapCenter,
  restrictedBadgeText = 'Không công khai',
  onMediaAdded,
  onMediaRemoved,
}: SurveyFieldInputProps) {
  const inputId = `survey-field-${field.key}`;
  const showPublicApproveHint = audience === 'public' && Boolean(field.requiredOnApprove);
  const helpId = field.help ? `${inputId}-help` : undefined;
  const approveHintId = showPublicApproveHint ? `${inputId}-approve-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy = [helpId, approveHintId, errorId].filter(Boolean).join(' ') || undefined;
  const hasError = Boolean(error);

  const filteredSingleOptions = field.type === 'single' ? filterOptionsForParent(field, parentValue) : [];
  const singleUseRadioGroup =
    field.type === 'single' &&
    filteredSingleOptions.filter((opt) => opt.value !== 'khong_ro').length <= 6;

  const isGroupControl =
    field.type === 'boolean' || field.type === 'multi' || singleUseRadioGroup;

  function renderLabelHeader() {
    const labelContent = (
      <>
        <span className="survey-field__label-text">{field.label}</span>
        {field.requiredOnSubmit && (
          <span className="survey-field__required" title="Bắt buộc khi gửi hồ sơ" aria-label="Bắt buộc khi gửi">
            *
          </span>
        )}
        {audience === 'admin' && field.requiredOnApprove && (
          <span
            className="survey-badge survey-badge--approve-required"
            title="Ban quản lý cần chọn giá trị xác định (không để trống hoặc Không rõ) trước khi duyệt"
          >
            Bắt buộc khi duyệt
          </span>
        )}
        {field.unit && field.type !== 'integer' && field.type !== 'decimal' && field.type !== 'year' && (
          <span className="survey-field__unit-inline">({field.unit})</span>
        )}
        {audience === 'admin' && field.restricted && (
          <span className="survey-badge survey-badge--restricted">{restrictedBadgeText}</span>
        )}
        {isModified && (
          <span
            className="survey-badge survey-badge--modified"
            title="Giá trị hiện tại khác với bản gốc người gửi nộp"
          >
            đã sửa
          </span>
        )}
      </>
    );

    if (isGroupControl) {
      return <legend className="survey-field__label">{labelContent}</legend>;
    }
    return (
      <label className="survey-field__label" htmlFor={inputId}>
        {labelContent}
      </label>
    );
  }

  function renderControl() {
    switch (field.type) {
      case 'text': {
        const strVal = typeof value === 'string' ? value : '';
        return (
          <input
            id={inputId}
            type="text"
            className="survey-input"
            maxLength={field.maxLength ?? DEFAULT_TEXT_MAX_LENGTH}
            value={strVal}
            disabled={disabled}
            aria-invalid={hasError}
            aria-describedby={describedBy}
            onChange={(event) => onChange(event.target.value)}
          />
        );
      }

      case 'textarea': {
        const strVal = typeof value === 'string' ? value : '';
        const maxLength = field.maxLength ?? DEFAULT_TEXTAREA_MAX_LENGTH;
        const words = field.maxWords !== undefined ? countWords(strVal) : null;
        const wordsOver = field.maxWords !== undefined && words !== null && words > field.maxWords;
        const charsOver = strVal.length > maxLength;

        return (
          <>
            <textarea
              id={inputId}
              className="survey-textarea"
              rows={4}
              value={strVal}
              disabled={disabled}
              aria-invalid={hasError}
              aria-describedby={describedBy}
              onChange={(event) => onChange(event.target.value)}
            />
            <div className="survey-field__counters">
              {field.maxWords !== undefined && words !== null && (
                <span className={wordsOver ? 'survey-counter--over' : undefined}>
                  Số từ: {words} / {field.maxWords}
                </span>
              )}
              <span className={charsOver ? 'survey-counter--over' : undefined}>
                {strVal.length} / {maxLength} ký tự
              </span>
            </div>
          </>
        );
      }

      case 'integer':
      case 'decimal':
      case 'year':
        return (
          <NumberFieldControl
            id={inputId}
            field={field}
            value={value}
            disabled={disabled}
            describedBy={describedBy}
            hasError={hasError}
            onChange={onChange}
          />
        );

      case 'boolean': {
        const current = value === true ? 'true' : value === false ? 'false' : '';
        const choices: Array<{ val: '' | 'true' | 'false'; label: string; parsed: boolean | undefined }> = [
          { val: 'true', label: 'Có', parsed: true },
          { val: 'false', label: 'Không', parsed: false },
          { val: '', label: 'Chưa trả lời', parsed: undefined },
        ];
        return (
          <div className="survey-radio-group survey-radio-group--inline" aria-describedby={describedBy}>
            {choices.map((choice, idx) => {
              const choiceId = idx === 0 ? inputId : `${inputId}-${choice.val || 'empty'}`;
              return (
                <label key={choice.val || 'empty'} className="survey-choice" htmlFor={choiceId}>
                  <input
                    id={choiceId}
                    type="radio"
                    name={`survey-radio-${field.key}`}
                    checked={current === choice.val}
                    disabled={disabled}
                    onChange={() => onChange(choice.parsed)}
                  />
                  <span>{choice.label}</span>
                </label>
              );
            })}
          </div>
        );
      }

      case 'single': {
        const options = filteredSingleOptions;

        if (field.optionsFrom && options.length === 0) {
          return (
            <p id={inputId} tabIndex={-1} className="survey-field__muted">
              Vui lòng chọn mục cha trước để hiển thị lựa chọn chi tiết.
            </p>
          );
        }

        const onlyUnknownChildAvailable =
          Boolean(field.optionsFrom) &&
          (!parentValue || parentValue === 'khong_ro') &&
          options.length === 1 &&
          options[0].value === 'khong_ro';

        const currentSingle = isSingleValue(value) ? value : undefined;
        const selectedOption = currentSingle ? options.find((opt) => opt.value === currentSingle.value) : undefined;
        const detailVal = currentSingle?.detail ?? '';

        const handleSelectValue = (nextOptionValue: string) => {
          if (!nextOptionValue) {
            onChange(undefined);
            return;
          }
          const nextOpt = options.find((o) => o.value === nextOptionValue);
          if (nextOpt?.allowsDetail && detailVal) {
            onChange({ value: nextOptionValue, detail: detailVal });
          } else {
            onChange({ value: nextOptionValue });
          }
        };

        return (
          <div className="survey-choice-container">
            {onlyUnknownChildAvailable && (
              <p className="survey-field__muted">
                Chọn mục cha ở trên để xem các lựa chọn chi tiết tương ứng, hoặc chọn “Không rõ”.
              </p>
            )}
            {singleUseRadioGroup ? (
              <div className="survey-radio-group" aria-describedby={describedBy}>
                {options.map((opt, idx) => {
                  const optId = idx === 0 ? inputId : `${inputId}-${opt.value}`;
                  return (
                    <div key={opt.value} className="survey-choice-row">
                      <label className="survey-choice" htmlFor={optId}>
                        <input
                          id={optId}
                          type="radio"
                          name={`survey-radio-${field.key}`}
                          checked={currentSingle?.value === opt.value}
                          disabled={disabled}
                          onChange={() => handleSelectValue(opt.value)}
                        />
                        <span>{opt.label}</span>
                      </label>
                      {opt.help && <p className="survey-choice__help">{opt.help}</p>}
                    </div>
                  );
                })}
                {currentSingle && !disabled && (
                  <button
                    type="button"
                    className="survey-link-btn"
                    onClick={() => onChange(undefined)}
                  >
                    Bỏ chọn
                  </button>
                )}
              </div>
            ) : (
              <>
                <select
                  id={inputId}
                  className="survey-select"
                  value={currentSingle?.value ?? ''}
                  disabled={disabled}
                  aria-invalid={hasError}
                  aria-describedby={describedBy}
                  onChange={(event) => handleSelectValue(event.target.value)}
                >
                  <option value="">— Chọn —</option>
                  {options.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {selectedOption?.help && <p className="survey-choice__help">{selectedOption.help}</p>}
              </>
            )}

            {selectedOption?.allowsDetail && currentSingle && (
              <div className="survey-detail-box">
                <label className="survey-detail-box__label" htmlFor={`${inputId}-detail`}>
                  Ghi rõ chi tiết
                </label>
                <input
                  id={`${inputId}-detail`}
                  type="text"
                  className="survey-input"
                  maxLength={DETAIL_MAX_LENGTH}
                  placeholder="Nhập mô tả bổ sung..."
                  value={detailVal}
                  disabled={disabled}
                  onChange={(event) =>
                    onChange({
                      value: currentSingle.value,
                      detail: event.target.value,
                    })
                  }
                />
              </div>
            )}
          </div>
        );
      }

      case 'multi': {
        const options = filterOptionsForParent(field, parentValue);
        const currentMulti = isMultiValue(value) ? value : { values: [] };
        const selectedSet = new Set(currentMulti.values);
        const allowsDetailChecked = options.some((opt) => opt.allowsDetail && selectedSet.has(opt.value));
        const detailVal = currentMulti.detail ?? '';

        const toggleOption = (optValue: string) => {
          const nextValues = selectedSet.has(optValue)
            ? currentMulti.values.filter((v) => v !== optValue)
            : [...currentMulti.values, optValue];

          if (nextValues.length === 0) {
            onChange(undefined);
            return;
          }
          const nextAllowsDetail = options.some((opt) => opt.allowsDetail && nextValues.includes(opt.value));
          onChange(
            nextAllowsDetail && detailVal
              ? { values: nextValues, detail: detailVal }
              : { values: nextValues },
          );
        };

        return (
          <div className="survey-choice-container">
            <div className="survey-checkbox-group" aria-describedby={describedBy}>
              {options.map((opt, idx) => {
                const optId = idx === 0 ? inputId : `${inputId}-${opt.value}`;
                return (
                  <div key={opt.value} className="survey-choice-row">
                    <label className="survey-choice" htmlFor={optId}>
                      <input
                        id={optId}
                        type="checkbox"
                        checked={selectedSet.has(opt.value)}
                        disabled={disabled}
                        onChange={() => toggleOption(opt.value)}
                      />
                      <span>{opt.label}</span>
                    </label>
                    {opt.help && <p className="survey-choice__help">{opt.help}</p>}
                  </div>
                );
              })}
            </div>

            {allowsDetailChecked && (
              <div className="survey-detail-box">
                <label className="survey-detail-box__label" htmlFor={`${inputId}-detail`}>
                  Ghi rõ chi tiết
                </label>
                <input
                  id={`${inputId}-detail`}
                  type="text"
                  className="survey-input"
                  maxLength={DETAIL_MAX_LENGTH}
                  placeholder="Nhập mô tả bổ sung..."
                  value={detailVal}
                  disabled={disabled}
                  onChange={(event) =>
                    onChange({
                      values: currentMulti.values,
                      detail: event.target.value,
                    })
                  }
                />
              </div>
            )}
          </div>
        );
      }

      case 'geo_point':
      case 'geo_points':
        return (
          <GeoPointPicker
            id={inputId}
            mode={field.type === 'geo_point' ? 'single' : 'multi'}
            value={value}
            defaultCenter={defaultMapCenter}
            maxItems={field.maxItems}
            disabled={disabled}
            hasError={hasError}
            describedBy={describedBy}
            onChange={onChange}
          />
        );

      case 'images':
      case 'documents':
        if (!recordId || !onMediaAdded || !onMediaRemoved) {
          return (
            <div id={inputId} tabIndex={-1} className="survey-placeholder" aria-describedby={describedBy}>
              <strong>Tệp minh chứng</strong>
              <span>Vui lòng mở hồ sơ đã lưu để đính kèm tệp.</span>
            </div>
          );
        }
        return (
          <MediaFieldInput
            id={inputId}
            recordId={recordId}
            field={field}
            mediaItems={mediaItems}
            disabled={disabled}
            describedBy={describedBy}
            onMediaAdded={onMediaAdded}
            onMediaRemoved={onMediaRemoved}
          />
        );
    }
  }

  const wrapperClass = `survey-field${hasError ? ' survey-field--error' : ''}${
    audience === 'admin' && field.restricted ? ' survey-field--restricted' : ''
  }`;

  if (isGroupControl) {
    return (
      <fieldset className={wrapperClass} data-field-key={field.key}>
        {renderLabelHeader()}
        {field.help && (
          <p className="survey-field__help" id={helpId}>
            {field.help}
          </p>
        )}
        {showPublicApproveHint && (
          <p className="survey-field__help survey-field__approve-hint" id={approveHintId}>
            Nếu không chắc, chọn “Không rõ” — Ban quản lý sẽ xác định.
          </p>
        )}
        {renderControl()}
        {error && (
          <p className="survey-field__error" id={errorId} role="alert">
            {error}
          </p>
        )}
      </fieldset>
    );
  }

  return (
    <div className={wrapperClass} data-field-key={field.key}>
      {renderLabelHeader()}
      {field.help && (
        <p className="survey-field__help" id={helpId}>
          {field.help}
        </p>
      )}
      {showPublicApproveHint && (
        <p className="survey-field__help survey-field__approve-hint" id={approveHintId}>
          Nếu không chắc, chọn “Không rõ” — Ban quản lý sẽ xác định.
        </p>
      )}
      {renderControl()}
      {error && (
        <p className="survey-field__error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
