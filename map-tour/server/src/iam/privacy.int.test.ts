import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';

describe('AT-IAM-03: Privacy & DTO Field Projection (TENANT_SCOPE_POLICY §6)', () => {
  let ctx: IamTestContext;
  let sysAdmin: { userId: string; email: string; token: string };
  let moderator: { userId: string; email: string; token: string };
  let editor: { userId: string; email: string; token: string };
  let govOfficer: { userId: string; email: string; token: string };
  let tenantOwner: { userId: string; email: string; token: string };
  let tenantManager: { userId: string; email: string; token: string };
  let tenantCollab: { userId: string; email: string; token: string };
  let tenantId: string;
  const createdTenantIds: string[] = [];

  beforeAll(async () => {
    ctx = await startIamTestServer(pool);
    sysAdmin = await ctx.createUserWithToken({
      prefix: 'priv-sysadmin',
      adminGrant: { profileCode: 'SYSTEM_ADMIN', scopeType: 'global' },
    });
    moderator = await ctx.createUserWithToken({
      prefix: 'priv-mod',
      adminGrant: { profileCode: 'CONTENT_MODERATOR', scopeType: 'global' },
    });
    editor = await ctx.createUserWithToken({
      prefix: 'priv-ed',
      adminGrant: { profileCode: 'DATA_EDITOR', scopeType: 'global' },
    });
    govOfficer = await ctx.createUserWithToken({
      prefix: 'priv-gov',
      businessRole: 'ROLE_GOV_OFFICER',
    });
    tenantOwner = await ctx.createUserWithToken({
      prefix: 'priv-towner',
      businessRole: 'ROLE_TOURIST',
    });
    tenantManager = await ctx.createUserWithToken({
      prefix: 'priv-tmgr',
      businessRole: 'ROLE_TOURIST',
    });
    tenantCollab = await ctx.createUserWithToken({
      prefix: 'priv-tcollab',
      businessRole: 'ROLE_TOURIST',
    });

    // Give every tenant member a phone number to assert it never leaks in tenant member DTOs
    await pool.query(`UPDATE users SET phone = '0987654321' WHERE id = ANY($1::uuid[])`, [
      [tenantOwner.userId, tenantManager.userId, tenantCollab.userId],
    ]);

    // Apply, approve, and add manager + collaborator
    const applyRes = await fetch(`${ctx.baseUrl}/api/v1/tenants`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tenantOwner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        kind: 'merchant',
        name: 'Cơ sở Quyền Riêng Tư Test',
      }),
    });
    expect(applyRes.status).toBe(201);
    tenantId = ((await applyRes.json()) as { tenant: { id: string } }).tenant.id;
    createdTenantIds.push(tenantId);

    const approveRes = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantId}/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ decision: 'approve' }),
    });
    expect(approveRes.status).toBe(200);

    for (const [email, memberRole] of [
      [tenantManager.email, 'manager'],
      [tenantCollab.email, 'collaborator'],
    ] as const) {
      const addRes = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantId}/members`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tenantOwner.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, memberRole }),
      });
      expect(addRes.status).toBe(201);
    }
  });

  afterAll(async () => {
    if (createdTenantIds.length > 0) {
      await pool.query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [createdTenantIds]);
    }
    await ctx.cleanup();
    await pool.end();
  });

  it('never leaks passwordHash or refreshTokenHash on /users/me or /users/:id', async () => {
    const meRes = await fetch(`${ctx.baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${tenantOwner.token}` },
    });
    expect(meRes.status).toBe(200);
    const meText = await meRes.text();
    expect(meText).not.toContain('password_hash');
    expect(meText).not.toContain('passwordHash');
    expect(meText).not.toContain('refresh_token_hash');
    expect(meText).not.toContain('argon2id');
    const meBody = JSON.parse(meText) as { user: { email: string; phone: string | null } };
    expect(meBody.user.email).toBe(tenantOwner.email);
    expect(meBody.user.phone).toBe('0987654321');

    const detailRes = await fetch(`${ctx.baseUrl}/api/v1/users/${tenantOwner.userId}`, {
      headers: { Authorization: `Bearer ${sysAdmin.token}` },
    });
    expect(detailRes.status).toBe(200);
    const detailText = await detailRes.text();
    expect(detailText).not.toContain('password_hash');
    expect(detailText).not.toContain('passwordHash');
    expect(detailText).not.toContain('refresh_token_hash');
    expect(detailText).not.toContain('argon2id');
    const detailBody = JSON.parse(detailText) as {
      user: { email: string; phone: string | null };
    };
    expect(detailBody.user.email).toBe(tenantOwner.email);
    expect(detailBody.user.phone).toBe('0987654321');
  });

  it('enforces §6 tenant member DTO projection: owner/manager see email (no phone); collaborator sees NO email and NO phone', async () => {
    for (const actor of [tenantOwner, tenantManager]) {
      const res = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantId}/members`, {
        headers: { Authorization: `Bearer ${actor.token}` },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { items: Array<Record<string, unknown>> };
      expect(body.items.length).toBe(3);
      for (const m of body.items) {
        expect(typeof m.email).toBe('string');
        expect('phone' in m).toBe(false);
        expect('passwordHash' in m).toBe(false);
      }
    }

    // Collaborator: MUST NOT receive any member email or phone
    const collabRes = await fetch(`${ctx.baseUrl}/api/v1/tenants/${tenantId}/members`, {
      headers: { Authorization: `Bearer ${tenantCollab.token}` },
    });
    expect(collabRes.status).toBe(200);
    const collabText = await collabRes.text();
    expect(collabText).not.toContain(tenantOwner.email);
    expect(collabText).not.toContain(tenantManager.email);
    expect(collabText).not.toContain('0987654321');
    const collabBody = JSON.parse(collabText) as { items: Array<Record<string, unknown>> };
    expect(collabBody.items.length).toBe(3);
    for (const m of collabBody.items) {
      expect(Object.keys(m).sort()).toEqual([
        'fullName',
        'joinedAt',
        'memberRole',
        'status',
        'userId',
      ]);
    }
  });

  it('blocks CONTENT_MODERATOR, DATA_EDITOR, and ROLE_GOV_OFFICER from user PII endpoints', async () => {
    for (const actor of [moderator, editor, govOfficer]) {
      const usersList = await fetch(`${ctx.baseUrl}/api/v1/users`, {
        headers: { Authorization: `Bearer ${actor.token}` },
      });
      expect(usersList.status).toBe(403);

      const userDetail = await fetch(`${ctx.baseUrl}/api/v1/users/${tenantOwner.userId}`, {
        headers: { Authorization: `Bearer ${actor.token}` },
      });
      expect(userDetail.status).toBe(403);

      const tenantsList = await fetch(`${ctx.baseUrl}/api/v1/tenants`, {
        headers: { Authorization: `Bearer ${actor.token}` },
      });
      expect(tenantsList.status).toBe(403);

      const auditList = await fetch(`${ctx.baseUrl}/api/v1/audit-events`, {
        headers: { Authorization: `Bearer ${actor.token}` },
      });
      expect(auditList.status).toBe(403);
    }

    // Legacy x-admin-key MUST return 401 on EVERY IAM endpoint
    const legacyKey = process.env.ADMIN_API_KEY || 'test-legacy-key';
    const iamEndpoints = [
      '/api/v1/users',
      `/api/v1/users/${tenantOwner.userId}`,
      '/api/v1/roles',
      '/api/v1/admin-profiles',
      '/api/v1/tenants',
      '/api/v1/tenants/mine',
      `/api/v1/tenants/${tenantId}`,
      `/api/v1/tenants/${tenantId}/members`,
      '/api/v1/audit-events',
    ];
    for (const path of iamEndpoints) {
      const res = await fetch(`${ctx.baseUrl}${path}`, {
        headers: { 'x-admin-key': legacyKey },
      });
      expect(res.status, `Expected 401 for x-admin-key on ${path}`).toBe(401);
    }
  });
});
