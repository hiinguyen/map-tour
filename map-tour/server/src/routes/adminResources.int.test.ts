import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';
import { env } from '../env.js';
import { buildResourceMediaFilePath } from '../resources/resourceMedia.js';
import type {
  DuplicateWarningDto,
  ListResourcesResultDto,
  ListUnregisteredResultDto,
  ResourceDetailDto,
  ResourceEventDto,
} from '../resources/resourceTypes.js';

// Minimal valid magic-byte payloads
const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const VALID_WEBP_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);
const VALID_PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'ascii');

describe('Module 4.4 — Admin Tourism Resources Registry API integration tests', () => {
  let server: http.Server;
  let baseUrl: string;
  let adminKey: string;
  let village1: { id: string; slug: string; name: string };
  let village2: { id: string; slug: string; name: string };
  const createdResourceIds: string[] = [];
  const createdSurveyIds: string[] = [];
  const uploadedFilesToClean: string[] = [];

  function authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      'x-admin-key': adminKey,
      ...extra,
    };
  }

  async function apiJson<T>(
    method: string,
    urlPath: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<{ status: number; data: T }> {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: authHeaders({
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders,
      }),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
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
    expect(adminKey).toBeTruthy();

    const villagesRes = await pool.query<{ id: string; slug: string; name: string }>(
      'SELECT id, slug, name FROM villages ORDER BY created_at ASC LIMIT 2',
    );
    expect(villagesRes.rows.length).toBeGreaterThanOrEqual(2);
    village1 = villagesRes.rows[0];
    village2 = villagesRes.rows[1];
  });

  afterAll(async () => {
    // Clean up resources (cascades assignments, survey links, events) and resource media
    if (createdResourceIds.length > 0) {
      await pool.query(
        `DELETE FROM media WHERE owner_entity_type = 'tourism_resources' AND owner_entity_id = ANY($1::uuid[])`,
        [createdResourceIds],
      );
      await pool.query('DELETE FROM tourism_resources WHERE id = ANY($1::uuid[])', [
        createdResourceIds,
      ]);
    }
    if (createdSurveyIds.length > 0) {
      await pool.query('DELETE FROM survey_records WHERE id = ANY($1::uuid[])', [createdSurveyIds]);
    }
    // Restore any category deactivated during tests
    await pool.query(
      `UPDATE tourism_resource_categories
          SET is_active = true, is_selectable = true, revision = 1
        WHERE origin = 'standard'`,
    );
    await pool.query('DELETE FROM tourism_resource_category_events');

    for (const filePath of uploadedFilesToClean) {
      await fs.unlink(filePath).catch(() => undefined);
    }

    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    await pool.end();
  });

  it('requires x-admin-key (401) on every route and does not expose DELETE /api/admin/resources/:id', async () => {
    const dummyId = crypto.randomUUID();
    const dummySubId = crypto.randomUUID();
    const endpoints: Array<[string, string]> = [
      ['GET', '/api/admin/resources'],
      ['GET', '/api/admin/resources/unregistered'],
      ['GET', '/api/admin/resources/duplicates?name=test'],
      ['POST', '/api/admin/resources'],
      ['POST', '/api/admin/resources/register'],
      ['GET', `/api/admin/resources/${dummyId}`],
      ['PATCH', `/api/admin/resources/${dummyId}`],
      ['POST', `/api/admin/resources/${dummyId}/status`],
      ['PUT', `/api/admin/resources/${dummyId}/categories`],
      ['POST', `/api/admin/resources/${dummyId}/surveys`],
      ['DELETE', `/api/admin/resources/${dummyId}/surveys/${dummySubId}`],
      ['POST', `/api/admin/resources/${dummyId}/media`],
      ['GET', `/api/admin/resources/${dummyId}/media/${dummySubId}/file`],
      ['DELETE', `/api/admin/resources/${dummyId}/media/${dummySubId}`],
      ['PUT', `/api/admin/resources/${dummyId}/cover`],
      ['GET', `/api/admin/resources/${dummyId}/events`],
    ];

    for (const [method, urlPath] of endpoints) {
      const res = await fetch(`${baseUrl}${urlPath}`, { method });
      expect(res.status, `${method} ${urlPath} must return 401 without admin key`).toBe(401);
    }

    // No DELETE on a resource itself
    const delRes = await fetch(`${baseUrl}/api/admin/resources/${dummyId}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    expect(delRes.status).toBe(404);
  });

  it('registers all 5 seeded entity types, enforces single registration (409), derives groups, and preserves entity rows untouched', async () => {
    // 1. Seeded site with obvious category ('Di tích tín ngưỡng' -> kien_truc) + site with ambiguous category ('Giao thông')
    const obviousSite = (
      await pool.query<{ id: string; name: string; position_lat: number; position_lng: number; short_description: string | null }>(
        `SELECT id, name, position_lat, position_lng, short_description
           FROM sites
          WHERE category = 'Di tích tín ngưỡng' AND village_id = $1
          ORDER BY name ASC LIMIT 1`,
        [village1.id],
      )
    ).rows[0];
    expect(obviousSite).toBeTruthy();

    const ambiguousSite = (
      await pool.query<{ id: string; name: string }>(
        `SELECT id, name FROM sites WHERE category = 'Giao thông' LIMIT 1`,
      )
    ).rows[0];
    expect(ambiguousSite).toBeTruthy();

    const hb = (
      await pool.query<Record<string, unknown>>(
        `SELECT * FROM heritage_buildings WHERE village_id = $1 ORDER BY name ASC LIMIT 1`,
        [village1.id],
      )
    ).rows[0];
    expect(hb).toBeTruthy();

    const dai = (
      await pool.query<Record<string, unknown>>(
        `SELECT dai.*
           FROM decorative_art_items dai
           JOIN heritage_buildings hb ON hb.id = dai.building_id
          WHERE hb.village_id = $1
          ORDER BY dai.id ASC LIMIT 1`,
        [village2.id],
      )
    ).rows[0];
    expect(dai).toBeTruthy();

    const ihi = (
      await pool.query<Record<string, unknown>>(
        `SELECT * FROM intangible_heritage_items WHERE village_id = $1 ORDER BY name ASC LIMIT 1`,
        [village1.id],
      )
    ).rows[0];
    expect(ihi).toBeTruthy();

    const cp = (
      await pool.query<Record<string, unknown>>(
        `SELECT * FROM craft_products ORDER BY name ASC LIMIT 1`,
      )
    ).rows[0];
    expect(cp).toBeTruthy();

    // 404 entity_not_found
    const notFound = await apiJson<{ code?: string }>('POST', '/api/admin/resources/register', {
      entityType: 'site',
      entityId: crypto.randomUUID(),
    });
    expect(notFound.status).toBe(404);
    expect(notFound.data.code).toBe('entity_not_found');

    // Ambiguous site without resourceGroup -> 400 resource_group_required
    const ambigErr = await apiJson<{ code?: string }>('POST', '/api/admin/resources/register', {
      entityType: 'site',
      entityId: ambiguousSite.id,
    });
    expect(ambigErr.status).toBe(400);
    expect(ambigErr.data.code).toBe('resource_group_required');

    // Snapshot site row before registering & overriding
    const siteSnapshotBefore = (
      await pool.query('SELECT * FROM sites WHERE id = $1', [obviousSite.id])
    ).rows[0];

    // Register all 5 entity types
    const regSite = await apiJson<ResourceDetailDto>(
      'POST',
      '/api/admin/resources/register',
      { entityType: 'site', entityId: obviousSite.id },
      { 'x-request-id': 'req-reg-site' },
    );
    expect(regSite.status).toBe(201);
    createdResourceIds.push(regSite.data.id);
    expect(regSite.data.code).toMatch(/^TN-\d{6}$/);
    expect(regSite.data.resourceGroup).toBe('kien_truc');
    expect(regSite.data.sourceType).toBe('linked_entity');
    expect(regSite.data.name).toBe(obviousSite.name);
    expect(regSite.data.positionLat).toBe(obviousSite.position_lat);
    expect(regSite.data.positionLng).toBe(obviousSite.position_lng);
    expect(regSite.data.overrides).toEqual([]);
    expect(regSite.data.linkedEntity).toEqual({
      type: 'site',
      id: obviousSite.id,
      name: obviousSite.name,
    });

    // Double register same site -> 409 entity_already_registered
    const dupReg = await apiJson<{ code?: string }>('POST', '/api/admin/resources/register', {
      entityType: 'site',
      entityId: obviousSite.id,
    });
    expect(dupReg.status).toBe(409);
    expect(dupReg.data.code).toBe('entity_already_registered');

    // Heritage building -> default kien_truc
    const regHb = await apiJson<ResourceDetailDto>('POST', '/api/admin/resources/register', {
      entityType: 'heritage_building',
      entityId: hb.id,
    });
    expect(regHb.status).toBe(201);
    createdResourceIds.push(regHb.data.id);
    expect(regHb.data.resourceGroup).toBe('kien_truc');
    expect(regHb.data.name).toBe(hb.name);
    expect(regHb.data.linkedEntity).toEqual({
      type: 'heritage_building',
      id: hb.id,
      name: hb.name,
    });

    // Decorative art -> default my_thuat
    const regDai = await apiJson<ResourceDetailDto>('POST', '/api/admin/resources/register', {
      entityType: 'decorative_art',
      entityId: dai.id,
    });
    expect(regDai.status).toBe(201);
    createdResourceIds.push(regDai.data.id);
    expect(regDai.data.resourceGroup).toBe('my_thuat');
    expect(regDai.data.name).toBe(dai.subject_name);
    expect(regDai.data.linkedEntity?.type).toBe('decorative_art');

    // Intangible -> default phi_vat_the
    const regIhi = await apiJson<ResourceDetailDto>('POST', '/api/admin/resources/register', {
      entityType: 'intangible',
      entityId: ihi.id,
    });
    expect(regIhi.status).toBe(201);
    createdResourceIds.push(regIhi.data.id);
    expect(regIhi.data.resourceGroup).toBe('phi_vat_the');
    expect(regIhi.data.name).toBe(ihi.name);

    // Craft product -> default san_pham
    const regCp = await apiJson<ResourceDetailDto>('POST', '/api/admin/resources/register', {
      entityType: 'craft_product',
      entityId: cp.id,
    });
    expect(regCp.status).toBe(201);
    createdResourceIds.push(regCp.data.id);
    expect(regCp.data.resourceGroup).toBe('san_pham');
    expect(regCp.data.name).toBe(cp.name);

    // Unregistered listing excludes registered site and filters by village & entityType
    const unregSites = await apiJson<ListUnregisteredResultDto>(
      'GET',
      `/api/admin/resources/unregistered?village=${village1.id}&entityType=site&pageSize=200`,
    );
    expect(unregSites.status).toBe(200);
    expect(unregSites.data.items.some((i) => i.entityId === obviousSite.id)).toBe(false);
    expect(unregSites.data.items.every((i) => i.entityType === 'site' && i.villageId === village1.id)).toBe(true);

    // Override name & position on linked site, then clear them back to entity defaults
    const patchedSite = await apiJson<ResourceDetailDto>(
      'PATCH',
      `/api/admin/resources/${regSite.data.id}`,
      {
        revision: regSite.data.revision,
        name: 'Tên ghi đè tạm thời',
        shortDescription: 'Mô tả ghi đè',
        positionLat: 20.83,
        positionLng: 105.82,
      },
      { 'x-request-id': 'req-override-site' },
    );
    expect(patchedSite.status).toBe(200);
    expect(patchedSite.data.name).toBe('Tên ghi đè tạm thời');
    expect(patchedSite.data.shortDescription).toBe('Mô tả ghi đè');
    expect(patchedSite.data.positionLat).toBe(20.83);
    expect(patchedSite.data.positionLng).toBe(105.82);
    expect(patchedSite.data.overrides).toEqual(['name', 'shortDescription', 'position']);
    expect(patchedSite.data.linkedEntity?.name).toBe(obviousSite.name);

    // Underlying `sites` row must be 100% UNCHANGED!
    const siteSnapshotAfterOverride = (
      await pool.query('SELECT * FROM sites WHERE id = $1', [obviousSite.id])
    ).rows[0];
    expect(siteSnapshotAfterOverride).toEqual(siteSnapshotBefore);

    // Clear overrides restores entity values
    const clearedSite = await apiJson<ResourceDetailDto>(
      'PATCH',
      `/api/admin/resources/${regSite.data.id}`,
      {
        revision: patchedSite.data.revision,
        clear: ['name', 'shortDescription', 'position'],
      },
    );
    expect(clearedSite.status).toBe(200);
    expect(clearedSite.data.name).toBe(obviousSite.name);
    expect(clearedSite.data.positionLat).toBe(obviousSite.position_lat);
    expect(clearedSite.data.positionLng).toBe(obviousSite.position_lng);
    expect(clearedSite.data.overrides).toEqual([]);

    const siteSnapshotAfterClear = (
      await pool.query('SELECT * FROM sites WHERE id = $1', [obviousSite.id])
    ).rows[0];
    expect(siteSnapshotAfterClear).toEqual(siteSnapshotBefore);
  });

  it('validates A-4 attributes, rejects clear on unlinked rows, enforces revision conflict, and demotes verified on edit', async () => {
    // Create manual kien_truc resource
    const created = await apiJson<ResourceDetailDto>(
      'POST',
      '/api/admin/resources',
      {
        villageId: village1.id,
        resourceGroup: 'kien_truc',
        name: 'Đình Đông Cổ kiểm thử A-4',
        shortDescription: 'Đình cổ thế kỷ XVIII',
        positionLat: 20.8255,
        positionLng: 105.8115,
        sourceName: 'Khảo sát 2026',
        externalRef: 'KS-2026-A4',
        attributes: {
          co_xep_hang_di_tich: true,
        },
      },
      { 'x-request-id': 'req-create-a4' },
    );
    expect(created.status).toBe(201);
    createdResourceIds.push(created.data.id);
    expect(created.data.nature).toBe('culture');
    expect(created.data.attributes).toEqual({ co_xep_hang_di_tich: true });
    expect(created.data.attributesFormVersion).toBeTruthy();

    // `clear` on unlinked resource -> 400 cannot_clear_unlinked
    const clearUnlinked = await apiJson<{ code?: string }>(
      'PATCH',
      `/api/admin/resources/${created.data.id}`,
      { revision: created.data.revision, clear: ['name'] },
    );
    expect(clearUnlinked.status).toBe(400);
    expect(clearUnlinked.data.code).toBe('cannot_clear_unlinked');

    // Restricted field key in kien_truc -> 400 attribute_not_allowed
    const badRestricted = await apiJson<{ code?: string }>(
      'PATCH',
      `/api/admin/resources/${created.data.id}`,
      {
        revision: created.data.revision,
        attributes: { thong_tin_chu_so_huu: 'Nguyễn Văn A' },
      },
    );
    expect(badRestricted.status).toBe(400);
    expect(badRestricted.data.code).toBe('attribute_not_allowed');

    // Media field key in kien_truc -> 400 attribute_not_allowed
    const badMedia = await apiJson<{ code?: string }>(
      'PATCH',
      `/api/admin/resources/${created.data.id}`,
      {
        revision: created.data.revision,
        attributes: { anh_tong_the_ngoai_that: ['abc'] },
      },
    );
    expect(badMedia.status).toBe(400);
    expect(badMedia.data.code).toBe('attribute_not_allowed');

    // Geo field key in canh_quan -> 400 attribute_not_allowed
    const badGeo = await apiJson<{ code?: string }>('POST', '/api/admin/resources', {
      villageId: village1.id,
      resourceGroup: 'canh_quan',
      name: 'Cảnh quan geo bị chặn',
      attributes: { dia_diem_dinh: [{ lat: 20.8, lng: 105.8 }] },
    });
    expect(badGeo.status).toBe(400);
    expect(badGeo.data.code).toBe('attribute_not_allowed');

    // tu_nhien with any attribute -> 400 attribute_not_allowed
    const badNatureAttr = await apiJson<{ code?: string }>('POST', '/api/admin/resources', {
      villageId: village1.id,
      resourceGroup: 'tu_nhien',
      name: 'Đầm sen tự nhiên',
      attributes: { ghi_chu: 'không cho phép' },
    });
    expect(badNatureAttr.status).toBe(400);
    expect(badNatureAttr.data.code).toBe('attribute_not_allowed');

    // tu_nhien with empty attributes succeeds and has nature = 'nature'
    const natureRes = await apiJson<ResourceDetailDto>('POST', '/api/admin/resources', {
      villageId: village1.id,
      resourceGroup: 'tu_nhien',
      name: 'Đầm sen làng Ước Lễ',
      attributes: {},
    });
    expect(natureRes.status).toBe(201);
    createdResourceIds.push(natureRes.data.id);
    expect(natureRes.data.nature).toBe('nature');
    expect(natureRes.data.attributesFormVersion).toBeNull();

    // Lifecycle transitions table:
    // 1. draft -> verify rejected (409 invalid_transition)
    const verifyDraft = await apiJson<{ code?: string }>(
      'POST',
      `/api/admin/resources/${created.data.id}/status`,
      { action: 'verify', revision: created.data.revision },
    );
    expect(verifyDraft.status).toBe(409);
    expect(verifyDraft.data.code).toBe('invalid_transition');

    // 2. invalid action 'publish' -> 400
    const badPublish = await apiJson<{ code?: string }>(
      'POST',
      `/api/admin/resources/${created.data.id}/status`,
      { action: 'publish', revision: created.data.revision },
    );
    expect(badPublish.status).toBe(400);

    // 3. draft -> submit -> pending_review
    const submitted = await apiJson<ResourceDetailDto>(
      'POST',
      `/api/admin/resources/${created.data.id}/status`,
      { action: 'submit', revision: created.data.revision },
      { 'x-request-id': 'req-submit-1' },
    );
    expect(submitted.status).toBe(200);
    expect(submitted.data.status).toBe('pending_review');

    // Stale revision conflict (409 revision_conflict)
    const stalePatch = await apiJson<{ code?: string }>(
      'PATCH',
      `/api/admin/resources/${created.data.id}`,
      { revision: created.data.revision, shortDescription: 'Stale' },
    );
    expect(stalePatch.status).toBe(409);
    expect(stalePatch.data.code).toBe('revision_conflict');

    // 4. pending_review -> verify without primaryCategory -> 400 verify_requirements
    const verifyMissing = await apiJson<{ code?: string; missing?: string[] }>(
      'POST',
      `/api/admin/resources/${created.data.id}/status`,
      { action: 'verify', revision: submitted.data.revision },
    );
    expect(verifyMissing.status).toBe(400);
    expect(verifyMissing.data.code).toBe('verify_requirements');
    expect(verifyMissing.data.missing).toContain('primaryCategory');

    // 5. pending_review -> return -> draft -> submit -> pending_review
    const returned = await apiJson<ResourceDetailDto>(
      'POST',
      `/api/admin/resources/${created.data.id}/status`,
      { action: 'return', reason: 'Bổ sung thông tin', revision: submitted.data.revision },
    );
    expect(returned.status).toBe(200);
    expect(returned.data.status).toBe('draft');

    const resubmitted = await apiJson<ResourceDetailDto>(
      'POST',
      `/api/admin/resources/${created.data.id}/status`,
      { action: 'submit', revision: returned.data.revision },
    );
    expect(resubmitted.status).toBe(200);

    // Assign primary category then verify -> verified
    const categorized = await apiJson<ResourceDetailDto>(
      'PUT',
      `/api/admin/resources/${created.data.id}/categories`,
      { primary: '1.1.1.1', secondary: ['1.1.1.3'], revision: resubmitted.data.revision },
    );
    expect(categorized.status).toBe(200);
    expect(categorized.data.categories.primary?.code).toBe('1.1.1.1');
    expect(categorized.data.categories.secondary.map((c) => c.code)).toEqual(['1.1.1.3']);

    const verified = await apiJson<ResourceDetailDto>(
      'POST',
      `/api/admin/resources/${created.data.id}/status`,
      { action: 'verify', revision: categorized.data.revision },
    );
    expect(verified.status).toBe(200);
    expect(verified.data.status).toBe('verified');

    // Archive without reason -> 400; archive with reason -> archived; restore -> verified!
    const archiveNoReason = await apiJson<{ code?: string }>(
      'POST',
      `/api/admin/resources/${created.data.id}/status`,
      { action: 'archive', revision: verified.data.revision },
    );
    expect(archiveNoReason.status).toBe(400);

    const archived = await apiJson<ResourceDetailDto>(
      'POST',
      `/api/admin/resources/${created.data.id}/status`,
      { action: 'archive', reason: 'Tạm ngưng kiểm kê', revision: verified.data.revision },
    );
    expect(archived.status).toBe(200);
    expect(archived.data.status).toBe('archived');
    expect(archived.data.archivedFromStatus).toBe('verified');
    expect(archived.data.archiveReason).toBe('Tạm ngưng kiểm kê');

    const restored = await apiJson<ResourceDetailDto>(
      'POST',
      `/api/admin/resources/${created.data.id}/status`,
      { action: 'restore', revision: archived.data.revision },
    );
    expect(restored.status).toBe(200);
    expect(restored.data.status).toBe('verified');
    expect(restored.data.archivedFromStatus).toBeNull();
    expect(restored.data.archiveReason).toBeNull();

    // Editing a verified resource demotes it back to pending_review!
    const editedVerified = await apiJson<ResourceDetailDto>(
      'PATCH',
      `/api/admin/resources/${created.data.id}`,
      {
        revision: restored.data.revision,
        shortDescription: 'Cập nhật sau khi xác minh',
      },
      { 'x-request-id': 'req-demote-verified' },
    );
    expect(editedVerified.status).toBe(200);
    expect(editedVerified.data.status).toBe('pending_review');

    // Events audit trail checks
    const eventsRes = await apiJson<{ events: ResourceEventDto[] }>(
      'GET',
      `/api/admin/resources/${created.data.id}/events`,
    );
    expect(eventsRes.status).toBe(200);
    expect(eventsRes.data.events.length).toBeGreaterThanOrEqual(8);
    expect(eventsRes.data.events[0].action).toBe('updated');
    expect(eventsRes.data.events[0].actor).toBe('admin');
    expect(eventsRes.data.events[0].requestId).toBe('req-demote-verified');
    expect(eventsRes.data.events[0].before).toMatchObject({ status: 'verified' });
    expect(eventsRes.data.events[0].after).toMatchObject({ status: 'pending_review' });
  });

  it('supports branch filter, nature filter, diacritic search, sorting, and pagination', async () => {
    const r1 = await apiJson<ResourceDetailDto>('POST', '/api/admin/resources', {
      villageId: village1.id,
      resourceGroup: 'canh_quan',
      name: 'Cánh đồng sen kiểm thử lọc',
      externalRef: 'FILTER-REF-99',
    });
    expect(r1.status).toBe(201);
    createdResourceIds.push(r1.data.id);

    // Assign category under branch '2' (nature!) to a canh_quan resource -> nature becomes 'nature' per A-3
    const catR1 = await apiJson<ResourceDetailDto>(
      'PUT',
      `/api/admin/resources/${r1.data.id}/categories`,
      { primary: '2.1', secondary: [], revision: r1.data.revision },
    );
    expect(catR1.status).toBe(200);
    expect(catR1.data.nature).toBe('nature');

    // Branch filter: category=1.1 matches '1.1.1.1' (created earlier)
    const branch11 = await apiJson<ListResourcesResultDto>(
      'GET',
      '/api/admin/resources?category=1.1&pageSize=100',
    );
    expect(branch11.status).toBe(200);
    expect(branch11.data.items.some((i) => i.primaryCategory?.code === '1.1.1.1')).toBe(true);
    expect(branch11.data.items.some((i) => i.id === r1.data.id)).toBe(false);

    // Branch filter: category=2 matches '2.1'
    const branch2 = await apiJson<ListResourcesResultDto>(
      'GET',
      '/api/admin/resources?category=2&pageSize=100',
    );
    expect(branch2.status).toBe(200);
    expect(branch2.data.items.some((i) => i.id === r1.data.id)).toBe(true);

    // Nature filter
    const natureOnly = await apiJson<ListResourcesResultDto>(
      'GET',
      '/api/admin/resources?nature=nature&pageSize=100',
    );
    expect(natureOnly.status).toBe(200);
    expect(natureOnly.data.items.every((i) => i.nature === 'nature')).toBe(true);
    expect(natureOnly.data.items.some((i) => i.id === r1.data.id)).toBe(true);

    const cultureOnly = await apiJson<ListResourcesResultDto>(
      'GET',
      '/api/admin/resources?nature=culture&pageSize=100',
    );
    expect(cultureOnly.status).toBe(200);
    expect(cultureOnly.data.items.every((i) => i.nature === 'culture')).toBe(true);
    expect(cultureOnly.data.items.some((i) => i.id === r1.data.id)).toBe(false);

    // Diacritic-insensitive search: "dinh" finds "Đình..."
    const searchDinh = await apiJson<ListResourcesResultDto>(
      'GET',
      '/api/admin/resources?q=dinh&pageSize=100',
    );
    expect(searchDinh.status).toBe(200);
    expect(searchDinh.data.items.some((i) => i.name.includes('Đình'))).toBe(true);

    // Search by external_ref and by code
    const searchRef = await apiJson<ListResourcesResultDto>(
      'GET',
      '/api/admin/resources?q=FILTER-REF-99',
    );
    expect(searchRef.status).toBe(200);
    expect(searchRef.data.items.map((i) => i.id)).toEqual([r1.data.id]);

    const searchCode = await apiJson<ListResourcesResultDto>(
      'GET',
      `/api/admin/resources?q=${encodeURIComponent(r1.data.code)}`,
    );
    expect(searchCode.status).toBe(200);
    expect(searchCode.data.items.map((i) => i.id)).toEqual([r1.data.id]);

    // Village filter by slug
    const bySlug = await apiJson<ListResourcesResultDto>(
      'GET',
      `/api/admin/resources?village=${encodeURIComponent(village1.slug)}&pageSize=100`,
    );
    expect(bySlug.status).toBe(200);
    expect(bySlug.data.items.every((i) => i.villageId === village1.id)).toBe(true);

    // Pagination & sorting
    const page1 = await apiJson<ListResourcesResultDto>(
      'GET',
      '/api/admin/resources?sort=code&order=asc&page=1&pageSize=2',
    );
    const page2 = await apiJson<ListResourcesResultDto>(
      'GET',
      '/api/admin/resources?sort=code&order=asc&page=2&pageSize=2',
    );
    expect(page1.status).toBe(200);
    expect(page2.status).toBe(200);
    expect(page1.data.items).toHaveLength(2);
    expect(page1.data.total).toBeGreaterThanOrEqual(4);
    expect(page1.data.items[0].code < page1.data.items[1].code).toBe(true);
    expect(page1.data.items[1].code < page2.data.items[0].code).toBe(true);
  });

  it('enforces inactive-parent category selectability rule while allowing kept inactive codes', async () => {
    const rKept = await apiJson<ResourceDetailDto>('POST', '/api/admin/resources', {
      villageId: village1.id,
      resourceGroup: 'my_thuat',
      name: 'Hiện vật giữ danh mục cũ',
    });
    const rNew = await apiJson<ResourceDetailDto>('POST', '/api/admin/resources', {
      villageId: village1.id,
      resourceGroup: 'my_thuat',
      name: 'Hiện vật gán mới sau khi ngừng nhánh',
    });
    expect(rKept.status).toBe(201);
    expect(rNew.status).toBe(201);
    createdResourceIds.push(rKept.data.id, rNew.data.id);

    // Assign 1.1.2.1 before parent 1.1.2 is deactivated
    const preAssign = await apiJson<ResourceDetailDto>(
      'PUT',
      `/api/admin/resources/${rKept.data.id}/categories`,
      { primary: '1.1.2.1', secondary: [], revision: rKept.data.revision },
    );
    expect(preAssign.status).toBe(200);

    // Deactivate parent category 1.1.2 via Module 4.3 API
    const catList = await apiJson<{ categories: Array<{ code: string; revision: number }> }>(
      'GET',
      '/api/admin/resource-categories',
    );
    const node112 = catList.data.categories.find((c) => c.code === '1.1.2')!;
    const deact = await apiJson<{ category: { revision: number } }>(
      'POST',
      '/api/admin/resource-categories/1.1.2/deactivate',
      { revision: node112.revision, note: 'Test inactive parent' },
    );
    expect(deact.status).toBe(200);

    try {
      // New assignment of descendant leaf 1.1.2.1 is blocked -> 400 category_not_selectable
      const blocked = await apiJson<{ code?: string }>(
        'PUT',
        `/api/admin/resources/${rNew.data.id}/categories`,
        { primary: '1.1.2.1', secondary: [], revision: rNew.data.revision },
      );
      expect(blocked.status).toBe(400);
      expect(blocked.data.code).toBe('category_not_selectable');

      // Already-assigned resource may KEEP 1.1.2.1 while adding an active secondary leaf
      const kept = await apiJson<ResourceDetailDto>(
        'PUT',
        `/api/admin/resources/${rKept.data.id}/categories`,
        { primary: '1.1.2.1', secondary: ['1.1.1.1'], revision: preAssign.data.revision },
      );
      expect(kept.status).toBe(200);
      expect(kept.data.categories.primary?.code).toBe('1.1.2.1');
      expect(kept.data.categories.secondary.map((c) => c.code)).toEqual(['1.1.1.1']);

      // More than 3 secondary categories -> 400
      const tooMany = await apiJson<{ error?: string }>(
        'PUT',
        `/api/admin/resources/${rNew.data.id}/categories`,
        {
          primary: '1.1.1.1',
          secondary: ['1.1.1.2', '1.1.1.3', '1.1.1.4', '1.1.1.5'],
          revision: rNew.data.revision,
        },
      );
      expect(tooMany.status).toBe(400);
    } finally {
      await apiJson('POST', '/api/admin/resource-categories/1.1.2/reactivate', {
        revision: deact.data.category.revision,
      });
    }
  });

  it('links only approved surveys from the same village without modifying survey records', async () => {
    const resource = await apiJson<ResourceDetailDto>('POST', '/api/admin/resources', {
      villageId: village1.id,
      resourceGroup: 'kien_truc',
      name: 'Tài nguyên kiểm thử liên kết khảo sát',
    });
    expect(resource.status).toBe(201);
    createdResourceIds.push(resource.data.id);

    // Seed 3 survey records: submitted same village, approved different village, approved same village
    const submittedSame = (
      await pool.query<{ id: string }>(
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at)
         VALUES ('kien_truc', '4.1.1-v1', $1, 'Hồ sơ chờ duyệt', 'submitted', now()) RETURNING id`,
        [village1.id],
      )
    ).rows[0].id;
    const approvedOther = (
      await pool.query<{ id: string }>(
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at, reviewed_at)
         VALUES ('kien_truc', '4.1.1-v1', $1, 'Hồ sơ làng khác', 'approved', now(), now()) RETURNING id`,
        [village2.id],
      )
    ).rows[0].id;
    const approvedSame = (
      await pool.query<{ id: string }>(
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at, reviewed_at)
         VALUES ('kien_truc', '4.1.1-v1', $1, 'Hồ sơ đã duyệt cùng làng', 'approved', now(), now()) RETURNING id`,
        [village1.id],
      )
    ).rows[0].id;
    createdSurveyIds.push(submittedSame, approvedOther, approvedSame);

    // Non-approved -> 400 survey_not_linkable
    const linkSubmitted = await apiJson<{ code?: string }>(
      'POST',
      `/api/admin/resources/${resource.data.id}/surveys`,
      { surveyId: submittedSame },
    );
    expect(linkSubmitted.status).toBe(400);
    expect(linkSubmitted.data.code).toBe('survey_not_linkable');

    // Different village -> 400 survey_not_linkable
    const linkOtherVillage = await apiJson<{ code?: string }>(
      'POST',
      `/api/admin/resources/${resource.data.id}/surveys`,
      { surveyId: approvedOther },
    );
    expect(linkOtherVillage.status).toBe(400);
    expect(linkOtherVillage.data.code).toBe('survey_not_linkable');

    // Approved same village -> 201
    const surveyBefore = (
      await pool.query('SELECT * FROM survey_records WHERE id = $1', [approvedSame])
    ).rows[0];

    const linked = await apiJson<ResourceDetailDto>(
      'POST',
      `/api/admin/resources/${resource.data.id}/surveys`,
      { surveyId: approvedSame },
    );
    expect(linked.status).toBe(201);
    expect(linked.data.linkedSurveys).toHaveLength(1);
    expect(linked.data.linkedSurveys[0].id).toBe(approvedSame);

    // Survey record row untouched (no conversion)
    const surveyAfter = (
      await pool.query('SELECT * FROM survey_records WHERE id = $1', [approvedSame])
    ).rows[0];
    expect(surveyAfter).toEqual(surveyBefore);

    // Unlink -> 200
    const unlinked = await apiJson<ResourceDetailDto>(
      'DELETE',
      `/api/admin/resources/${resource.data.id}/surveys/${approvedSame}`,
    );
    expect(unlinked.status).toBe(200);
    expect(unlinked.data.linkedSurveys).toHaveLength(0);
  });

  it('handles media upload with magic-byte verification, cover selection, own-media deletion, and protects read-only entity media', async () => {
    // Find a seeded site that has existing media
    const siteWithMedia = (
      await pool.query<{ site_id: string; media_id: string }>(
        `SELECT s.id AS site_id, m.id AS media_id
           FROM sites s
           JOIN media m ON m.owner_entity_type = 'sites' AND m.owner_entity_id = s.id
          WHERE NOT EXISTS (SELECT 1 FROM tourism_resources r WHERE r.linked_site_id = s.id)
          LIMIT 1`,
      )
    ).rows[0];
    expect(siteWithMedia).toBeTruthy();

    const reg = await apiJson<ResourceDetailDto>('POST', '/api/admin/resources/register', {
      entityType: 'site',
      entityId: siteWithMedia.site_id,
      resourceGroup: 'kien_truc',
    });
    expect(reg.status).toBe(201);
    createdResourceIds.push(reg.data.id);
    expect(reg.data.entityMedia.some((m) => m.id === siteWithMedia.media_id && m.readOnly)).toBe(true);

    const uploadFile = async (
      bytes: Buffer,
      filename: string,
      mime: string,
    ): Promise<{ status: number; data: Record<string, unknown> }> => {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)], { type: mime }), filename);
      const res = await fetch(`${baseUrl}/api/admin/resources/${reg.data.id}/media`, {
        method: 'POST',
        headers: authHeaders({ 'x-request-id': 'req-media-upload' }),
        body: form,
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };

    // Magic-byte reject: PNG bytes renamed .pdf (declared pdf)
    const fakePdf1 = await uploadFile(VALID_PNG_BYTES, 'sneaky.pdf', 'application/pdf');
    expect(fakePdf1.status).toBe(400);

    // Magic-byte reject: PNG bytes renamed .pdf (even with image/png MIME)
    const fakePdf2 = await uploadFile(VALID_PNG_BYTES, 'sneaky.pdf', 'image/png');
    expect(fakePdf2.status).toBe(400);

    // Magic-byte reject: plain text pretending to be .jpg
    const fakeJpg = await uploadFile(Buffer.from('not a real jpeg'), 'fake.jpg', 'image/jpeg');
    expect(fakeJpg.status).toBe(400);

    // Valid uploads: PNG, JPEG, WEBP, PDF stored in PRIVATE env.resourceUploadsDir (never under /api/uploads)
    const upPng = await uploadFile(VALID_PNG_BYTES, 'anh-dinh.png', 'image/png');
    expect(upPng.status).toBe(201);
    const pngMedia = upPng.data.media as { id: string; url: string; kind: string };
    expect(pngMedia.kind).toBe('anh');
    expect(pngMedia.url).toBe(`/api/admin/resources/${reg.data.id}/media/${pngMedia.id}/file`);
    const pngDiskPath = buildResourceMediaFilePath(env.resourceUploadsDir, reg.data.id, pngMedia.id);
    uploadedFilesToClean.push(pngDiskPath);
    await expect(fs.stat(pngDiskPath)).resolves.toBeTruthy();

    // Must NOT be reachable publicly under /api/uploads/... (express.static falls through to requireAdminKey -> 401 without key, 404 with key)
    const pubAttempt1 = await fetch(`${baseUrl}/api/uploads/resources/${pngMedia.id}.png`);
    expect([401, 404]).toContain(pubAttempt1.status);
    const pubAttempt1Authed = await fetch(`${baseUrl}/api/uploads/resources/${pngMedia.id}.png`, {
      headers: authHeaders(),
    });
    expect(pubAttempt1Authed.status).toBe(404);
    const pubAttempt2 = await fetch(`${baseUrl}/api/uploads/resources/${reg.data.id}/${pngMedia.id}`);
    expect([401, 404]).toContain(pubAttempt2.status);
    const pubAttempt2Authed = await fetch(
      `${baseUrl}/api/uploads/resources/${reg.data.id}/${pngMedia.id}`,
      { headers: authHeaders() },
    );
    expect(pubAttempt2Authed.status).toBe(404);
    await expect(fs.stat(path.join(env.uploadsDir, 'resources'))).rejects.toThrow();

    // Authenticated file streaming: 401 without key, 404 for another resource, 200 with exact bytes & headers
    const unauthFile = await fetch(`${baseUrl}${pngMedia.url}`);
    expect(unauthFile.status).toBe(401);

    const otherResource = await apiJson<ResourceDetailDto>('POST', '/api/admin/resources', {
      villageId: village1.id,
      resourceGroup: 'kien_truc',
      name: 'Tài nguyên khác kiểm tra cô lập media',
    });
    expect(otherResource.status).toBe(201);
    createdResourceIds.push(otherResource.data.id);

    const wrongOwnerFile = await fetch(
      `${baseUrl}/api/admin/resources/${otherResource.data.id}/media/${pngMedia.id}/file`,
      { headers: authHeaders() },
    );
    expect(wrongOwnerFile.status).toBe(404);

    const pngDownload = await fetch(`${baseUrl}${pngMedia.url}`, { headers: authHeaders() });
    expect(pngDownload.status).toBe(200);
    expect(pngDownload.headers.get('content-type')).toBe('image/png');
    expect(pngDownload.headers.get('x-content-type-options')).toBe('nosniff');
    expect(pngDownload.headers.get('cache-control')).toBe('private, no-store');
    expect(pngDownload.headers.get('content-disposition')).toMatch(/^inline;/);
    const pngDownloadedBytes = Buffer.from(await pngDownload.arrayBuffer());
    expect(pngDownloadedBytes.equals(VALID_PNG_BYTES)).toBe(true);

    const upJpg = await uploadFile(VALID_JPEG_BYTES, 'anh-2.jpg', 'image/jpeg');
    expect(upJpg.status).toBe(201);
    const jpgMedia = upJpg.data.media as { id: string; url: string };
    uploadedFilesToClean.push(
      buildResourceMediaFilePath(env.resourceUploadsDir, reg.data.id, jpgMedia.id),
    );

    const upWebp = await uploadFile(VALID_WEBP_BYTES, 'anh-3.webp', 'image/webp');
    expect(upWebp.status).toBe(201);
    const webpMedia = upWebp.data.media as { id: string; url: string };
    uploadedFilesToClean.push(
      buildResourceMediaFilePath(env.resourceUploadsDir, reg.data.id, webpMedia.id),
    );

    const upPdf = await uploadFile(VALID_PDF_BYTES, 'ho-so.pdf', 'application/pdf');
    expect(upPdf.status).toBe(201);
    const pdfMedia = upPdf.data.media as { id: string; url: string; kind: string };
    expect(pdfMedia.kind).toBe('tai_lieu');
    expect(pdfMedia.url).toBe(`/api/admin/resources/${reg.data.id}/media/${pdfMedia.id}/file`);
    uploadedFilesToClean.push(
      buildResourceMediaFilePath(env.resourceUploadsDir, reg.data.id, pdfMedia.id),
    );

    // PDF streams with attachment Content-Disposition and exact uploaded bytes
    const pdfDownload = await fetch(`${baseUrl}${pdfMedia.url}`, { headers: authHeaders() });
    expect(pdfDownload.status).toBe(200);
    expect(pdfDownload.headers.get('content-type')).toBe('application/pdf');
    expect(pdfDownload.headers.get('x-content-type-options')).toBe('nosniff');
    expect(pdfDownload.headers.get('cache-control')).toBe('private, no-store');
    expect(pdfDownload.headers.get('content-disposition')).toMatch(/^attachment;/);
    const pdfDownloadedBytes = Buffer.from(await pdfDownload.arrayBuffer());
    expect(pdfDownloadedBytes.equals(VALID_PDF_BYTES)).toBe(true);

    // Selecting PDF as cover -> 400 invalid_cover_media
    const badCover = await apiJson<{ code?: string }>(
      'PUT',
      `/api/admin/resources/${reg.data.id}/cover`,
      { mediaId: pdfMedia.id },
    );
    expect(badCover.status).toBe(400);
    expect(badCover.data.code).toBe('invalid_cover_media');

    // Selecting PNG as cover -> 200
    const setCover = await apiJson<ResourceDetailDto>(
      'PUT',
      `/api/admin/resources/${reg.data.id}/cover`,
      { mediaId: pngMedia.id },
    );
    expect(setCover.status).toBe(200);
    expect(setCover.data.coverMediaId).toBe(pngMedia.id);
    expect(setCover.data.coverUrl).toBe(pngMedia.url);

    // Deleting linked entity's read-only media -> 403 entity_media_readonly
    const delEntityMedia = await apiJson<{ code?: string }>(
      'DELETE',
      `/api/admin/resources/${reg.data.id}/media/${siteWithMedia.media_id}`,
    );
    expect(delEntityMedia.status).toBe(403);
    expect(delEntityMedia.data.code).toBe('entity_media_readonly');
    const entityMediaStillThere = await pool.query('SELECT id FROM media WHERE id = $1', [
      siteWithMedia.media_id,
    ]);
    expect(entityMediaStillThere.rowCount).toBe(1);

    // Deleting resource's OWN media removes DB row + private file on disk
    const delOwn = await apiJson<{ revision: number }>(
      'DELETE',
      `/api/admin/resources/${reg.data.id}/media/${pngMedia.id}`,
    );
    expect(delOwn.status).toBe(200);
    const ownMediaRow = await pool.query('SELECT id FROM media WHERE id = $1', [pngMedia.id]);
    expect(ownMediaRow.rowCount).toBe(0);
    await expect(fs.stat(pngDiskPath)).rejects.toThrow();

    // Subsequent authenticated fetch of deleted media returns 404
    const deletedDownload = await fetch(`${baseUrl}${pngMedia.url}`, { headers: authHeaders() });
    expect(deletedDownload.status).toBe(404);
  });

  it('detects duplicate warnings by normalized name in same village and by <= 30m haversine distance', async () => {
    const base = await apiJson<ResourceDetailDto>('POST', '/api/admin/resources', {
      villageId: village1.id,
      resourceGroup: 'kien_truc',
      name: 'Miếu Cổ Đầu Làng',
      positionLat: 20.829,
      positionLng: 105.815,
    });
    expect(base.status).toBe(201);
    createdResourceIds.push(base.data.id);

    // Query duplicates endpoint by normalized name (different case/diacritics/spacing)
    const dupByName = await apiJson<{ items: DuplicateWarningDto[] }>(
      'GET',
      `/api/admin/resources/duplicates?village=${village1.id}&name=${encodeURIComponent('  mieu   co dau lang ')}`,
    );
    expect(dupByName.status).toBe(200);
    expect(dupByName.data.items.some((d) => d.id === base.data.id && d.reasons.includes('same_name'))).toBe(true);

    // excludeId suppresses self match
    const dupExcluded = await apiJson<{ items: DuplicateWarningDto[] }>(
      'GET',
      `/api/admin/resources/duplicates?village=${village1.id}&name=${encodeURIComponent('Miếu Cổ Đầu Làng')}&excludeId=${base.data.id}`,
    );
    expect(dupExcluded.status).toBe(200);
    expect(dupExcluded.data.items.some((d) => d.id === base.data.id)).toBe(false);

    // Query duplicates endpoint by <= 30 m haversine (~11 m north)
    const dupNearby = await apiJson<{ items: DuplicateWarningDto[] }>(
      'GET',
      '/api/admin/resources/duplicates?lat=20.8291&lng=105.815',
    );
    expect(dupNearby.status).toBe(200);
    const matchNear = dupNearby.data.items.find((d) => d.id === base.data.id);
    expect(matchNear).toBeTruthy();
    expect(matchNear?.reasons).toContain('nearby');
    expect(matchNear?.distanceMeters).toBeLessThanOrEqual(30);

    // ~111 m away should NOT trigger nearby warning
    const dupFar = await apiJson<{ items: DuplicateWarningDto[] }>(
      'GET',
      '/api/admin/resources/duplicates?lat=20.8300&lng=105.815',
    );
    expect(dupFar.status).toBe(200);
    expect(dupFar.data.items.some((d) => d.id === base.data.id)).toBe(false);

    // Creating a resource with same name & nearby point succeeds (non-blocking) and returns duplicateWarnings
    const dupCreate = await apiJson<ResourceDetailDto>('POST', '/api/admin/resources', {
      villageId: village1.id,
      resourceGroup: 'kien_truc',
      name: 'mieu co dau lang',
      positionLat: 20.82905,
      positionLng: 105.815,
    });
    expect(dupCreate.status).toBe(201);
    createdResourceIds.push(dupCreate.data.id);
    const warn = dupCreate.data.duplicateWarnings.find((w) => w.id === base.data.id);
    expect(warn).toBeTruthy();
    expect(warn?.reasons).toContain('same_name');
    expect(warn?.reasons).toContain('nearby');
  });
});
