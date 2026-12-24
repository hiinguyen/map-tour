import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { MAX_IMPORT_FILE_BYTES } from '../../resourceImport/detect.js';
import { parseProfileB } from './parseProfileB.js';
import { WorkbookParseError } from './shared.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_B_PATH = path.resolve(
  THIS_DIR,
  '../../../test/fixtures/wp346/profileB.synthetic.xlsx',
);

async function buildXlsxBuffer(configure: (wb: ExcelJS.Workbook) => void): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  configure(wb);
  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab);
}

describe('WP 3.4.6 — Profile B workbook parser (pure, T02/T03/T05/T06/T07)', () => {
  it('T02/T03/T06/T07: parses profileB.synthetic.xlsx with cover role, GT alias, empty_row, label inheritance, dedup, multi-URL, and unknown_group', async () => {
    const buffer = await fs.readFile(FIXTURE_B_PATH);
    const parsed = await parseProfileB(buffer, { sheet: 'Công trình mẫu B' });

    expect(parsed.profile).toBe('B');
    expect(parsed.sheetName).toBe('Công trình mẫu B');
    expect(parsed.issues).toEqual([]);

    for (const item of parsed.items) {
      expect(item.source_sheet).toBe('Công trình mẫu B');
      expect(item.source_cell).toMatch(/^[A-Z]{1,3}[0-9]{1,6}(#[0-9]+)?$/);
      expect(item.source_row).toBeGreaterThanOrEqual(2);
    }

    // "Ảnh đại diện" -> link with role 'cover' on section GT
    const coverRef = parsed.items.find((i) => i.item_kind === 'media_ref' && i.source_cell === 'B2');
    expect(coverRef).toBeDefined();
    expect(coverRef?.mapping).toMatchObject({ section_code: 'GT', role: 'cover' });
    expect(coverRef?.parsed.external_key).toBe('gdrive:SYNTHETIC_B01');
    expect(coverRef?.parsed.caption).toBe(
      'Dữ liệu tổng hợp (SYNTHETIC) — Ảnh mặt tiền công trình mẫu B',
    );

    // "Giá trị văn hoá lịch sử" maps to GT; row 3 C3 is narrative, row 4 (blank A) inherits label and C4 is caption only
    const gtNarratives = parsed.items.filter(
      (i) => i.item_kind === 'narrative' && i.parsed.section_code === 'GT',
    );
    expect(gtNarratives).toHaveLength(1);
    expect(gtNarratives[0].source_cell).toBe('C3');
    expect(String(gtNarratives[0].parsed.original_text)).toContain('\n');

    const row4Ref = parsed.items.find((i) => i.item_kind === 'media_ref' && i.source_cell === 'B4');
    expect(row4Ref?.mapping.section_code).toBe('GT');
    expect(row4Ref?.parsed.external_key).toBe('gdrive:SYNTHETIC_B03');
    expect(row4Ref?.parsed.caption).toBe('Góc chụp ban thờ và hoành phi tổng hợp');

    // "Niên đại" with empty B and C -> issue empty_row
    const emptyRowIssue = parsed.items.find(
      (i) => i.item_kind === 'issue' && i.issues.includes('empty_row'),
    );
    expect(emptyRowIssue).toBeDefined();
    expect(emptyRowIssue?.source_cell).toBe('A5');
    expect(emptyRowIssue?.group_label).toBe('Niên đại');

    // Duplicate Drive ID across B6 (/file/d/) and B7 (?id=) => 1 distinct asset, 2 links
    const dupRefs = parsed.items.filter(
      (i) => i.item_kind === 'media_ref' && i.parsed.external_key === 'gdrive:SYNTHETIC_B04',
    );
    expect(dupRefs.map((r) => r.source_cell)).toEqual(['B6', 'B7']);
    expect(parsed.qualityReport.duplicateRefs).toEqual([
      {
        source_cell: 'B7',
        source_row: 7,
        external_key: 'gdrive:SYNTHETIC_B04',
        first_source_cell: 'B6',
      },
    ]);
    expect(parsed.qualityReport.mediaRefs).toBe(8);
    expect(parsed.qualityReport.distinctAssets).toBe(7);

    // T03: B8 multi-URL cell splits into B8 and B8#2
    const b8Refs = parsed.items.filter((i) => i.item_kind === 'media_ref' && i.cell_address === 'B8');
    expect(b8Refs.map((r) => [r.source_cell, r.url_index, r.parsed.external_key])).toEqual([
      ['B8', 1, 'gdrive:SYNTHETIC_B05'],
      ['B8#2', 2, 'gdrive:SYNTHETIC_B06'],
    ]);

    // T06: "khoảng 5,9m" and "khoảng 12,5m" preserved verbatim as text
    const kvNar = parsed.items.find((i) => i.item_kind === 'narrative' && i.source_cell === 'C6');
    expect(kvNar?.parsed.original_text).toContain('khoảng 12,5m');
    const ctNar = parsed.items.find((i) => i.item_kind === 'narrative' && i.source_cell === 'C8');
    expect(ctNar?.parsed.original_text).toContain('khoảng 5,9m');

    // Unknown group -> section_type 'other' + unknown_group issue
    expect(parsed.qualityReport.unknownGroups).toEqual([
      {
        source_cell: 'A9',
        source_row: 9,
        label: 'Hạng mục phụ chưa phân loại',
        assigned_section_code: 'OTHER_1',
      },
    ]);

    // T07: deterministic re-parse
    const secondRun = await parseProfileB(buffer, { sheet: 'Công trình mẫu B' });
    expect(secondRun).toEqual(parsed);
  });

  it('T05: rejects invalid URLs, handles hidden hyperlink in column B, zip-bomb/oversize, unknown sheet, and empty sheet', async () => {
    const buf = await buildXlsxBuffer((wb) => {
      const ws = wb.addWorksheet('Profile B Edge');
      ws.getCell('A1').value = 'Hạng mục';
      ws.getCell('B1').value = 'Ảnh';
      ws.getCell('C1').value = 'Mô tả';

      ws.getCell('A2').value = 'Công trình';
      ws.getCell('B2').value = 'file:///etc/passwd data:image/png;base64,abc';
      ws.getCell('C2').value = 'Mô tả với URL không hợp lệ';

      ws.getCell('B3').value = {
        text: 'mat_bang_dinh.jpg',
        hyperlink: 'https://drive.google.com/file/d/SYNTHETIC_HL_B3/view',
      };
      ws.getCell('C3').value = 'Bản vẽ mặt bằng tổng hợp';
    });

    const parsed = await parseProfileB(buf, { sheet: 'Profile B Edge' });
    expect(parsed.qualityReport.invalidUrls.map((u) => u.reason)).toEqual([
      'unsupported_scheme',
      'unsupported_scheme',
    ]);

    const b3Refs = parsed.items.filter((i) => i.item_kind === 'media_ref' && i.cell_address === 'B3');
    expect(b3Refs).toHaveLength(2);
    expect(b3Refs[0].parsed).toMatchObject({
      external_kind: 'filename',
      availability: 'missing',
      link_origin: 'cell_text',
    });
    expect(b3Refs[1].parsed).toMatchObject({
      external_kind: 'drive_url',
      external_key: 'gdrive:SYNTHETIC_HL_B3',
      link_origin: 'hyperlink',
    });
    expect(b3Refs[1].mapping.role).toBe('plan');
    expect(parsed.qualityReport.hyperlinkOnly).toHaveLength(1);

    // Zip bomb rejected
    const bombZip = new JSZip();
    bombZip.file('[Content_Types].xml', '<Types/>');
    bombZip.file('xl/bomb.xml', '0'.repeat(2_000_000));
    const bombBuf = await bombZip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 },
    });
    await expect(parseProfileB(bombBuf, { sheet: 'S' })).rejects.toMatchObject({
      code: 'zip_bomb_detected',
    });

    // Oversize rejected
    const oversizeBuf = Buffer.alloc(MAX_IMPORT_FILE_BYTES + 1, 0x20);
    await expect(parseProfileB(oversizeBuf, { sheet: 'S' })).rejects.toMatchObject({
      code: 'file_too_large',
    });

    // Unknown sheet => typed WorkbookParseError
    let err: unknown;
    try {
      await parseProfileB(buf, { sheet: 'No Such Sheet' });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(WorkbookParseError);
    expect((err as WorkbookParseError).code).toBe('sheet_not_found');

    // Header-only sheet => empty result + empty_sheet issue
    const headerOnlyBuf = await buildXlsxBuffer((wb) => {
      const ws = wb.addWorksheet('Empty B');
      ws.getCell('A1').value = 'Hạng mục';
      ws.getCell('B1').value = 'Ảnh';
      ws.getCell('C1').value = 'Mô tả';
    });
    const emptyRes = await parseProfileB(headerOnlyBuf, { sheet: 'Empty B' });
    expect(emptyRes.items).toEqual([]);
    expect(emptyRes.issues).toContain('empty_sheet');
    expect(emptyRes.qualityReport.rows).toBe(0);
  });
});
