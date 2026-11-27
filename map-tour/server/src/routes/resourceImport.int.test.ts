import crypto from 'node:crypto';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';
import { env } from '../env.js';
import { SHEET_NAMES } from '../resourceImport/fieldSpec.js';
import {
  commitImportBatch,
  type CommitImportResultDto,
  type ImportBatchDto,
  type ImportRowDto,
  type PreviewImportResultDto,
} from '../resourceImport/importService.js';

describe('Module 4.2 — Resource Import (xlsx/xml/json) end-to-end integration tests', () => {
  let server: http.Server;
  let baseUrl: string;
  let adminKey: string;
  let village1: { id: string; slug: string; name: string };
  let village2: { id: string; slug: string; name: string };
  const createdResourceIds: string[] = [];
  const createdBatchIds: string[] = [];

  function authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      'x-admin-key': adminKey,
      ...extra,
    };
  }

  async function uploadImportFile(
    buffer: Buffer,
    filename: string,
    sourceName: string,
    extraHeaders?: Record<string, string>,
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buffer)]), filename);
    form.append('sourceName', sourceName);
    const res = await fetch(`${baseUrl}/api/admin/resource-imports`, {
      method: 'POST',
      headers: authHeaders(extraHeaders),
      body: form,
    });
    return { status: res.status, data: (await res.json()) as Record<string, unknown> };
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
      await pool.query(
        'DELETE FROM tourism_resources WHERE import_batch_id = ANY($1::uuid[])',
        [createdBatchIds],
      );
      await pool.query('DELETE FROM resource_import_batches WHERE id = ANY($1::uuid[])', [
        createdBatchIds,
      ]);
    }
    if (createdResourceIds.length > 0) {
      await pool.query('DELETE FROM tourism_resources WHERE id = ANY($1::uuid[])', [
        createdResourceIds,
      ]);
    }
    await pool.query(
      `UPDATE tourism_resource_categories
          SET is_active = true, is_selectable = true, revision = 1
        WHERE origin = 'standard'`,
    );
    await pool.query('DELETE FROM tourism_resource_category_events');

    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    await pool.end();
  });

  it('requires x-admin-key (401) on every import route', async () => {
    const dummyId = crypto.randomUUID();
    const routes: Array<[string, string]> = [
      ['POST', '/api/admin/resource-imports'],
      ['GET', '/api/admin/resource-imports'],
      ['GET', `/api/admin/resource-imports/${dummyId}`],
      ['POST', `/api/admin/resource-imports/${dummyId}/commit`],
      ['POST', `/api/admin/resource-imports/${dummyId}/cancel`],
    ];
    for (const [method, urlPath] of routes) {
      const res = await fetch(`${baseUrl}${urlPath}`, { method });
      expect(res.status, `${method} ${urlPath}`).toBe(401);
    }
  });

  it('completes full Excel round-trip (template -> fill -> preview -> commit -> re-upload already_imported) and never overwrites existing resources', async () => {
    // 1. Seed an existing resource to test duplicate_suspect & non-overwrite guarantee
    const existingRes = await fetch(`${baseUrl}/api/admin/resources`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        villageId: village1.id,
        resourceGroup: 'kien_truc',
        name: 'Đình Cổ Hiện Có 42',
        shortDescription: 'Bản gốc không bao giờ bị ghi đè',
        positionLat: 20.826,
        positionLng: 105.811,
      }),
    });
    expect(existingRes.status).toBe(201);
    const existing = (await existingRes.json()) as { id: string };
    createdResourceIds.push(existing.id);
    const existingSnapshotBefore = (
      await pool.query('SELECT * FROM tourism_resources WHERE id = $1', [existing.id])
    ).rows[0];

    // Temporarily deactivate leaf 1.1.1.4 to test inactive-category rejection during import
    const catListRes = await fetch(`${baseUrl}/api/admin/resource-categories`, {
      headers: authHeaders(),
    });
    const catList = (await catListRes.json()) as {
      categories: Array<{ code: string; revision: number }>;
    };
    const node1114 = catList.categories.find((c) => c.code === '1.1.1.4')!;
    const deact = await fetch(`${baseUrl}/api/admin/resource-categories/1.1.1.4/deactivate`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ revision: node1114.revision }),
    });
    expect(deact.status).toBe(200);
    const deactBody = (await deact.json()) as { category: { revision: number } };

    try {
      // 2. Download real kien_truc template via HTTP
      const tplRes = await fetch(`${baseUrl}/api/admin/resource-templates/group/kien_truc.xlsx`, {
        headers: authHeaders(),
      });
      expect(tplRes.status).toBe(200);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(
        Buffer.from(await tplRes.arrayBuffer()) as unknown as Parameters<typeof wb.xlsx.load>[0],
      );

      const ws = wb.getWorksheet(SHEET_NAMES.DATA)!;
      const colIndexByKey = new Map<string, number>();
      ws.getRow(1).eachCell((cell, colNum) => {
        colIndexByKey.set(String(cell.value), colNum);
      });

      const writeDataRow = (rowNum: number, values: Record<string, string | number>) => {
        const row = ws.getRow(rowNum);
        for (const [key, val] of Object.entries(values)) {
          const colNum = colIndexByKey.get(key);
          expect(colNum, `Column ${key} must exist in kien_truc template`).toBeDefined();
          row.getCell(colNum!).value = val;
        }
      };

      // Row 3: valid new resource with attr + secondary category + https evidence URL
      writeDataRow(3, {
        external_ref: 'RT-001',
        name: 'Nhà Cổ Đường Làng Nhập Mới',
        village_slug: village1.slug,
        resource_group: 'kien_truc',
        primary_category: '1.1.1.2',
        secondary_categories: '1.1.1.3',
        short_description: 'Nhà cổ năm gian bằng gỗ lim.',
        latitude: 20.8285,
        longitude: 105.8145,
        evidence_note: 'Biên bản khảo sát 2026',
        evidence_urls: 'https://example.gov.vn/nha-co-rt001',
        'attr.co_xep_hang_di_tich': 'Có',
      });

      // Row 4: error row (bad village + bad coords + non-https URL)
      writeDataRow(4, {
        external_ref: 'RT-ERR',
        name: 'Tài nguyên lỗi nhiều cột',
        village_slug: 'lang-khong-ton-tai',
        resource_group: 'kien_truc',
        primary_category: '1.1.1.1',
        latitude: 95.5,
        longitude: 105.8,
        evidence_urls: 'http://insecure.example.com/file',
      });

      // Row 5: duplicate_suspect of existing resource (same village + normalized name)
      writeDataRow(5, {
        external_ref: 'RT-DUP',
        name: '  dinh co hien co 42  ',
        village_slug: village1.name, // also exercises unique Vietnamese village name resolution!
        resource_group: 'kien_truc',
        primary_category: '1.1.1.1',
        short_description: 'Cố ghi đè mô tả bản gốc (phải tạo mới chứ không ghi đè)',
      });

      // Row 6: in-file duplicate of Row 3 (`external_ref` + name) -> error `duplicate_in_file`
      writeDataRow(6, {
        external_ref: 'RT-001',
        name: 'Nhà Cổ Đường Làng Nhập Mới',
        village_slug: village1.slug,
        resource_group: 'kien_truc',
        primary_category: '1.1.1.2',
      });

      // Row 7: valid resource with coordinates OUTSIDE Red River Delta bbox -> needs_review
      writeDataRow(7, {
        external_ref: 'RT-OOB',
        name: 'Đình Ngoài Khung ĐBSH',
        village_slug: village2.slug,
        resource_group: 'kien_truc',
        primary_category: '1.1.1.1',
        latitude: 16.0544,
        longitude: 108.2022,
      });

      // Row 8: deactivated leaf category 1.1.1.4 -> error category_not_selectable
      writeDataRow(8, {
        external_ref: 'RT-INACT',
        name: 'Xưởng Danh Mục Ngừng Dùng',
        village_slug: village1.slug,
        resource_group: 'kien_truc',
        primary_category: '1.1.1.4',
      });

      // Row 9: parent category 1.1 -> error
      writeDataRow(9, {
        external_ref: 'RT-PARENT',
        name: 'Mục Cha Bị Từ Chối',
        village_slug: village1.slug,
        resource_group: 'kien_truc',
        primary_category: '1.1',
      });

      const filledBuf = Buffer.from(await wb.xlsx.writeBuffer());

      // 3. Preview upload
      const previewRes = await uploadImportFile(
        filledBuf,
        'roundtrip.xlsx',
        'Sở VHTTDL Hà Nội — RT',
        { 'x-request-id': 'req-rt-preview' },
      );
      expect(previewRes.status).toBe(201);
      const preview = previewRes.data as unknown as PreviewImportResultDto;
      createdBatchIds.push(preview.batch.id);

      expect(preview.batch.format).toBe('xlsx');
      expect(preview.batch.status).toBe('previewed');
      expect(preview.batch.templateKind).toBe('group');
      expect(preview.batch.templateGroup).toBe('kien_truc');
      expect(preview.batch.fileSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(preview.rows).toHaveLength(7);

      const byRow = new Map<number, ImportRowDto>(preview.rows.map((r) => [r.rowNo, r]));
      expect(byRow.get(3)?.outcome).toBe('new');
      expect(byRow.get(4)?.outcome).toBe('error');
      expect(byRow.get(4)?.errors.some((e) => e.code === 'village_not_found')).toBe(true);
      expect(byRow.get(4)?.errors.some((e) => e.code === 'invalid_coordinates')).toBe(true);
      expect(byRow.get(4)?.errors.some((e) => e.code === 'invalid_url')).toBe(true);
      expect(byRow.get(5)?.outcome).toBe('duplicate_suspect');
      expect(byRow.get(5)?.duplicateOf).toContain(existing.id);
      expect(byRow.get(6)?.outcome).toBe('error');
      expect(byRow.get(6)?.errors.some((e) => e.code === 'duplicate_in_file')).toBe(true);
      expect(byRow.get(7)?.outcome).toBe('needs_review');
      expect(byRow.get(7)?.warnings.some((w) => w.code === 'outside_drh_bounds')).toBe(true);
      expect(byRow.get(8)?.outcome).toBe('error');
      expect(byRow.get(8)?.errors.some((e) => e.code === 'category_not_selectable')).toBe(true);
      expect(byRow.get(9)?.outcome).toBe('error');

      // 4. Commit accepting duplicate row 5 and needs_review row 7
      const commitRes = await fetch(
        `${baseUrl}/api/admin/resource-imports/${preview.batch.id}/commit`,
        {
          method: 'POST',
          headers: authHeaders({
            'Content-Type': 'application/json',
            'x-request-id': 'req-rt-commit',
          }),
          body: JSON.stringify({ acceptDuplicates: [5], acceptReview: [7] }),
        },
      );
      expect(commitRes.status).toBe(200);
      const committed = (await commitRes.json()) as CommitImportResultDto;
      expect(committed.batch.status).toBe('committed');
      expect(committed.summary).toEqual({ total: 7, imported: 3, skipped: 4 });

      const committedByRow = new Map(committed.rows.map((r) => [r.rowNo, r]));
      const row3ResId = committedByRow.get(3)!.resourceId!;
      const row5ResId = committedByRow.get(5)!.resourceId!;
      const row7ResId = committedByRow.get(7)!.resourceId!;
      expect(row3ResId).toBeTruthy();
      expect(row5ResId).toBeTruthy();
      expect(row5ResId).not.toBe(existing.id); // Created NEW, never updated existing!
      expect(row7ResId).toBeTruthy();

      // Verify existing resource row is 100% UNCHANGED!
      const existingSnapshotAfter = (
        await pool.query('SELECT * FROM tourism_resources WHERE id = $1', [existing.id])
      ).rows[0];
      expect(existingSnapshotAfter).toEqual(existingSnapshotBefore);

      // Verify provenance, status, attributes, categories, and 'imported' event on created resource
      const detailRes = await fetch(`${baseUrl}/api/admin/resources/${row3ResId}`, {
        headers: authHeaders(),
      });
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as {
        status: string;
        sourceType: string;
        sourceName: string;
        externalRef: string;
        importBatchId: string;
        attributes: Record<string, unknown>;
        categories: { primary: { code: string } | null; secondary: Array<{ code: string }> };
      };
      expect(detail.status).toBe('pending_review');
      expect(detail.sourceType).toBe('import');
      expect(detail.sourceName).toBe('Sở VHTTDL Hà Nội — RT');
      expect(detail.externalRef).toBe('RT-001');
      expect(detail.importBatchId).toBe(preview.batch.id);
      expect(detail.attributes).toEqual({ co_xep_hang_di_tich: true });
      expect(detail.categories.primary?.code).toBe('1.1.1.2');
      expect(detail.categories.secondary.map((c) => c.code)).toEqual(['1.1.1.3']);

      const eventsRes = await fetch(`${baseUrl}/api/admin/resources/${row3ResId}/events`, {
        headers: authHeaders(),
      });
      const eventsBody = (await eventsRes.json()) as {
        events: Array<{ action: string; requestId: string }>;
      };
      expect(eventsBody.events).toHaveLength(1);
      expect(eventsBody.events[0].action).toBe('imported');
      expect(eventsBody.events[0].requestId).toBe('req-rt-commit');

      // Second commit on already committed batch -> 409 batch_not_previewable
      const secondCommit = await fetch(
        `${baseUrl}/api/admin/resource-imports/${preview.batch.id}/commit`,
        {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({}),
        },
      );
      expect(secondCommit.status).toBe(409);
      expect(((await secondCommit.json()) as { code?: string }).code).toBe('batch_not_previewable');

      // 5. Re-upload EXACT SAME file -> rows 3, 5, 7 are now `already_imported`, commit imports 0!
      const reuploadRes = await uploadImportFile(
        filledBuf,
        'roundtrip.xlsx',
        'Sở VHTTDL Hà Nội — RT',
      );
      expect(reuploadRes.status).toBe(201);
      const reupload = reuploadRes.data as unknown as PreviewImportResultDto;
      createdBatchIds.push(reupload.batch.id);
      const reByRow = new Map(reupload.rows.map((r) => [r.rowNo, r]));
      expect(reByRow.get(3)?.outcome).toBe('already_imported');
      expect(reByRow.get(5)?.outcome).toBe('already_imported');
      expect(reByRow.get(7)?.outcome).toBe('already_imported');

      const recommitRes = await fetch(
        `${baseUrl}/api/admin/resource-imports/${reupload.batch.id}/commit`,
        {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ acceptDuplicates: [3, 5, 7], acceptReview: [7] }),
        },
      );
      expect(recommitRes.status).toBe(200);
      const recommitted = (await recommitRes.json()) as CommitImportResultDto;
      expect(recommitted.summary.imported).toBe(0);
    } finally {
      await fetch(`${baseUrl}/api/admin/resource-categories/1.1.1.4/reactivate`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ revision: deactBody.category.revision }),
      });
    }
  });

  it('imports equivalent XML and JSON payloads identically and lists batch logs', async () => {
    const jsonPayload = {
      templateVersion: 'TR-1',
      resources: [
        {
          external_ref: 'JSON-001',
          name: 'Cổng Làng Nhập Từ JSON',
          village_slug: village1.slug,
          resource_group: 'kien_truc',
          primary_category: '1.1.1.3',
          latitude: 20.8311,
          longitude: 105.8161,
          attributes: { co_xep_hang_di_tich: false },
        },
      ],
    };

    const jsonPrev = await uploadImportFile(
      Buffer.from(JSON.stringify(jsonPayload)),
      'resources.json',
      'Hệ thống ngoài JSON',
    );
    expect(jsonPrev.status).toBe(201);
    const jsonBatch = (jsonPrev.data as unknown as PreviewImportResultDto).batch;
    createdBatchIds.push(jsonBatch.id);
    expect(jsonBatch.format).toBe('json');

    const jsonCommit = await fetch(`${baseUrl}/api/admin/resource-imports/${jsonBatch.id}/commit`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    expect(jsonCommit.status).toBe(200);
    expect(((await jsonCommit.json()) as CommitImportResultDto).summary.imported).toBe(1);

    const xmlPayload = `<?xml version="1.0" encoding="UTF-8"?>
<resources version="TR-1">
  <resource>
    <external_ref>XML-001</external_ref>
    <name>Cổng Làng Nhập Từ XML</name>
    <village_slug>${village2.slug}</village_slug>
    <resource_group>kien_truc</resource_group>
    <primary_category>1.1.1.3</primary_category>
    <latitude>20.8321</latitude>
    <longitude>105.8171</longitude>
    <attributes>
      <co_xep_hang_di_tich>Có</co_xep_hang_di_tich>
    </attributes>
  </resource>
</resources>`;

    const xmlPrev = await uploadImportFile(
      Buffer.from(xmlPayload),
      'resources.xml',
      'Hệ thống ngoài XML',
    );
    expect(xmlPrev.status).toBe(201);
    const xmlBatch = (xmlPrev.data as unknown as PreviewImportResultDto).batch;
    createdBatchIds.push(xmlBatch.id);
    expect(xmlBatch.format).toBe('xml');

    const xmlCommit = await fetch(`${baseUrl}/api/admin/resource-imports/${xmlBatch.id}/commit`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    expect(xmlCommit.status).toBe(200);
    expect(((await xmlCommit.json()) as CommitImportResultDto).summary.imported).toBe(1);

    // List and get batch endpoints
    const listRes = await fetch(`${baseUrl}/api/admin/resource-imports?page=1&pageSize=10`, {
      headers: authHeaders(),
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: ImportBatchDto[]; total: number };
    expect(listBody.total).toBeGreaterThanOrEqual(2);
    expect(listBody.items.some((b) => b.id === xmlBatch.id)).toBe(true);

    const detailRes = await fetch(`${baseUrl}/api/admin/resource-imports/${xmlBatch.id}`, {
      headers: authHeaders(),
    });
    expect(detailRes.status).toBe(200);
  });

  it('enforces 24h batch expiry, cancel workflow, and transactional atomicity on mid-commit failure', async () => {
    // 1. Batch expiry (>24h -> 409 batch_expired)
    const expPrev = await uploadImportFile(
      Buffer.from(
        JSON.stringify([
          {
            external_ref: 'EXP-001',
            name: 'Lô hết hạn',
            village_slug: village1.slug,
            resource_group: 'tu_nhien',
            primary_category: '2.1',
          },
        ]),
      ),
      'expired.json',
      'Nguồn hết hạn',
    );
    expect(expPrev.status).toBe(201);
    const expBatchId = (expPrev.data as unknown as PreviewImportResultDto).batch.id;
    createdBatchIds.push(expBatchId);

    await pool.query(
      `UPDATE resource_import_batches SET created_at = now() - interval '25 hours' WHERE id = $1`,
      [expBatchId],
    );

    const expCommit = await fetch(`${baseUrl}/api/admin/resource-imports/${expBatchId}/commit`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    expect(expCommit.status).toBe(409);
    expect(((await expCommit.json()) as { code?: string }).code).toBe('batch_expired');

    // 2. Cancel workflow
    const cancelPrev = await uploadImportFile(
      Buffer.from(
        JSON.stringify([
          {
            external_ref: 'CAN-001',
            name: 'Lô huỷ',
            village_slug: village1.slug,
            resource_group: 'tu_nhien',
            primary_category: '2.1',
          },
        ]),
      ),
      'cancel.json',
      'Nguồn huỷ',
    );
    const cancelBatchId = (cancelPrev.data as unknown as PreviewImportResultDto).batch.id;
    createdBatchIds.push(cancelBatchId);

    const cancelRes = await fetch(`${baseUrl}/api/admin/resource-imports/${cancelBatchId}/cancel`, {
      method: 'POST',
      headers: authHeaders(),
    });
    expect(cancelRes.status).toBe(200);
    expect(((await cancelRes.json()) as { batch: ImportBatchDto }).batch.status).toBe('cancelled');

    // 3. Atomicity: inject failure after row 1 of a 2-row commit -> ZERO rows created!
    const atomicPrev = await uploadImportFile(
      Buffer.from(
        JSON.stringify([
          {
            external_ref: 'ATOM-001',
            name: 'Dòng nguyên tử 1',
            village_slug: village1.slug,
            resource_group: 'tu_nhien',
            primary_category: '2.1',
          },
          {
            external_ref: 'ATOM-002',
            name: 'Dòng nguyên tử 2',
            village_slug: village2.slug,
            resource_group: 'tu_nhien',
            primary_category: '2.2',
          },
        ]),
      ),
      'atomic.json',
      'Nguồn kiểm thử nguyên tử',
    );
    expect(atomicPrev.status).toBe(201);
    const atomicBatchId = (atomicPrev.data as unknown as PreviewImportResultDto).batch.id;
    createdBatchIds.push(atomicBatchId);

    await expect(
      commitImportBatch(pool, atomicBatchId, {}, 'req-atomic', {
        afterRowInserted: (rowNo) => {
          if (rowNo === 1) {
            throw new Error('Injected mid-commit failure');
          }
        },
      }),
    ).rejects.toThrow('Injected mid-commit failure');

    // Verify zero tourism_resources rows created for this batch & batch still previewed
    const createdByAtomic = await pool.query(
      'SELECT id FROM tourism_resources WHERE import_batch_id = $1',
      [atomicBatchId],
    );
    expect(createdByAtomic.rowCount).toBe(0);
    const batchAfterFail = await pool.query<{ status: string }>(
      'SELECT status FROM resource_import_batches WHERE id = $1',
      [atomicBatchId],
    );
    expect(batchAfterFail.rows[0].status).toBe('previewed');
  });
});
