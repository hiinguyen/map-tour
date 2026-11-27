import { useMemo } from 'react';
import {
  ALL_RESOURCE_GROUPS,
  ALL_RESOURCE_STATUSES,
  RESOURCE_GROUP_LABELS,
  RESOURCE_NATURE_LABELS,
  RESOURCE_STATUS_LABELS,
} from '../../lib/resourceApi';
import type { ResourceCategoryNode } from '../../lib/surveyTypes';
import type { Village } from '../../types';

export interface ResourceFilterValues {
  q: string;
  village: string;
  group: string;
  category: string;
  nature: string;
  status: string;
  linked: string;
  updatedFrom?: string;
  updatedTo?: string;
}

export interface ResourceFilterBarProps {
  idPrefix: string;
  values: ResourceFilterValues;
  villages: Village[];
  categories: ResourceCategoryNode[];
  showDateRange?: boolean;
  onChange: (patch: Partial<ResourceFilterValues>) => void;
  onClear: () => void;
}

/**
 * Shared filter bar reused across `/admin/resources` (Module 4.4) and
 * `/admin/resource-export` (Module 4.2) so filter criteria stay 1:1 aligned.
 */
export function ResourceFilterBar({
  idPrefix,
  values,
  villages,
  categories,
  showDateRange = false,
  onChange,
  onClear,
}: ResourceFilterBarProps) {
  const categoryOptions = useMemo(
    () =>
      categories.map((node) => ({
        code: node.code,
        label: `${'\u00A0\u00A0'.repeat(Math.max(0, node.level - 1))}${node.code} — ${node.name}`,
      })),
    [categories],
  );

  const hasActiveFilters = Boolean(
    values.q.trim() ||
      values.village ||
      values.group ||
      values.category ||
      values.nature ||
      values.status ||
      values.linked ||
      (showDateRange && (values.updatedFrom || values.updatedTo)),
  );

  return (
    <div className="res-filters" data-testid={`${idPrefix}-filter-bar`}>
      <div className="res-filters__search-row">
        <label htmlFor={`${idPrefix}-search-input`} className="survey-sr-only">
          Tìm tài nguyên theo tên, mã hoặc mã tham chiếu
        </label>
        <input
          id={`${idPrefix}-search-input`}
          type="search"
          className="survey-input res-filters__search-input"
          placeholder="Tìm theo tên hoặc mã tài nguyên (không cần dấu, ví dụ: dinh lang)..."
          value={values.q}
          onChange={(e) => onChange({ q: e.target.value })}
        />
        {hasActiveFilters && (
          <button type="button" onClick={onClear}>
            Xoá bộ lọc
          </button>
        )}
      </div>

      <div className="res-filters__grid">
        <div className="res-filter-field">
          <label htmlFor={`${idPrefix}-filter-village`}>Làng</label>
          <select
            id={`${idPrefix}-filter-village`}
            className="survey-select"
            value={values.village}
            onChange={(e) => onChange({ village: e.target.value })}
          >
            <option value="">Tất cả làng</option>
            {villages.map((v) => (
              <option key={v.id} value={v.slug}>
                {v.name}
              </option>
            ))}
          </select>
        </div>

        <div className="res-filter-field">
          <label htmlFor={`${idPrefix}-filter-group`}>Nhóm tài nguyên</label>
          <select
            id={`${idPrefix}-filter-group`}
            className="survey-select"
            value={values.group}
            onChange={(e) => onChange({ group: e.target.value })}
          >
            <option value="">Tất cả nhóm</option>
            {ALL_RESOURCE_GROUPS.map((g) => (
              <option key={g} value={g}>
                {RESOURCE_GROUP_LABELS[g]}
              </option>
            ))}
          </select>
        </div>

        <div className="res-filter-field">
          <label htmlFor={`${idPrefix}-filter-category`}>Danh mục (nhánh)</label>
          <select
            id={`${idPrefix}-filter-category`}
            className="survey-select"
            value={values.category}
            onChange={(e) => onChange({ category: e.target.value })}
          >
            <option value="">Tất cả danh mục</option>
            {categoryOptions.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="res-filter-field">
          <label htmlFor={`${idPrefix}-filter-nature`}>Văn hoá / Tự nhiên</label>
          <select
            id={`${idPrefix}-filter-nature`}
            className="survey-select"
            value={values.nature}
            onChange={(e) => onChange({ nature: e.target.value })}
          >
            <option value="">Tất cả</option>
            <option value="culture">{RESOURCE_NATURE_LABELS.culture}</option>
            <option value="nature">{RESOURCE_NATURE_LABELS.nature}</option>
          </select>
        </div>

        <div className="res-filter-field">
          <label htmlFor={`${idPrefix}-filter-status`}>Trạng thái</label>
          <select
            id={`${idPrefix}-filter-status`}
            className="survey-select"
            value={values.status}
            onChange={(e) => onChange({ status: e.target.value })}
          >
            <option value="">Tất cả trạng thái</option>
            {ALL_RESOURCE_STATUSES.map((st) => (
              <option key={st} value={st}>
                {RESOURCE_STATUS_LABELS[st]}
              </option>
            ))}
          </select>
        </div>

        <div className="res-filter-field">
          <label htmlFor={`${idPrefix}-filter-linked`}>Nguồn liên kết</label>
          <select
            id={`${idPrefix}-filter-linked`}
            className="survey-select"
            value={values.linked}
            onChange={(e) => onChange({ linked: e.target.value })}
          >
            <option value="">Tất cả nguồn</option>
            <option value="true">Liên kết dữ liệu có sẵn</option>
            <option value="false">Hồ sơ độc lập</option>
          </select>
        </div>

        {showDateRange && (
          <>
            <div className="res-filter-field">
              <label htmlFor={`${idPrefix}-filter-from`}>Cập nhật từ ngày</label>
              <input
                id={`${idPrefix}-filter-from`}
                type="date"
                className="survey-input"
                value={values.updatedFrom ?? ''}
                onChange={(e) => onChange({ updatedFrom: e.target.value })}
              />
            </div>
            <div className="res-filter-field">
              <label htmlFor={`${idPrefix}-filter-to`}>Đến ngày</label>
              <input
                id={`${idPrefix}-filter-to`}
                type="date"
                className="survey-input"
                value={values.updatedTo ?? ''}
                onChange={(e) => onChange({ updatedTo: e.target.value })}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
