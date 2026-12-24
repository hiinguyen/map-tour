import { getFieldDisplayLabel, type FieldDef, type FormDef, type OptionDef, type VisibleWhen } from '../formTypes.js';
import { SURVEY_FORMS } from './index.js';
import { getInventorySource } from './sourceInventory.js';

function escapeMdCell(text: string): string {
  return text
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function truncateText(text: string, maxLen = 120): string {
  const cleaned = text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function formatVisibleWhen(vw: VisibleWhen | undefined): string {
  if (!vw) return '—';
  if (vw.equals !== undefined) {
    return `${vw.field} = ${String(vw.equals)}`;
  }
  if (vw.anyOf !== undefined) {
    return `${vw.field} ∈ {${vw.anyOf.join(', ')}}`;
  }
  return '—';
}

function formatOption(opt: OptionDef): string {
  const tags: string[] = [];
  if (opt.parent) tags.push(`cha:${opt.parent}`);
  if (opt.allowsDetail) tags.push('ghi rõ');
  if (opt.derivation && opt.derivation !== 'SOURCE') tags.push(opt.derivation);
  const suffix = tags.length > 0 ? ` [${tags.join(', ')}]` : '';
  return `${opt.value}=${opt.label}${suffix}`;
}

function collectFieldRefs(field: FieldDef): string[] {
  const refs = new Set<string>(field.source.cells);
  for (const r of field.helpSource?.cells ?? []) refs.add(r);
  for (const opt of field.options ?? []) {
    for (const r of opt.source.cells) refs.add(r);
  }
  return [...refs];
}

function formatFieldInternalNotes(field: FieldDef): string {
  const parts: string[] = [];
  if (field.internalNote?.trim()) {
    parts.push(field.internalNote.trim());
  }
  for (const opt of field.options ?? []) {
    if (opt.internalNote?.trim()) {
      parts.push(`[${opt.value}] ${opt.internalNote.trim()}`);
    }
  }
  return parts.length > 0 ? parts.join('; ') : '—';
}

function renderFormSection(form: FormDef): string {
  const inv = getInventorySource(form.key);
  const cellMap = new Map<string, string>(inv.sheets[0].cells.map((c) => [c.ref, c.text]));

  let fieldCount = 0;
  let optionCount = 0;
  const coveredRefs = new Set<string>();
  const nonFieldRefCount = form.nonFieldCells.reduce((acc, entry) => acc + entry.cells.length, 0);

  for (const section of form.sections) {
    for (const field of section.fields) {
      fieldCount += 1;
      optionCount += field.options?.length ?? 0;
      for (const r of collectFieldRefs(field)) coveredRefs.add(r);
    }
  }
  for (const entry of form.nonFieldCells) {
    for (const r of entry.cells) coveredRefs.add(r);
  }

  const lines: string[] = [];
  lines.push(`## ${form.code} — \`${form.key}\` (${form.title})`);
  lines.push('');
  lines.push(`- **File nguồn:** \`${form.sourceFile}\``);
  lines.push(`- **Sheet:** \`${form.sourceSheet}\``);
  lines.push(`- **SHA-256:** \`${form.sourceSha256}\``);
  lines.push(`- **Phiên bản:** \`${form.version}\``);
  lines.push(
    `- **Thống kê:** ${fieldCount} trường | ${optionCount} lựa chọn | ${nonFieldRefCount} ô không phải trường | ${coveredRefs.size}/${inv.sheets[0].cells.length} ô nguồn được phủ`,
  );
  lines.push('');
  lines.push('### Bảng ánh xạ trường');
  lines.push('');
  lines.push(
    '| Mục | Ô nguồn | Nội dung nguồn (≤120 ký tự) | key | Nhãn | Kiểu | Lựa chọn (value=label; …) | Nhạy cảm | Hiện khi | Bắt buộc khi gửi | Suy ra (SOURCE/DERIVED/ASSUMPTION) | Ghi chú nội bộ (internalNote) |',
  );
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|');

  for (const section of form.sections) {
    for (const field of section.fields) {
      const sourceCells = [...field.source.cells, ...(field.helpSource?.cells ?? [])];
      const uniqueSourceCells = [...new Set(sourceCells)];
      const rawSourceText = uniqueSourceCells.map((ref) => cellMap.get(ref) ?? '').filter(Boolean).join(' / ');
      const optionsText =
        field.options && field.options.length > 0
          ? field.options.map(formatOption).join('; ')
          : '—';
      const derivation = field.derivation ?? 'SOURCE';

      const row = [
        section.title,
        uniqueSourceCells.join(', '),
        truncateText(rawSourceText, 120),
        `\`${field.key}\``,
        getFieldDisplayLabel(field),
        `\`${field.type}\``,
        optionsText,
        field.restricted ? 'Có' : 'Không',
        formatVisibleWhen(field.visibleWhen),
        field.requiredOnSubmit ? 'Có' : 'Không',
        derivation,
        formatFieldInternalNotes(field),
      ].map(escapeMdCell);

      lines.push(`| ${row.join(' | ')} |`);
    }
  }

  lines.push('');
  lines.push('### Ô không phải trường (nonFieldCells)');
  lines.push('');
  if (form.nonFieldCells.length === 0) {
    lines.push('_Không có._');
  } else {
    lines.push('| Ô nguồn | Nội dung nguồn | Lý do |');
    lines.push('|---|---|---|');
    for (const entry of form.nonFieldCells) {
      const sourceText = entry.cells.map((ref) => `${ref}: ${cellMap.get(ref) ?? ''}`).join('; ');
      const row = [entry.cells.join(', '), truncateText(sourceText, 120), entry.reason].map(escapeMdCell);
      lines.push(`| ${row.join(' | ')} |`);
    }
  }

  return lines.join('\n');
}

export function renderSourceFieldMapping(): string {
  const header = [
    '# Ánh xạ ô nguồn Excel → trường biểu mẫu khảo sát (Module 4.1)',
    '',
    '> Tài liệu này được sinh tự động từ định nghĩa biểu mẫu tại `map-tour/server/src/survey/forms/` và `docs/module-4.1/source-inventory.json`.',
    '> Không sửa tay — chạy `npm --prefix map-tour/server run survey:mapping` (hoặc `npx tsx scripts/generate-survey-mapping.ts` trong `map-tour/server`).',
    '',
  ].join('\n');

  const body = SURVEY_FORMS.map(renderFormSection).join('\n\n');
  return `${header}\n${body}\n`;
}
