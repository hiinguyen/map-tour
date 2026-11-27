import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';
import { env } from '../env.js';
import {
  buildFieldSpecsForTemplate,
  RESOURCE_GROUP_LABELS,
  SHEET_NAMES,
  TEMPLATE_VERSION,
} from '../resourceImport/fieldSpec.js';
import type { TemplateCatalogDto } from '../resourceImport/templateWorkbook.js';
import { ALL_RESOURCE_GROUPS } from '../resources/resourceTypes.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

describe('Module 4.2 — Dynamic Excel resource template API integration tests', () => {
  let server: http.Server;
  let baseUrl: string;
  let adminKey: string;

  function authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      'x-admin-key': adminKey,
      ...extra,
    };
  }

  async function downloadWorkbook(urlPath: string): Promise<{
    res: Response;
    wb: ExcelJS.Workbook;
  }> {
    const res = await fetch(`${baseUrl}${urlPath}`, { headers: authHeaders() });
    expect(res.status, `GET ${urlPath} should return 200`).toBe(200);
    expect(res.headers.get('content-type')).toBe(XLSX_MIME);
    const cd = res.headers.get('content-disposition') ?? '';
    expect(cd).toMatch(/^attachment; filename="[A-Za-z0-9._-]+"; filename\*=UTF-8''/);

    const buf = Buffer.from(await res.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as Parameters<typeof wb.xlsx.load>[0]);
    return { res, wb };
  }

  function readMetaMap(wb: ExcelJS.Workbook): Map<string, string> {
    const sheet = wb.getWorksheet(SHEET_NAMES.META);
    expect(sheet).toBeTruthy();
    const map = new Map<string, string>();
    sheet!.eachRow((row, rowNum) => {
      if (rowNum === 1) return;
      const k = String(row.getCell(1).value ?? '').trim();
      const v = String(row.getCell(2).value ?? '').trim();
      if (k) map.set(k, v);
    });
    return map;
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
  });

  afterAll(async () => {
    // Clean up any admin categories created during tests
    await pool.query('DELETE FROM tourism_resource_category_events');
    for (let lv = 6; lv >= 1; lv -= 1) {
      await pool.query(`DELETE FROM tourism_resource_categories WHERE origin = 'admin' AND level = $1`, [lv]);
    }
    await pool.query(
      `UPDATE tourism_resource_categories
          SET is_active = true, is_selectable = true, revision = 1
        WHERE origin = 'standard'`,
    );
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    await pool.end();
  });

  it('requires admin key (401) on all template routes', async () => {
    const routes = [
      '/api/admin/resource-templates',
      '/api/admin/resource-templates/general.xlsx',
      '/api/admin/resource-templates/group/kien_truc.xlsx',
      '/api/admin/resource-templates/category/1.1.1.1.xlsx',
      '/api/admin/resource-templates/sample.xlsx?rows=5',
    ];
    for (const r of routes) {
      const res = await fetch(`${baseUrl}${r}`);
      expect(res.status, `GET ${r} without key`).toBe(401);
    }
  });

  it('generates valid 5-sheet general and 6 group templates matching fieldSpec with data validations and no formulas', async () => {
    // Catalog lists general + 6 groups + all 36 seeded selectable leaves
    const catRes = await fetch(`${baseUrl}/api/admin/resource-templates`, {
      headers: authHeaders(),
    });
    expect(catRes.status).toBe(200);
    const catalog = (await catRes.json()) as TemplateCatalogDto;
    expect(catalog.templateVersion).toBe(TEMPLATE_VERSION);
    expect(catalog.groups).toHaveLength(6);
    expect(catalog.categories).toHaveLength(36);

    // Verify general template
    const { wb: genWb } = await downloadWorkbook('/api/admin/resource-templates/general.xlsx');
    expect(genWb.worksheets.map((w) => w.name)).toEqual([
      SHEET_NAMES.GUIDE,
      SHEET_NAMES.DATA,
      SHEET_NAMES.REFERENCE,
      SHEET_NAMES.FIELD_SPEC,
      SHEET_NAMES.META,
    ]);

    const genData = genWb.getWorksheet(SHEET_NAMES.DATA)!;
    const genSpecs = buildFieldSpecsForTemplate('general');
    const genRow1Keys = genSpecs.map((_, idx) => String(genData.getRow(1).getCell(idx + 1).value));
    expect(genRow1Keys).toEqual(genSpecs.map((s) => s.key));

    // Data validations present on village_slug (col C), resource_group (col D), primary_category (col E)
    expect(genData.getCell('C3').dataValidation?.type).toBe('list');
    expect(genData.getCell('D3').dataValidation?.type).toBe('list');
    expect(genData.getCell('E3').dataValidation?.type).toBe('list');

    const genMeta = readMetaMap(genWb);
    expect(genMeta.get('template_version')).toBe(TEMPLATE_VERSION);
    expect(genMeta.get('template_kind')).toBe('general');
    expect(genMeta.get('selectable_category_count')).toBe('36');
    expect(genMeta.get('timezone')).toBe('Giờ Việt Nam (UTC+7)');
    const genMetaSheet = genWb.getWorksheet(SHEET_NAMES.META)!;
    let genAtCell: ExcelJS.Cell | undefined;
    genMetaSheet.eachRow((row) => {
      if (String(row.getCell(1).value ?? '') === 'generated_at') {
        genAtCell = row.getCell(2);
      }
    });
    expect(genAtCell?.value).toBeInstanceOf(Date);
    expect(genAtCell?.numFmt).toBe('dd/mm/yyyy hh:mm');

    // Verify all 6 group templates
    for (const group of ALL_RESOURCE_GROUPS) {
      const { wb } = await downloadWorkbook(`/api/admin/resource-templates/group/${group}.xlsx`);
      expect(wb.worksheets.map((w) => w.name)).toEqual([
        SHEET_NAMES.GUIDE,
        SHEET_NAMES.DATA,
        SHEET_NAMES.REFERENCE,
        SHEET_NAMES.FIELD_SPEC,
        SHEET_NAMES.META,
      ]);

      const dataSheet = wb.getWorksheet(SHEET_NAMES.DATA)!;
      const expectedSpecs = buildFieldSpecsForTemplate('group', group);
      const actualKeys = expectedSpecs.map((_, idx) =>
        String(dataSheet.getRow(1).getCell(idx + 1).value),
      );
      expect(actualKeys).toEqual(expectedSpecs.map((s) => s.key));

      // Verify zero formula cells across all sheets
      for (const ws of wb.worksheets) {
        ws.eachRow((row) => {
          row.eachCell((cell) => {
            expect(cell.formula).toBeFalsy();
          });
        });
      }

      const meta = readMetaMap(wb);
      expect(meta.get('template_kind')).toBe('group');
      expect(meta.get('group')).toBe(group);

      // Addendum check: user-facing sheets contain Vietnamese labels, not internal jargon or machine keys in titles
      const guideTitle = String(wb.getWorksheet(SHEET_NAMES.GUIDE)!.getCell('A1').value ?? '');
      expect(guideTitle).toContain(RESOURCE_GROUP_LABELS[group].toUpperCase());
      expect(guideTitle).not.toContain(`(${group})`);

      const guideAndSpecText: string[] = [];
      for (const sheetName of [SHEET_NAMES.GUIDE, SHEET_NAMES.FIELD_SPEC]) {
        wb.getWorksheet(sheetName)!.eachRow((row) => {
          row.eachCell((cell) => {
            if (typeof cell.value === 'string') guideAndSpecText.push(cell.value);
          });
        });
      }
      const combinedUserText = guideAndSpecText.join('\n');
      expect(combinedUserText).toContain('Chờ kiểm tra');
      expect(combinedUserText).not.toContain('pending_review');
      expect(combinedUserText).not.toContain('(A-3)');
      expect(combinedUserText).not.toContain('(A-11)');
      expect(combinedUserText).not.toContain('Module 4.2');
      expect(combinedUserText).not.toContain('Chung (4.4)');
    }
  });

  it('generates category templates for EVERY seeded leaf (36) + admin-added leaf, and rejects parent/inactive leaves with 409', async () => {
    const catRes = await fetch(`${baseUrl}/api/admin/resource-templates`, {
      headers: authHeaders(),
    });
    const catalog = (await catRes.json()) as TemplateCatalogDto;
    expect(catalog.categories).toHaveLength(36);

    // Every single one of the 36 seeded selectable leaves downloads a valid workbook!
    for (const cat of catalog.categories) {
      const { wb } = await downloadWorkbook(
        `/api/admin/resource-templates/category/${cat.code}.xlsx`,
      );
      expect(wb.worksheets).toHaveLength(5);
      const meta = readMetaMap(wb);
      expect(meta.get('template_kind')).toBe('category');
      expect(meta.get('category_code')).toBe(cat.code);
      expect(meta.get('group')).toBe(cat.derivedGroup);
    }

    // Add a custom admin leaf under 1.2.3 via Module 4.3 API and verify its template works dynamically
    const createAdminCat = await fetch(`${baseUrl}/api/admin/resource-categories`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        code: '1.2.3.9',
        parentCode: '1.2.3',
        name: 'Nghề dệt chiếu truyền thống',
        sortOrder: 9,
      }),
    });
    expect(createAdminCat.status).toBe(201);

    const { wb: adminLeafWb } = await downloadWorkbook(
      '/api/admin/resource-templates/category/1.2.3.9.xlsx',
    );
    const adminMeta = readMetaMap(adminLeafWb);
    expect(adminMeta.get('category_code')).toBe('1.2.3.9');
    expect(adminMeta.get('group')).toBe('phi_vat_the');

    // ?group= override works
    const { wb: overrideWb } = await downloadWorkbook(
      '/api/admin/resource-templates/category/1.2.3.9.xlsx?group=san_pham',
    );
    expect(readMetaMap(overrideWb).get('group')).toBe('san_pham');

    // Parent category -> 409 category_not_selectable
    const parentRes = await fetch(`${baseUrl}/api/admin/resource-templates/category/1.1.xlsx`, {
      headers: authHeaders(),
    });
    expect(parentRes.status).toBe(409);
    expect(((await parentRes.json()) as { code?: string }).code).toBe('category_not_selectable');

    // Deactivate 1.2.3.9 -> 409 category_not_selectable
    const deactRes = await fetch(`${baseUrl}/api/admin/resource-categories/1.2.3.9/deactivate`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ revision: 1 }),
    });
    expect(deactRes.status).toBe(200);

    const inactiveLeafRes = await fetch(
      `${baseUrl}/api/admin/resource-templates/category/1.2.3.9.xlsx`,
      { headers: authHeaders() },
    );
    expect(inactiveLeafRes.status).toBe(409);
    expect(((await inactiveLeafRes.json()) as { code?: string }).code).toBe(
      'category_not_selectable',
    );

    // Unknown category -> 404
    const unknownRes = await fetch(`${baseUrl}/api/admin/resource-templates/category/9.9.9.xlsx`, {
      headers: authHeaders(),
    });
    expect(unknownRes.status).toBe(404);
  });

  it('generates sample.xlsx with N synthetic rows using real village slugs and [Mẫu] prefix', async () => {
    const villagesRes = await pool.query<{ slug: string }>(
      'SELECT slug FROM villages WHERE slug IS NOT NULL',
    );
    const realSlugs = new Set(villagesRes.rows.map((r) => r.slug));

    const { wb } = await downloadWorkbook(
      '/api/admin/resource-templates/sample.xlsx?rows=6&group=kien_truc',
    );
    const dataSheet = wb.getWorksheet(SHEET_NAMES.DATA)!;
    expect(dataSheet.rowCount).toBe(8); // rows 1+2 headers + 6 sample rows

    for (let r = 3; r <= 8; r += 1) {
      const name = String(dataSheet.getRow(r).getCell(2).value ?? '');
      const slug = String(dataSheet.getRow(r).getCell(3).value ?? '');
      const group = String(dataSheet.getRow(r).getCell(4).value ?? '');
      expect(name.startsWith('[Mẫu]')).toBe(true);
      expect(realSlugs.has(slug)).toBe(true);
      expect(group).toBe('kien_truc');
    }

    // Invalid rows param -> 400
    const badRows = await fetch(`${baseUrl}/api/admin/resource-templates/sample.xlsx?rows=999`, {
      headers: authHeaders(),
    });
    expect(badRows.status).toBe(400);
  });
});
