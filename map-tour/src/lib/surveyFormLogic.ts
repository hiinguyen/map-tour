import { isMediaFieldType } from './surveyTypes';
import type { FieldDef, FormDef, MultiAnswerValue, OptionDef, SingleAnswerValue } from './surveyTypes';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSingleValue(value: unknown): value is SingleAnswerValue {
  return isPlainRecord(value) && typeof value.value === 'string' && value.value.length > 0;
}

export function isMultiValue(value: unknown): value is MultiAnswerValue {
  return isPlainRecord(value) && Array.isArray(value.values);
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function isAnsweredValue(field: FieldDef, value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (field.type === 'single') {
    return isSingleValue(value);
  }
  if (field.type === 'multi') {
    return isMultiValue(value) && value.values.length > 0;
  }
  return true;
}

/**
 * Evaluates visibleWhen in definition order with the exact same semantics as the server:
 * if a field is hidden, its value is treated as absent for any downstream dependent field.
 */
export function evaluateVisibleFieldKeys(form: FormDef, valuesByKey: Record<string, unknown>): Set<string> {
  const visible = new Set<string>();
  const effectiveValues = new Map<string, unknown>();

  for (const section of form.sections) {
    for (const field of section.fields) {
      const cond = field.visibleWhen;
      let isVisible = true;

      if (cond) {
        const targetVal = effectiveValues.get(cond.field);
        if (targetVal === undefined || targetVal === null) {
          isVisible = false;
        } else if (cond.equals !== undefined) {
          if (typeof cond.equals === 'boolean') {
            isVisible = targetVal === cond.equals;
          } else if (isSingleValue(targetVal)) {
            isVisible = targetVal.value === cond.equals;
          } else {
            isVisible = false;
          }
        } else if (cond.anyOf !== undefined) {
          if (isSingleValue(targetVal)) {
            isVisible = cond.anyOf.includes(targetVal.value);
          } else if (isMultiValue(targetVal)) {
            isVisible = targetVal.values.some((v) => cond.anyOf!.includes(v));
          } else {
            isVisible = false;
          }
        } else {
          isVisible = false;
        }
      }

      if (isVisible) {
        visible.add(field.key);
        const raw = valuesByKey[field.key];
        if (isAnsweredValue(field, raw)) {
          effectiveValues.set(field.key, raw);
        }
      }
    }
  }

  return visible;
}

/**
 * Filters a choice field's options against its `optionsFrom` parent value.
 * Options without `parent` (such as `khong_ro`) are always available regardless of parent selection.
 */
export function filterOptionsForParent(field: FieldDef, parentValue: string | undefined): OptionDef[] {
  const allOptions = field.options ?? [];
  if (!field.optionsFrom) return allOptions;
  return allOptions.filter(
    (opt) => opt.parent === undefined || (parentValue !== undefined && opt.parent === parentValue),
  );
}

/**
 * Clears any child `optionsFrom` field whose current option no longer belongs to the changed parent's value.
 * Parentless options (such as `khong_ro`) remain compatible under any parent value.
 */
export function clearIncompatibleChildren(
  form: FormDef,
  valuesByKey: Record<string, unknown>,
  changedParentKey: string,
): Record<string, unknown> {
  const next = { ...valuesByKey };
  const parentVal = next[changedParentKey];
  const selectedParent = isSingleValue(parentVal) ? parentVal.value : undefined;

  for (const section of form.sections) {
    for (const field of section.fields) {
      if (field.optionsFrom !== changedParentKey) continue;
      const childVal = next[field.key];
      if (!childVal) continue;

      if (field.type === 'single' && isSingleValue(childVal)) {
        const match = (field.options ?? []).find((o) => o.value === childVal.value);
        const compatible =
          Boolean(match) &&
          (match!.parent === undefined || (selectedParent !== undefined && match!.parent === selectedParent));
        if (!compatible) {
          delete next[field.key];
        }
      } else if (field.type === 'multi' && isMultiValue(childVal)) {
        const validValues = childVal.values.filter((v) => {
          const match = (field.options ?? []).find((o) => o.value === v);
          return (
            Boolean(match) &&
            (match!.parent === undefined || (selectedParent !== undefined && match!.parent === selectedParent))
          );
        });
        if (validValues.length === 0) {
          delete next[field.key];
        } else {
          next[field.key] = { ...childVal, values: validValues };
        }
      }
    }
  }

  return next;
}

/**
 * Serializes form state into `{ answers, restrictedAnswers }` matching server value shapes:
 * - hidden fields are omitted
 * - media fields are never sent (managed via upload/delete API)
 * - empty / no-answer values are omitted
 * - restricted fields go into `restrictedAnswers`, others into `answers`
 */
export function buildSaveBuckets(
  form: FormDef,
  valuesByKey: Record<string, unknown>,
): { answers: Record<string, unknown>; restrictedAnswers: Record<string, unknown> } {
  const visibleKeys = evaluateVisibleFieldKeys(form, valuesByKey);
  const answers: Record<string, unknown> = {};
  const restrictedAnswers: Record<string, unknown> = {};

  for (const section of form.sections) {
    for (const field of section.fields) {
      if (isMediaFieldType(field.type)) continue;
      if (!visibleKeys.has(field.key)) continue;

      const raw = valuesByKey[field.key];
      if (!isAnsweredValue(field, raw)) continue;

      let serialized: unknown = raw;
      if (field.type === 'single' && isSingleValue(raw)) {
        const detail = typeof raw.detail === 'string' ? raw.detail.trim() : '';
        serialized = detail.length > 0 ? { value: raw.value, detail } : { value: raw.value };
      } else if (field.type === 'multi' && isMultiValue(raw)) {
        const detail = typeof raw.detail === 'string' ? raw.detail.trim() : '';
        serialized = detail.length > 0 ? { values: raw.values, detail } : { values: raw.values };
      }

      if (field.restricted) {
        restrictedAnswers[field.key] = serialized;
      } else {
        answers[field.key] = serialized;
      }
    }
  }

  return { answers, restrictedAnswers };
}

export function findSectionIndexForField(form: FormDef, fieldKey: string): number {
  for (let i = 0; i < form.sections.length; i += 1) {
    if (form.sections[i].fields.some((f) => f.key === fieldKey)) {
      return i;
    }
  }
  return -1;
}
