// Core schema-driven survey form types and validation error contract (ARCHITECTURE §3).
// Pure TypeScript module — must never import pg, env, or db.

export type FormKey = 'kien_truc' | 'my_thuat' | 'phi_vat_the' | 'canh_quan' | 'san_pham';

export type FieldType =
  | 'text'
  | 'textarea'
  | 'integer'
  | 'decimal'
  | 'year'
  | 'boolean'
  | 'single'
  | 'multi'
  | 'geo_point'
  | 'geo_points'
  | 'images'
  | 'documents';

export const MEDIA_FIELD_TYPES = ['images', 'documents'] as const;
export type MediaFieldType = (typeof MEDIA_FIELD_TYPES)[number];

export function isMediaFieldType(type: FieldType): type is MediaFieldType {
  return type === 'images' || type === 'documents';
}

export function getFieldDisplayLabel(field: Pick<FieldDef, 'label' | 'displayLabel'>): string {
  return field.displayLabel ?? field.label;
}

export function getOptionDisplayLabel(option: Pick<OptionDef, 'label' | 'displayLabel'>): string {
  return option.displayLabel ?? option.label;
}

export interface SourceRef {
  cells: string[];
}

export interface OptionDef {
  value: string;
  label: string;
  displayLabel?: string;
  source: SourceRef;
  allowsDetail?: boolean;
  parent?: string;
  help?: string;
  internalNote?: string;
  derivation?: 'SOURCE' | 'DERIVED' | 'ASSUMPTION';
}

export interface VisibleWhen {
  field: string;
  equals?: string | boolean;
  anyOf?: string[];
}

export interface FieldDef {
  key: string;
  label: string;
  displayLabel?: string;
  type: FieldType;
  source: SourceRef;
  help?: string;
  internalNote?: string;
  helpSource?: SourceRef;
  aspect?: string;
  options?: OptionDef[];
  optionsFrom?: string;
  unit?: string;
  min?: number;
  max?: number;
  maxLength?: number;
  maxWords?: number;
  maxItems?: number;
  restricted?: boolean;
  requiredOnSubmit?: boolean;
  requiredOnApprove?: boolean;
  visibleWhen?: VisibleWhen;
  derivation?: 'SOURCE' | 'DERIVED' | 'ASSUMPTION';
}

export interface SectionDef {
  key: string;
  title: string;
  fields: FieldDef[];
}

export interface NonFieldCell {
  cells: string[];
  reason: string;
}

export interface FormDef {
  key: FormKey;
  code: '4.1.1' | '4.1.2' | '4.1.3' | '4.1.4' | '4.1.5';
  version: string;
  title: string;
  displayName: string;
  sourceFile: string;
  sourceSheet: string;
  sourceSha256: string;
  sections: SectionDef[];
  nonFieldCells: NonFieldCell[];
}

export type FieldErrorCode =
  | 'unknown_field'
  | 'wrong_bucket'
  | 'invalid_type'
  | 'invalid_format'
  | 'invalid_option'
  | 'invalid_parent'
  | 'too_long'
  | 'too_many_words'
  | 'out_of_range'
  | 'too_many_items'
  | 'duplicate'
  | 'detail_not_allowed'
  | 'required'
  | 'required_on_approve'
  | 'max_depth_exceeded'
  | 'category_not_selectable';

export interface FieldError {
  field: string;
  code: FieldErrorCode;
  message: string;
}
