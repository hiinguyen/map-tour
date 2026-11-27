import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';

describe('Module 4.2 — Public API v1 (/api/v1/*) integration tests', () => {
  let server: http.Server;
  let baseUrl: string;
  let sampleVillageSlug: string;
  let sampleSiteId: string;
  let seededResourceId: string | null = null;
  let seededSurveyId: string | null = null;

  beforeAll(async () => {
    const app = createApp();
    server = await new Promise<http.Server>((resolve, reject) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;

    // Find a seeded village with sites
    const vRes = await pool.query<{ id: string; slug: string }>(
      `SELECT v.id, v.slug
         FROM villages v
        WHERE v.slug IS NOT NULL
          AND EXISTS (SELECT 1 FROM sites s WHERE s.village_id = v.id)
        ORDER BY v.name ASC
        LIMIT 1`,
    );
    expect(vRes.rows.length).toBe(1);
    sampleVillageSlug = vRes.rows[0].slug;
    const sampleVillageId = vRes.rows[0].id;

    const sRes = await pool.query<{ id: string }>(
      `SELECT id FROM sites WHERE village_id = $1 ORDER BY created_at ASC LIMIT 1`,
      [sampleVillageId],
    );
    expect(sRes.rows.length).toBe(1);
    sampleSiteId = sRes.rows[0].id;

    // Seed private tourism_resources + survey_records rows to prove /api/v1 NEVER exposes them
    const rRes = await pool.query<{ id: string }>(
      `INSERT INTO tourism_resources (
         village_id, resource_group, name, name_key, status, source_type, source_name
       )
       VALUES ($1, 'kien_truc', 'SECRET_RESOURCE_DO_NOT_LEAK_V1', 'secret resource do not leak v1', 'verified', 'manual', 'SECRET_SOURCE_V1')
       RETURNING id`,
      [sampleVillageId],
    );
    seededResourceId = rRes.rows[0].id;

    const srvRes = await pool.query<{ id: string }>(
      `INSERT INTO survey_records (
         form_key, form_version, village_id, title, status, source,
         contributor_name, contributor_contact, consent_at, access_token_hash,
         answers, restricted_answers, submitted_at, reviewed_at
       )
       VALUES (
         'kien_truc', '1.0', $1, 'SECRET_SURVEY_TITLE_V1', 'approved', 'public',
         'SECRET_CONTRIBUTOR_V1', '0900123456', now(), $2,
         '{}'::jsonb, '{"internal":"SECRET_RESTRICTED_V1"}'::jsonb, now(), now()
       )
       RETURNING id`,
      [sampleVillageId, 'b'.repeat(64)],
    );
    seededSurveyId = srvRes.rows[0].id;
  });

  afterAll(async () => {
    if (seededResourceId) {
      await pool.query('DELETE FROM tourism_resources WHERE id = $1', [seededResourceId]);
    }
    if (seededSurveyId) {
      await pool.query('DELETE FROM survey_records WHERE id = $1', [seededSurveyId]);
    }
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    await pool.end();
  });

  it('serves every v1 endpoint without auth, sets CORS * (no credentials) and X-Request-Id, and never exposes resources/survey/usage counts', async () => {
    // 1. GET /api/v1 meta + CORS + X-Request-Id echo
    const metaRes = await fetch(`${baseUrl}/api/v1`, {
      headers: { Origin: 'https://external-partner.example', 'X-Request-Id': 'req-v1-meta-1' },
    });
    expect(metaRes.status).toBe(200);
    expect(metaRes.headers.get('x-request-id')).toBe('req-v1-meta-1');
    expect(metaRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(metaRes.headers.get('access-control-allow-methods')).toContain('GET');
    expect(metaRes.headers.get('access-control-allow-credentials')).toBeNull();
    const meta = (await metaRes.json()) as { version: string; endpoints: Array<{ path: string }> };
    expect(meta.version).toBe('v1');
    expect(meta.endpoints.some((e) => e.path === '/api/v1/sites')).toBe(true);
    expect(meta.endpoints.some((e) => e.path.includes('/resources'))).toBe(false);

    // Preflight OPTIONS
    const optRes = await fetch(`${baseUrl}/api/v1/villages`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://external-partner.example' },
    });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(optRes.headers.get('access-control-allow-credentials')).toBeNull();

    // 2. GET /api/v1/villages (with pagination & parity with /api/villages list)
    const [legacyVillagesRes, v1VillagesRes] = await Promise.all([
      fetch(`${baseUrl}/api/villages`),
      fetch(`${baseUrl}/api/v1/villages?page=1&pageSize=100`),
    ]);
    expect(legacyVillagesRes.status).toBe(200);
    expect(v1VillagesRes.status).toBe(200);
    const legacyVillages = (await legacyVillagesRes.json()) as Array<Record<string, unknown>>;
    const v1Villages = (await v1VillagesRes.json()) as {
      items: Array<Record<string, unknown>>;
      total: number;
      page: number;
      pageSize: number;
    };
    expect(v1Villages.total).toBe(legacyVillages.length);
    expect(v1Villages.items).toHaveLength(legacyVillages.length);
    for (let i = 0; i < legacyVillages.length; i += 1) {
      const { updatedAt, ...rest } = v1Villages.items[i];
      expect(typeof updatedAt).toBe('string');
      expect(rest).toEqual(legacyVillages[i]);
    }

    // Pagination slice check
    const page2Res = await fetch(`${baseUrl}/api/v1/villages?page=2&pageSize=2`);
    expect(page2Res.status).toBe(200);
    const page2Body = (await page2Res.json()) as { items: unknown[]; page: number; pageSize: number };
    expect(page2Body.page).toBe(2);
    expect(page2Body.pageSize).toBe(2);
    expect(page2Body.items.length).toBeLessThanOrEqual(2);

    // 3. GET /api/v1/villages/:slug
    const singleVillageRes = await fetch(`${baseUrl}/api/v1/villages/${sampleVillageSlug}`);
    expect(singleVillageRes.status).toBe(200);
    const singleVillage = (await singleVillageRes.json()) as { slug: string; updatedAt: string };
    expect(singleVillage.slug).toBe(sampleVillageSlug);
    expect(typeof singleVillage.updatedAt).toBe('string');

    // 4. Sites parity: /api/villages/:slug/sites === /api/v1/villages/:slug/sites (minus villageSlug & updatedAt)
    const [legacySitesRes, v1VillageSitesRes] = await Promise.all([
      fetch(`${baseUrl}/api/villages/${sampleVillageSlug}/sites`),
      fetch(`${baseUrl}/api/v1/villages/${sampleVillageSlug}/sites?pageSize=100`),
    ]);
    expect(legacySitesRes.status).toBe(200);
    expect(v1VillageSitesRes.status).toBe(200);
    const legacySites = (await legacySitesRes.json()) as Array<Record<string, unknown>>;
    const v1VillageSites = (await v1VillageSitesRes.json()) as {
      items: Array<Record<string, unknown>>;
      total: number;
    };
    expect(v1VillageSites.total).toBe(legacySites.length);
    expect(v1VillageSites.items).toHaveLength(legacySites.length);
    const legacyById = new Map(legacySites.map((s) => [String(s.id), s]));
    expect(legacyById.size).toBe(legacySites.length);
    for (const v1Site of v1VillageSites.items) {
      const { villageSlug, updatedAt, ...tourSitePart } = v1Site;
      expect(villageSlug).toBe(sampleVillageSlug);
      expect(typeof updatedAt).toBe('string');
      const matchingLegacy = legacyById.get(String(tourSitePart.id));
      expect(matchingLegacy).toBeDefined();
      expect(tourSitePart).toEqual(matchingLegacy);
    }

    // 5. GET /api/v1/sites with filters (village, updatedSince, q, sort)
    const v1SitesRes = await fetch(
      `${baseUrl}/api/v1/sites?village=${sampleVillageSlug}&updatedSince=2000-01-01T00:00:00Z&sort=name&order=asc&page=1&pageSize=10`,
    );
    expect(v1SitesRes.status).toBe(200);
    const v1Sites = (await v1SitesRes.json()) as {
      items: Array<{ villageSlug: string; updatedAt: string }>;
      total: number;
    };
    expect(v1Sites.total).toBe(legacySites.length);
    expect(v1Sites.items.every((s) => s.villageSlug === sampleVillageSlug)).toBe(true);

    // 6. GET /api/v1/sites/:id
    const singleSiteRes = await fetch(`${baseUrl}/api/v1/sites/${sampleSiteId}`);
    expect(singleSiteRes.status).toBe(200);
    const singleSite = (await singleSiteRes.json()) as { id: string; villageSlug: string; updatedAt: string };
    expect(singleSite.id).toBe(sampleSiteId);
    expect(singleSite.villageSlug).toBe(sampleVillageSlug);
    expect(typeof singleSite.updatedAt).toBe('string');

    // 7. GET /api/v1/resource-categories (flat) & /tree — NO usageCount/branchUsageCount
    const [flatCatRes, treeCatRes] = await Promise.all([
      fetch(`${baseUrl}/api/v1/resource-categories?page=1&pageSize=100`),
      fetch(`${baseUrl}/api/v1/resource-categories/tree?activeOnly=true`),
    ]);
    expect(flatCatRes.status).toBe(200);
    expect(treeCatRes.status).toBe(200);
    const flatCats = (await flatCatRes.json()) as {
      items: Array<Record<string, unknown>>;
      total: number;
    };
    const treeCats = (await treeCatRes.json()) as {
      items: Array<Record<string, unknown>>;
      total: number;
    };
    expect(flatCats.total).toBeGreaterThanOrEqual(49);
    expect(treeCats.total).toBeGreaterThanOrEqual(49);
    const serializedAll = JSON.stringify({
      v1Villages,
      v1VillageSites,
      v1Sites,
      singleSite,
      flatCats,
      treeCats,
    });
    expect(serializedAll).not.toContain('usageCount');
    expect(serializedAll).not.toContain('branchUsageCount');
    expect(serializedAll).not.toContain('SECRET_RESOURCE_DO_NOT_LEAK_V1');
    expect(serializedAll).not.toContain('SECRET_SURVEY_TITLE_V1');
    expect(serializedAll).not.toContain('SECRET_CONTRIBUTOR_V1');
    expect(serializedAll).not.toContain('SECRET_RESTRICTED_V1');
    expect(serializedAll).not.toContain('contributorContact');
    expect(serializedAll).not.toContain('restrictedAnswers');
  });

  it('returns structured 400/404/405 envelopes, blocks /api/v1/resources with 404, and never leaks stack traces on 500', async () => {
    // Invalid query parameters -> 400 invalid_parameter envelope
    const badUrls = [
      '/api/v1/villages?page=0',
      '/api/v1/villages?page=-1',
      '/api/v1/villages?page=abc',
      '/api/v1/villages?pageSize=0',
      '/api/v1/villages?pageSize=101',
      '/api/v1/sites?updatedSince=not-a-date',
      '/api/v1/sites?updatedSince=2026-02-30',
      '/api/v1/sites?sort=invalid_column',
      '/api/v1/sites?order=sideways',
      '/api/v1/resource-categories?activeOnly=maybe',
      '/api/v1/resource-categories?parentCode=invalid!code',
    ];
    for (const url of badUrls) {
      const res = await fetch(`${baseUrl}${url}`);
      expect(res.status, `GET ${url}`).toBe(400);
      expect(res.headers.get('x-request-id')).toBeTruthy();
      const body = (await res.json()) as { error?: { code?: string; message?: string } };
      expect(body.error?.code).toBe('invalid_parameter');
      expect(typeof body.error?.message).toBe('string');
    }

    // Unknown resources & BLOCKED /api/v1/resources* -> 404 not_found envelope
    const notFoundUrls = [
      '/api/v1/resources',
      '/api/v1/resources/00000000-0000-4000-8000-000000000001',
      `/api/v1/villages/${sampleVillageSlug}/resources`,
      '/api/v1/categories/1.1.1/resources',
      '/api/v1/villages/non-existent-slug-xyz',
      '/api/v1/villages/non-existent-slug-xyz/sites',
      '/api/v1/sites/not-a-uuid',
      '/api/v1/sites/00000000-0000-4000-8000-000000000099',
      '/api/v1/unknown-path',
    ];
    for (const url of notFoundUrls) {
      const res = await fetch(`${baseUrl}${url}`);
      expect(res.status, `GET ${url}`).toBe(404);
      const body = (await res.json()) as { error?: { code?: string; message?: string } };
      expect(body.error?.code).toBe('not_found');
    }

    // Non-GET on known path -> 405 method_not_allowed
    const postRes = await fetch(`${baseUrl}/api/v1/villages`, { method: 'POST' });
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get('allow')).toContain('GET');
    const postBody = (await postRes.json()) as { error?: { code?: string } };
    expect(postBody.error?.code).toBe('method_not_allowed');

    // Forced internal error -> 500 internal_error envelope with NO stack trace or DB error message
    const querySpy = vi
      .spyOn(pool, 'query')
      .mockRejectedValueOnce(new Error('SENSITIVE_PG_INTERNAL_DETAIL_XYZ'));
    try {
      const errRes = await fetch(`${baseUrl}/api/v1/villages`);
      expect(errRes.status).toBe(500);
      expect(errRes.headers.get('x-request-id')).toBeTruthy();
      const rawText = await errRes.text();
      expect(rawText).not.toContain('SENSITIVE_PG_INTERNAL_DETAIL_XYZ');
      expect(rawText).not.toContain('at ');
      expect(rawText).not.toContain('.ts:');
      const parsed = JSON.parse(rawText) as { error?: { code?: string; message?: string } };
      expect(parsed.error?.code).toBe('internal_error');
      expect(typeof parsed.error?.message).toBe('string');
    } finally {
      querySpy.mockRestore();
    }
  });

  it('enforces rate limiting (429 rate_limited + Retry-After) via fixed-window limiter', async () => {
    const limitedApp = createApp({ apiV1RateLimitMax: 3, apiV1RateLimitWindowMs: 60_000 });
    const limitedServer = await new Promise<http.Server>((resolve, reject) => {
      const srv = limitedApp.listen(0, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });
    try {
      const addr = limitedServer.address() as AddressInfo;
      const url = `http://127.0.0.1:${addr.port}/api/v1`;
      for (let i = 0; i < 3; i += 1) {
        const okRes = await fetch(url);
        expect(okRes.status).toBe(200);
      }
      const blockedRes = await fetch(url);
      expect(blockedRes.status).toBe(429);
      expect(blockedRes.headers.get('retry-after')).toBeTruthy();
      expect(blockedRes.headers.get('x-request-id')).toBeTruthy();
      expect(blockedRes.headers.get('access-control-allow-origin')).toBe('*');
      const body = (await blockedRes.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe('rate_limited');
    } finally {
      await new Promise<void>((resolve, reject) => {
        limitedServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
