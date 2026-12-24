import crypto from 'node:crypto';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';
import { env } from '../env.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';
import { createFileKeyProvider } from './keys.js';

describe('AT-IAM-02: Legacy shared-key migration tests (LEGACY_ADMIN_KEY_MIGRATION_PLAN §4)', () => {
  let ctx: IamTestContext;
  let touristToken: string;
  let villageId: string;
  let siteId: string;
  let heritageBuildingId: string;
  const fakeId = crypto.randomUUID();

  beforeAll(async () => {
    ctx = await startIamTestServer(pool);
    const vRes = await pool.query<{ id: string }>(
      `SELECT v.id
         FROM villages v
        WHERE EXISTS (SELECT 1 FROM sites s WHERE s.village_id = v.id)
          AND EXISTS (SELECT 1 FROM heritage_buildings hb WHERE hb.village_id = v.id)
        ORDER BY v.name ASC
        LIMIT 1`,
    );
    villageId = vRes.rows[0].id;
    siteId = (
      await pool.query<{ id: string }>(`SELECT id FROM sites WHERE village_id = $1 LIMIT 1`, [
        villageId,
      ])
    ).rows[0].id;
    heritageBuildingId = (
      await pool.query<{ id: string }>(
        `SELECT id FROM heritage_buildings WHERE village_id = $1 LIMIT 1`,
        [villageId],
      )
    ).rows[0].id;

    touristToken = (
      await ctx.createUserWithToken({ prefix: 'leg-tourist', businessRole: 'ROLE_TOURIST' })
    ).token;
  });

  afterAll(async () => {
    delete process.env.AUTH_LEGACY_ADMIN_KEY;
    await ctx.cleanup();
    await pool.end();
  });

  it('Case 1: AUTH_LEGACY_ADMIN_KEY=disabled rejects even a valid x-admin-key with 401 legacy_key_disabled across the ENTIRE §5 route table', async () => {
    const allAdminRoutes: Array<{ method: string; path: string }> = [
      { method: 'PATCH', path: `/api/admin/villages/${villageId}` },
      { method: 'POST', path: `/api/admin/villages/${villageId}/cover-image` },
      { method: 'DELETE', path: `/api/admin/villages/${villageId}/cover-image` },
      { method: 'POST', path: '/api/admin/import/parse' },
      { method: 'POST', path: '/api/admin/import/commit' },
      { method: 'GET', path: `/api/admin/villages/${villageId}/sites` },
      { method: 'PATCH', path: `/api/admin/sites/${siteId}` },
      { method: 'POST', path: `/api/admin/sites/${siteId}/boundary/preview` },
      { method: 'DELETE', path: `/api/admin/sites/${siteId}/boundary` },
      { method: 'POST', path: `/api/admin/sites/${siteId}/cover-image` },
      { method: 'DELETE', path: `/api/admin/sites/${siteId}/cover-image` },
      { method: 'POST', path: `/api/admin/sites/${siteId}/panorama-image` },
      { method: 'DELETE', path: `/api/admin/sites/${siteId}/panorama-image` },
      { method: 'GET', path: `/api/admin/villages/${villageId}/heritage-buildings` },
      { method: 'PATCH', path: `/api/admin/heritage-buildings/${heritageBuildingId}` },
      { method: 'POST', path: `/api/admin/heritage-buildings/${heritageBuildingId}/photos` },
      { method: 'GET', path: '/api/admin/generic-entities' },
      { method: 'GET', path: '/api/admin/generic/villages' },
      { method: 'PATCH', path: `/api/admin/generic/villages/${villageId}` },
      { method: 'PATCH', path: `/api/admin/media/${fakeId}` },
      { method: 'DELETE', path: `/api/admin/media/${fakeId}` },
      { method: 'POST', path: '/api/admin/import/kml/parse' },
      { method: 'POST', path: '/api/admin/import/kml/commit' },
      { method: 'GET', path: '/api/admin/surveys' },
      { method: 'GET', path: '/api/admin/surveys/forms' },
      { method: 'GET', path: `/api/admin/surveys/${fakeId}` },
      { method: 'GET', path: `/api/admin/surveys/${fakeId}/link-options` },
      { method: 'GET', path: `/api/admin/surveys/${fakeId}/media/${fakeId}/file` },
      { method: 'PUT', path: `/api/admin/surveys/${fakeId}` },
      { method: 'PUT', path: `/api/admin/surveys/${fakeId}/categories` },
      { method: 'POST', path: `/api/admin/surveys/${fakeId}/media` },
      { method: 'DELETE', path: `/api/admin/surveys/${fakeId}/media/${fakeId}` },
      { method: 'POST', path: `/api/admin/surveys/${fakeId}/review` },
      { method: 'GET', path: '/api/admin/resource-categories' },
      { method: 'GET', path: '/api/admin/resource-categories/1.1/impact' },
      { method: 'GET', path: '/api/admin/resource-categories/1.1/events' },
      { method: 'POST', path: '/api/admin/resource-categories' },
      { method: 'PATCH', path: '/api/admin/resource-categories/1.1' },
      { method: 'POST', path: '/api/admin/resource-categories/1.1/deactivate' },
      { method: 'POST', path: '/api/admin/resource-categories/1.1/reactivate' },
      { method: 'GET', path: '/api/admin/resources' },
      { method: 'GET', path: '/api/admin/resources/unregistered' },
      { method: 'GET', path: '/api/admin/resources/duplicates' },
      { method: 'POST', path: '/api/admin/resources' },
      { method: 'POST', path: '/api/admin/resources/register' },
      { method: 'GET', path: `/api/admin/resources/${fakeId}` },
      { method: 'PATCH', path: `/api/admin/resources/${fakeId}` },
      { method: 'POST', path: `/api/admin/resources/${fakeId}/status` },
      { method: 'PUT', path: `/api/admin/resources/${fakeId}/categories` },
      { method: 'PUT', path: `/api/admin/resources/${fakeId}/cover` },
      { method: 'POST', path: `/api/admin/resources/${fakeId}/surveys` },
      { method: 'DELETE', path: `/api/admin/resources/${fakeId}/surveys/${fakeId}` },
      { method: 'POST', path: `/api/admin/resources/${fakeId}/media` },
      { method: 'GET', path: `/api/admin/resources/${fakeId}/media/${fakeId}/file` },
      { method: 'DELETE', path: `/api/admin/resources/${fakeId}/media/${fakeId}` },
      { method: 'GET', path: `/api/admin/resources/${fakeId}/events` },
      { method: 'GET', path: '/api/admin/resource-templates' },
      { method: 'GET', path: '/api/admin/resource-templates/general.xlsx' },
      { method: 'GET', path: '/api/admin/resource-templates/group/kien_truc.xlsx' },
      { method: 'GET', path: '/api/admin/resource-templates/category/1.1.xlsx' },
      { method: 'GET', path: '/api/admin/resource-templates/sample.xlsx' },
      { method: 'POST', path: '/api/admin/resource-imports' },
      { method: 'GET', path: '/api/admin/resource-imports' },
      { method: 'GET', path: `/api/admin/resource-imports/${fakeId}` },
      { method: 'POST', path: `/api/admin/resource-imports/${fakeId}/commit` },
      { method: 'POST', path: `/api/admin/resource-imports/${fakeId}/cancel` },
      { method: 'GET', path: '/api/admin/resource-exports.xlsx' },
      { method: 'GET', path: '/api/admin/api-catalog.json' },
      { method: 'GET', path: '/api/admin/api-catalog.xlsx' },
      { method: 'GET', path: '/api/admin/openapi.json' },
    ];

    process.env.AUTH_LEGACY_ADMIN_KEY = 'disabled';
    try {
      for (const route of allAdminRoutes) {
        const res = await fetch(`${ctx.baseUrl}${route.path}`, {
          method: route.method,
          headers: { 'x-admin-key': env.adminImportKey! },
        });
        expect(res.status, `Expected 401 on ${route.method} ${route.path}`).toBe(401);
        const body = (await res.json()) as { error?: { code?: string } };
        expect(body.error?.code, `Expected legacy_key_disabled on ${route.path}`).toBe(
          'legacy_key_disabled',
        );
      }
    } finally {
      process.env.AUTH_LEGACY_ADMIN_KEY = 'enabled';
    }
  });

  it('Case 2: AUTH_LEGACY_ADMIN_KEY=enabled denies IAM routes (401) and sets Deprecation: true on allowed legacy admin routes', async () => {
    process.env.AUTH_LEGACY_ADMIN_KEY = 'enabled';

    // IAM routes NEVER accept x-admin-key
    for (const iamPath of [
      '/api/v1/users/me',
      '/api/v1/users/me/sessions',
      '/api/v1/users/me/contributions',
    ]) {
      const res = await fetch(`${ctx.baseUrl}${iamPath}`, {
        headers: { 'x-admin-key': env.adminImportKey! },
      });
      expect(res.status, `Legacy key must be rejected on ${iamPath}`).toBe(401);
    }

    // Allowed admin route succeeds and sets Deprecation: true
    const okRes = await fetch(`${ctx.baseUrl}/api/admin/surveys/forms`, {
      headers: { 'x-admin-key': env.adminImportKey! },
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('deprecation')).toBe('true');
  });

  it('Cases 3 & 4: Bearer ALWAYS takes precedence over x-admin-key (tourist Bearer + valid key => 403; forged Bearer + valid key => 401)', async () => {
    process.env.AUTH_LEGACY_ADMIN_KEY = 'enabled';

    // Case 3: Tourist Bearer + valid x-admin-key => 403 (NO permission union!)
    const touristPlusKey = await fetch(`${ctx.baseUrl}/api/admin/resources`, {
      headers: {
        Authorization: `Bearer ${touristToken}`,
        'x-admin-key': env.adminImportKey!,
      },
    });
    expect(touristPlusKey.status).toBe(403);
    expect(touristPlusKey.headers.get('deprecation')).toBeNull();

    // Case 4: Forged Bearer + valid x-admin-key => 401
    const fakePlusKey = await fetch(`${ctx.baseUrl}/api/admin/resources`, {
      headers: {
        Authorization: 'Bearer forged.jwt.token',
        'x-admin-key': env.adminImportKey!,
      },
    });
    expect(fakePlusKey.status).toBe(401);
    expect(fakePlusKey.headers.get('deprecation')).toBeNull();
  });

  it('Case 5: wrong/missing key returns 401 without leaking mode, and missing both JWT key and ADMIN_IMPORT_KEY returns 503', async () => {
    process.env.AUTH_LEGACY_ADMIN_KEY = 'enabled';

    const missing = await fetch(`${ctx.baseUrl}/api/admin/resources`);
    expect(missing.status).toBe(401);

    const wrong = await fetch(`${ctx.baseUrl}/api/admin/resources`, {
      headers: { 'x-admin-key': 'completely-wrong-key' },
    });
    expect(wrong.status).toBe(401);
    const wrongText = await wrong.text();
    expect(wrongText).not.toContain('enabled');
    expect(wrongText).not.toContain(env.adminImportKey!);

    // Neither JWT keys nor ADMIN_IMPORT_KEY configured => 503 auth_not_configured
    const prevKey = process.env.ADMIN_IMPORT_KEY;
    const prevEnvKey = env.adminImportKey;
    process.env.ADMIN_IMPORT_KEY = '';
    (env as { adminImportKey: string | undefined }).adminImportKey = undefined;
    const unconfApp = createApp({
      authKeyProvider: createFileKeyProvider(() => undefined),
    });
    const unconfSrv = await new Promise<http.Server>((resolve, reject) => {
      const s = unconfApp.listen(0, '127.0.0.1', () => resolve(s));
      s.on('error', reject);
    });
    const unconfUrl = `http://127.0.0.1:${(unconfSrv.address() as AddressInfo).port}`;
    try {
      const res503 = await fetch(`${unconfUrl}/api/admin/resources`);
      expect(res503.status).toBe(503);
      expect((await res503.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'auth_not_configured' },
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        unconfSrv.close((err) => (err ? reject(err) : resolve()));
      });
      if (prevKey === undefined) delete process.env.ADMIN_IMPORT_KEY;
      else process.env.ADMIN_IMPORT_KEY = prevKey;
      (env as { adminImportKey: string | undefined }).adminImportKey = prevEnvKey;
    }
  });
});
