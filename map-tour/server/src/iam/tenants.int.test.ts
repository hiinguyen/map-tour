import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';

describe('AT-IAM-03: Tenants & Memberships (lifecycle, cross-tenant IDOR, suspended block, owner protection)', () => {
  let ctx: IamTestContext;
  let villageSlug: string;
  let sysAdmin: { userId: string; token: string };
  let ownerA: { userId: string; email: string; token: string };
  let managerA: { userId: string; email: string; token: string };
  let collabA: { userId: string; email: string; token: string };
  let ownerB: { userId: string; email: string; token: string };
  const createdTenantIds: string[] = [];

  beforeAll(async () => {
    ctx = await startIamTestServer(pool);
    villageSlug = (
      await pool.query<{ slug: string }>(
        'SELECT slug FROM villages WHERE slug IS NOT NULL ORDER BY name ASC LIMIT 1',
      )
    ).rows[0].slug;

    sysAdmin = await ctx.createUserWithToken({
      prefix: 'ten-sysadmin',
      adminGrant: { profileCode: 'SYSTEM_ADMIN', scopeType: 'global' },
    });
    ownerA = await ctx.createUserWithToken({
      prefix: 'ten-ownera',
      businessRole: 'ROLE_TOURIST',
    });
    managerA = await ctx.createUserWithToken({
      prefix: 'ten-mgra',
      businessRole: 'ROLE_TOURIST',
    });
    collabA = await ctx.createUserWithToken({
      prefix: 'ten-collaba',
      businessRole: 'ROLE_TOURIST',
    });
    ownerB = await ctx.createUserWithToken({
      prefix: 'ten-ownerb',
      businessRole: 'ROLE_TOURIST',
    });
  });

  afterAll(async () => {
    if (createdTenantIds.length > 0) {
      await pool.query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [createdTenantIds]);
    }
    await ctx.cleanup();
    await pool.end();
  });

  it('runs full tenant lifecycle, blocks self-activation, enforces max 3 pending, and blocks suspended tenant members', async () => {
    // 1. Apply for merchant tenant A
    const applyRes = await fetch(`${ctx.baseUrl}/api/v1/tenants`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        kind: 'merchant',
        name: 'Cơ sở Giò Chả Ước Lễ A',
        villageSlug,
        contactPhone: '0901234567',
        contactEmail: 'shopa@example.com',
        description: 'Sản xuất truyền thống',
      }),
    });
    expect(applyRes.status).toBe(201);
    const tenantAId = ((await applyRes.json()) as { tenant: { id: string; status: string } })
      .tenant.id;
    createdTenantIds.push(tenantAId);

    // Self-registered applicant CANNOT self-activate (403) and does NOT yet have ROLE_MERCHANT
    const selfApprove = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantAId}/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ decision: 'approve' }),
    });
    expect(selfApprove.status).toBe(403);

    const meBeforeApprove = await fetch(`${ctx.baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${ownerA.token}` },
    });
    expect(((await meBeforeApprove.json()) as { user: { roles: string[] } }).user.roles).not.toContain(
      'ROLE_MERCHANT',
    );

    // Max 3 pending applications per user
    for (let i = 2; i <= 3; i += 1) {
      const r = await fetch(`${ctx.baseUrl}/api/v1/tenants`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ownerA.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ kind: 'tour_operator', name: `Pending Extra ${i}` }),
      });
      expect(r.status).toBe(201);
      createdTenantIds.push(((await r.json()) as { tenant: { id: string } }).tenant.id);
    }
    const fourthPending = await fetch(`${ctx.baseUrl}/api/v1/tenants`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ kind: 'merchant', name: 'Pending Extra 4' }),
    });
    expect(fourthPending.status).toBe(409);
    expect((await fourthPending.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'max_pending_tenants' },
    });

    // GET /api/v1/tenants/mine shows pending tenants
    const mineRes = await fetch(`${ctx.baseUrl}/api/v1/tenants/mine`, {
      headers: { Authorization: `Bearer ${ownerA.token}` },
    });
    expect(mineRes.status).toBe(200);
    expect(((await mineRes.json()) as { items: unknown[] }).items.length).toBe(3);

    // SYSTEM_ADMIN lists & approves Tenant A
    const adminList = await fetch(`${ctx.baseUrl}/api/v1/tenants?status=pending&kind=merchant`, {
      headers: { Authorization: `Bearer ${sysAdmin.token}` },
    });
    expect(adminList.status).toBe(200);
    expect(
      ((await adminList.json()) as { items: Array<{ id: string }> }).items.some(
        (t) => t.id === tenantAId,
      ),
    ).toBe(true);

    const approveRes = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantAId}/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ decision: 'approve', note: 'Đủ điều kiện' }),
    });
    expect(approveRes.status).toBe(200);
    expect(((await approveRes.json()) as { tenant: { status: string } }).tenant.status).toBe(
      'active',
    );

    // ownerA immediately derives ROLE_MERCHANT on /users/me!
    const meAfterApprove = await fetch(`${ctx.baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${ownerA.token}` },
    });
    expect(((await meAfterApprove.json()) as { user: { roles: string[] } }).user.roles).toContain(
      'ROLE_MERCHANT',
    );

    // ownerA updates active tenant & adds managerA + collabA
    const patchRes = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantAId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${ownerA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Cơ sở Giò Chả Ước Lễ A (Đã cập nhật)' }),
    });
    expect(patchRes.status).toBe(200);

    // Nobody can assign owner via member endpoint
    const addOwnerAttempt = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantAId}/members`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: managerA.email, memberRole: 'owner' }),
    });
    expect(addOwnerAttempt.status).toBe(400);

    const addMgr = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantAId}/members`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: managerA.email, memberRole: 'manager' }),
    });
    expect(addMgr.status).toBe(201);

    const addCollab = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantAId}/members`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${managerA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: collabA.email, memberRole: 'collaborator' }),
    });
    expect(addCollab.status).toBe(201);

    // Manager cannot revoke owner (403); owner cannot revoke last owner (409)
    const mgrRevokeOwner = await fetch(
      `${ctx.baseUrl}/api/v1/tenants/${tenantAId}/members/${ownerA.userId}/revoke`,
      { method: 'POST', headers: { Authorization: `Bearer ${managerA.token}` } },
    );
    expect(mgrRevokeOwner.status).toBe(403);

    const revokeLastOwner = await fetch(
      `${ctx.baseUrl}/api/v1/tenants/${tenantAId}/members/${ownerA.userId}/revoke`,
      { method: 'POST', headers: { Authorization: `Bearer ${ownerA.token}` } },
    );
    expect(revokeLastOwner.status).toBe(409);
    expect((await revokeLastOwner.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'last_tenant_owner' },
    });

    // Collaborator cannot update tenant or add members (403)
    const collabPatch = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantAId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${collabA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Collab Hijack' }),
    });
    expect(collabPatch.status).toBe(403);

    // Cross-tenant IDOR: create & approve Tenant B for ownerB, then verify ownerA gets 404 on EVERY Tenant B endpoint
    const applyB = await fetch(`${ctx.baseUrl}/api/v1/tenants`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerB.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ kind: 'tour_operator', name: 'Lữ Hành B' }),
    });
    const tenantBId = ((await applyB.json()) as { tenant: { id: string } }).tenant.id;
    createdTenantIds.push(tenantBId);
    await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantBId}/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ decision: 'approve' }),
    });

    const idorChecks: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [
      { method: 'GET', path: `/api/v1/tenants/${tenantBId}` },
      { method: 'PATCH', path: `/api/v1/tenants/${tenantBId}`, body: { name: 'IDOR' } },
      { method: 'GET', path: `/api/v1/tenants/${tenantBId}/members` },
      {
        method: 'POST',
        path: `/api/v1/tenants/${tenantBId}/members`,
        body: { email: collabA.email, memberRole: 'collaborator' },
      },
      {
        method: 'POST',
        path: `/api/v1/tenants/${tenantBId}/members/${ownerB.userId}/revoke`,
      },
    ];
    for (const check of idorChecks) {
      const res = await fetch(`${ctx.baseUrl}${check.path}`, {
        method: check.method,
        headers: {
          Authorization: `Bearer ${ownerA.token}`,
          ...(check.body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(check.body ? { body: JSON.stringify(check.body) } : {}),
      });
      expect(res.status, `Cross-tenant IDOR must return 404 on ${check.method} ${check.path}`).toBe(
        404,
      );
    }

    // Suspend Tenant A -> blocks all member access AND removes ROLE_MERCHANT immediately
    const suspendRes = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantAId}/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ decision: 'suspend', note: 'Tạm đình chỉ kiểm tra' }),
    });
    expect(suspendRes.status).toBe(200);

    const ownerGetSuspended = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantAId}`, {
      headers: { Authorization: `Bearer ${ownerA.token}` },
    });
    expect(ownerGetSuspended.status).toBe(403);

    const ownerPatchSuspended = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantAId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${ownerA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Should Fail' }),
    });
    expect(ownerPatchSuspended.status).toBe(403);

    const meWhileSuspended = await fetch(`${ctx.baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${ownerA.token}` },
    });
    expect(((await meWhileSuspended.json()) as { user: { roles: string[] } }).user.roles).not.toContain(
      'ROLE_MERCHANT',
    );

    // Reactivate -> restored; revoke collaborator succeeds
    const reactRes = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantAId}/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ decision: 'reactivate' }),
    });
    expect(reactRes.status).toBe(200);

    const revokeCollab = await fetch(
      `${ctx.baseUrl}/api/v1/tenants/${tenantAId}/members/${collabA.userId}/revoke`,
      { method: 'POST', headers: { Authorization: `Bearer ${ownerA.token}` } },
    );
    expect(revokeCollab.status).toBe(200);
  });
});
