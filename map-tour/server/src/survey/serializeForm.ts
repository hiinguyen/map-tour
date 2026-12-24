import {
  getFieldDisplayLabel,
  getOptionDisplayLabel,
  type FieldDef,
  type FieldType,
  type FormDef,
  type FormKey,
  type OptionDef,
  type SectionDef,
  type VisibleWhen,
} from './formTypes.js';

export interface ApiOptionDef {
  value: string;
  label: string;
  allowsDetail?: boolean;
  parent?: string;
  help?: string;
}

export interface ApiFieldDef {
  key: string;
  label: string;
  type: FieldType;
  help?: string;
  aspect?: string;
  options?: ApiOptionDef[];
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
}

export interface ApiSectionDef {
  key: string;
  title: string;
  fields: ApiFieldDef[];
}

export interface ApiFormDef {
  key: FormKey;
  code: FormDef['code'];
  version: string;
  displayName: string;
  sections: ApiSectionDef[];
}

function serializeOption(opt: OptionDef): ApiOptionDef {
  const out: ApiOptionDef = {
    value: opt.value,
    label: getOptionDisplayLabel(opt),
  };
  if (opt.allowsDetail !== undefined) out.allowsDetail = opt.allowsDetail;
  if (opt.parent !== undefined) out.parent = opt.parent;
  if (opt.help !== undefined) out.help = opt.help;
  return out;
}

function serializeField(field: FieldDef): ApiFieldDef {
  const out: ApiFieldDef = {
    key: field.key,
    label: getFieldDisplayLabel(field),
    type: field.type,
  };
  if (field.help !== undefined) out.help = field.help;
  if (field.aspect !== undefined) out.aspect = field.aspect;
  if (field.options !== undefined) out.options = field.options.map(serializeOption);
  if (field.optionsFrom !== undefined) out.optionsFrom = field.optionsFrom;
  if (field.unit !== undefined) out.unit = field.unit;
  if (field.min !== undefined) out.min = field.min;
  if (field.max !== undefined) out.max = field.max;
  if (field.maxLength !== undefined) out.maxLength = field.maxLength;
  if (field.maxWords !== undefined) out.maxWords = field.maxWords;
  if (field.maxItems !== undefined) out.maxItems = field.maxItems;
  if (field.restricted !== undefined) out.restricted = field.restricted;
  if (field.requiredOnSubmit !== undefined) out.requiredOnSubmit = field.requiredOnSubmit;
  if (field.requiredOnApprove !== undefined) out.requiredOnApprove = field.requiredOnApprove;
  if (field.visibleWhen !== undefined) out.visibleWhen = field.visibleWhen;
  return out;
}

function serializeSection(section: SectionDef): ApiSectionDef {
  return {
    key: section.key,
    title: section.title,
    fields: section.fields.map(serializeField),
  };
}

/**
 * Serializes a server FormDef for API responses (both public and admin `/forms`).
 * Strips all internal traceability metadata: `internalNote`, `source`, `helpSource`,
 * `derivation`, `sourceFile`, `sourceSheet`, `sourceSha256`, `nonFieldCells`, and
 * internal `title` (exposing user-facing `displayName` instead).
 */
export function serializeFormForApi(form: FormDef): ApiFormDef {
  return {
    key: form.key,
    code: form.code,
    version: form.version,
    displayName: form.displayName,
    sections: form.sections.map(serializeSection),
  };
}

export function serializeFormsForApi(forms: readonly FormDef[]): ApiFormDef[] {
  return forms.map(serializeFormForApi);
}
