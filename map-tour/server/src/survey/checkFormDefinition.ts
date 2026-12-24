import {
  getFieldDisplayLabel,
  getOptionDisplayLabel,
  isMediaFieldType,
  type FieldDef,
  type FieldType,
  type FormDef,
  type SourceRef,
} from './formTypes.js';

const KEY_REGEX = /^[a-z][a-z0-9_]*$/;
const CELL_REF_REGEX = /^[A-Z]{1,3}[1-9][0-9]*$/;
const CHOICE_FIELD_TYPES: ReadonlySet<FieldType> = new Set(['single', 'multi']);
const MAX_ITEMS_FIELD_TYPES: ReadonlySet<FieldType> = new Set(['multi', 'geo_points', 'images', 'documents']);

/**
 * Rejects internal/technical terms, traceability IDs, Excel cell/row/column refs,
 * and snake_case field keys in any user-facing display text (`displayName`,
 * section titles, field/option labels, and field/option `help`).
 * Uses Unicode lookbehind/lookahead for Vietnamese words (`ô`, `cột`) because
 * JS `\b` treats non-ASCII letters as non-word characters.
 */
export const FORBIDDEN_DISPLAY_TEXT_REGEX =
  /OPEN-\d|\bCR-\d|\bAT-\d|\bGate\b|(?<![\p{L}\p{N}])ô [A-Z]{1,2}\d|\bcột [A-Z]{1,2}(?![\p{L}\p{N}])|\bhàng \d|[Ee]xcel|[Gg]iả định|[Mm]ặc định an toàn|[Mm]igration|[Ss]chema|[Rr]estricted|[a-z]+_[a-z_]+/u;

export const FORBIDDEN_DISPLAY_NAME_CODE_REGEX = /\b4\.1\.\d+\b/;

const STARTS_WITH_LOWERCASE_LETTER_REGEX = /^\p{Ll}/u;

function checkDisplayText(text: string | undefined, context: string, problems: string[]): void {
  if (!text) return;
  const match = FORBIDDEN_DISPLAY_TEXT_REGEX.exec(text);
  if (match) {
    problems.push(`${context}: display text contains forbidden technical pattern "${match[0]}"`);
  }
}

function checkSourceRef(source: SourceRef | undefined, context: string, problems: string[]): void {
  if (!source || !Array.isArray(source.cells) || source.cells.length === 0) {
    problems.push(`${context}: source.cells must be a non-empty array`);
    return;
  }
  for (const cell of source.cells) {
    if (typeof cell !== 'string' || !CELL_REF_REGEX.test(cell)) {
      problems.push(`${context}: invalid cell reference "${String(cell)}"`);
    }
  }
}

/**
 * Validates static structural integrity of a FormDef.
 * Returns an array of human-readable problems (empty array = valid).
 *
 * Note on `restricted` + `visibleWhen`: cross-bucket dependencies (e.g. a restricted
 * field depending on a non-restricted field or vice versa) are permitted because the
 * validator evaluates cleaned values across both buckets in definition order.
 */
export function checkFormDefinition(form: FormDef): string[] {
  const problems: string[] = [];
  const seenSectionKeys = new Set<string>();
  const seenFields = new Map<string, FieldDef>();
  const optionValuesByField = new Map<string, Set<string>>();

  if (typeof form.displayName !== 'string' || form.displayName.trim().length === 0) {
    problems.push(`form "${form.key}": displayName must be a non-empty string`);
  } else {
    checkDisplayText(form.displayName, `form "${form.key}" displayName`, problems);
    const codeMatch = FORBIDDEN_DISPLAY_NAME_CODE_REGEX.exec(form.displayName);
    if (codeMatch) {
      problems.push(`form "${form.key}" displayName: must not contain task code "${codeMatch[0]}"`);
    }
  }

  for (const section of form.sections) {
    if (!KEY_REGEX.test(section.key)) {
      problems.push(`section "${section.key}": key must match ${KEY_REGEX.source}`);
    }
    if (seenSectionKeys.has(section.key)) {
      problems.push(`section "${section.key}": duplicate section key`);
    } else {
      seenSectionKeys.add(section.key);
    }
    checkDisplayText(section.title, `section "${section.key}" title`, problems);

    for (const field of section.fields) {
      const ctx = `field "${field.key}"`;

      if (!KEY_REGEX.test(field.key)) {
        problems.push(`${ctx}: key must match ${KEY_REGEX.source}`);
      }
      if (seenFields.has(field.key)) {
        problems.push(`${ctx}: duplicate field key across form`);
      }

      if (field.displayLabel !== undefined && field.displayLabel.trim().length === 0) {
        problems.push(`${ctx}: displayLabel must be a non-empty string when provided`);
      }
      checkDisplayText(getFieldDisplayLabel(field), `${ctx} label`, problems);
      checkDisplayText(field.help, `${ctx} help`, problems);

      checkSourceRef(field.source, ctx, problems);
      if (field.helpSource !== undefined) {
        checkSourceRef(field.helpSource, `${ctx} helpSource`, problems);
      }

      if (field.requiredOnSubmit && field.requiredOnApprove) {
        problems.push(`${ctx}: cannot set both requiredOnSubmit and requiredOnApprove`);
      }

      if (field.maxItems !== undefined) {
        if (!MAX_ITEMS_FIELD_TYPES.has(field.type)) {
          problems.push(`${ctx}: maxItems is only allowed on multi, geo_points, images, or documents fields`);
        } else if (!Number.isInteger(field.maxItems) || field.maxItems <= 0) {
          problems.push(`${ctx}: maxItems must be a positive integer`);
        }
      }

      const isChoice = CHOICE_FIELD_TYPES.has(field.type);
      const fieldOptionValues = new Set<string>();

      if (isChoice) {
        const hasOptions = Array.isArray(field.options) && field.options.length > 0;
        if (!hasOptions && !field.optionsFrom) {
          problems.push(`${ctx}: ${field.type} field must define non-empty options or optionsFrom`);
        }
        if (field.options !== undefined && !Array.isArray(field.options)) {
          problems.push(`${ctx}: options must be an array`);
        } else if (field.options !== undefined && field.options.length === 0) {
          problems.push(`${ctx}: options array must not be empty`);
        } else if (field.options) {
          for (const opt of field.options) {
            const optCtx = `${ctx} option "${opt.value}"`;
            if (!KEY_REGEX.test(opt.value)) {
              problems.push(`${optCtx}: option value must match ${KEY_REGEX.source}`);
            }
            if (fieldOptionValues.has(opt.value)) {
              problems.push(`${optCtx}: duplicate option value`);
            } else {
              fieldOptionValues.add(opt.value);
            }
            if (opt.displayLabel !== undefined && opt.displayLabel.trim().length === 0) {
              problems.push(`${optCtx}: displayLabel must be a non-empty string when provided`);
            }
            const optDisplayLabel = getOptionDisplayLabel(opt);
            checkDisplayText(optDisplayLabel, `${optCtx} label`, problems);
            if (STARTS_WITH_LOWERCASE_LETTER_REGEX.test(optDisplayLabel.trim())) {
              problems.push(
                `${optCtx} label: displayed option label must not start with a lower-case letter ("${optDisplayLabel}")`,
              );
            }
            checkDisplayText(opt.help, `${optCtx} help`, problems);
            checkSourceRef(opt.source, optCtx, problems);
          }
        }

        if (field.optionsFrom !== undefined) {
          const parentField = seenFields.get(field.optionsFrom);
          if (!parentField) {
            problems.push(`${ctx}: optionsFrom "${field.optionsFrom}" must reference an earlier field`);
          } else if (parentField.type !== 'single') {
            problems.push(
              `${ctx}: optionsFrom "${field.optionsFrom}" must reference a single field (got "${parentField.type}")`,
            );
          } else {
            const parentValues = optionValuesByField.get(parentField.key) ?? new Set<string>();
            for (const opt of field.options ?? []) {
              // An option without `parent` (e.g. 'khong_ro') is always available regardless of parent selection.
              if (opt.parent !== undefined && !parentValues.has(opt.parent)) {
                problems.push(
                  `${ctx} option "${opt.value}": parent "${opt.parent}" is not an option of "${field.optionsFrom}"`,
                );
              }
            }
          }
        }
      } else {
        if (field.options !== undefined) {
          problems.push(`${ctx}: non-choice field of type "${field.type}" must not have options`);
        }
        if (field.optionsFrom !== undefined) {
          problems.push(`${ctx}: non-choice field of type "${field.type}" must not have optionsFrom`);
        }
      }

      if (field.visibleWhen !== undefined) {
        const vw = field.visibleWhen;
        const target = seenFields.get(vw.field);
        if (!target) {
          problems.push(`${ctx}: visibleWhen.field "${vw.field}" must reference an earlier field`);
        } else if (isMediaFieldType(target.type)) {
          problems.push(`${ctx}: visibleWhen.field "${vw.field}" cannot reference a media field`);
        } else {
          const hasEquals = vw.equals !== undefined;
          const hasAnyOf = vw.anyOf !== undefined;
          if (!hasEquals && !hasAnyOf) {
            problems.push(`${ctx}: visibleWhen must specify either equals or anyOf`);
          } else if (hasEquals && hasAnyOf) {
            problems.push(`${ctx}: visibleWhen must not specify both equals and anyOf`);
          }

          if (hasEquals) {
            if (target.type === 'boolean') {
              if (typeof vw.equals !== 'boolean') {
                problems.push(`${ctx}: visibleWhen.equals must be boolean for boolean field "${target.key}"`);
              }
            } else if (target.type === 'single') {
              const targetValues = optionValuesByField.get(target.key) ?? new Set<string>();
              if (typeof vw.equals !== 'string' || !targetValues.has(vw.equals)) {
                problems.push(
                  `${ctx}: visibleWhen.equals "${String(vw.equals)}" is not an option of single field "${target.key}"`,
                );
              }
            } else {
              problems.push(
                `${ctx}: visibleWhen.equals is only supported for boolean or single fields (got "${target.type}")`,
              );
            }
          }

          if (hasAnyOf) {
            if (target.type !== 'single' && target.type !== 'multi') {
              problems.push(
                `${ctx}: visibleWhen.anyOf is only allowed for single or multi fields (got "${target.type}")`,
              );
            } else if (!Array.isArray(vw.anyOf) || vw.anyOf.length === 0) {
              problems.push(`${ctx}: visibleWhen.anyOf must be a non-empty array`);
            } else {
              const targetValues = optionValuesByField.get(target.key) ?? new Set<string>();
              for (const v of vw.anyOf) {
                if (typeof v !== 'string' || !targetValues.has(v)) {
                  problems.push(
                    `${ctx}: visibleWhen.anyOf value "${String(v)}" is not an option of field "${target.key}"`,
                  );
                }
              }
            }
          }
        }
      }

      if (!seenFields.has(field.key)) {
        seenFields.set(field.key, field);
        optionValuesByField.set(field.key, fieldOptionValues);
      }
    }
  }

  for (let i = 0; i < form.nonFieldCells.length; i += 1) {
    const entry = form.nonFieldCells[i];
    checkSourceRef({ cells: entry.cells }, `nonFieldCells[${i}]`, problems);
  }

  return problems;
}
