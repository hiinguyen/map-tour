import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import type { ResourceCategoryNodeDto } from '../survey/resourceCategories.js';
import { SurveyHttpError } from '../survey/surveyCommon.js';
import {
  detectImportFormat,
  MAX_IMPORT_FILE_BYTES,
  MAX_ZIP_COMPRESSION_RATIO,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_UNCOMPRESSED_BYTES,
} from './detect.js';
import { deriveGroupForCategory, SHEET_NAMES } from './fieldSpec.js';
import { parseJsonImport } from './parseJson.js';
import { inspectXlsxZipSafety, parseXlsxImport } from './parseXlsx.js';
import { parseXmlImport } from './parseXml.js';

/**
 * Patches BOTH the local file header (+22) and central directory header (+24)
 * uncompressed-size uint32 fields for a named entry in a ZIP buffer.
 */
function forgeZipEntryUncompressedSize(
  zipBuffer: Buffer,
  entryName: string,
  forgedSize: number,
): Buffer {
  const buf = Buffer.from(zipBuffer);
  const nameBytes = Buffer.from(entryName, 'utf-8');
  let patchedLocal = 0;
  let patchedCentral = 0;

  for (let i = 0; i <= buf.length - 46; i += 1) {
    const sig = buf.readUInt32LE(i);
    if (sig === 0x04034b50) {
      // Local file header: filename len at +26, filename at +30, uncompressed size at +22
      const nameLen = buf.readUInt16LE(i + 26);
      if (
        nameLen === nameBytes.length &&
        buf.subarray(i + 30, i + 30 + nameLen).equals(nameBytes)
      ) {
        buf.writeUInt32LE(forgedSize, i + 22);
        patchedLocal += 1;
      }
    } else if (sig === 0x02014b50) {
      // Central directory header: filename len at +28, filename at +46, uncompressed size at +24
      const nameLen = buf.readUInt16LE(i + 28);
      if (
        nameLen === nameBytes.length &&
        buf.subarray(i + 46, i + 46 + nameLen).equals(nameBytes)
      ) {
        buf.writeUInt32LE(forgedSize, i + 24);
        patchedCentral += 1;
      }
    }
  }

  expect(patchedLocal).toBe(1);
  expect(patchedCentral).toBe(1);
  return buf;
}

async function expectErrorCode(
  fn: () => unknown | Promise<unknown>,
  expectedCode: string,
  expectedStatus?: number,
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught, `Expected SurveyHttpError(${expectedCode})`).toBeInstanceOf(SurveyHttpError);
  const httpErr = caught as SurveyHttpError;
  expect(httpErr.code).toBe(expectedCode);
  if (expectedStatus !== undefined) {
    expect(httpErr.status).toBe(expectedStatus);
  }
}

async function buildMinimalXlsx(configure: (wb: ExcelJS.Workbook) => void): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  configure(wb);
  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab);
}

describe('Module 4.2 — Import security & parser unit tests (§5)', () => {
  it('detects format by magic bytes and rejects empty, oversized, and unsupported payloads', async () => {
    await expectErrorCode(() => detectImportFormat(Buffer.alloc(0)), 'empty_file', 400);
    await expectErrorCode(() => detectImportFormat(Buffer.from('   \n\t  ')), 'empty_file', 400);

    const oversized = Buffer.alloc(MAX_IMPORT_FILE_BYTES + 1, 0x20);
    await expectErrorCode(() => detectImportFormat(oversized), 'file_too_large', 413);

    // Random non-xlsx/xml/json bytes
    await expectErrorCode(
      () => detectImportFormat(Buffer.from('PNG_OR_RANDOM_GARBAGE')),
      'unsupported_format',
      400,
    );

    expect(detectImportFormat(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]))).toBe('xlsx');
    expect(detectImportFormat(Buffer.from('\uFEFF  <resources/>'))).toBe('xml');
    expect(detectImportFormat(Buffer.from('  \n  {"resources":[]}'))).toBe('json');
    expect(detectImportFormat(Buffer.from('[{}]'))).toBe('json');
  });

  it('rejects zip bomb (>100:1 compression ratio), >200 zip entries, and macro vbaProject.bin', async () => {
    // 1. Crafted high-ratio zip bomb (>100:1)
    const bombZip = new JSZip();
    bombZip.file('[Content_Types].xml', '<Types/>');
    bombZip.file('xl/bomb.xml', '0'.repeat(2_000_000));
    const bombBuf = await bombZip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 },
    });
    expect(bombBuf.length).toBeLessThan(10_000);
    await expectErrorCode(() => inspectXlsxZipSafety(bombBuf), 'zip_bomb_detected', 400);

    // 2. Too many entries (>200)
    const manyZip = new JSZip();
    manyZip.file('[Content_Types].xml', '<Types/>');
    for (let i = 0; i <= MAX_ZIP_ENTRIES; i += 1) {
      manyZip.file(`entry_${i}.txt`, 'x');
    }
    const manyBuf = await manyZip.generateAsync({ type: 'nodebuffer' });
    await expectErrorCode(() => inspectXlsxZipSafety(manyBuf), 'zip_too_many_entries', 400);

    // 3. Macro part vbaProject.bin
    const macroZip = new JSZip();
    macroZip.file('[Content_Types].xml', '<Types/>');
    macroZip.file('xl/vbaProject.bin', Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
    const macroBuf = await macroZip.generateAsync({ type: 'nodebuffer' });
    await expectErrorCode(() => inspectXlsxZipSafety(macroBuf), 'macro_not_allowed', 400);
  });

  it('defeats forged-header zip bomb by streaming actual inflated bytes, aborts early, and never calls ExcelJS', async () => {
    // Craft a workbook containing a 60 MB zero-filled entry (compresses to ~60 KB),
    // then forge BOTH local header (+22) and central directory (+24) uncompressed size to 1000.
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<Types/>');
    zip.file('xl/media/zeros.bin', Buffer.alloc(60 * 1024 * 1024, 0));
    const rawZip = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 },
    });
    const forgedZip = forgeZipEntryUncompressedSize(rawZip, 'xl/media/zeros.bin', 1000);

    // Spy on ExcelJS.Workbook.prototype.xlsx getter to prove ExcelJS is NEVER invoked
    const xlsxSpy = vi.spyOn(ExcelJS.Workbook.prototype, 'xlsx', 'get');
    try {
      let caught: unknown;
      try {
        await parseXlsxImport(forgedZip);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(SurveyHttpError);
      const httpErr = caught as SurveyHttpError;
      expect(httpErr.status).toBe(400);
      expect(httpErr.code).toMatch(/^zip_/);
      expect(xlsxSpy).not.toHaveBeenCalled();

      // Verify early abort: inflation stopped well before 60 MB (measuredBytes <= limit + one 128 KB chunk)
      const measured = Number(httpErr.details?.totalMeasuredBytes ?? 0);
      expect(measured).toBeGreaterThan(0);
      const ratioLimitBytes = forgedZip.length * MAX_ZIP_COMPRESSION_RATIO;
      const expectedAbortCeiling = Math.min(MAX_ZIP_UNCOMPRESSED_BYTES, ratioLimitBytes) + 128 * 1024;
      expect(measured).toBeLessThanOrEqual(expectedAbortCeiling);
    } finally {
      xlsxSpy.mockRestore();
    }

    // Small forged-header mismatch (actual 2048 != declared 1000) -> invalid_xlsx
    const smallZip = new JSZip();
    smallZip.file('[Content_Types].xml', '<Types/>');
    smallZip.file('xl/note.txt', 'a'.repeat(2048));
    const smallRaw = await smallZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const smallForged = forgeZipEntryUncompressedSize(smallRaw, 'xl/note.txt', 1000);
    await expectErrorCode(() => inspectXlsxZipSafety(smallForged), 'invalid_xlsx', 400);

    // Path-traversal and absolute entry names -> invalid_xlsx
    const traversalZip = new JSZip();
    traversalZip.file('[Content_Types].xml', '<Types/>');
    traversalZip.file('../escape.xml', '<x/>');
    const traversalBuf = await traversalZip.generateAsync({ type: 'nodebuffer' });
    await expectErrorCode(() => inspectXlsxZipSafety(traversalBuf), 'invalid_xlsx', 400);

    const absZip = new JSZip();
    absZip.file('[Content_Types].xml', '<Types/>');
    absZip.file('/etc/passwd', 'root:x:0:0');
    const absBuf = await absZip.generateAsync({ type: 'nodebuffer' });
    await expectErrorCode(() => inspectXlsxZipSafety(absBuf), 'invalid_xlsx', 400);
  });

  it('rejects missing sheet, empty sheet, missing required column, and flags formula cells & control chars', async () => {
    // Wrong sheet name
    const wrongSheet = await buildMinimalXlsx((wb) => {
      wb.addWorksheet('Sheet1').addRow(['name', 'village_slug', 'resource_group', 'primary_category']);
    });
    await expectErrorCode(() => parseXlsxImport(wrongSheet), 'sheet_missing', 400);

    // Empty data sheet (headers only, 0 data rows)
    const emptyData = await buildMinimalXlsx((wb) => {
      const ws = wb.addWorksheet(SHEET_NAMES.DATA);
      ws.addRow(['name', 'village_slug', 'resource_group', 'primary_category']);
      ws.addRow(['Tên tài nguyên *', 'Làng *', 'Nhóm tài nguyên *', 'Danh mục chính *']);
    });
    await expectErrorCode(() => parseXlsxImport(emptyData), 'empty_sheet', 400);

    // Missing required column (`primary_category` omitted)
    const missingCol = await buildMinimalXlsx((wb) => {
      const ws = wb.addWorksheet(SHEET_NAMES.DATA);
      ws.addRow(['name', 'village_slug', 'resource_group']);
      ws.addRow(['Đình A', 'lang-uoc-le', 'kien_truc']);
    });
    await expectErrorCode(() => parseXlsxImport(missingCol), 'column_missing', 400);

    // Formula cell -> per-row error `formula_not_allowed`; `=cmd` text -> warning `formula_prefix_text`;
    // control chars stripped + NFC; NUL char -> error `null_character`
    const formulaAndControl = await buildMinimalXlsx((wb) => {
      const ws = wb.addWorksheet(SHEET_NAMES.DATA);
      ws.addRow([
        'name',
        'village_slug',
        'resource_group',
        'primary_category',
        'short_description',
        'extra_unknown_col',
      ]);
      ws.addRow([
        'Tên tài nguyên *',
        'Làng *',
        'Nhóm tài nguyên *',
        'Danh mục chính *',
        'Mô tả ngắn',
        'Cột lạ',
      ]);
      const r3 = ws.getRow(3);
      r3.getCell(1).value = { formula: 'SUM(1,2)', result: 3 };
      r3.getCell(2).value = 'lang-uoc-le';
      r3.getCell(3).value = 'kien_truc';
      r3.getCell(4).value = '1.1.1.1';
      r3.getCell(5).value = '=cmd|\' /C calc\'!A0';

      const r4 = ws.getRow(4);
      // NFD Vietnamese + C0 control char \x07 + OOXML-escaped NUL (_x0000_)
      r4.getCell(1).value = `${'Đình'.normalize('NFD')}\u0007 Làng`;
      r4.getCell(2).value = 'lang-uoc-le';
      r4.getCell(3).value = 'kien_truc';
      r4.getCell(4).value = '1.1.1.1';
      r4.getCell(5).value = 'Có ký tự null_x0000_ở đây';
    });

    const parsed = await parseXlsxImport(formulaAndControl);
    expect(parsed.fileWarnings.some((w) => w.code === 'unknown_column')).toBe(true);
    expect(parsed.rows).toHaveLength(2);

    // Row 3: formula error on name + formula_prefix_text warning on short_description
    expect(parsed.rows[0].rowNo).toBe(3);
    expect(parsed.rows[0].cellErrors.some((e) => e.code === 'formula_not_allowed' && e.field === 'name')).toBe(true);
    expect(
      parsed.rows[0].cellWarnings.some(
        (w) => w.code === 'formula_prefix_text' && w.field === 'short_description',
      ),
    ).toBe(true);

    // Row 4: control char \x07 stripped & NFC normalized; NUL flagged as null_character error
    expect(parsed.rows[1].values.name).toBe('Đình Làng');
    expect(parsed.rows[1].cellErrors.some((e) => e.code === 'null_character')).toBe(true);

    // Raw \u0000 in JSON also triggers null_character error
    const nulJson = parseJsonImport(
      Buffer.from(
        JSON.stringify([
          {
            name: 'Đình\u0000lỗi',
            village_slug: 'lang-uoc-le',
            resource_group: 'kien_truc',
            primary_category: '1.1.1.1',
          },
        ]),
      ),
    );
    expect(nulJson.rows[0].cellErrors.some((e) => e.code === 'null_character')).toBe(true);
  });

  it('supports Vietnamese label-only header fallback when row 1 machine keys are absent', async () => {
    const labelOnly = await buildMinimalXlsx((wb) => {
      const ws = wb.addWorksheet(SHEET_NAMES.DATA);
      ws.addRow([
        'Tên tài nguyên *',
        'Làng (slug hoặc tên) *',
        'Nhóm tài nguyên *',
        'Danh mục chính *',
        'Mô tả ngắn',
      ]);
      ws.addRow(['Đình nhãn tiếng Việt', 'lang-uoc-le', 'kien_truc', '1.1.1.1', 'Mô tả ngắn']);
    });

    const parsed = await parseXlsxImport(labelOnly);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0].rowNo).toBe(2);
    expect(parsed.rows[0].values.name).toBe('Đình nhãn tiếng Việt');
    expect(parsed.rows[0].values.village_slug).toBe('lang-uoc-le');
    expect(parsed.rows[0].values.resource_group).toBe('kien_truc');
    expect(parsed.rows[0].values.primary_category).toBe('1.1.1.1');
  });

  it('rejects XML XXE / DOCTYPE / billion laughs and deep XML nesting (>10)', async () => {
    const xxe = Buffer.from(
      `<?xml version="1.0"?>
       <!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
       <resources><resource><name>&xxe;</name></resource></resources>`,
    );
    await expectErrorCode(() => parseXmlImport(xxe), 'xxe_not_allowed', 400);

    const billionLaughs = Buffer.from(
      `<!DOCTYPE lolz [
         <!ENTITY lol "lol">
         <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
       ]>
       <resources><resource><name>&lol2;</name></resource></resources>`,
    );
    await expectErrorCode(() => parseXmlImport(billionLaughs), 'xxe_not_allowed', 400);

    // Deeply nested XML (>10 levels)
    const deepXml = Buffer.from(
      `<resources><resource><attributes>${'<a>'.repeat(12)}x${'</a>'.repeat(12)}</attributes></resource></resources>`,
    );
    await expectErrorCode(() => parseXmlImport(deepXml), 'max_depth_exceeded', 400);
  });

  it('rejects deep JSON (>10 levels), invalid JSON, and supports root array JSON', async () => {
    // Build nested JSON of depth 12
    let deepObj: unknown = { name: 'leaf' };
    for (let i = 0; i < 12; i += 1) {
      deepObj = { nested: deepObj };
    }
    await expectErrorCode(
      () => parseJsonImport(Buffer.from(JSON.stringify(deepObj))),
      'max_depth_exceeded',
      400,
    );

    await expectErrorCode(() => parseJsonImport(Buffer.from('{bad json')), 'invalid_json', 400);

    const rootArr = parseJsonImport(
      Buffer.from(
        JSON.stringify([
          {
            name: '=Cảnh báo tiền tố',
            village_slug: 'lang-uoc-le',
            resource_group: 'kien_truc',
            primary_category: '1.1.1.1',
            attributes: { co_xep_hang_di_tich: true },
          },
        ]),
      ),
    );
    expect(rootArr.rows).toHaveLength(1);
    expect(rootArr.rows[0].values['attr.co_xep_hang_di_tich']).toBe(true);
    expect(rootArr.rows[0].cellWarnings.some((w) => w.code === 'formula_prefix_text')).toBe(true);
  });

  it('derives resource_group from category per §4 including admin-added leaves and explicit override', () => {
    const makeNode = (code: string, parentCode: string | null): ResourceCategoryNodeDto => ({
      code,
      parentCode,
      level: code.split('.').length,
      name: code,
      examples: null,
      sortOrder: 1,
      isLeaf: true,
      isActive: true,
      isSelectable: true,
      selectable: true,
      origin: 'standard',
      usageCount: 0,
      branchUsageCount: 0,
      revision: 1,
      createdAt: '',
      updatedAt: '',
      path: [code],
    });
    const byCode = new Map<string, ResourceCategoryNodeDto>([
      ['1', makeNode('1', null)],
      ['1.1', makeNode('1.1', '1')],
      ['1.1.1', makeNode('1.1.1', '1.1')],
      ['1.1.1.1', makeNode('1.1.1.1', '1.1.1')],
      ['1.1.1.5', makeNode('1.1.1.5', '1.1.1')],
      ['1.1.2', makeNode('1.1.2', '1.1')],
      ['1.1.2.1', makeNode('1.1.2.1', '1.1.2')],
      ['1.2', makeNode('1.2', '1')],
      ['1.2.3', makeNode('1.2.3', '1.2')],
      ['1.2.3.2', makeNode('1.2.3.2', '1.2.3')],
      ['1.2.3.99', makeNode('1.2.3.99', '1.2.3')], // admin-added under 1.2
      ['2', makeNode('2', null)],
      ['2.1', makeNode('2.1', '2')],
      ['2.99', makeNode('2.99', '2')], // admin-added under 2
    ]);

    expect(deriveGroupForCategory('1.1.1.1', byCode)).toBe('kien_truc');
    expect(deriveGroupForCategory('1.1.1.5', byCode)).toBe('canh_quan');
    expect(deriveGroupForCategory('1.1.2.1', byCode)).toBe('my_thuat');
    expect(deriveGroupForCategory('1.2.3.2', byCode)).toBe('san_pham');
    expect(deriveGroupForCategory('1.2.3.99', byCode)).toBe('phi_vat_the');
    expect(deriveGroupForCategory('2.1', byCode)).toBe('canh_quan');
    expect(deriveGroupForCategory('2.99', byCode)).toBe('tu_nhien');
    expect(deriveGroupForCategory('1.1.1.1', byCode, 'canh_quan')).toBe('canh_quan');
  });
});
