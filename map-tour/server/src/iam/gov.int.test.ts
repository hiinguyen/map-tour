import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { env } from '../env.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';

describe('AT-IAM-06 (OI-11): Government officer multi-village jurisdiction & read-only /api/v1/gov/* APIs', () => {
  let ctx: IamTestContext;
  let villageA: { id: string; name: string; slug: string };
  let villageB: { id: string; name: string; slug: string };
  let villageC: { id: string; name: string; slug: string };

  let owner: { userId: string; email: string; token: string };
  let sysAdmin: { userId: string; email: string; token: string };
  let tourist: { userId: string; email: string; token: string };
  let govTarget: { userId: string; email: string; token: string };
  let tenantOwner: { userId: string; email: string; token: string };
  let tenantMember: { userId: string; email: string; token: string };

  let tenantActiveAId: string;
  let tenantActiveBId: string;
  let tenantActiveCId: string;
  let tenantPendingAId: string;
  let tenantRejectedAId: string;
  let tenantSuspendedAId: string;
  const createdTenantIds: string[] = [];

  beforeAll(async () => {
    ctx = await startIamTestServer(pool);

    const vRes = await pool.query<{ id: string; name: string; slug: string }>(
      `SELECT id, name, slug FROM villages WHERE slug IS NOT NULL ORDER BY name ASC LIMIT 3`,
    );
    expect(vRes.rows.length).toBe(3);
    [villageA, villageB, villageC] = vRes.rows;

    owner = await ctx.createUserWithToken({
      prefix: 'gov-owner',
      adminGrant: { profileCode: 'OWNER', scopeType: 'global' },
    });
    sysAdmin = await ctx.createUserWithToken({
      prefix: 'gov-sysadmin',
      adminGrant: { profileCode: 'SYSTEM_ADMIN', scopeType: 'global' },
    });
    tourist = await ctx.createUserWithToken({
      prefix: 'gov-tourist',
      businessRole: 'ROLE_TOURIST',
    });
    govTarget = await ctx.createUserWithToken({
      prefix: 'gov-officer',
      businessRole: 'ROLE_TOURIST',
    });
    tenantOwner = await ctx.createUserWithToken({
      prefix: 'gov-towner',
      businessRole: 'ROLE_TOURIST',
    });
    tenantMember = await ctx.createUserWithToken({
      prefix: 'gov-tmember',
      businessRole: 'ROLE_TOURIST',
    });

    await pool.query(`UPDATE users SET full_name = 'Chủ Hộ Bí Mật', phone = '0911222333' WHERE id = $1`, [
      tenantOwner.userId,
    ]);
    await pool.query(`UPDATE users SET full_name = 'Thành Viên Bí Mật', phone = '0944555666' WHERE id = $1`, [
      tenantMember.userId,
    ]);

    async function seedTenant(opts: {
      kind: 'merchant' | 'tour_operator';
      name: string;
      villageId: string;
      status: 'active' | 'pending' | 'rejected' | 'suspended';
      members: Array<{ userId: string; role: 'owner' | 'manager' | 'collaborator'; status: 'active' | 'pending' | 'revoked' }>;
    }): Promise<string> {
      const contactJson = JSON.stringify({
        phone: '0909888777',
        email: 'tenant-secret-contact@example.com',
        description: 'Mô tả nội bộ không xuất ra gov',
      });
      const res = await pool.query<{ id: string }>(
        `INSERT INTO tenants (kind, name, village_id, contact, status, decided_by, decided_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id`,
        [
          opts.kind,
          opts.name,
          opts.villageId,
          contactJson,
          opts.status,
          opts.status === 'pending' ? null : sysAdmin.userId,
          opts.status === 'pending' ? null : new Date(),
          tenantOwner.userId,
        ],
      );
      const tid = res.rows[0].id;
      createdTenantIds.push(tid);
      for (const m of opts.members) {
        await pool.query(
          `INSERT INTO tenant_memberships (tenant_id, user_id, member_role, status)
           VALUES ($1, $2, $3, $4)`,
          [tid, m.userId, m.role, m.status],
        );
      }
      return tid;
    }

    tenantActiveAId = await seedTenant({
      kind: 'merchant',
      name: 'Cơ Sở Gốm Làng A',
      villageId: villageA.id,
      status: 'active',
      members: [
        { userId: tenantOwner.userId, role: 'owner', status: 'active' },
        { userId: tenantMember.userId, role: 'collaborator', status: 'active' },
      ],
    });
    tenantActiveBId = await seedTenant({
      kind: 'tour_operator',
      name: 'Lữ Hành Làng B',
      villageId: villageB.id,
      status: 'active',
      members: [{ userId: tenantOwner.userId, role: 'owner', status: 'active' }],
    });
    tenantActiveCId = await seedTenant({
      kind: 'merchant',
      name: 'Cơ Sở Ngoài Địa Bàn C',
      villageId: villageC.id,
      status: 'active',
      members: [{ userId: tenantOwner.userId, role: 'owner', status: 'active' }],
    });
    tenantPendingAId = await seedTenant({
      kind: 'merchant',
      name: 'Cơ Sở Chờ Duyệt A',
      villageId: villageA.id,
      status: 'pending',
      members: [{ userId: tenantOwner.userId, role: 'owner', status: 'pending' }],
    });
    tenantRejectedAId = await seedTenant({
      kind: 'merchant',
      name: 'Cơ Sở Bị Từ Chối A',
      villageId: villageA.id,
      status: 'rejected',
      members: [{ userId: tenantOwner.userId, role: 'owner', status: 'revoked' }],
    });
    tenantSuspendedAId = await seedTenant({
      kind: 'merchant',
      name: 'Cơ Sở Đình Chỉ A',
      villageId: villageA.id,
      status: 'suspended',
      members: [{ userId: tenantOwner.userId, role: 'owner', status: 'active' }],
    });
  });

  afterAll(async () => {
    delete process.env.AUTH_LEGACY_ADMIN_KEY;
    if (createdTenantIds.length > 0) {
      await pool.query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [createdTenantIds]);
    }
    await ctx.cleanup();
    await pool.end();
  });

  it('requires reason (>=5 chars) and persists multi-village jurisdiction on GOV assignment & PUT jurisdiction, with before/after audit', async () => {
    // Missing or short reason rejected (400 reason_required)
    for (const badReason of [undefined, '', '1234']) {
      const res = await fetch(`${ctx.baseUrl}/api/v1/users/${govTarget.userId}/roles`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sysAdmin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          role: 'ROLE_GOV_OFFICER',
          villageIds: [villageA.id, villageB.id],
          reason: badReason,
        }),
      });
      expect(res.status).toBe(400);
      expect((await res.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'reason_required' },
      });
    }

    // Rejects non-UUID / "global" / "region" values in villageIds
    for (const badIds of [['global'], ['all'], ['region-north']]) {
      const res = await fetch(`${ctx.baseUrl}/api/v1/users/${govTarget.userId}/roles`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sysAdmin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          role: 'ROLE_GOV_OFFICER',
          villageIds: badIds,
          reason: 'Phân công kiểm thử địa bàn',
        }),
      });
      expect(res.status).toBe(400);
      expect((await res.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'invalid_village' },
      });
    }

    // Non-admin cannot assign GOV role (403)
    const touristGrant = await fetch(`${ctx.baseUrl}/api/v1/users/${govTarget.userId}/roles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tourist.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'ROLE_GOV_OFFICER',
        villageIds: [villageA.id],
        reason: 'Không đủ quyền',
      }),
    });
    expect(touristGrant.status).toBe(403);

    // Assign ROLE_GOV_OFFICER with TWO villages (villageA + villageB)
    const grantRes = await fetch(`${ctx.baseUrl}/api/v1/users/${govTarget.userId}/roles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'ROLE_GOV_OFFICER',
        villageIds: [villageA.id, villageB.id],
        reason: 'Phân công cán bộ phụ trách hai làng A và B',
      }),
    });
    expect(grantRes.status).toBe(201);
    const grantBody = (await grantRes.json()) as {
      user: {
        roles: string[];
        jurisdiction: Array<{ id: string; name: string; slug: string }>;
        permissions: string[];
      };
    };
    expect(grantBody.user.roles).toContain('ROLE_GOV_OFFICER');
    expect(grantBody.user.jurisdiction.map((v) => v.id).sort()).toEqual(
      [villageA.id, villageB.id].sort(),
    );
    expect(grantBody.user.permissions).toContain('tenant.V@village');
    // Must NOT grant unimplemented future permissions
    expect(grantBody.user.permissions).not.toContain('assessment.V@village');
    expect(grantBody.user.permissions).not.toContain('txn_report.V@village');
    expect(grantBody.user.permissions).not.toContain('forecast.V@village');

    // Verify DB persisted BOTH villages in user_roles.scope_village_ids + verification='admin_assigned'
    const dbRole = await pool.query<{
      scope_village_ids: string[];
      verification: string;
    }>(
      `SELECT scope_village_ids, verification
         FROM user_roles
        WHERE user_id = $1 AND role_code = 'ROLE_GOV_OFFICER' AND status = 'active'`,
      [govTarget.userId],
    );
    expect(dbRole.rows[0].scope_village_ids.sort()).toEqual([villageA.id, villageB.id].sort());
    expect(dbRole.rows[0].verification).toBe('admin_assigned');

    // Both /api/v1/auth/me and /api/v1/users/me include jurisdiction: [{id, name, slug}]
    for (const mePath of ['/api/v1/auth/me', '/api/v1/users/me']) {
      const meRes = await fetch(`${ctx.baseUrl}${mePath}`, {
        headers: { Authorization: `Bearer ${govTarget.token}` },
      });
      expect(meRes.status).toBe(200);
      const meBody = (await meRes.json()) as {
        user: {
          jurisdiction: Array<{ id: string; name: string; slug: string }>;
          permissions: string[];
        };
      };
      expect(meBody.user.jurisdiction).toEqual([
        { id: villageA.id, name: villageA.name, slug: villageA.slug },
        { id: villageB.id, name: villageB.name, slug: villageB.slug },
      ]);
      expect(meBody.user.permissions).toContain('tenant.V@village');
    }
  });

  it('serves /api/v1/gov/jurisdiction, /gov/tenants, and /gov/tenants/:id with strict scope, DTO privacy, and forged-header resistance', async () => {
    // 1. GET /api/v1/gov/jurisdiction
    const jurRes = await fetch(`${ctx.baseUrl}/api/v1/gov/jurisdiction`, {
      headers: { Authorization: `Bearer ${govTarget.token}` },
    });
    expect(jurRes.status).toBe(200);
    expect((await jurRes.json()) as { villages: unknown[] }).toEqual({
      villages: [
        { id: villageA.id, name: villageA.name, slug: villageA.slug },
        { id: villageB.id, name: villageB.name, slug: villageB.slug },
      ],
    });

    // 2. GET /api/v1/gov/tenants => ONLY approved (active) tenants in villages A and B, NO contact/member identities
    const listRes = await fetch(`${ctx.baseUrl}/api/v1/gov/tenants`, {
      headers: { Authorization: `Bearer ${govTarget.token}` },
    });
    expect(listRes.status).toBe(200);
    const listRaw = await listRes.text();
    // Must NEVER leak contact fields or member identities
    expect(listRaw).not.toContain('0909888777');
    expect(listRaw).not.toContain('tenant-secret-contact@example.com');
    expect(listRaw).not.toContain('Chủ Hộ Bí Mật');
    expect(listRaw).not.toContain('Thành Viên Bí Mật');
    expect(listRaw).not.toContain(tenantOwner.email);
    expect(listRaw).not.toContain(tenantMember.email);
    expect(listRaw).not.toContain('contactPhone');
    expect(listRaw).not.toContain('contactEmail');

    const listBody = JSON.parse(listRaw) as {
      items: Array<{
        id: string;
        kind: string;
        name: string;
        village: { id: string; name: string; slug: string };
        status: string;
        approvedAt: string | null;
        activeMemberCount: number;
      }>;
      total: number;
    };
    const ids = listBody.items.map((t) => t.id);
    expect(ids).toContain(tenantActiveAId);
    expect(ids).toContain(tenantActiveBId);
    expect(ids).not.toContain(tenantActiveCId);
    expect(ids).not.toContain(tenantPendingAId);
    expect(ids).not.toContain(tenantRejectedAId);
    expect(ids).not.toContain(tenantSuspendedAId);

    const itemA = listBody.items.find((t) => t.id === tenantActiveAId)!;
    expect(Object.keys(itemA).sort()).toEqual([
      'activeMemberCount',
      'approvedAt',
      'id',
      'kind',
      'name',
      'status',
      'village',
    ]);
    expect(itemA.kind).toBe('merchant');
    expect(itemA.status).toBe('active');
    expect(itemA.activeMemberCount).toBe(2);
    expect(itemA.village).toEqual({ id: villageA.id, name: villageA.name, slug: villageA.slug });
    expect(itemA.approvedAt).toBeTruthy();

    // Filter by villageId inside jurisdiction + kind + q
    const filteredRes = await fetch(
      `${ctx.baseUrl}/api/v1/gov/tenants?villageId=${villageB.id}&kind=tour_operator&q=${encodeURIComponent('lu hanh')}`,
      { headers: { Authorization: `Bearer ${govTarget.token}` } },
    );
    expect(filteredRes.status).toBe(200);
    const filteredBody = (await filteredRes.json()) as { items: Array<{ id: string }> };
    expect(filteredBody.items.map((t) => t.id)).toEqual([tenantActiveBId]);

    // 3. Filter by villageId OUTSIDE jurisdiction => 403 out_of_scope
    const outOfScopeFilter = await fetch(
      `${ctx.baseUrl}/api/v1/gov/tenants?villageId=${villageC.id}`,
      { headers: { Authorization: `Bearer ${govTarget.token}` } },
    );
    expect(outOfScopeFilter.status).toBe(403);
    expect((await outOfScopeFilter.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'out_of_scope' },
    });

    // 4. GET /api/v1/gov/tenants/:id => 200 for in-scope approved, 404 for out-of-scope or non-approved
    const detailOk = await fetch(`${ctx.baseUrl}/api/v1/gov/tenants/${tenantActiveAId}`, {
      headers: { Authorization: `Bearer ${govTarget.token}` },
    });
    expect(detailOk.status).toBe(200);
    const detailOkBody = (await detailOk.json()) as { tenant: Record<string, unknown> };
    expect(Object.keys(detailOkBody.tenant).sort()).toEqual([
      'activeMemberCount',
      'approvedAt',
      'id',
      'kind',
      'name',
      'status',
      'village',
    ]);

    for (const hiddenId of [
      tenantActiveCId,
      tenantPendingAId,
      tenantRejectedAId,
      tenantSuspendedAId,
      crypto.randomUUID(),
    ]) {
      const hiddenRes = await fetch(`${ctx.baseUrl}/api/v1/gov/tenants/${hiddenId}`, {
        headers: { Authorization: `Bearer ${govTarget.token}` },
      });
      expect(hiddenRes.status, `Tenant ${hiddenId} must return 404`).toBe(404);
    }

    // 5. Forged X-Tenant-Id / X-User-Roles / X-User-Id headers have ZERO effect
    const forgedDetail = await fetch(`${ctx.baseUrl}/api/v1/gov/tenants/${tenantActiveCId}`, {
      headers: {
        Authorization: `Bearer ${govTarget.token}`,
        'X-Tenant-Id': tenantActiveCId,
        'X-User-Roles': 'ROLE_ADMIN,OWNER,ROLE_GOV_OFFICER',
        'X-User-Id': owner.userId,
      },
    });
    expect(forgedDetail.status).toBe(404);

    const forgedFilter = await fetch(
      `${ctx.baseUrl}/api/v1/gov/tenants?villageId=${villageC.id}`,
      {
        headers: {
          Authorization: `Bearer ${govTarget.token}`,
          'X-Tenant-Id': tenantActiveCId,
          'X-User-Roles': 'ROLE_ADMIN,OWNER',
        },
      },
    );
    expect(forgedFilter.status).toBe(403);

    // 6. Non-GOV users (including OWNER, SYSTEM_ADMIN, tourist) => 403 on all /api/v1/gov/*
    for (const actor of [owner, sysAdmin, tourist]) {
      for (const p of [
        '/api/v1/gov/jurisdiction',
        '/api/v1/gov/tenants',
        `/api/v1/gov/tenants/${tenantActiveAId}`,
      ]) {
        const res = await fetch(`${ctx.baseUrl}${p}`, {
          headers: { Authorization: `Bearer ${actor.token}` },
        });
        expect(res.status, `Non-GOV must get 403 on ${p}`).toBe(403);
      }
    }

    // 7. Legacy x-admin-key => 401 on all /api/v1/gov/*
    process.env.AUTH_LEGACY_ADMIN_KEY = 'enabled';
    for (const p of [
      '/api/v1/gov/jurisdiction',
      '/api/v1/gov/tenants',
      `/api/v1/gov/tenants/${tenantActiveAId}`,
    ]) {
      const res = await fetch(`${ctx.baseUrl}${p}`, {
        headers: { 'x-admin-key': env.adminImportKey! },
      });
      expect(res.status, `Legacy key must get 401 on ${p}`).toBe(401);
    }
  });

  it('updates GOV jurisdiction via PUT with audit before/after and immediately enforces 403 no_jurisdiction when cleared (no re-login)', async () => {
    // Update jurisdiction from [A, B] -> [C]
    const updateRes = await fetch(
      `${ctx.baseUrl}/api/v1/users/${govTarget.userId}/roles/ROLE_GOV_OFFICER/jurisdiction`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${sysAdmin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          villageIds: [villageC.id],
          reason: 'Điều chuyển cán bộ sang phụ trách làng C',
        }),
      },
    );
    expect(updateRes.status).toBe(200);
    const updatedUser = (await updateRes.json()) as {
      user: { jurisdiction: Array<{ id: string }> };
    };
    expect(updatedUser.user.jurisdiction.map((v) => v.id)).toEqual([villageC.id]);

    // Immediately with SAME token: villageC tenant is now visible, villageA tenant is now 404
    const detailCNow = await fetch(`${ctx.baseUrl}/api/v1/gov/tenants/${tenantActiveCId}`, {
      headers: { Authorization: `Bearer ${govTarget.token}` },
    });
    expect(detailCNow.status).toBe(200);
    const detailANow = await fetch(`${ctx.baseUrl}/api/v1/gov/tenants/${tenantActiveAId}`, {
      headers: { Authorization: `Bearer ${govTarget.token}` },
    });
    expect(detailANow.status).toBe(404);

    // Clear jurisdiction to empty list [] (public-only)
    const clearRes = await fetch(
      `${ctx.baseUrl}/api/v1/users/${govTarget.userId}/roles/ROLE_GOV_OFFICER/jurisdiction`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${sysAdmin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          villageIds: [],
          reason: 'Thu hồi địa bàn quản lý về chế độ công khai',
        }),
      },
    );
    expect(clearRes.status).toBe(200);
    const clearedUser = (await clearRes.json()) as {
      user: { jurisdiction: unknown[]; permissions: string[] };
    };
    expect(clearedUser.user.jurisdiction).toEqual([]);
    expect(clearedUser.user.permissions).not.toContain('tenant.V@village');

    // Very next request with SAME token => 403 no_jurisdiction (no re-login needed)
    for (const p of [
      '/api/v1/gov/jurisdiction',
      '/api/v1/gov/tenants',
      `/api/v1/gov/tenants/${tenantActiveCId}`,
    ]) {
      const res = await fetch(`${ctx.baseUrl}${p}`, {
        headers: { Authorization: `Bearer ${govTarget.token}` },
      });
      expect(res.status, `Cleared GOV must get 403 on ${p}`).toBe(403);
      expect((await res.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'no_jurisdiction' },
      });
    }

    // Verify audit events recorded before/after village lists
    const auditRes = await pool.query<{
      action: string;
      before: { villageIds?: string[] } | null;
      after: { villageIds?: string[] } | null;
      detail: { reason?: string } | null;
    }>(
      `SELECT action, before, after, detail
         FROM iam_audit_events
        WHERE target_id = $1
          AND action = 'iam.role.gov_jurisdiction_update'
        ORDER BY id ASC`,
      [govTarget.userId],
    );
    expect(auditRes.rows.length).toBe(2);
    expect(auditRes.rows[0].before?.villageIds?.sort()).toEqual([villageA.id, villageB.id].sort());
    expect(auditRes.rows[0].after?.villageIds).toEqual([villageC.id]);
    expect(auditRes.rows[1].before?.villageIds).toEqual([villageC.id]);
    expect(auditRes.rows[1].after?.villageIds).toEqual([]);
  });
});
