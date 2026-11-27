import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';
import { env } from '../env.js';
import { EXPORT_SHEET_NAMES } from '../resourceExport/exportWorkbook.js';

const PERF_SOURCE_NAME = 'PERF_BENCHMARK_5000_SOURCE';

describe('Module 4.2/4.4 — Performance benchmarks (5,000 resources)', () => {
  let server: http.Server;
  let baseUrl: string;
  let adminKey: string;

  beforeAll(async () => {
    const app = createApp();
    server = await new Promise<http.Server>((resolve, reject) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    adminKey = env.adminImportKey!;

    const vRes = await pool.query<{ id: string }>(
      'SELECT id FROM villages WHERE slug IS NOT NULL ORDER BY created_at ASC LIMIT 2',
    );
    expect(vRes.rows.length).toBeGreaterThanOrEqual(1);
    const v1 = vRes.rows[0].id;
    const v2 = vRes.rows[1]?.id ?? v1;

    // Seed 5,000 tourism_resources rows + primary categories across branches in two bulk SQL statements
    await pool.query(
      `WITH inserted AS (
         INSERT INTO tourism_resources (
           village_id, resource_group, name, name_key, short_description,
           position_lat, position_lng, status, source_type, source_name, external_ref
         )
         SELECT
           CASE WHEN gs % 2 = 0 THEN $1::uuid ELSE $2::uuid END,
           CASE WHEN gs % 5 = 0 THEN 'tu_nhien' ELSE 'kien_truc' END,
           'Tài nguyên hiệu năng #' || gs,
           'tai nguyen hieu nang #' || gs,
           'Mô tả ngắn kiểm thử hiệu năng dòng ' || gs,
           20.800000 + (gs % 100) * 0.0001,
           105.800000 + (gs / 100) * 0.0001,
           CASE WHEN gs % 3 = 0 THEN 'verified' ELSE 'pending_review' END,
           'import',
           $3,
           'PERF-' || lpad(gs::text, 5, '0')
         FROM generate_series(1, 5000) AS gs
         RETURNING id, resource_group
       )
       INSERT INTO tourism_resource_category_assignments (resource_id, category_code, is_primary)
       SELECT
         id,
         CASE WHEN resource_group = 'tu_nhien' THEN '2.1' ELSE '1.1.1.1' END,
         true
       FROM inserted`,
      [v1, v2, PERF_SOURCE_NAME],
    );
  }, 60_000);

  afterAll(async () => {
    await pool.query('DELETE FROM tourism_resources WHERE source_name = $1', [PERF_SOURCE_NAME]);
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    await pool.end();
  }, 60_000);

  it(
    'lists 5,000 resources with recursive category branch filter in < 500 ms and exports 5,000 rows in < 15 s',
    async () => {
      const headers = { 'x-admin-key': adminKey };

      // Warm up planner/connection pool once before timing list
      const warmRes = await fetch(`${baseUrl}/api/admin/resources?page=1&pageSize=1`, { headers });
      expect(warmRes.status).toBe(200);

      // 1. List with branch filter `category=1.1` (matches 4,000 of the 5,000 seeded rows) < 500 ms
      const listStart = performance.now();
      const listRes = await fetch(
        `${baseUrl}/api/admin/resources?category=1.1&page=1&pageSize=20`,
        { headers },
      );
      const listBody = (await listRes.json()) as { items: unknown[]; total: number };
      const listElapsedMs = performance.now() - listStart;

      expect(listRes.status).toBe(200);
      expect(listBody.total).toBeGreaterThanOrEqual(4000);
      expect(listBody.items).toHaveLength(20);
      expect(listElapsedMs, `Branch-filtered list took ${listElapsedMs.toFixed(1)} ms`).toBeLessThan(
        500,
      );

      // 2. Export all 5,000 resources via streaming workbook writer < 15 s
      const exportStart = performance.now();
      const exportRes = await fetch(`${baseUrl}/api/admin/resource-exports.xlsx`, { headers });
      expect(exportRes.status).toBe(200);
      const buf = Buffer.from(await exportRes.arrayBuffer());
      const exportElapsedMs = performance.now() - exportStart;

      expect(buf.length).toBeGreaterThan(50_000);
      expect(exportElapsedMs, `Export 5,000 rows took ${exportElapsedMs.toFixed(1)} ms`).toBeLessThan(
        15_000,
      );

      // Verify workbook integrity (sheet count & 5,000+ data rows)
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as unknown as Parameters<typeof wb.xlsx.load>[0]);
      const dataSheet = wb.getWorksheet(EXPORT_SHEET_NAMES.RESOURCES)!;
      expect(dataSheet.rowCount).toBeGreaterThanOrEqual(5003); // 3 header rows + 5,000 data rows

      console.log(
        `[PERF] 5,000 resources: branch list=${listElapsedMs.toFixed(1)}ms (<500ms), export=${exportElapsedMs.toFixed(1)}ms (<15000ms), xlsx=${(buf.length / 1024).toFixed(0)}KB`,
      );
    },
    60_000,
  );
});
