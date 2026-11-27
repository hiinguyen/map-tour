import { getSurveyForm } from '../survey/forms/index.js';
import { getFieldDisplayLabel, type FieldDef, type FieldError, type FormDef } from '../survey/formTypes.js';
import { isPlainObject, SurveyHttpError } from '../survey/surveyCommon.js';
import { validateSurveyAnswers } from '../survey/validateSurvey.js';
import { ALLOWED_ATTRIBUTE_FIELD_TYPES, type ResourceGroup } from './resourceTypes.js';

export function getAllowedAttributeFields(resourceGroup: ResourceGroup): {
  form: FormDef | null;
  fields: FieldDef[];
  byKey: Map<string, FieldDef>;
} {
  if (resourceGroup === 'tu_nhien') {
    return { form: null, fields: [], byKey: new Map() };
  }

  const form = getSurveyForm(resourceGroup);
  if (!form) {
    return { form: null, fields: [], byKey: new Map() };
  }

  const fields: FieldDef[] = [];
  const byKey = new Map<string, FieldDef>();
  for (const section of form.sections) {
    for (const field of section.fields) {
      if (field.restricted) continue;
      if (!ALLOWED_ATTRIBUTE_FIELD_TYPES.has(field.type)) continue;
      fields.push(field);
      byKey.set(field.key, field);
    }
  }
  return { form, fields, byKey };
}

/**
 * Validates `tourism_resources.attributes` per A-4:
 * - Only keys defined in the 4.1 form for `resourceGroup`
 * - Only types in text|textarea|integer|decimal|year|boolean|single|multi
 * - Rejects restricted, media (images/documents), geo (geo_point/geo_points), or unknown keys
 *   with 400 `attribute_not_allowed`
 * - Group `tu_nhien` rejects any attribute key with 400 `attribute_not_allowed`
 * - Delegates field-level value validation to Module 4.1 `validateSurveyAnswers`
 */
export function validateResourceAttributes(
  resourceGroup: ResourceGroup,
  rawAttributes: unknown,
): { attributes: Record<string, unknown>; attributesFormVersion: string | null } {
  if (rawAttributes === undefined || rawAttributes === null) {
    return {
      attributes: {},
      attributesFormVersion:
        resourceGroup === 'tu_nhien' ? null : (getSurveyForm(resourceGroup)?.version ?? null),
    };
  }

  if (!isPlainObject(rawAttributes)) {
    throw new SurveyHttpError(400, 'Thuộc tính chuyên ngành phải là đối tượng JSON.', {
      code: 'invalid_attributes',
    });
  }

  const keys = Object.keys(rawAttributes);

  if (resourceGroup === 'tu_nhien') {
    if (keys.length > 0) {
      throw new SurveyHttpError(
        400,
        'Nhóm tài nguyên tự nhiên chưa có khung thuộc tính chuyên ngành nên không chấp nhận thuộc tính bổ sung.',
        {
          code: 'attribute_not_allowed',
          details: { disallowedKeys: keys },
          errors: keys.map((key) => ({
            field: `attributes.${key}`,
            code: 'unknown_field' as const,
            message: `Thuộc tính "${key}" không được phép cho nhóm tài nguyên tự nhiên`,
          })),
        },
      );
    }
    return { attributes: {}, attributesFormVersion: null };
  }

  const form = getSurveyForm(resourceGroup);
  if (!form) {
    throw new SurveyHttpError(400, 'Nhóm tài nguyên không hợp lệ.');
  }

  const allFieldsByKey = new Map<string, FieldDef>();
  for (const section of form.sections) {
    for (const field of section.fields) {
      allFieldsByKey.set(field.key, field);
    }
  }

  const disallowedKeys: string[] = [];
  const disallowedErrors: FieldError[] = [];

  for (const key of keys) {
    const def = allFieldsByKey.get(key);
    if (!def) {
      disallowedKeys.push(key);
      disallowedErrors.push({
        field: `attributes.${key}`,
        code: 'unknown_field',
        message: `Thuộc tính "${key}" không tồn tại trong biểu mẫu nhóm ${resourceGroup}`,
      });
      continue;
    }
    if (def.restricted) {
      disallowedKeys.push(key);
      disallowedErrors.push({
        field: `attributes.${key}`,
        code: 'wrong_bucket',
        message: `${getFieldDisplayLabel(def)}: trường hạn chế không được phép lưu trong thuộc tính tài nguyên`,
      });
      continue;
    }
    if (!ALLOWED_ATTRIBUTE_FIELD_TYPES.has(def.type)) {
      disallowedKeys.push(key);
      disallowedErrors.push({
        field: `attributes.${key}`,
        code: 'invalid_type',
        message: `${getFieldDisplayLabel(def)}: kiểu trường "${def.type}" không được phép lưu trong thuộc tính tài nguyên`,
      });
    }
  }

  if (disallowedKeys.length > 0) {
    throw new SurveyHttpError(
      400,
      'Có thuộc tính chuyên ngành không được phép lưu (trường hạn chế, tệp/ảnh, toạ độ hoặc không thuộc biểu mẫu nhóm).',
      {
        code: 'attribute_not_allowed',
        details: { disallowedKeys },
        errors: disallowedErrors,
      },
    );
  }

  if (keys.length === 0) {
    return { attributes: {}, attributesFormVersion: form.version };
  }

  const validated = validateSurveyAnswers(
    form,
    { answers: rawAttributes, restrictedAnswers: {} },
    { mode: 'draft', currentMedia: { answers: {}, restrictedAnswers: {} } },
  );

  if (validated.errors.length > 0) {
    throw new SurveyHttpError(400, 'Giá trị thuộc tính chuyên ngành không hợp lệ.', {
      code: 'invalid_attributes',
      errors: validated.errors.map((err) => ({
        ...err,
        field: `attributes.${err.field}`,
      })),
    });
  }

  return {
    attributes: validated.answers,
    attributesFormVersion: form.version,
  };
}
