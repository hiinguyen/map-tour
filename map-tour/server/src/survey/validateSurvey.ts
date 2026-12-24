import {
  getFieldDisplayLabel,
  isMediaFieldType,
  type FieldDef,
  type FieldError,
  type FieldErrorCode,
  type FormDef,
  type OptionDef,
} from './formTypes.js';

export interface MediaState {
  answers: Record<string, string[]>;
  restrictedAnswers: Record<string, string[]>;
}

export const UNKNOWN_OPTION_VALUE = 'khong_ro';

export interface ValidateOptions {
  mode: 'draft' | 'submit' | 'approve';
  currentMedia: MediaState;
  now?: Date;
}

export interface ValidateResult {
  errors: FieldError[];
  answers: Record<string, unknown>;
  restrictedAnswers: Record<string, unknown>;
}

const DEFAULT_TEXT_MAX_LENGTH = 500;
const DEFAULT_TEXTAREA_MAX_LENGTH = 5000;
const DEFAULT_DECIMAL_MIN = 0;
const DEFAULT_YEAR_MIN = 1000;
const DEFAULT_DETAIL_MAX_LENGTH = 500;
const DEFAULT_GEO_POINTS_MAX_ITEMS = 50;
const DEFAULT_GEO_POINT_LABEL_MAX_LENGTH = 200;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function makeError(field: string, code: FieldErrorCode, message: string): FieldError {
  return { field, code, message };
}

function hasNulChar(value: string): boolean {
  return value.includes('\u0000');
}

function isNoAnswer(raw: unknown): boolean {
  if (raw === null || raw === undefined) return true;
  if (typeof raw === 'string' && raw.trim() === '') return true;
  if (Array.isArray(raw) && raw.length === 0) return true;
  if (
    isPlainObject(raw) &&
    Array.isArray(raw.values) &&
    raw.values.length === 0 &&
    (raw.detail === undefined || raw.detail === null || (typeof raw.detail === 'string' && raw.detail.trim() === ''))
  ) {
    const extraKeys = Object.keys(raw).filter((k) => k !== 'values' && k !== 'detail');
    if (extraKeys.length === 0) return true;
  }
  return false;
}

function isFieldVisible(field: FieldDef, cleanedByKey: Map<string, unknown>): boolean {
  const cond = field.visibleWhen;
  if (!cond) return true;

  const targetValue = cleanedByKey.get(cond.field);
  if (targetValue === undefined) {
    return false;
  }

  if (cond.equals !== undefined) {
    if (typeof cond.equals === 'boolean') {
      return targetValue === cond.equals;
    }
    if (isPlainObject(targetValue) && typeof targetValue.value === 'string') {
      return targetValue.value === cond.equals;
    }
    return false;
  }

  if (cond.anyOf !== undefined) {
    if (isPlainObject(targetValue) && typeof targetValue.value === 'string') {
      return cond.anyOf.includes(targetValue.value);
    }
    if (isPlainObject(targetValue) && Array.isArray(targetValue.values)) {
      return (targetValue.values as string[]).some((v) => cond.anyOf!.includes(v));
    }
    return false;
  }

  return false;
}

function getParentSelectedValue(field: FieldDef, cleanedByKey: Map<string, unknown>): string | undefined {
  if (!field.optionsFrom) return undefined;
  const parentVal = cleanedByKey.get(field.optionsFrom);
  if (isPlainObject(parentVal) && typeof parentVal.value === 'string') {
    return parentVal.value;
  }
  return undefined;
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function validateNonMediaField(
  field: FieldDef,
  raw: unknown,
  cleanedByKey: Map<string, unknown>,
  currentYear: number,
  errors: FieldError[],
): { ok: true; value: unknown } | { ok: false } {
  const label = getFieldDisplayLabel(field);

  switch (field.type) {
    case 'text': {
      if (typeof raw !== 'string') {
        errors.push(makeError(field.key, 'invalid_type', `${label}: phải là chuỗi văn bản`));
        return { ok: false };
      }
      if (hasNulChar(raw)) {
        errors.push(makeError(field.key, 'invalid_type', `${label}: chứa ký tự không hợp lệ`));
        return { ok: false };
      }
      const trimmed = raw.trim();
      const maxLength = field.maxLength ?? DEFAULT_TEXT_MAX_LENGTH;
      if (trimmed.length > maxLength) {
        errors.push(makeError(field.key, 'too_long', `${label}: không được vượt quá ${maxLength} ký tự`));
        return { ok: false };
      }
      return { ok: true, value: trimmed };
    }

    case 'textarea': {
      if (typeof raw !== 'string') {
        errors.push(makeError(field.key, 'invalid_type', `${label}: phải là chuỗi văn bản`));
        return { ok: false };
      }
      if (hasNulChar(raw)) {
        errors.push(makeError(field.key, 'invalid_type', `${label}: chứa ký tự không hợp lệ`));
        return { ok: false };
      }
      const trimmed = raw.trim();
      const maxLength = field.maxLength ?? DEFAULT_TEXTAREA_MAX_LENGTH;
      let hasErr = false;
      if (trimmed.length > maxLength) {
        errors.push(makeError(field.key, 'too_long', `${label}: không được vượt quá ${maxLength} ký tự`));
        hasErr = true;
      }
      if (field.maxWords !== undefined) {
        const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
        if (wordCount > field.maxWords) {
          errors.push(makeError(field.key, 'too_many_words', `${label}: không được vượt quá ${field.maxWords} từ`));
          hasErr = true;
        }
      }
      return hasErr ? { ok: false } : { ok: true, value: trimmed };
    }

    case 'integer': {
      if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
        errors.push(makeError(field.key, 'invalid_type', `${label}: phải là số nguyên`));
        return { ok: false };
      }
      if ((field.min !== undefined && raw < field.min) || (field.max !== undefined && raw > field.max)) {
        errors.push(makeError(field.key, 'out_of_range', `${label}: giá trị nằm ngoài phạm vi cho phép`));
        return { ok: false };
      }
      return { ok: true, value: normalizeZero(raw) };
    }

    case 'decimal': {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        errors.push(makeError(field.key, 'invalid_type', `${label}: phải là số hợp lệ`));
        return { ok: false };
      }
      const min = field.min ?? DEFAULT_DECIMAL_MIN;
      if (raw < min || (field.max !== undefined && raw > field.max)) {
        errors.push(makeError(field.key, 'out_of_range', `${label}: giá trị nằm ngoài phạm vi cho phép`));
        return { ok: false };
      }
      return { ok: true, value: normalizeZero(raw) };
    }

    case 'year': {
      if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
        errors.push(makeError(field.key, 'invalid_type', `${label}: phải là số năm nguyên`));
        return { ok: false };
      }
      const minYear = field.min ?? DEFAULT_YEAR_MIN;
      const maxYear = field.max ?? currentYear;
      if (raw < minYear || raw > maxYear) {
        errors.push(
          makeError(field.key, 'out_of_range', `${label}: năm phải nằm trong khoảng ${minYear} đến ${maxYear}`),
        );
        return { ok: false };
      }
      return { ok: true, value: raw };
    }

    case 'boolean': {
      if (typeof raw !== 'boolean') {
        errors.push(makeError(field.key, 'invalid_type', `${label}: phải là giá trị đúng/sai`));
        return { ok: false };
      }
      return { ok: true, value: raw };
    }

    case 'single': {
      if (!isPlainObject(raw) || typeof raw.value !== 'string') {
        errors.push(makeError(field.key, 'invalid_type', `${label}: định dạng lựa chọn không hợp lệ`));
        return { ok: false };
      }
      if (raw.detail !== undefined && raw.detail !== null && typeof raw.detail !== 'string') {
        errors.push(makeError(field.key, 'invalid_type', `${label}: nội dung ghi rõ phải là chuỗi văn bản`));
        return { ok: false };
      }
      if (hasNulChar(raw.value) || (typeof raw.detail === 'string' && hasNulChar(raw.detail))) {
        errors.push(makeError(field.key, 'invalid_type', `${label}: chứa ký tự không hợp lệ`));
        return { ok: false };
      }

      const option = (field.options ?? []).find((opt) => opt.value === raw.value);
      let hasErr = false;
      if (!option) {
        errors.push(makeError(field.key, 'invalid_option', `${label}: lựa chọn không hợp lệ`));
        hasErr = true;
      } else if (field.optionsFrom && option.parent !== undefined) {
        const parentSelected = getParentSelectedValue(field, cleanedByKey);
        if (!parentSelected || option.parent !== parentSelected) {
          errors.push(makeError(field.key, 'invalid_parent', `${label}: lựa chọn không khớp với nhóm cha đã chọn`));
          hasErr = true;
        }
      }

      const trimmedDetail = typeof raw.detail === 'string' ? raw.detail.trim() : '';
      if (trimmedDetail.length > 0) {
        if (option && !option.allowsDetail) {
          errors.push(
            makeError(field.key, 'detail_not_allowed', `${label}: lựa chọn này không cho phép nhập mô tả bổ sung`),
          );
          hasErr = true;
        } else if (trimmedDetail.length > DEFAULT_DETAIL_MAX_LENGTH) {
          errors.push(
            makeError(
              field.key,
              'too_long',
              `${label}: nội dung ghi rõ không được vượt quá ${DEFAULT_DETAIL_MAX_LENGTH} ký tự`,
            ),
          );
          hasErr = true;
        }
      }

      if (hasErr) return { ok: false };
      return {
        ok: true,
        value: trimmedDetail.length > 0 ? { value: raw.value, detail: trimmedDetail } : { value: raw.value },
      };
    }

    case 'multi': {
      if (!isPlainObject(raw) || !Array.isArray(raw.values)) {
        errors.push(makeError(field.key, 'invalid_type', `${label}: định dạng lựa chọn không hợp lệ`));
        return { ok: false };
      }
      if (raw.detail !== undefined && raw.detail !== null && typeof raw.detail !== 'string') {
        errors.push(makeError(field.key, 'invalid_type', `${label}: nội dung ghi rõ phải là chuỗi văn bản`));
        return { ok: false };
      }
      for (const item of raw.values) {
        if (typeof item !== 'string') {
          errors.push(makeError(field.key, 'invalid_type', `${label}: mỗi lựa chọn phải là chuỗi`));
          return { ok: false };
        }
        if (hasNulChar(item)) {
          errors.push(makeError(field.key, 'invalid_type', `${label}: chứa ký tự không hợp lệ`));
          return { ok: false };
        }
      }
      if (typeof raw.detail === 'string' && hasNulChar(raw.detail)) {
        errors.push(makeError(field.key, 'invalid_type', `${label}: chứa ký tự không hợp lệ`));
        return { ok: false };
      }

      const values = raw.values as string[];
      const optionMap = new Map<string, OptionDef>((field.options ?? []).map((opt) => [opt.value, opt]));
      let hasErr = false;

      if (field.maxItems !== undefined && values.length > field.maxItems) {
        errors.push(
          makeError(field.key, 'too_many_items', `${label}: không được chọn quá ${field.maxItems} mục`),
        );
        hasErr = true;
      }

      const seen = new Set<string>();
      let reportedDuplicate = false;
      let reportedInvalidOption = false;
      let reportedInvalidParent = false;
      let allowsDetailSelected = false;
      const parentSelected = field.optionsFrom ? getParentSelectedValue(field, cleanedByKey) : undefined;

      for (const v of values) {
        if (seen.has(v)) {
          if (!reportedDuplicate) {
            errors.push(makeError(field.key, 'duplicate', `${label}: có lựa chọn bị trùng lặp`));
            reportedDuplicate = true;
          }
          hasErr = true;
          continue;
        }
        seen.add(v);

        const opt = optionMap.get(v);
        if (!opt) {
          if (!reportedInvalidOption) {
            errors.push(makeError(field.key, 'invalid_option', `${label}: chứa lựa chọn không hợp lệ`));
            reportedInvalidOption = true;
          }
          hasErr = true;
          continue;
        }

        if (field.optionsFrom && opt.parent !== undefined && (!parentSelected || opt.parent !== parentSelected)) {
          if (!reportedInvalidParent) {
            errors.push(makeError(field.key, 'invalid_parent', `${label}: lựa chọn không khớp với nhóm cha đã chọn`));
            reportedInvalidParent = true;
          }
          hasErr = true;
        }

        if (opt.allowsDetail) {
          allowsDetailSelected = true;
        }
      }

      const trimmedDetail = typeof raw.detail === 'string' ? raw.detail.trim() : '';
      if (trimmedDetail.length > 0) {
        if (!allowsDetailSelected) {
          errors.push(
            makeError(field.key, 'detail_not_allowed', `${label}: chỉ được nhập mô tả bổ sung khi chọn mục cho phép ghi rõ`),
          );
          hasErr = true;
        } else if (trimmedDetail.length > DEFAULT_DETAIL_MAX_LENGTH) {
          errors.push(
            makeError(
              field.key,
              'too_long',
              `${label}: nội dung ghi rõ không được vượt quá ${DEFAULT_DETAIL_MAX_LENGTH} ký tự`,
            ),
          );
          hasErr = true;
        }
      }

      if (hasErr) return { ok: false };
      return {
        ok: true,
        value: trimmedDetail.length > 0 ? { values: [...values], detail: trimmedDetail } : { values: [...values] },
      };
    }

    case 'geo_point': {
      if (
        !isPlainObject(raw) ||
        typeof raw.lat !== 'number' ||
        !Number.isFinite(raw.lat) ||
        typeof raw.lng !== 'number' ||
        !Number.isFinite(raw.lng)
      ) {
        errors.push(makeError(field.key, 'invalid_type', `${label}: toạ độ phải gồm vĩ độ và kinh độ hợp lệ`));
        return { ok: false };
      }
      if (raw.lat < -90 || raw.lat > 90 || raw.lng < -180 || raw.lng > 180) {
        errors.push(
          makeError(field.key, 'out_of_range', `${label}: toạ độ nằm ngoài phạm vi hợp lệ (vĩ độ -90..90, kinh độ -180..180)`),
        );
        return { ok: false };
      }
      return { ok: true, value: { lat: normalizeZero(raw.lat), lng: normalizeZero(raw.lng) } };
    }

    case 'geo_points': {
      if (!Array.isArray(raw)) {
        errors.push(makeError(field.key, 'invalid_type', `${label}: phải là danh sách toạ độ điểm`));
        return { ok: false };
      }
      const maxItems = field.maxItems ?? DEFAULT_GEO_POINTS_MAX_ITEMS;
      let hasErr = false;
      if (raw.length > maxItems) {
        errors.push(makeError(field.key, 'too_many_items', `${label}: không được vượt quá ${maxItems} điểm`));
        hasErr = true;
      }

      const cleanedPoints: Array<{ lat: number; lng: number; label?: string }> = [];
      let reportedTypeErr = false;
      let reportedRangeErr = false;
      let reportedLabelTooLong = false;

      for (const item of raw) {
        if (
          !isPlainObject(item) ||
          typeof item.lat !== 'number' ||
          !Number.isFinite(item.lat) ||
          typeof item.lng !== 'number' ||
          !Number.isFinite(item.lng) ||
          (item.label !== undefined && item.label !== null && typeof item.label !== 'string')
        ) {
          if (!reportedTypeErr) {
            errors.push(makeError(field.key, 'invalid_type', `${label}: mỗi điểm phải có vĩ độ và kinh độ hợp lệ`));
            reportedTypeErr = true;
          }
          hasErr = true;
          continue;
        }
        if (item.lat < -90 || item.lat > 90 || item.lng < -180 || item.lng > 180) {
          if (!reportedRangeErr) {
            errors.push(
              makeError(field.key, 'out_of_range', `${label}: toạ độ điểm nằm ngoài phạm vi hợp lệ (-90..90 / -180..180)`),
            );
            reportedRangeErr = true;
          }
          hasErr = true;
          continue;
        }
        if (typeof item.label === 'string' && hasNulChar(item.label)) {
          if (!reportedTypeErr) {
            errors.push(makeError(field.key, 'invalid_type', `${label}: chứa ký tự không hợp lệ`));
            reportedTypeErr = true;
          }
          hasErr = true;
          continue;
        }
        const trimmedLabel = typeof item.label === 'string' ? item.label.trim() : '';
        if (trimmedLabel.length > DEFAULT_GEO_POINT_LABEL_MAX_LENGTH) {
          if (!reportedLabelTooLong) {
            errors.push(
              makeError(
                field.key,
                'too_long',
                `${label}: nhãn điểm không được vượt quá ${DEFAULT_GEO_POINT_LABEL_MAX_LENGTH} ký tự`,
              ),
            );
            reportedLabelTooLong = true;
          }
          hasErr = true;
          continue;
        }
        cleanedPoints.push(
          trimmedLabel.length > 0
            ? { lat: normalizeZero(item.lat), lng: normalizeZero(item.lng), label: trimmedLabel }
            : { lat: normalizeZero(item.lat), lng: normalizeZero(item.lng) },
        );
      }

      if (hasErr) return { ok: false };
      return { ok: true, value: cleanedPoints };
    }

    default:
      return { ok: false };
  }
}

export function validateSurveyAnswers(
  form: FormDef,
  input: { answers: unknown; restrictedAnswers: unknown },
  opts: ValidateOptions,
): ValidateResult {
  const errors: FieldError[] = [];

  const answersIsObj = isPlainObject(input.answers);
  const restrictedIsObj = isPlainObject(input.restrictedAnswers);
  if (!answersIsObj) {
    errors.push(makeError('answers', 'invalid_type', 'Dữ liệu câu trả lời không hợp lệ'));
  }
  if (!restrictedIsObj) {
    errors.push(makeError('restrictedAnswers', 'invalid_type', 'Dữ liệu thông tin không công khai không hợp lệ'));
  }
  if (!answersIsObj || !restrictedIsObj) {
    return { errors, answers: {}, restrictedAnswers: {} };
  }

  const rawAnswers = input.answers as Record<string, unknown>;
  const rawRestricted = input.restrictedAnswers as Record<string, unknown>;

  const orderedFields: FieldDef[] = [];
  const fieldsByKey = new Map<string, FieldDef>();
  for (const section of form.sections) {
    for (const field of section.fields) {
      orderedFields.push(field);
      fieldsByKey.set(field.key, field);
    }
  }

  for (const key of Object.keys(rawAnswers)) {
    const def = fieldsByKey.get(key);
    if (!def) {
      errors.push(makeError(key, 'unknown_field', 'Có mục dữ liệu không tồn tại trong biểu mẫu'));
    } else if (def.restricted) {
      errors.push(
        makeError(key, 'wrong_bucket', `${getFieldDisplayLabel(def)}: dữ liệu được gửi sai nhóm lưu trữ`),
      );
    }
  }

  for (const key of Object.keys(rawRestricted)) {
    const def = fieldsByKey.get(key);
    if (!def) {
      errors.push(makeError(key, 'unknown_field', 'Có mục dữ liệu không tồn tại trong biểu mẫu'));
    } else if (!def.restricted) {
      errors.push(
        makeError(key, 'wrong_bucket', `${getFieldDisplayLabel(def)}: dữ liệu được gửi sai nhóm lưu trữ`),
      );
    }
  }

  const outAnswers: Record<string, unknown> = {};
  const outRestricted: Record<string, unknown> = {};
  const cleanedByKey = new Map<string, unknown>();
  const currentYear = (opts.now ?? new Date()).getFullYear();

  const isSubmitOrApprove = opts.mode === 'submit' || opts.mode === 'approve';

  for (const field of orderedFields) {
    const isRestricted = Boolean(field.restricted);
    const rawBucket = isRestricted ? rawRestricted : rawAnswers;
    const outBucket = isRestricted ? outRestricted : outAnswers;
    const mediaBucket = isRestricted ? opts.currentMedia.restrictedAnswers : opts.currentMedia.answers;

    const visible = isFieldVisible(field, cleanedByKey);

    if (isMediaFieldType(field.type)) {
      // Client-sent media values are ignored; server-managed media state is preserved even when hidden.
      const existingIds = mediaBucket?.[field.key];
      const hasMedia = Array.isArray(existingIds) && existingIds.length > 0;
      if (hasMedia) {
        const copy = [...existingIds];
        outBucket[field.key] = copy;
        cleanedByKey.set(field.key, copy);
      }
      if (visible && isSubmitOrApprove && field.requiredOnSubmit && !hasMedia) {
        errors.push(makeError(field.key, 'required', `${getFieldDisplayLabel(field)}: bắt buộc khi gửi hồ sơ`));
      }
      if (visible && opts.mode === 'approve' && field.requiredOnApprove && !hasMedia) {
        errors.push(
          makeError(
            field.key,
            'required_on_approve',
            `${getFieldDisplayLabel(field)}: Ban quản lý cần xác định trước khi duyệt`,
          ),
        );
      }
      continue;
    }

    if (!visible) {
      // Hidden non-media fields are stripped from output with no validation errors.
      continue;
    }

    const rawValue = rawBucket[field.key];
    if (isNoAnswer(rawValue)) {
      if (isSubmitOrApprove && field.requiredOnSubmit) {
        errors.push(makeError(field.key, 'required', `${getFieldDisplayLabel(field)}: bắt buộc khi gửi hồ sơ`));
      }
      if (opts.mode === 'approve' && field.requiredOnApprove) {
        errors.push(
          makeError(
            field.key,
            'required_on_approve',
            `${getFieldDisplayLabel(field)}: Ban quản lý cần xác định trước khi duyệt`,
          ),
        );
      }
      continue;
    }

    const result = validateNonMediaField(field, rawValue, cleanedByKey, currentYear, errors);
    if (result.ok) {
      outBucket[field.key] = result.value;
      cleanedByKey.set(field.key, result.value);

      if (opts.mode === 'approve' && field.requiredOnApprove) {
        const isUnknownSingle =
          field.type === 'single' && isPlainObject(result.value) && result.value.value === UNKNOWN_OPTION_VALUE;
        const isUnknownMulti =
          field.type === 'multi' &&
          isPlainObject(result.value) &&
          Array.isArray(result.value.values) &&
          result.value.values.includes(UNKNOWN_OPTION_VALUE);
        if (isUnknownSingle || isUnknownMulti) {
          errors.push(
            makeError(
              field.key,
              'required_on_approve',
              `${getFieldDisplayLabel(field)}: Ban quản lý cần xác định trước khi duyệt`,
            ),
          );
        }
      }
    }
  }

  return {
    errors,
    answers: outAnswers,
    restrictedAnswers: outRestricted,
  };
}
