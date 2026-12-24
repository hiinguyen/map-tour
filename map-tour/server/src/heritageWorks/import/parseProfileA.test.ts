import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { MAX_IMPORT_FILE_BYTES } from '../../resourceImport/detect.js';
import { SurveyHttpError } from '../../survey/surveyCommon.js';
import { parseProfileA } from './parseProfileA.js';
import { normalizeUrlAndDriveKey, WorkbookParseError } from './shared.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_A_PATH = path.resolve(
  THIS_DIR,
  '../../../test/fixtures/wp346/profileA.synthetic.xlsx',
);

async function buildXlsxBuffer(configure: (wb: ExcelJS.Workbook) => void): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  configure(wb);
  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab);
}

describe('WP 3.4.6 — Profile A workbook parser (pure, T01/T03/T04/T05/T06/T07)', () => {
  it('T01/T03/T04/T06/T07: parses profileA.synthetic.xlsx with merges, groups, prompts, E7 hyperlink, E19 multi-URL, E5/E14 dedup, D17/D18 missing, and NFC text', async () => {
    const buffer = await fs.readFile(FIXTURE_A_PATH);
    const parsed = await parseProfileA(buffer, { sheet: 'Kiến trúc công trình' });

    expect(parsed.profile).toBe('A');
    expect(parsed.sheetName).toBe('Kiến trúc công trình');
    expect(parsed.issues).toEqual([]);

    // Every item carries source_sheet, source_cell, source_row
    for (const item of parsed.items) {
      expect(item.source_sheet).toBe('Kiến trúc công trình');
      expect(item.source_cell).toMatch(/^[A-Z]{1,3}[0-9]{1,6}(#[0-9]+)?$/);
      expect(item.cell_address).toMatch(/^[A-Z]{1,3}[0-9]{1,6}$/);
      expect(item.source_row).toBeGreaterThanOrEqual(3);
    }

    // 5 root groups mapped exactly per 05 §1
    const sections = parsed.items.filter((i) => i.item_kind === 'section');
    const rootSections = sections.filter((s) => s.parsed.parent_section_code === null);
    expect(rootSections.map((s) => [s.parsed.section_code, s.parsed.section_type])).toEqual([
      ['GT', 'general_intro'],
      ['KV', 'courtyard'],
      ['CT', 'building'],
      ['KG', 'interior'],
      ['CTI', 'detail'],
    ]);

    // Subsections under CT map Mái->roof, Bộ khung kết cấu, Cột->frame, Hiên, tam cấp->porch
    const ctChildren = sections.filter((s) => s.parsed.parent_section_code === 'CT');
    expect(ctChildren.map((s) => [s.parsed.section_code, s.parsed.section_type])).toEqual([
      ['CT_MAI', 'roof'],
      ['CT_KHUNG', 'frame'],
      ['CT_HIEN', 'porch'],
    ]);

    // Column C produces survey_prompt items ONLY (never narratives); merged C5:C6 and B7:C13 emitted once
    const prompts = parsed.items.filter((i) => i.item_kind === 'survey_prompt');
    expect(prompts.map((p) => p.source_cell)).toEqual(['C3', 'C4', 'C5', 'B7', 'C14', 'C15', 'C16', 'C19']);

    const narratives = parsed.items.filter((i) => i.item_kind === 'narrative');
    for (const n of narratives) {
      expect(String(n.parsed.original_text)).not.toMatch(/^Câu hỏi khảo sát/);
      expect(String(n.parsed.original_text)).not.toMatch(/^Hướng dẫn khảo sát/);
    }

    // T01: F3:F6 merged range produces ONE narrative for GT sourced from F3
    const gtNarratives = narratives.filter((n) => n.parsed.section_code === 'GT');
    expect(gtNarratives).toHaveLength(1);
    expect(gtNarratives[0].source_cell).toBe('F3');
    expect(String(gtNarratives[0].parsed.original_text)).toContain('\n');

    // T06: F14 keeps exact Vietnamese diacritics, line break, and "khoảng 5,9m" as string
    const maiNarrative = narratives.find((n) => n.source_cell === 'F14');
    expect(maiNarrative).toBeDefined();
    expect(typeof maiNarrative!.parsed.original_text).toBe('string');
    expect(maiNarrative!.parsed.original_text).toBe(
      'Dữ liệu tổng hợp: Mái bốn góc đao cong, cao khoảng 5,9m tính từ nền sân.\nLợp ngói mũi hài cổ truyền, bờ nóc đắp gờ chỉ đơn giản.'.normalize(
        'NFC',
      ),
    );

    // T04: E7 filename + hidden hyperlink produces 2 distinct media_ref items
    const e7Refs = parsed.items.filter((i) => i.item_kind === 'media_ref' && i.cell_address === 'E7');
    expect(e7Refs).toHaveLength(2);
    expect(e7Refs[0]).toMatchObject({
      source_cell: 'E7',
      url_index: 1,
      parsed: {
        external_ref: 'Khuon vien san dinh tong hop.jpg',
        external_kind: 'filename',
        external_key: null,
        availability: 'missing',
        link_origin: 'cell_text',
      },
    });
    expect(e7Refs[1]).toMatchObject({
      source_cell: 'E7#2',
      url_index: 2,
      parsed: {
        external_ref: 'https://drive.google.com/file/d/SYNTHETIC_07/view',
        external_kind: 'drive_url',
        external_key: 'gdrive:SYNTHETIC_07',
        availability: 'external_unverified',
        link_origin: 'hyperlink',
      },
    });
    expect(parsed.qualityReport.hyperlinkOnly).toEqual([
      {
        source_cell: 'E7',
        source_row: 7,
        display_text: 'Khuon vien san dinh tong hop.jpg',
        hyperlink: 'https://drive.google.com/file/d/SYNTHETIC_07/view',
      },
    ]);

    // T03: E19 splits 3 URLs into ordered refs E19, E19#2, E19#3 with normalized Drive keys
    const e19Refs = parsed.items.filter((i) => i.item_kind === 'media_ref' && i.cell_address === 'E19');
    expect(e19Refs.map((r) => [r.source_cell, r.url_index, r.parsed.external_key])).toEqual([
      ['E19', 1, 'gdrive:SYNTHETIC_19A'],
      ['E19#2', 2, 'gdrive:SYNTHETIC_19B'],
      ['E19#3', 3, 'gdrive:SYNTHETIC_19C'],
    ]);

    // T07/T25: E5 and E14 share gdrive:SYNTHETIC_05 => 1 distinct asset, 2 links
    const sharedRefs = parsed.items.filter(
      (i) => i.item_kind === 'media_ref' && i.parsed.external_key === 'gdrive:SYNTHETIC_05',
    );
    expect(sharedRefs.map((r) => r.source_cell)).toEqual(['E5', 'E14']);
    expect(parsed.qualityReport.duplicateRefs).toEqual([
      {
        source_cell: 'E14',
        source_row: 14,
        external_key: 'gdrive:SYNTHETIC_05',
        first_source_cell: 'E5',
      },
    ]);
    expect(parsed.qualityReport.distinctAssets).toBe(
      parsed.qualityReport.mediaRefs - parsed.qualityReport.duplicateRefs.length,
    );

    // E6 ?id= format normalized to gdrive:SYNTHETIC_06
    const e6Ref = parsed.items.find((i) => i.item_kind === 'media_ref' && i.source_cell === 'E6');
    expect(e6Ref?.parsed.external_key).toBe('gdrive:SYNTHETIC_06');

    // E9 caption "Bản vẽ khuôn viên tổng thể" suggests plan + DRAWING needing confirmation
    const e9Ref = parsed.items.find((i) => i.item_kind === 'media_ref' && i.source_cell === 'E9');
    expect(e9Ref?.mapping.role).toBe('plan');
    expect(e9Ref?.parsed.suggested_media_type).toBe('DRAWING');
    expect(e9Ref?.issues).toContain('media_type_needs_confirmation');

    // T04: D17/D18 x flags without URL create media_missing issues and NO media_ref assets
    const missingFlagItems = parsed.items.filter(
      (i) => i.item_kind === 'issue' && i.issues.includes('media_missing'),
    );
    expect(missingFlagItems.map((m) => m.source_cell)).toEqual(['F17', 'F18']);
    expect(
      parsed.items.filter((i) => i.item_kind === 'media_ref' && (i.source_row === 17 || i.source_row === 18)),
    ).toHaveLength(0);

    // Quality report contains all 05 §3 fields and every list entry carries source_cell
    expect(parsed.qualityReport).toMatchObject({
      rows: expect.any(Number),
      sections: sections.length,
      narratives: narratives.length,
      mediaRefs: parsed.items.filter((i) => i.item_kind === 'media_ref').length,
      distinctAssets: expect.any(Number),
      missingMedia: expect.any(Array),
      surveyPromptsUnanswered: expect.any(Array),
      duplicateRefs: expect.any(Array),
      invalidUrls: [],
      unknownGroups: [],
      hyperlinkOnly: expect.any(Array),
    });
    for (const entry of [
      ...parsed.qualityReport.missingMedia,
      ...parsed.qualityReport.surveyPromptsUnanswered,
      ...parsed.qualityReport.duplicateRefs,
      ...parsed.qualityReport.invalidUrls,
      ...parsed.qualityReport.unknownGroups,
      ...parsed.qualityReport.hyperlinkOnly,
    ]) {
      expect(entry.source_cell).toMatch(/^[A-Z]{1,3}[0-9]{1,6}(#[0-9]+)?$/);
    }

    // T07: deterministic re-parse produces byte-identical JSON
    const secondRun = await parseProfileA(buffer, { sheet: 'Kiến trúc công trình' });
    expect(secondRun).toEqual(parsed);
  });

  it('T05/T06: classifies invalid URLs (non-http(s), control chars), maps unknown groups to other, flags unanswered prompts, and normalizes NFD to NFC', async () => {
    const nfdVietnamese = 'Đình làng mẫu — khoảng 5,9m\nGiữ nguyên dòng'.normalize('NFD');
    const buf = await buildXlsxBuffer((wb) => {
      const ws = wb.addWorksheet('Test A');
      ws.getCell('A2').value = 'Hạng mục';
      ws.getCell('D2').value = 'Ảnh';
      ws.getCell('E2').value = 'Ảnh';
      ws.getCell('F2').value = 'text';

      // Row 3: unknown group + NFD text + multiple invalid URLs + 1 valid URL (semicolon & space separated)
      ws.getCell('A3').value = 'Cảnh quan phụ trợ';
      ws.getCell('E3').value =
        'javascript:alert(1); ftp://example.com/a.jpg https://example.com/ok.jpg https://example.com/bad_x0007_url https://example.com/nul_x0000_url';
      ws.getCell('F3').value = `  ${nfdVietnamese}  `;

      // Row 4: unanswered survey prompt in its own section
      ws.getCell('A4').value = 'Chi tiết';
      ws.getCell('C4').value = 'Câu hỏi chưa có câu trả lời?';
    });

    const parsed = await parseProfileA(buf, { sheet: 'Test A' });

    // Unknown group mapped to other + issue unknown_group
    const unknownSec = parsed.items.find(
      (i) => i.item_kind === 'section' && i.parsed.title === 'Cảnh quan phụ trợ',
    );
    expect(unknownSec?.parsed.section_type).toBe('other');
    expect(unknownSec?.issues).toContain('unknown_group');
    expect(parsed.qualityReport.unknownGroups).toHaveLength(1);
    expect(parsed.qualityReport.unknownGroups[0].source_cell).toBe('A3');

    // Invalid URLs rejected (no network calls) and valid URL kept
    expect(parsed.qualityReport.invalidUrls.map((u) => u.reason)).toEqual([
      'unsupported_scheme',
      'unsupported_scheme',
      'control_characters',
      'control_characters',
    ]);
    expect(normalizeUrlAndDriveKey('https://example.com/bad\u0007url')).toEqual({
      ok: false,
      reason: 'control_characters',
    });
    expect(normalizeUrlAndDriveKey('https://example.com/bad\u007furl')).toEqual({
      ok: false,
      reason: 'control_characters',
    });
    const validRefs = parsed.items.filter((i) => i.item_kind === 'media_ref');
    expect(validRefs).toHaveLength(1);
    expect(validRefs[0].parsed.external_ref).toBe('https://example.com/ok.jpg');

    // T06: NFD normalized to NFC, trimmed, line break preserved
    const nar = parsed.items.find((i) => i.item_kind === 'narrative');
    expect(nar?.parsed.original_text).toBe(nfdVietnamese.normalize('NFC'));

    // Unanswered survey prompt reported
    expect(parsed.qualityReport.surveyPromptsUnanswered).toHaveLength(1);
    expect(parsed.qualityReport.surveyPromptsUnanswered[0].source_cell).toBe('C4');
  });

  it('rejects zip-bomb, oversized file, macro workbook, unknown sheet name (typed error), and returns empty result + issue on empty sheet', async () => {
    // 1. Zip bomb (>100:1 compression ratio) via shared inspectXlsxZipSafety
    const bombZip = new JSZip();
    bombZip.file('[Content_Types].xml', '<Types/>');
    bombZip.file('xl/bomb.xml', '0'.repeat(2_000_000));
    const bombBuf = await bombZip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 },
    });
    await expect(parseProfileA(bombBuf, { sheet: 'S' })).rejects.toMatchObject({
      code: 'zip_bomb_detected',
    });

    // 2. Oversized buffer (>10 MB)
    const oversizeBuf = Buffer.alloc(MAX_IMPORT_FILE_BYTES + 1, 0x20);
    let oversizeErr: unknown;
    try {
      await parseProfileA(oversizeBuf, { sheet: 'S' });
    } catch (err) {
      oversizeErr = err;
    }
    expect(oversizeErr).toBeInstanceOf(WorkbookParseError);
    expect((oversizeErr as WorkbookParseError).code).toBe('file_too_large');
    expect((oversizeErr as WorkbookParseError).status).toBe(413);

    // 3. Macro workbook rejected via shared inspectXlsxZipSafety
    const macroZip = new JSZip();
    macroZip.file('[Content_Types].xml', '<Types/>');
    macroZip.file('xl/vbaProject.bin', 'fake-macro');
    const macroBuf = await macroZip.generateAsync({ type: 'nodebuffer' });
    let macroErr: unknown;
    try {
      await parseProfileA(macroBuf, { sheet: 'S' });
    } catch (err) {
      macroErr = err;
    }
    expect(macroErr).toBeInstanceOf(SurveyHttpError);
    expect((macroErr as SurveyHttpError).code).toBe('macro_not_allowed');

    // 4. Unknown sheet name => typed WorkbookParseError('sheet_not_found')
    const validBuf = await buildXlsxBuffer((wb) => {
      wb.addWorksheet('Sheet Có Sẵn');
    });
    let sheetErr: unknown;
    try {
      await parseProfileA(validBuf, { sheet: 'Không Tồn Tại' });
    } catch (err) {
      sheetErr = err;
    }
    expect(sheetErr).toBeInstanceOf(WorkbookParseError);
    expect((sheetErr as WorkbookParseError).code).toBe('sheet_not_found');
    expect((sheetErr as WorkbookParseError).details).toEqual({
      requestedSheet: 'Không Tồn Tại',
      availableSheets: ['Sheet Có Sẵn'],
    });

    // 5. Empty sheet => empty result + 'empty_sheet' issue
    const emptyParsed = await parseProfileA(validBuf, { sheet: 'Sheet Có Sẵn' });
    expect(emptyParsed.items).toEqual([]);
    expect(emptyParsed.issues).toContain('empty_sheet');
    expect(emptyParsed.qualityReport.rows).toBe(0);
  });
});
