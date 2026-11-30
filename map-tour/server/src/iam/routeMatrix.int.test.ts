import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { env } from '../env.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';
import {
  ADMIN_PROFILE_PERMISSIONS,
  LEGACY_ADMIN_KEY_PERMISSIONS,
  SYSTEM_ADMIN_PROFILE_CODES,
} from './permissionCatalog.js';

type PrincipalKey =
  | 'anonymous'
  | 'tourist'
  | 'resident'
  | 'gov_officer'
  | 'CONTENT_MODERATOR'
  | 'DATA_EDITOR_global'
  | 'DATA_EDITOR_village'
  | 'SYSTEM_ADMIN'
  | 'OWNER'
  | 'legacy_enabled'
  | 'legacy_disabled';

interface RouteMatrixCase {
  label: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: Record<string, unknown>;
  requiredPerms: readonly string[];
  villageScoped: boolean;
}

describe('AT-IAM-02: DB seed parity & table-driven route permission matrix (ROLE_PERMISSION_MATRIX §5)', () => {
  let ctx: IamTestContext;
  let villageId: string;
  let siteId: string;
  let heritageBuildingId: string;
  let surveyId: string;
  let resourceId: string;
  let fakeId: string;
  const tokens: Partial<Record<PrincipalKey, string>> = {};

  beforeAll(async () => {
    ctx = await startIamTestServer(pool);
    fakeId = crypto.randomUUID();

    // Pick a seeded village with both a site and a heritage building
    const vRes = await pool.query<{ id: string }>(
      `SELECT v.id
         FROM villages v
        WHERE EXISTS (SELECT 1 FROM sites s WHERE s.village_id = v.id)
          AND EXISTS (SELECT 1 FROM heritage_buildings hb WHERE hb.village_id = v.id)
        ORDER BY v.name ASC
        LIMIT 1`,
    );
    expect(vRes.rowCount).toBe(1);
    villageId = vRes.rows[0].id;

    siteId = (
      await pool.query<{ id: string }>(
        `SELECT id FROM sites WHERE village_id = $1 ORDER BY created_at ASC LIMIT 1`,
        [villageId],
      )
    ).rows[0].id;

    heritageBuildingId = (
      await pool.query<{ id: string }>(
        `SELECT id FROM heritage_buildings WHERE village_id = $1 ORDER BY created_at ASC LIMIT 1`,
        [villageId],
      )
    ).rows[0].id;

    // Seed a disposable survey record and tourism resource in villageId so village-scoped editor passes scope check
    surveyId = (
      await pool.query<{ id: string }>(
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, source)
         VALUES ('kien_truc', '1.0', $1, 'RouteMatrix Test Survey', 'draft', 'admin')
         RETURNING id`,
        [villageId],
      )
    ).rows[0].id;

    resourceId = (
      await pool.query<{ id: string }>(
        `INSERT INTO tourism_resources (village_id, resource_group, name, name_key, status, source_type)
         VALUES ($1, 'kien_truc', 'RouteMatrix Test Resource', 'routematrix test resource', 'draft', 'manual')
         RETURNING id`,
        [villageId],
      )
    ).rows[0].id;

    tokens.tourist = (
      await ctx.createUserWithToken({ prefix: 'rm-tourist', businessRole: 'ROLE_TOURIST' })
    ).token;
    tokens.resident = (
      await ctx.createUserWithToken({
        prefix: 'rm-resident',
        businessRole: 'ROLE_RESIDENT',
        residentVillageId: villageId,
      })
    ).token;
    tokens.gov_officer = (
      await ctx.createUserWithToken({
        prefix: 'rm-gov',
        businessRole: 'ROLE_GOV_OFFICER',
        govVillageIds: [villageId],
      })
    ).token;
    tokens.CONTENT_MODERATOR = (
      await ctx.createUserWithToken({
        prefix: 'rm-mod',
        adminGrant: { profileCode: 'CONTENT_MODERATOR', scopeType: 'global' },
      })
    ).token;
    tokens.DATA_EDITOR_global = (
      await ctx.createUserWithToken({
        prefix: 'rm-ed-glob',
        adminGrant: { profileCode: 'DATA_EDITOR', scopeType: 'global' },
      })
    ).token;
    tokens.DATA_EDITOR_village = (
      await ctx.createUserWithToken({
        prefix: 'rm-ed-vil',
        adminGrant: {
          profileCode: 'DATA_EDITOR',
          scopeType: 'village',
          villageIds: [villageId],
        },
      })
    ).token;
    tokens.SYSTEM_ADMIN = (
      await ctx.createUserWithToken({
        prefix: 'rm-sys',
        adminGrant: { profileCode: 'SYSTEM_ADMIN', scopeType: 'global' },
      })
    ).token;
    tokens.OWNER = (
      await ctx.createUserWithToken({
        prefix: 'rm-owner',
        adminGrant: { profileCode: 'OWNER', scopeType: 'global' },
      })
    ).token;
  });

  afterAll(async () => {
    delete process.env.AUTH_LEGACY_ADMIN_KEY;
    if (surveyId) {
      await pool.query(`DELETE FROM survey_records WHERE id = $1`, [surveyId]);
    }
    if (resourceId) {
      await pool.query(`DELETE FROM tourism_resources WHERE id = $1`, [resourceId]);
    }
    await ctx.cleanup();
    await pool.end();
  });

  it('matches migration 022 seeded admin_profile_permissions 1:1 with permissionCatalog.ts', async () => {
    const dbRes = await pool.query<{ profile_code: string; permission: string }>(
      `SELECT profile_code, permission
         FROM admin_profile_permissions
        WHERE profile_code = ANY($1::text[])
        ORDER BY profile_code ASC, permission ASC`,
      [SYSTEM_ADMIN_PROFILE_CODES],
    );

    const byProfile = new Map<string, string[]>();
    for (const row of dbRes.rows) {
      const arr = byProfile.get(row.profile_code) ?? [];
      arr.push(row.permission);
      byProfile.set(row.profile_code, arr);
    }

    for (const code of SYSTEM_ADMIN_PROFILE_CODES) {
      expect(byProfile.get(code) ?? [], `DB seed mismatch for ${code}`).toEqual(
        [...ADMIN_PROFILE_PERMISSIONS[code]].sort(),
      );
    }
  });

  it('enforces exact allow/401/403 across EVERY route of ROLE_PERMISSION_MATRIX §5 × all 11 principals', async () => {
    const routes: RouteMatrixCase[] = [
      // admin router
      {
        label: 'PATCH /admin/villages/:id',
        method: 'PATCH',
        path: `/api/admin/villages/${villageId}`,
        body: { name: '' }, // validation 400 when authorized (does not mutate village!)
        requiredPerms: ['village.U'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/villages/:id/cover-image',
        method: 'POST',
        path: `/api/admin/villages/${villageId}/cover-image`,
        requiredPerms: ['village.U'],
        villageScoped: true,
      },
      {
        label: 'DELETE /admin/villages/:id/cover-image',
        method: 'DELETE',
        path: `/api/admin/villages/${villageId}/cover-image`,
        requiredPerms: ['village.U'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/import/parse',
        method: 'POST',
        path: '/api/admin/import/parse',
        requiredPerms: ['village.C', 'resource.C'],
        villageScoped: false,
      },
      {
        label: 'POST /admin/import/commit',
        method: 'POST',
        path: '/api/admin/import/commit',
        requiredPerms: ['village.C', 'resource.C'],
        villageScoped: false,
      },
      // adminSites router
      {
        label: 'GET /admin/villages/:villageId/sites',
        method: 'GET',
        path: `/api/admin/villages/${villageId}/sites`,
        requiredPerms: ['village.V'],
        villageScoped: true,
      },
      {
        label: 'PATCH /admin/sites/:id',
        method: 'PATCH',
        path: `/api/admin/sites/${siteId}`,
        body: { name: '' }, // 400 validation when authorized (no mutation)
        requiredPerms: ['village.U'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/sites/:id/boundary/preview',
        method: 'POST',
        path: `/api/admin/sites/${siteId}/boundary/preview`,
        body: { raw: '' },
        requiredPerms: ['village.U'],
        villageScoped: true,
      },
      {
        label: 'DELETE /admin/sites/:id/boundary',
        method: 'DELETE',
        path: `/api/admin/sites/${siteId}/boundary`,
        requiredPerms: ['village.U'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/sites/:id/cover-image',
        method: 'POST',
        path: `/api/admin/sites/${siteId}/cover-image`,
        requiredPerms: ['village.U'],
        villageScoped: true,
      },
      {
        label: 'DELETE /admin/sites/:id/cover-image',
        method: 'DELETE',
        path: `/api/admin/sites/${siteId}/cover-image`,
        requiredPerms: ['village.U'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/sites/:id/panorama-image',
        method: 'POST',
        path: `/api/admin/sites/${siteId}/panorama-image`,
        requiredPerms: ['village.U'],
        villageScoped: true,
      },
      {
        label: 'DELETE /admin/sites/:id/panorama-image',
        method: 'DELETE',
        path: `/api/admin/sites/${siteId}/panorama-image`,
        requiredPerms: ['village.U'],
        villageScoped: true,
      },
      // adminHeritageBuildings router
      {
        label: 'GET /admin/villages/:villageId/heritage-buildings',
        method: 'GET',
        path: `/api/admin/villages/${villageId}/heritage-buildings`,
        requiredPerms: ['village.V'],
        villageScoped: true,
      },
      {
        label: 'PATCH /admin/heritage-buildings/:id',
        method: 'PATCH',
        path: `/api/admin/heritage-buildings/${heritageBuildingId}`,
        body: { name: '' }, // 400 validation when authorized (no mutation)
        requiredPerms: ['village.U'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/heritage-buildings/:id/photos',
        method: 'POST',
        path: `/api/admin/heritage-buildings/${heritageBuildingId}/photos`,
        requiredPerms: ['village.U'],
        villageScoped: true,
      },
      // adminGeneric router (all global)
      {
        label: 'GET /admin/generic-entities',
        method: 'GET',
        path: '/api/admin/generic-entities',
        requiredPerms: ['resource.V'],
        villageScoped: false,
      },
      {
        label: 'GET /admin/generic/:key',
        method: 'GET',
        path: '/api/admin/generic/nonexistent-key',
        requiredPerms: ['resource.V'],
        villageScoped: false,
      },
      {
        label: 'PATCH /admin/generic/:key/:id',
        method: 'PATCH',
        path: `/api/admin/generic/nonexistent-key/${fakeId}`,
        body: {},
        requiredPerms: ['resource.U'],
        villageScoped: false,
      },
      {
        label: 'PATCH /admin/media/:id',
        method: 'PATCH',
        path: `/api/admin/media/${fakeId}`,
        body: {},
        requiredPerms: ['media.U'],
        villageScoped: false,
      },
      {
        label: 'DELETE /admin/media/:id',
        method: 'DELETE',
        path: `/api/admin/media/${fakeId}`,
        requiredPerms: ['media.U'],
        villageScoped: false,
      },
      // adminKml router (all global)
      {
        label: 'POST /admin/import/kml/parse',
        method: 'POST',
        path: '/api/admin/import/kml/parse',
        requiredPerms: ['village.U'],
        villageScoped: false,
      },
      {
        label: 'POST /admin/import/kml/commit',
        method: 'POST',
        path: '/api/admin/import/kml/commit',
        body: {},
        requiredPerms: ['village.U'],
        villageScoped: false,
      },
      // adminSurveys router (categories: global; surveys: village)
      {
        label: 'GET /admin/resource-categories',
        method: 'GET',
        path: '/api/admin/resource-categories',
        requiredPerms: ['category.V'],
        villageScoped: false,
      },
      {
        label: 'GET /admin/resource-categories/:code/impact',
        method: 'GET',
        path: '/api/admin/resource-categories/1.1/impact',
        requiredPerms: ['category.V'],
        villageScoped: false,
      },
      {
        label: 'GET /admin/resource-categories/:code/events',
        method: 'GET',
        path: '/api/admin/resource-categories/1.1/events',
        requiredPerms: ['category.V'],
        villageScoped: false,
      },
      {
        label: 'POST /admin/resource-categories',
        method: 'POST',
        path: '/api/admin/resource-categories',
        body: {},
        requiredPerms: ['category.C'],
        villageScoped: false,
      },
      {
        label: 'PATCH /admin/resource-categories/:code',
        method: 'PATCH',
        path: '/api/admin/resource-categories/999.999',
        body: {},
        requiredPerms: ['category.U'],
        villageScoped: false,
      },
      {
        label: 'POST /admin/resource-categories/:code/deactivate',
        method: 'POST',
        path: '/api/admin/resource-categories/999.999/deactivate',
        body: {},
        requiredPerms: ['category.U'],
        villageScoped: false,
      },
      {
        label: 'POST /admin/resource-categories/:code/reactivate',
        method: 'POST',
        path: '/api/admin/resource-categories/999.999/reactivate',
        body: {},
        requiredPerms: ['category.U'],
        villageScoped: false,
      },
      {
        label: 'GET /admin/surveys/forms',
        method: 'GET',
        path: '/api/admin/surveys/forms',
        requiredPerms: ['contribution.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/surveys',
        method: 'GET',
        path: '/api/admin/surveys',
        requiredPerms: ['contribution.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/surveys/:id',
        method: 'GET',
        path: `/api/admin/surveys/${surveyId}`,
        requiredPerms: ['contribution.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/surveys/:id/link-options',
        method: 'GET',
        path: `/api/admin/surveys/${surveyId}/link-options`,
        requiredPerms: ['contribution.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/surveys/:id/media/:mediaId/file',
        method: 'GET',
        path: `/api/admin/surveys/${surveyId}/media/${fakeId}/file`,
        requiredPerms: ['contribution.V'],
        villageScoped: true,
      },
      {
        label: 'PUT /admin/surveys/:id',
        method: 'PUT',
        path: `/api/admin/surveys/${surveyId}`,
        body: {},
        requiredPerms: ['contribution.U'],
        villageScoped: true,
      },
      {
        label: 'PUT /admin/surveys/:id/categories',
        method: 'PUT',
        path: `/api/admin/surveys/${surveyId}/categories`,
        body: {},
        requiredPerms: ['contribution.U'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/surveys/:id/media',
        method: 'POST',
        path: `/api/admin/surveys/${surveyId}/media`,
        requiredPerms: ['contribution.U'],
        villageScoped: true,
      },
      {
        label: 'DELETE /admin/surveys/:id/media/:mediaId',
        method: 'DELETE',
        path: `/api/admin/surveys/${surveyId}/media/${fakeId}`,
        requiredPerms: ['contribution.U'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/surveys/:id/review',
        method: 'POST',
        path: `/api/admin/surveys/${surveyId}/review`,
        body: { decision: 'approve' }, // 400/409 when authorized (survey is draft)
        requiredPerms: ['contribution.A'],
        villageScoped: true,
      },
      // adminResources router (all village-scoped)
      {
        label: 'GET /admin/resources',
        method: 'GET',
        path: '/api/admin/resources',
        requiredPerms: ['resource.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/resources/unregistered',
        method: 'GET',
        path: '/api/admin/resources/unregistered',
        requiredPerms: ['resource.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/resources/duplicates',
        method: 'GET',
        path: '/api/admin/resources/duplicates?name=Test',
        requiredPerms: ['resource.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/resources/:id',
        method: 'GET',
        path: `/api/admin/resources/${resourceId}`,
        requiredPerms: ['resource.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/resources/:id/events',
        method: 'GET',
        path: `/api/admin/resources/${resourceId}/events`,
        requiredPerms: ['resource.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/resources/:id/media/:mediaId/file',
        method: 'GET',
        path: `/api/admin/resources/${resourceId}/media/${fakeId}/file`,
        requiredPerms: ['resource.V'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/resources',
        method: 'POST',
        path: '/api/admin/resources',
        body: { villageId }, // missing required fields -> 400 when authorized
        requiredPerms: ['resource.C'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/resources/register',
        method: 'POST',
        path: '/api/admin/resources/register',
        body: { entityType: 'site', entityId: siteId, resourceGroup: 'invalid' }, // in-scope village, invalid group -> 400 when authorized
        requiredPerms: ['resource.C'],
        villageScoped: true,
      },
      {
        label: 'PATCH /admin/resources/:id',
        method: 'PATCH',
        path: `/api/admin/resources/${resourceId}`,
        body: {},
        requiredPerms: ['resource.U'],
        villageScoped: true,
      },
      {
        label: 'PUT /admin/resources/:id/categories',
        method: 'PUT',
        path: `/api/admin/resources/${resourceId}/categories`,
        body: {},
        requiredPerms: ['resource.U'],
        villageScoped: true,
      },
      {
        label: 'PUT /admin/resources/:id/cover',
        method: 'PUT',
        path: `/api/admin/resources/${resourceId}/cover`,
        body: {},
        requiredPerms: ['resource.U'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/resources/:id/surveys',
        method: 'POST',
        path: `/api/admin/resources/${resourceId}/surveys`,
        body: {},
        requiredPerms: ['resource.U'],
        villageScoped: true,
      },
      {
        label: 'DELETE /admin/resources/:id/surveys/:surveyId',
        method: 'DELETE',
        path: `/api/admin/resources/${resourceId}/surveys/${fakeId}`,
        requiredPerms: ['resource.U'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/resources/:id/media',
        method: 'POST',
        path: `/api/admin/resources/${resourceId}/media`,
        requiredPerms: ['resource.U'],
        villageScoped: true,
      },
      {
        label: 'DELETE /admin/resources/:id/media/:mediaId',
        method: 'DELETE',
        path: `/api/admin/resources/${resourceId}/media/${fakeId}`,
        requiredPerms: ['resource.U'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/resources/:id/status (submit)',
        method: 'POST',
        path: `/api/admin/resources/${resourceId}/status`,
        body: { action: 'submit' }, // missing revision -> 400 when authorized
        requiredPerms: ['resource.U'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/resources/:id/status (verify)',
        method: 'POST',
        path: `/api/admin/resources/${resourceId}/status`,
        body: { action: 'verify' }, // missing revision -> 400 when authorized
        requiredPerms: ['resource.A'],
        villageScoped: true,
      },
      // adminResourceImports router (templates: village; imports: global)
      {
        label: 'GET /admin/resource-templates',
        method: 'GET',
        path: '/api/admin/resource-templates',
        requiredPerms: ['resource.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/resource-templates/general.xlsx',
        method: 'GET',
        path: '/api/admin/resource-templates/general.xlsx',
        requiredPerms: ['resource.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/resource-templates/group/:group.xlsx',
        method: 'GET',
        path: '/api/admin/resource-templates/group/kien_truc.xlsx',
        requiredPerms: ['resource.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/resource-templates/category/:code.xlsx',
        method: 'GET',
        path: '/api/admin/resource-templates/category/1.1.xlsx',
        requiredPerms: ['resource.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/resource-templates/sample.xlsx',
        method: 'GET',
        path: '/api/admin/resource-templates/sample.xlsx?rows=1',
        requiredPerms: ['resource.V'],
        villageScoped: true,
      },
      {
        label: 'POST /admin/resource-imports',
        method: 'POST',
        path: '/api/admin/resource-imports',
        requiredPerms: ['resource.C'],
        villageScoped: false,
      },
      {
        label: 'GET /admin/resource-imports',
        method: 'GET',
        path: '/api/admin/resource-imports',
        requiredPerms: ['resource.C'],
        villageScoped: false,
      },
      {
        label: 'GET /admin/resource-imports/:id',
        method: 'GET',
        path: `/api/admin/resource-imports/${fakeId}`,
        requiredPerms: ['resource.C'],
        villageScoped: false,
      },
      {
        label: 'POST /admin/resource-imports/:id/commit',
        method: 'POST',
        path: `/api/admin/resource-imports/${fakeId}/commit`,
        body: {},
        requiredPerms: ['resource.C'],
        villageScoped: false,
      },
      {
        label: 'POST /admin/resource-imports/:id/cancel',
        method: 'POST',
        path: `/api/admin/resource-imports/${fakeId}/cancel`,
        body: {},
        requiredPerms: ['resource.C'],
        villageScoped: false,
      },
      // adminResourceExports router (village-scoped)
      {
        label: 'GET /admin/resource-exports.xlsx',
        method: 'GET',
        path: `/api/admin/resource-exports.xlsx?village=${villageId}`,
        requiredPerms: ['resource.E'],
        villageScoped: true,
      },
      // adminApiCatalog router (village-scoped)
      {
        label: 'GET /admin/api-catalog.json',
        method: 'GET',
        path: '/api/admin/api-catalog.json',
        requiredPerms: ['api_catalog.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/api-catalog.xlsx',
        method: 'GET',
        path: '/api/admin/api-catalog.xlsx',
        requiredPerms: ['api_catalog.V'],
        villageScoped: true,
      },
      {
        label: 'GET /admin/openapi.json',
        method: 'GET',
        path: '/api/admin/openapi.json',
        requiredPerms: ['api_catalog.V'],
        villageScoped: true,
      },
    ];

    const permsByPrincipal: Record<PrincipalKey, { perms: ReadonlySet<string>; isGlobal: boolean }> = {
      anonymous: { perms: new Set(), isGlobal: false },
      tourist: { perms: new Set(), isGlobal: false },
      resident: { perms: new Set(), isGlobal: false },
      gov_officer: { perms: new Set(), isGlobal: false },
      CONTENT_MODERATOR: {
        perms: new Set(ADMIN_PROFILE_PERMISSIONS.CONTENT_MODERATOR),
        isGlobal: true,
      },
      DATA_EDITOR_global: {
        perms: new Set(ADMIN_PROFILE_PERMISSIONS.DATA_EDITOR),
        isGlobal: true,
      },
      DATA_EDITOR_village: {
        perms: new Set(ADMIN_PROFILE_PERMISSIONS.DATA_EDITOR),
        isGlobal: false,
      },
      SYSTEM_ADMIN: {
        perms: new Set(ADMIN_PROFILE_PERMISSIONS.SYSTEM_ADMIN),
        isGlobal: true,
      },
      OWNER: {
        perms: new Set(ADMIN_PROFILE_PERMISSIONS.OWNER),
        isGlobal: true,
      },
      legacy_enabled: {
        perms: new Set(LEGACY_ADMIN_KEY_PERMISSIONS),
        isGlobal: true,
      },
      legacy_disabled: {
        perms: new Set(),
        isGlobal: false,
      },
    };

    const principals: PrincipalKey[] = [
      'anonymous',
      'tourist',
      'resident',
      'gov_officer',
      'CONTENT_MODERATOR',
      'DATA_EDITOR_global',
      'DATA_EDITOR_village',
      'SYSTEM_ADMIN',
      'OWNER',
      'legacy_enabled',
      'legacy_disabled',
    ];

    const failures: string[] = [];

    for (const principal of principals) {
      if (principal === 'legacy_disabled') {
        process.env.AUTH_LEGACY_ADMIN_KEY = 'disabled';
      } else {
        process.env.AUTH_LEGACY_ADMIN_KEY = 'enabled';
      }

      const meta = permsByPrincipal[principal];

      // Run all routes for this principal sequentially (keeps embedded Postgres fast & deterministic)
      for (const route of routes) {
        const headers: Record<string, string> = {};
        if (principal === 'legacy_enabled' || principal === 'legacy_disabled') {
          headers['x-admin-key'] = env.adminImportKey!;
        } else if (principal !== 'anonymous') {
          headers.Authorization = `Bearer ${tokens[principal]!}`;
        }
        if (route.body !== undefined) {
          headers['Content-Type'] = 'application/json';
        }

        const res = await fetch(`${ctx.baseUrl}${route.path}`, {
          method: route.method,
          headers,
          ...(route.body !== undefined ? { body: JSON.stringify(route.body) } : {}),
        });
        await res.arrayBuffer();

        const shouldAllow =
          principal !== 'anonymous' &&
          principal !== 'legacy_disabled' &&
          route.requiredPerms.every((p) => meta.perms.has(p)) &&
          (meta.isGlobal || route.villageScoped);

        if (shouldAllow) {
          if (res.status === 401 || res.status === 403) {
            failures.push(
              `EXPECTED ALLOWED but got ${res.status}: [${principal}] ${route.label}`,
            );
          }
        } else {
          const expectedStatus =
            principal === 'anonymous' || principal === 'legacy_disabled' ? 401 : 403;
          if (res.status !== expectedStatus) {
            failures.push(
              `EXPECTED ${expectedStatus} but got ${res.status}: [${principal}] ${route.label}`,
            );
          }
        }
      }
    }

    expect(failures, failures.join('\n')).toEqual([]);
  }, 60_000);
});
