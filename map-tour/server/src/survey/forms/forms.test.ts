import { describe, expect, it } from 'vitest';
import { checkFormDefinition } from '../checkFormDefinition.js';
import { SURVEY_FORMS } from './index.js';
import { getInventorySource } from './sourceInventory.js';

function norm(s: string): string {
  return s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

describe.each(SURVEY_FORMS)('Form $code ($key) structural integrity, coverage & fidelity', (form) => {
  const inv = getInventorySource(form.key);
  const sheet = inv.sheets[0];
  const cellMap = new Map<string, string>(sheet.cells.map((c) => [c.ref, c.text]));

  it('passes checkFormDefinition with zero problems', () => {
    expect(checkFormDefinition(form)).toEqual([]);
  });

  it('matches source-inventory.json metadata and version convention', () => {
    expect(form.code).toBe(inv.code);
    expect(form.sourceFile).toBe(inv.file);
    expect(form.sourceSheet).toBe(sheet.name);
    expect(form.sourceSha256).toBe(inv.sha256);
    expect(form.version).toBe(`${form.code}@${inv.sha256.slice(0, 12)}`);
  });

  it('covers every inventory cell and has no fabricated cell refs', () => {
    const referenced = new Set<string>();

    for (const section of form.sections) {
      for (const field of section.fields) {
        for (const r of field.source.cells) referenced.add(r);
        for (const r of field.helpSource?.cells ?? []) referenced.add(r);
        for (const opt of field.options ?? []) {
          for (const r of opt.source.cells) referenced.add(r);
        }
      }
    }
    for (const entry of form.nonFieldCells) {
      for (const r of entry.cells) referenced.add(r);
    }

    const missing = sheet.cells.filter((c) => !referenced.has(c.ref));
    expect(
      missing,
      `Missing inventory cells in ${form.key}:\n${missing.map((c) => `  ${c.ref}: ${JSON.stringify(c.text)}`).join('\n')}`,
    ).toEqual([]);

    const fabricated = [...referenced].filter((r) => !cellMap.has(r));
    expect(fabricated, `Fabricated cell refs in ${form.key}: ${fabricated.join(', ')}`).toEqual([]);
  });

  it('enforces label fidelity for SOURCE fields/options and requires help on DERIVED/ASSUMPTION fields', () => {
    const fidelityFailures: string[] = [];

    for (const section of form.sections) {
      for (const field of section.fields) {
        const derivation = field.derivation ?? 'SOURCE';
        if (derivation === 'SOURCE') {
          const joinedSource = field.source.cells.map((r) => cellMap.get(r) ?? '').join(' ');
          const normLabel = norm(field.label);
          const normSource = norm(joinedSource);
          if (!normSource.includes(normLabel)) {
            fidelityFailures.push(
              `field "${field.key}" (SOURCE): norm("${field.label}") = "${normLabel}" is not a substring of norm(${JSON.stringify(field.source.cells)}) = "${normSource}"`,
            );
          }
        } else if (!field.help?.trim() && !field.internalNote?.trim()) {
          fidelityFailures.push(
            `field "${field.key}" (${derivation}): must provide non-empty help or internalNote`,
          );
        }

        for (const opt of field.options ?? []) {
          const optDerivation = opt.derivation ?? 'SOURCE';
          if (optDerivation === 'SOURCE') {
            const joinedOptSource = opt.source.cells.map((r) => cellMap.get(r) ?? '').join(' ');
            const normOptLabel = norm(opt.label);
            const normOptSource = norm(joinedOptSource);
            if (!normOptSource.includes(normOptLabel)) {
              fidelityFailures.push(
                `field "${field.key}" option "${opt.value}" (SOURCE): norm("${opt.label}") = "${normOptLabel}" is not a substring of norm(${JSON.stringify(opt.source.cells)}) = "${normOptSource}"`,
              );
            }
          }
        }
      }
    }

    expect(fidelityFailures, fidelityFailures.join('\n')).toEqual([]);
  });

  it('provides a non-empty reason for every nonFieldCells entry', () => {
    for (const entry of form.nonFieldCells) {
      expect(entry.cells.length).toBeGreaterThan(0);
      expect(entry.reason.trim().length).toBeGreaterThan(0);
    }
  });
});
