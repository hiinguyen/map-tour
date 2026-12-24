import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';
import { env } from '../env.js';
import { CATALOG_17_HEADERS, CATALOG_SHEET_NAMES } from '../apiCatalog/catalogWorkbook.js';
import {
  EXPORT_SHEET_NAMES,
  guardFormulaCell,
  RESOURCE_STATUS_LABELS,
  VIETNAM_TIMEZONE_LABEL,
} from '../resourceExport/exportWorkbook.js';
import { RESOURCE_GROUP_LABELS, SHEET_NAMES } from '../resourceImport/fieldSpec.js';
import type { CommitImportResultDto, PreviewImportResultDto } from '../resourceImport/importService.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

describe('Module 4.2 — Resource Excel export, round-trip & catalog HTTP integration tests', () => {
  let server: http.Server;
  let baseUrl: string;
  let adminKey: string;
  let village1: { id: string; slug: string; name: string };
  let village2: { id: string; slug: string; name: string };
  const createdResourceIds: string[] = [];
  const createdBatchIds: string[] = [];
  const createdSurveyIds: string[] = [];
  let createdCraftProductId: string | null = null;

  function authHeaders(extra?: Record<string, string>): Record<string, string> {
    return { 'x-admin-key': adminKey, ...extra };
  }

  async function downloadExportWorkbook(query = ''): Promise<{
    res: Response;
    buf: Buffer;
    wb: ExcelJS.Workbook;
  }> {
    const res = await fetch(`${baseUrl}/api/admin/resource-exports.xlsx${query}`, {
      headers: authHeaders(),
    });
    expect(res.status, `GET /api/admin/resource-exports.xlsx${query}`).toBe(200);
    expect(res.headers.get('content-type')).toBe(XLSX_MIME);
    const cd = res.headers.get('content-disposition') ?? '';
    expect(cd).toMatch(/tai-nguyen-du-lich-\d{8}-\d{4}\.xlsx/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toContain('no-store');

    const buf = Buffer.from(await res.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as Parameters<typeof wb.xlsx.load>[0]);
    return { res, buf, wb };
  }

  beforeAll(async () => {
    const app = createApp();
    server = await new Promise<http.Server>((resolve, reject) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    adminKey = env.adminImportKey!;

    const vRes = await pool.query<{ id: string; slug: string; name: string }>(
      'SELECT id, slug, name FROM villages WHERE slug IS NOT NULL ORDER BY created_at ASC LIMIT 2',
    );
    expect(vRes.rows.length).toBeGreaterThanOrEqual(2);
    village1 = vRes.rows[0];
    village2 = vRes.rows[1];
  });

  afterAll(async () => {
    if (createdBatchIds.length > 0) {
      await pool.query('DELETE FROM tourism_resources WHERE import_batch_id = ANY($1::uuid[])', [
        createdBatchIds,
      ]);
      await pool.query('DELETE FROM resource_import_batches WHERE id = ANY($1::uuid[])', [
        createdBatchIds,
      ]);
    }
    if (createdResourceIds.length > 0) {
      await pool.query('DELETE FROM tourism_resource_survey_links WHERE resource_id = ANY($1::uuid[])', [
        createdResourceIds,
      ]);
      await pool.query('DELETE FROM tourism_resources WHERE id = ANY($1::uuid[])', [
        createdResourceIds,
      ]);
    }
    if (createdSurveyIds.length > 0) {
      await pool.query('DELETE FROM survey_records WHERE id = ANY($1::uuid[])', [createdSurveyIds]);
    }
    if (createdCraftProductId) {
      await pool.query('DELETE FROM craft_products_internal WHERE product_id = $1', [
        createdCraftProductId,
      ]);
      await pool.query('DELETE FROM craft_products WHERE id = $1', [createdCraftProductId]);
    }
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    await pool.end();
  });

  it('requires x-admin-key (401) on export and API catalog endpoints', async () => {
    for (const p of [
      '/api/admin/resource-exports.xlsx',
      '/api/admin/api-catalog.json',
      '/api/admin/api-catalog.xlsx',
      '/api/admin/openapi.json',
    ]) {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status, `GET ${p} without key`).toBe(401);
    }

    const catJsonRes = await fetch(`${baseUrl}/api/admin/api-catalog.json`, {
      headers: authHeaders(),
    });
    expect(catJsonRes.status).toBe(200);
    const catJson = (await catJsonRes.json()) as {
      version: string;
      scope: string;
      counts: Record<string, number>;
      groups: string[];
      entries: Array<{ id: string; method: string; path: string; readiness: string }>;
    };
    expect(catJson.version).toBeTruthy();
    expect(catJson.entries.length).toBeGreaterThan(60);
    expect(catJson.entries.some((e) => e.path === '/api/admin/api-catalog.json')).toBe(true);
    expect(JSON.stringify(catJson)).not.toContain(adminKey);

    // Also verify 200 on admin catalog endpoints with valid key
    const catXlsxRes = await fetch(`${baseUrl}/api/admin/api-catalog.xlsx`, {
      headers: authHeaders(),
    });
    expect(catXlsxRes.status).toBe(200);
    expect(catXlsxRes.headers.get('content-type')).toBe(XLSX_MIME);
    const catWb = new ExcelJS.Workbook();
    await catWb.xlsx.load(
      Buffer.from(await catXlsxRes.arrayBuffer()) as unknown as Parameters<typeof catWb.xlsx.load>[0],
    );
    expect(catWb.worksheets.map((w) => w.name)).toEqual([
      CATALOG_SHEET_NAMES.CATALOG,
      CATALOG_SHEET_NAMES.GUIDE,
      CATALOG_SHEET_NAMES.INFO,
    ]);
    const headers = CATALOG_17_HEADERS.map((_, idx) =>
      String(catWb.getWorksheet(CATALOG_SHEET_NAMES.CATALOG)!.getRow(1).getCell(idx + 1).value),
    );
    expect(headers).toEqual([...CATALOG_17_HEADERS]);

    const openApiRes = await fetch(`${baseUrl}/api/admin/openapi.json`, {
      headers: authHeaders(),
    });
    expect(openApiRes.status).toBe(200);
    const openApiJson = (await openApiRes.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(openApiJson.openapi).toBe('3.0.3');
    expect(Object.keys(openApiJson.paths).length).toBeGreaterThan(20);
  });

  it('exports matching filtered rows cell-by-cell with text codes, real Dates, 6-decimal coords, formula guard, and ZERO sensitive data leakage', async () => {
    const SECRET_REVENUE_MARKER = 'SECRET_CRAFT_INTERNAL_REVENUE_987654321';
    const SECRET_CONTRIBUTOR_MARKER = 'SECRET_CONTRIBUTOR_PHONE_0999111222';
    const SECRET_RESTRICTED_MARKER = 'SECRET_RESTRICTED_SURVEY_NOTE_XYZZY';

    // Seed a craft_product + craft_products_internal sensitive row and register it as a resource
    const cpRes = await pool.query<{ id: string }>(
      `INSERT INTO craft_products (village_id, name, product_story)
       VALUES ($1, 'Giò chả Xuất Khẩu Test42', 'Câu chuyện nghề truyền thống.')
       RETURNING id`,
      [village1.id],
    );
    createdCraftProductId = cpRes.rows[0].id;
    await pool.query(
      `INSERT INTO craft_products_internal (product_id, average_output_per_year, average_revenue_per_year, current_difficulties)
       VALUES ($1, '999 tấn', '999 tỷ VND', $2)`,
      [createdCraftProductId, SECRET_REVENUE_MARKER],
    );

    const regRes = await fetch(`${baseUrl}/api/admin/resources/register`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        entityType: 'craft_product',
        entityId: createdCraftProductId,
        resourceGroup: 'san_pham',
      }),
    });
    expect(regRes.status).toBe(201);
    const registeredCp = (await regRes.json()) as { id: string; code: string; revision: number };
    createdResourceIds.push(registeredCp.id);

    // Seed an approved survey with contributor contact & restricted_answers and link it to registeredCp
    const srvRes = await pool.query<{ id: string }>(
      `INSERT INTO survey_records (
         form_key, form_version, village_id, title, status, source,
         contributor_name, contributor_contact, consent_at, access_token_hash,
         answers, restricted_answers, submitted_at, reviewed_at
       )
       VALUES (
         'san_pham', '1.0', $1, 'Khảo sát sản phẩm test42', 'approved', 'public',
         'Nguyễn Văn Bí Mật', $2, now(), $3,
         '{}'::jsonb, $4::jsonb, now(), now()
       )
       RETURNING id`,
      [
        village1.id,
        SECRET_CONTRIBUTOR_MARKER,
        'a'.repeat(64),
        JSON.stringify({ ghi_chu_noi_bo: SECRET_RESTRICTED_MARKER }),
      ],
    );
    createdSurveyIds.push(srvRes.rows[0].id);

    const linkRes = await fetch(`${baseUrl}/api/admin/resources/${registeredCp.id}/surveys`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ surveyRecordId: srvRes.rows[0].id, revision: registeredCp.revision }),
    });
    expect(linkRes.status).toBe(201);

    // Seed resource 1: kien_truc in village1, leading-zero external_ref, verified, attributes
    const create1 = await fetch(`${baseUrl}/api/admin/resources`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        villageId: village1.id,
        resourceGroup: 'kien_truc',
        name: 'Đình Xuất Excel Chuẩn 42',
        shortDescription: 'Mô tả ngắn chuẩn xuất Excel.',
        description: 'Mô tả chi tiết đầy đủ cho kiểm thử xuất.',
        addressText: 'Xóm Chùa, xã Dân Hoà',
        positionLat: 20.827123,
        positionLng: 105.810456,
        sourceName: 'Sở VHTTDL Test',
        externalRef: '000456',
        attributes: { co_xep_hang_di_tich: true },
      }),
    });
    expect(create1.status).toBe(201);
    const res1 = (await create1.json()) as { id: string; code: string; revision: number };
    createdResourceIds.push(res1.id);

    // Assign primary + secondary categories to res1
    const cat1 = await fetch(`${baseUrl}/api/admin/resources/${res1.id}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        primary: '1.1.1.1',
        secondary: ['1.1.1.3'],
        revision: res1.revision,
      }),
    });
    expect(cat1.status).toBe(200);
    const cat1Body = (await cat1.json()) as { revision: number };

    // Move res1 draft -> pending_review -> verified
    const submit1 = await fetch(`${baseUrl}/api/admin/resources/${res1.id}/status`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ action: 'submit', revision: cat1Body.revision }),
    });
    expect(submit1.status).toBe(200);
    const submit1Body = (await submit1.json()) as { revision: number };
    const verify1 = await fetch(`${baseUrl}/api/admin/resources/${res1.id}/status`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ action: 'verify', revision: submit1Body.revision }),
    });
    expect(verify1.status).toBe(200);

    // Seed resource 2: formula injection candidates across multiple text fields in village2
    const create2 = await fetch(`${baseUrl}/api/admin/resources`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        villageId: village2.id,
        resourceGroup: 'tu_nhien',
        name: '=SUM(A1:A2)',
        shortDescription: '+1+1',
        description: '-cmd|calc',
        addressText: '@SUM(1,2)',
        sourceName: 'Nguồn Formula Guard',
        externalRef: '=001',
      }),
    });
    expect(create2.status).toBe(201);
    const res2 = (await create2.json()) as { id: string; code: string; revision: number };
    createdResourceIds.push(res2.id);

    const cat2 = await fetch(`${baseUrl}/api/admin/resources/${res2.id}/categories`, {
      method: 'PUT',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        primary: '2.1',
        secondary: [],
        revision: res2.revision,
      }),
    });
    expect(cat2.status).toBe(200);

    // Push res2 updated_at back 10 days so updatedFrom/updatedTo range filtering can isolate res1 vs res2
    await pool.query(
      `UPDATE tourism_resources SET updated_at = now() - interval '10 days' WHERE id = $1`,
      [res2.id],
    );

    // 1) Test unfiltered export: check 3 sheets, no sensitive data anywhere in zip XML, formula guard works
    const { buf: fullBuf, wb: fullWb } = await downloadExportWorkbook();
    expect(fullWb.worksheets.map((w) => w.name)).toEqual([
      EXPORT_SHEET_NAMES.RESOURCES,
      EXPORT_SHEET_NAMES.CONDITIONS,
      EXPORT_SHEET_NAMES.CATEGORIES,
    ]);

    // Scan EVERY raw XML entry inside the exported .xlsx zip to prove ZERO sensitive markers leaked
    const zip = await JSZip.loadAsync(fullBuf);
    let combinedXml = '';
    for (const file of Object.values(zip.files)) {
      if (!file.dir) {
        combinedXml += await file.async('string');
      }
    }
    expect(combinedXml).not.toContain(SECRET_REVENUE_MARKER);
    expect(combinedXml).not.toContain(SECRET_CONTRIBUTOR_MARKER);
    expect(combinedXml).not.toContain(SECRET_RESTRICTED_MARKER);
    expect(combinedXml).not.toContain('Nguyễn Văn Bí Mật');
    // Coordinator addendum: no internal jargon in export workbook
    expect(combinedXml).not.toContain('pending_review');
    expect(combinedXml).not.toContain('(A-3)');
    expect(combinedXml).not.toContain('(A-11)');
    expect(combinedXml).not.toContain('Module 4.2');
    expect(combinedXml).not.toContain('Chung (4.4)');

    const fullSheet = fullWb.getWorksheet(EXPORT_SHEET_NAMES.RESOURCES)!;
    // Check freeze, autofilter, header row 3
    expect(fullSheet.views[0]?.state).toBe('frozen');
    expect((fullSheet.views[0] as { ySplit?: number })?.ySplit).toBe(3);
    expect(fullSheet.autoFilter).toBeTruthy();

    // Find row for res2 (formula injection guard)
    let formulaRow: ExcelJS.Row | undefined;
    let cpRow: ExcelJS.Row | undefined;
    fullSheet.eachRow((row, rowNumber) => {
      if (rowNumber <= 3) return;
      const code = String(row.getCell(1).value ?? '');
      if (code === res2.code) formulaRow = row;
      if (code === registeredCp.code) cpRow = row;
    });
    expect(formulaRow).toBeDefined();
    expect(formulaRow!.getCell(2).value).toBe("'=SUM(A1:A2)");
    expect(formulaRow!.getCell(2).formula).toBeFalsy();
    expect(formulaRow!.getCell(9).value).toBe("'+1+1");
    expect(formulaRow!.getCell(10).value).toBe("'-cmd|calc");
    expect(formulaRow!.getCell(11).value).toBe("'@SUM(1,2)");
    expect(formulaRow!.getCell(17).value).toBe("'=001");
    expect(guardFormulaCell('\t=HYPERLINK("a")')).toBe("'\t=HYPERLINK(\"a\")");
    expect(guardFormulaCell('\r=1')).toBe("'\r=1");

    // Verify draft resource (res2) uses approved lifecycle label "Hồ sơ mới" (never "Nháp")
    expect(formulaRow!.getCell(14).value).toBe('Hồ sơ mới');
    expect(RESOURCE_STATUS_LABELS.draft).toBe('Hồ sơ mới');
    expect(combinedXml).not.toContain('>Nháp<');

    // Verify column 21 header & Điều kiện xuất timezone line
    expect(fullSheet.getRow(3).getCell(21).value).toBe('Cập nhật lúc (giờ Việt Nam)');
    const condSheet = fullWb.getWorksheet(EXPORT_SHEET_NAMES.CONDITIONS)!;
    const condMap = new Map<string, ExcelJS.Cell>();
    condSheet.eachRow((r) => {
      const k = String(r.getCell(1).value ?? '').trim();
      if (k) condMap.set(k, r.getCell(2));
    });
    expect(condMap.get('Múi giờ')?.value).toBe(VIETNAM_TIMEZONE_LABEL);
    expect(condMap.get('Thời điểm xuất')?.value).toBeInstanceOf(Date);
    expect(condMap.get('Thời điểm xuất')?.numFmt).toBe('dd/mm/yyyy hh:mm');

    // Verify linked craft product row has surveyCount=1 and Vietnamese linked entity label
    expect(cpRow).toBeDefined();
    expect(cpRow!.getCell(18).value).toBe('Sản phẩm làng nghề');
    expect(cpRow!.getCell(19).value).toBe(1);

    // 2) Test filtered export matching village + group + category branch + status + updatedFrom + q
    const yesterdayIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const tomorrowIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const filterQuery = `?village=${encodeURIComponent(village1.slug)}&group=kien_truc&category=1.1.1&status=verified&updatedFrom=${encodeURIComponent(yesterdayIso)}&updatedTo=${encodeURIComponent(tomorrowIso)}&q=${encodeURIComponent('dinh xuat excel chuan 42')}`;

    const listApiRes = await fetch(`${baseUrl}/api/admin/resources${filterQuery}`, {
      headers: authHeaders(),
    });
    expect(listApiRes.status).toBe(200);
    const listApiData = (await listApiRes.json()) as { items: Array<{ code: string }>; total: number };
    expect(listApiData.total).toBe(1);
    expect(listApiData.items[0].code).toBe(res1.code);

    const { wb: filteredWb } = await downloadExportWorkbook(filterQuery);
    const fSheet = filteredWb.getWorksheet(EXPORT_SHEET_NAMES.RESOURCES)!;
    // Row 1 title uses Vietnamese group name, NOT machine key
    expect(String(fSheet.getCell('A1').value)).toContain(RESOURCE_GROUP_LABELS.kien_truc.toUpperCase());
    expect(String(fSheet.getCell('A1').value)).not.toContain('kien_truc');

    // Exact 1 data row (row 4)
    expect(fSheet.rowCount).toBe(4);
    const r4 = fSheet.getRow(4);
    expect(r4.getCell(1).value).toBe(res1.code);
    expect(r4.getCell(1).numFmt).toBe('@');
    expect(r4.getCell(2).value).toBe('Đình Xuất Excel Chuẩn 42');
    expect(r4.getCell(3).value).toBe(RESOURCE_GROUP_LABELS.kien_truc);
    expect(r4.getCell(4).value).toBe('Văn hoá');
    expect(r4.getCell(5).value).toBe(village1.name);
    expect(r4.getCell(6).value).toBe('1.1.1.1');
    expect(r4.getCell(6).numFmt).toBe('@');
    expect(String(r4.getCell(8).value)).toContain('1.1.1.3');
    expect(r4.getCell(9).value).toBe('Mô tả ngắn chuẩn xuất Excel.');
    expect(r4.getCell(10).value).toBe('Mô tả chi tiết đầy đủ cho kiểm thử xuất.');
    expect(r4.getCell(11).value).toBe('Xóm Chùa, xã Dân Hoà');
    expect(r4.getCell(12).value).toBeCloseTo(20.827123, 6);
    expect(r4.getCell(12).numFmt).toBe('0.000000');
    expect(r4.getCell(13).value).toBeCloseTo(105.810456, 6);
    expect(r4.getCell(13).numFmt).toBe('0.000000');
    expect(r4.getCell(14).value).toBe(RESOURCE_STATUS_LABELS.verified);
    expect(r4.getCell(15).value).toBe('Tạo thủ công');
    expect(r4.getCell(16).value).toBe('Sở VHTTDL Test');
    // Leading-zero external_ref preserved strictly as string text!
    expect(r4.getCell(17).value).toBe('000456');
    expect(typeof r4.getCell(17).value).toBe('string');
    expect(r4.getCell(17).numFmt).toBe('@');
    // Real Date cell
    expect(r4.getCell(21).value).toBeInstanceOf(Date);
    expect(r4.getCell(21).numFmt).toBe('dd/mm/yyyy hh:mm');

    // Group attribute columns appended when group=kien_truc is specified
    const header3Values: string[] = [];
    fSheet.getRow(3).eachCell((c, colNum) => {
      header3Values[colNum] = String(c.value ?? '');
    });
    expect(header3Values.length).toBeGreaterThan(22);
    // Find the boolean attribute column for `co_xep_hang_di_tich`
    const xepHangColIdx = header3Values.findIndex((h) => h && /xếp hạng di tích/i.test(h));
    expect(xepHangColIdx).toBeGreaterThan(21);
    expect(r4.getCell(xepHangColIdx).value).toBe('Có');

    // Sheet 3 (`Danh mục`) lists the used categories (1.1.1.1 primary=1, 1.1.1.3 secondary=1)
    const catSheet = filteredWb.getWorksheet(EXPORT_SHEET_NAMES.CATEGORIES)!;
    const catRows: Array<{ code: string; primary: number; secondary: number }> = [];
    catSheet.eachRow((row, num) => {
      if (num === 1) return;
      catRows.push({
        code: String(row.getCell(1).value ?? ''),
        primary: Number(row.getCell(4).value ?? 0),
        secondary: Number(row.getCell(5).value ?? 0),
      });
    });
    expect(catRows).toEqual([
      { code: '1.1.1.1', primary: 1, secondary: 0 },
      { code: '1.1.1.3', primary: 0, secondary: 1 },
    ]);
  });

  it('enforces 413 export_too_large using injectable maxExportRows option', async () => {
    // Launch a lightweight app instance with maxExportRows=1 (we already have >= 3 resources in DB)
    const limitedApp = createApp({ maxExportRows: 1 });
    const limitedServer = await new Promise<http.Server>((resolve, reject) => {
      const srv = limitedApp.listen(0, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });
    try {
      const addr = limitedServer.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/admin/resource-exports.xlsx`, {
        headers: authHeaders(),
      });
      expect(res.status).toBe(413);
      const body = (await res.json()) as { code?: string; total?: number; maxRows?: number };
      expect(body.code).toBe('export_too_large');
      expect(body.maxRows).toBe(1);
      expect((body.total ?? 0)).toBeGreaterThan(1);
    } finally {
      await new Promise<void>((resolve, reject) => {
        limitedServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it('completes full end-to-end ROUND TRIP: template -> fill -> import -> commit -> export -> cell-by-cell comparison', async () => {
    // 1. Download dynamic kien_truc template
    const tplRes = await fetch(`${baseUrl}/api/admin/resource-templates/group/kien_truc.xlsx`, {
      headers: authHeaders(),
    });
    expect(tplRes.status).toBe(200);
    const tplWb = new ExcelJS.Workbook();
    await tplWb.xlsx.load(
      Buffer.from(await tplRes.arrayBuffer()) as unknown as Parameters<typeof tplWb.xlsx.load>[0],
    );

    const tplSheet = tplWb.getWorksheet(SHEET_NAMES.DATA)!;
    const colByKey = new Map<string, number>();
    tplSheet.getRow(1).eachCell((cell, colNum) => {
      colByKey.set(String(cell.value), colNum);
    });

    const roundTripInput = {
      external_ref: '009876',
      name: 'Nhà Thờ Tổ Vòng Khép Kín 42',
      village_slug: village1.slug,
      resource_group: 'kien_truc',
      primary_category: '1.1.1.2',
      secondary_categories: '1.1.1.3',
      short_description: 'Ngắn gọn vòng khép kín 42.',
      description: 'Chi tiết đầy đủ vòng khép kín từ mẫu đến xuất.',
      address_text: 'Số 12 Đường Làng, Thanh Oai',
      latitude: 20.829111,
      longitude: 105.812222,
      'attr.co_xep_hang_di_tich': 'Có',
    };

    const fillRow = tplSheet.getRow(3);
    for (const [key, val] of Object.entries(roundTripInput)) {
      const col = colByKey.get(key);
      expect(col, `Template column ${key}`).toBeDefined();
      fillRow.getCell(col!).value = val;
    }

    const filledBuffer = Buffer.from(await tplWb.xlsx.writeBuffer());

    // 2. Preview import
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(filledBuffer)]), 'roundtrip-export.xlsx');
    form.append('sourceName', 'Nguồn Vòng Khép Kín 42');

    const prevRes = await fetch(`${baseUrl}/api/admin/resource-imports`, {
      method: 'POST',
      headers: authHeaders(),
      body: form,
    });
    expect(prevRes.status).toBe(201);
    const prev = (await prevRes.json()) as PreviewImportResultDto;
    createdBatchIds.push(prev.batch.id);
    expect(prev.rows).toHaveLength(1);
    expect(prev.rows[0].outcome).toBe('new');

    // 3. Commit import
    const commitRes = await fetch(`${baseUrl}/api/admin/resource-imports/${prev.batch.id}/commit`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    expect(commitRes.status).toBe(200);
    const committed = (await commitRes.json()) as CommitImportResultDto;
    expect(committed.summary.imported).toBe(1);

    // 4. Export filtered to that exact resource with group=kien_truc
    const { wb: exportedWb } = await downloadExportWorkbook(
      `?group=kien_truc&q=${encodeURIComponent('nha tho to vong khep kin 42')}`,
    );
    const expSheet = exportedWb.getWorksheet(EXPORT_SHEET_NAMES.RESOURCES)!;
    expect(expSheet.rowCount).toBe(4);
    const row = expSheet.getRow(4);

    // Compare every imported value cell-by-cell
    expect(String(row.getCell(1).value)).toMatch(/^TN-\d{6}$/);
    expect(row.getCell(2).value).toBe(roundTripInput.name);
    expect(row.getCell(3).value).toBe(RESOURCE_GROUP_LABELS.kien_truc);
    expect(row.getCell(4).value).toBe('Văn hoá');
    expect(row.getCell(5).value).toBe(village1.name);
    expect(row.getCell(6).value).toBe(roundTripInput.primary_category);
    expect(String(row.getCell(8).value)).toContain(roundTripInput.secondary_categories);
    expect(row.getCell(9).value).toBe(roundTripInput.short_description);
    expect(row.getCell(10).value).toBe(roundTripInput.description);
    expect(row.getCell(11).value).toBe(roundTripInput.address_text);
    expect(row.getCell(12).value).toBeCloseTo(roundTripInput.latitude, 6);
    expect(row.getCell(13).value).toBeCloseTo(roundTripInput.longitude, 6);
    expect(row.getCell(14).value).toBe(RESOURCE_STATUS_LABELS.pending_review);
    expect(row.getCell(15).value).toBe('Nhập từ tệp');
    expect(row.getCell(16).value).toBe('Nguồn Vòng Khép Kín 42');
    expect(row.getCell(17).value).toBe(roundTripInput.external_ref);
    expect(row.getCell(21).value).toBeInstanceOf(Date);

    // Compare imported attribute column
    const headers: string[] = [];
    expSheet.getRow(3).eachCell((c, colNum) => {
      headers[colNum] = String(c.value ?? '');
    });
    const xepHangCol = headers.findIndex((h) => h && /xếp hạng di tích/i.test(h));
    expect(xepHangCol).toBeGreaterThan(21);
    expect(row.getCell(xepHangCol).value).toBe('Có');
  });

  it('serializes updated_at in Vietnam wall-clock time (UTC+7) and interprets date-only updatedFrom/updatedTo as Vietnam calendar days', async () => {
    // Seed 3 resources with exact UTC timestamps straddling Vietnam midnight (17:00Z = 00:00 +07:00).
    // Use INSERT (not UPDATE) because trg_tourism_resources_updated_at overwrites updated_at on UPDATE.
    const createOne = async (name: string, utcIso: string) => {
      const ins = await pool.query<{ id: string; code: string }>(
        `INSERT INTO tourism_resources (
           village_id, resource_group, name, name_key, status,
           source_type, source_name, updated_at
         )
         VALUES ($1, 'tu_nhien', $2, lower($2), 'draft', 'manual', 'TZ_TEST_42', $3::timestamptz)
         RETURNING id, code`,
        [village1.id, name, utcIso],
      );
      const created = ins.rows[0];
      createdResourceIds.push(created.id);
      return created;
    };

    // 1) 2026-11-27T10:29:12Z == 27/11/2026 17:29:12 Vietnam (UTC+7)
    const midDayVn = await createOne('TZ_MIDDAY_VN_42', '2026-11-27T10:29:12Z');
    // 2) 2026-11-26T17:30:00Z == 27/11/2026 00:30:00 Vietnam (belongs to VN Nov 27, NOT Nov 26!)
    const earlyMorningVn27 = await createOne('TZ_EARLY_VN27_42', '2026-11-26T17:30:00Z');
    // 3) 2026-11-27T17:30:00Z == 28/11/2026 00:30:00 Vietnam (belongs to VN Nov 28, NOT Nov 27!)
    const earlyMorningVn28 = await createOne('TZ_EARLY_VN28_42', '2026-11-27T17:30:00Z');

    // Date-only filter for Vietnam calendar day 2026-11-27 (00:00:00..23:59:59.999 +07:00)
    const vn27Query = `?q=${encodeURIComponent('TZ_')}&updatedFrom=2026-11-27&updatedTo=2026-11-27`;
    const listVn27Res = await fetch(`${baseUrl}/api/admin/resources${vn27Query}`, {
      headers: authHeaders(),
    });
    expect(listVn27Res.status).toBe(200);
    const listVn27 = (await listVn27Res.json()) as { items: Array<{ code: string }>; total: number };
    const vn27Codes = listVn27.items.map((i) => i.code).sort();
    expect(vn27Codes).toEqual([midDayVn.code, earlyMorningVn27.code].sort());
    expect(vn27Codes).not.toContain(earlyMorningVn28.code);

    // Date-only updatedTo=2026-11-26 must EXCLUDE 2026-11-26T17:30:00Z (already Nov 27 in VN)
    const listVn26Res = await fetch(
      `${baseUrl}/api/admin/resources?q=${encodeURIComponent('TZ_')}&updatedTo=2026-11-26`,
      { headers: authHeaders() },
    );
    expect(listVn26Res.status).toBe(200);
    const listVn26 = (await listVn26Res.json()) as { items: Array<{ code: string }> };
    expect(listVn26.items.map((i) => i.code)).not.toContain(earlyMorningVn27.code);

    // Date-only updatedFrom=2026-11-28 must INCLUDE 2026-11-27T17:30:00Z (already Nov 28 in VN)
    const listVn28Res = await fetch(
      `${baseUrl}/api/admin/resources?q=${encodeURIComponent('TZ_')}&updatedFrom=2026-11-28&updatedTo=2026-11-28`,
      { headers: authHeaders() },
    );
    expect(listVn28Res.status).toBe(200);
    const listVn28 = (await listVn28Res.json()) as { items: Array<{ code: string }> };
    expect(listVn28.items.map((i) => i.code)).toEqual([earlyMorningVn28.code]);

    // Export for Vietnam calendar day 2026-11-27 and verify cell serializes 2026-11-27T10:29:12Z as 27/11/2026 17:29
    const { wb } = await downloadExportWorkbook(vn27Query);
    const sheet = wb.getWorksheet(EXPORT_SHEET_NAMES.RESOURCES)!;
    expect(sheet.rowCount).toBe(5); // 3 header rows + 2 matching rows

    let midDayCellDate: Date | null = null;
    sheet.eachRow((row, rowNum) => {
      if (rowNum <= 3) return;
      if (String(row.getCell(1).value) === midDayVn.code) {
        const val = row.getCell(21).value;
        expect(val).toBeInstanceOf(Date);
        midDayCellDate = val as Date;
        expect(row.getCell(21).numFmt).toBe('dd/mm/yyyy hh:mm');
        expect(row.getCell(14).value).toBe('Hồ sơ mới');
      }
    });
    expect(midDayCellDate).not.toBeNull();
    // Excel wall-clock date fields (read via UTC getters on ExcelJS Date) must equal 27/11/2026 17:29:12!
    expect(midDayCellDate!.getUTCFullYear()).toBe(2026);
    expect(midDayCellDate!.getUTCMonth()).toBe(10); // November (0-indexed)
    expect(midDayCellDate!.getUTCDate()).toBe(27);
    expect(midDayCellDate!.getUTCHours()).toBe(17);
    expect(midDayCellDate!.getUTCMinutes()).toBe(29);
  });
});
