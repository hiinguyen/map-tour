import { useEffect, useMemo, useState } from 'react';
import { SurveyFieldInput } from '../survey/SurveyFieldInput';
import type { ResourceGroup } from '../../lib/resourceApi';
import {
  clearIncompatibleChildren,
  evaluateVisibleFieldKeys,
  isAnsweredValue,
  isMultiValue,
  isSingleValue,
} from '../../lib/surveyFormLogic';
import type { FieldType, FormDef } from '../../lib/surveyTypes';

const ALLOWED_ATTRIBUTE_TYPES: ReadonlySet<FieldType> = new Set([
  'text',
  'textarea',
  'integer',
  'decimal',
  'year',
  'boolean',
  'single',
  'multi',
]);

/**
 * Filters a survey form definition down to only the sections & fields accepted by
 * `tourism_resources.attributes` (non-restricted, scalar/choice types only).
 */
export function filterFormForResourceAttributes(form: FormDef): FormDef {
  return {
    ...form,
    sections: form.sections
      .map((section) => ({
        ...section,
        fields: section.fields.filter(
          (field) => !field.restricted && ALLOWED_ATTRIBUTE_TYPES.has(field.type),
        ),
      }))
      .filter((section) => section.fields.length > 0),
  };
}

/**
 * Serializes attribute values matching backend `validateResourceAttributes` expectations:
 * omits hidden, disallowed, or empty fields.
 */
export function serializeResourceAttributes(
  form: FormDef | null,
  valuesByKey: Record<string, unknown>,
): Record<string, unknown> {
  if (!form) return {};
  const filteredForm = filterFormForResourceAttributes(form);
  const visibleKeys = evaluateVisibleFieldKeys(filteredForm, valuesByKey);
  const out: Record<string, unknown> = {};

  for (const section of filteredForm.sections) {
    for (const field of section.fields) {
      if (!visibleKeys.has(field.key)) continue;
      const raw = valuesByKey[field.key];
      if (!isAnsweredValue(field, raw)) continue;

      if (field.type === 'single' && isSingleValue(raw)) {
        const detail = typeof raw.detail === 'string' ? raw.detail.trim() : '';
        out[field.key] = detail.length > 0 ? { value: raw.value, detail } : { value: raw.value };
      } else if (field.type === 'multi' && isMultiValue(raw)) {
        const detail = typeof raw.detail === 'string' ? raw.detail.trim() : '';
        out[field.key] = detail.length > 0 ? { values: raw.values, detail } : { values: raw.values };
      } else {
        out[field.key] = raw;
      }
    }
  }
  return out;
}

export interface ResourceAttributesSectionProps {
  resourceGroup: ResourceGroup;
  form: FormDef | null;
  values: Record<string, unknown>;
  fieldErrors: Record<string, string>;
  disabled: boolean;
  onChange: (nextValues: Record<string, unknown>) => void;
}

export function ResourceAttributesSection({
  resourceGroup,
  form,
  values,
  fieldErrors,
  disabled,
  onChange,
}: ResourceAttributesSectionProps) {
  const filteredForm = useMemo(
    () => (form ? filterFormForResourceAttributes(form) : null),
    [form],
  );

  const visibleKeys = useMemo(
    () => (filteredForm ? evaluateVisibleFieldKeys(filteredForm, values) : new Set<string>()),
    [filteredForm, values],
  );

  // All sub-sections collapsed by default to keep detail page compact & scannable
  const [openSections, setOpenSections] = useState<Set<string>>(() => new Set());

  // Automatically expand any sub-section containing a validation error
  useEffect(() => {
    if (!filteredForm || Object.keys(fieldErrors).length === 0) return;
    const errorSections: string[] = [];
    for (const section of filteredForm.sections) {
      const hasError = section.fields.some(
        (field) => Boolean(fieldErrors[`attributes.${field.key}`] ?? fieldErrors[field.key]),
      );
      if (hasError) errorSections.push(section.key);
    }
    if (errorSections.length > 0) {
      setOpenSections((prev) => {
        const next = new Set(prev);
        for (const key of errorSections) next.add(key);
        return next;
      });
    }
  }, [filteredForm, fieldErrors]);

  const visibleSections = useMemo(() => {
    if (!filteredForm) return [];
    return filteredForm.sections
      .map((section) => {
        const visibleFields = section.fields.filter((f) => visibleKeys.has(f.key));
        const filledCount = visibleFields.filter((f) => isAnsweredValue(f, values[f.key])).length;
        const errorCount = visibleFields.filter((f) =>
          Boolean(fieldErrors[`attributes.${f.key}`] ?? fieldErrors[f.key]),
        ).length;
        return { section, visibleFields, filledCount, errorCount };
      })
      .filter((entry) => entry.visibleFields.length > 0);
  }, [filteredForm, visibleKeys, values, fieldErrors]);

  const totalVisibleFields = useMemo(
    () => visibleSections.reduce((sum, entry) => sum + entry.visibleFields.length, 0),
    [visibleSections],
  );
  const totalFilledFields = useMemo(
    () => visibleSections.reduce((sum, entry) => sum + entry.filledCount, 0),
    [visibleSections],
  );

  if (resourceGroup === 'tu_nhien') {
    return (
      <div className="res-info-box" data-testid="tu-nhien-attributes-note">
        Nhóm <strong>Tài nguyên tự nhiên</strong> hiện chưa có khung thuộc tính chuyên ngành riêng. Bạn có thể
        nhập đầy đủ thông tin chung, vị trí trên bản đồ, danh mục phân loại và ảnh minh chứng ở các mục tương ứng.
      </div>
    );
  }

  if (!filteredForm) {
    return <p className="res-field__hint">Đang tải biểu mẫu thông tin chuyên ngành...</p>;
  }

  function handleFieldChange(fieldKey: string, nextValue: unknown) {
    if (!filteredForm) return;
    const updated: Record<string, unknown> = { ...values };
    if (nextValue === undefined || nextValue === null || nextValue === '') {
      delete updated[fieldKey];
    } else {
      updated[fieldKey] = nextValue;
    }
    const cleaned = clearIncompatibleChildren(filteredForm, updated, fieldKey);
    onChange(cleaned);
  }

  function toggleSection(sectionKey: string) {
    setOpenSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionKey)) next.delete(sectionKey);
      else next.add(sectionKey);
      return next;
    });
  }

  const allExpanded =
    visibleSections.length > 0 && visibleSections.every((entry) => openSections.has(entry.section.key));

  return (
    <div data-testid="resource-attributes-form" className="res-attr-wrap">
      <div className="res-attr-toolbar">
        <span className="res-field__hint" data-testid="attr-total-summary">
          Đã điền {totalFilledFields}/{totalVisibleFields} trường chuyên ngành ({visibleSections.length} nhóm mục —
          bấm từng mục để mở rộng)
        </span>
        {visibleSections.length > 1 && (
          <div className="res-attr-toolbar__actions">
            <button
              type="button"
              className="res-attr-toggle-all"
              onClick={() =>
                setOpenSections(
                  allExpanded ? new Set() : new Set(visibleSections.map((entry) => entry.section.key)),
                )
              }
            >
              {allExpanded ? 'Thu gọn tất cả' : 'Mở tất cả'}
            </button>
          </div>
        )}
      </div>

      <div className="res-attr-panels">
        {visibleSections.map(({ section, visibleFields, filledCount, errorCount }) => {
          const isOpen = openSections.has(section.key);
          return (
            <details
              key={section.key}
              className={`res-attr-panel${errorCount > 0 ? ' res-attr-panel--error' : ''}`}
              open={isOpen}
              data-attr-section={section.key}
            >
              <summary
                className="res-attr-panel__summary"
                onClick={(event) => {
                  event.preventDefault();
                  toggleSection(section.key);
                }}
              >
                <span className="res-attr-panel__title-group">
                  <span className="res-attr-panel__chevron" aria-hidden="true">
                    ▸
                  </span>
                  <span className="res-attr-panel__title">{section.title}</span>
                </span>
                <span className="res-attr-panel__badges">
                  {errorCount > 0 && (
                    <span className="res-badge res-badge--override">{errorCount} lỗi cần sửa</span>
                  )}
                  <span
                    className={`res-badge ${filledCount > 0 ? 'res-badge--verified' : 'res-badge--readonly'}`}
                    data-testid={`attr-count-${section.key}`}
                  >
                    đã điền {filledCount}/{visibleFields.length} trường
                  </span>
                </span>
              </summary>

              {isOpen && (
                <div className="res-attr-panel__body">
                  <div className="survey-fields-stack">
                    {visibleFields.map((field) => {
                      const parentRaw = field.optionsFrom ? values[field.optionsFrom] : undefined;
                      const parentValue = isSingleValue(parentRaw) ? parentRaw.value : undefined;
                      return (
                        <SurveyFieldInput
                          key={field.key}
                          field={field}
                          value={values[field.key]}
                          parentValue={parentValue}
                          error={fieldErrors[`attributes.${field.key}`] ?? fieldErrors[field.key]}
                          disabled={disabled}
                          audience="admin"
                          onChange={(val) => handleFieldChange(field.key, val)}
                        />
                      );
                    })}
                  </div>
                </div>
              )}
            </details>
          );
        })}
      </div>
    </div>
  );
}
