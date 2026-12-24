import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';

describe('AT-IAM-03: Audit Events Query API (filters, ordering, IP visibility, read-only, Bearer-only)', () => {
  let ctx: IamTestContext;
  let owner: { userId: string; email: string; token: string };
  let sysAdmin: { userId: string; email: string; token: string };
  let moderator: { userId: string; email: string; token: string };
  let editor: { userId: string; email: string; token: string };
  let tourist: { userId: string; email: string; token: string };
  let targetUser: { userId: string; email: string; token: string };
  let auditViewerProfileCode: string;
  let auditViewer: { userId: string; email: string; token: string };

  beforeAll(async () => {
    ctx = await startIamTestServer(pool);
    owner = await ctx.createUserWithToken({
      prefix: 'aud-owner',
      adminGrant: { profileCode: 'OWNER', scopeType: 'global' },
    });
    sysAdmin = await ctx.createUserWithToken({
      prefix: 'aud-sysadmin',
      adminGrant: { profileCode: 'SYSTEM_ADMIN', scopeType: 'global' },
    });
    moderator = await ctx.createUserWithToken({
      prefix: 'aud-mod',
      adminGrant: { profileCode: 'CONTENT_MODERATOR', scopeType: 'global' },
    });
    editor = await ctx.createUserWithToken({
      prefix: 'aud-ed',
      adminGrant: { profileCode: 'DATA_EDITOR', scopeType: 'global' },
    });
    tourist = await ctx.createUserWithToken({
      prefix: 'aud-tour',
      businessRole: 'ROLE_TOURIST',
    });
    targetUser = await ctx.createUserWithToken({
      prefix: 'aud-target',
      businessRole: 'ROLE_TOURIST',
    });

    // Create a custom profile with audit.V ONLY (neither OWNER nor SYSTEM_ADMIN) to verify IP masking
    auditViewerProfileCode = `AUDIT_VIEWER_${Date.now().toString().slice(-6)}`;
    const createProfileRes = await fetch(`${ctx.baseUrl}/api/v1/admin-profiles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        code: auditViewerProfileCode,
        name: 'Audit Viewer Test',
        description: 'Can view audit log without IP',
        permissions: ['audit.V'],
      }),
    });
    expect(createProfileRes.status).toBe(201);

    auditViewer = await ctx.createUserWithToken({
      prefix: 'aud-viewer',
      adminGrant: { profileCode: auditViewerProfileCode, scopeType: 'global' },
    });
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM admin_grants WHERE profile_code = $1`, [auditViewerProfileCode]);
    await pool.query(`DELETE FROM admin_profiles WHERE code = $1`, [auditViewerProfileCode]);
    await ctx.cleanup();
    await pool.end();
  });

  it('rejects unauthenticated and legacy x-admin-key with 401, and non-audit.V principals with 403', async () => {
    const legacyKey = process.env.ADMIN_API_KEY || 'test-legacy-key';

    const unauth = await fetch(`${ctx.baseUrl}/api/v1/audit-events`);
    expect(unauth.status).toBe(401);

    const withLegacyKey = await fetch(`${ctx.baseUrl}/api/v1/audit-events`, {
      headers: { 'x-admin-key': legacyKey },
    });
    expect(withLegacyKey.status).toBe(401);

    for (const actor of [tourist, moderator, editor]) {
      const denied = await fetch(`${ctx.baseUrl}/api/v1/audit-events`, {
        headers: { Authorization: `Bearer ${actor.token}` },
      });
      expect(denied.status).toBe(403);
    }
  });

  it('supports newest-first ordering, all query filters, IP visibility rules, and exposes no write endpoints', async () => {
    const beforeMutations = new Date().toISOString();

    // Generate two distinct semantic audit events on targetUser
    const grantRole = await fetch(`${ctx.baseUrl}/api/v1/users/${targetUser.userId}/roles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'ROLE_GOV_OFFICER',
        villageIds: [],
        reason: 'Phân công kiểm thử truy vấn nhật ký audit',
      }),
    });
    expect(grantRole.status).toBe(201);

    const revokeRole = await fetch(
      `${ctx.baseUrl}/api/v1/users/${targetUser.userId}/roles/ROLE_GOV_OFFICER/revoke`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sysAdmin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Thu hồi sau kiểm thử audit' }),
      },
    );
    expect(revokeRole.status).toBe(200);

    const afterMutations = new Date(Date.now() + 5_000).toISOString();

    // Filter by actorUserId + targetType + targetId + outcome + from + to
    const qs = new URLSearchParams({
      actorUserId: sysAdmin.userId,
      targetType: 'user',
      targetId: targetUser.userId,
      outcome: 'success',
      from: beforeMutations,
      to: afterMutations,
      page: '1',
      pageSize: '20',
    });

    const ownerRes = await fetch(`${ctx.baseUrl}/api/v1/audit-events?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(ownerRes.status).toBe(200);
    const ownerBody = (await ownerRes.json()) as {
      items: Array<{
        id: string;
        occurredAt: string;
        actorUserId: string;
        action: string;
        targetType: string;
        targetId: string;
        outcome: string;
        ip?: string | null;
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
      }>;
      total: number;
      page: number;
      pageSize: number;
    };

    expect(ownerBody.total).toBeGreaterThanOrEqual(2);
    expect(ownerBody.page).toBe(1);
    expect(ownerBody.pageSize).toBe(20);
    // Newest first: iam.role.revoke occurred after iam.role.grant
    const actions = ownerBody.items.map((item) => item.action);
    const revokeIdx = actions.indexOf('iam.role.revoke');
    const grantIdx = actions.indexOf('iam.role.grant');
    expect(revokeIdx).toBeGreaterThanOrEqual(0);
    expect(grantIdx).toBeGreaterThan(revokeIdx);
    // OWNER sees ip field
    expect('ip' in ownerBody.items[0]).toBe(true);
    // Audit rows contain before/after snapshots
    expect(ownerBody.items[revokeIdx].before).toBeTruthy();
    expect(ownerBody.items[revokeIdx].after).toBeTruthy();

    // SYSTEM_ADMIN also sees ip field
    const sysRes = await fetch(
      `${ctx.baseUrl}/api/v1/audit-events?action=iam.role.grant&targetId=${targetUser.userId}`,
      { headers: { Authorization: `Bearer ${sysAdmin.token}` } },
    );
    expect(sysRes.status).toBe(200);
    const sysBody = (await sysRes.json()) as { items: Array<Record<string, unknown>> };
    expect(sysBody.items.length).toBe(1);
    expect('ip' in sysBody.items[0]).toBe(true);

    // Non-OWNER/SYSTEM_ADMIN with audit.V can query events, but ip field is omitted
    const viewerRes = await fetch(
      `${ctx.baseUrl}/api/v1/audit-events?action=iam.role.grant&targetId=${targetUser.userId}`,
      { headers: { Authorization: `Bearer ${auditViewer.token}` } },
    );
    expect(viewerRes.status).toBe(200);
    const viewerBody = (await viewerRes.json()) as { items: Array<Record<string, unknown>> };
    expect(viewerBody.items.length).toBe(1);
    expect('ip' in viewerBody.items[0]).toBe(false);

    // Invalid query parameters return 400
    const badOutcome = await fetch(`${ctx.baseUrl}/api/v1/audit-events?outcome=weird`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(badOutcome.status).toBe(400);

    const badActor = await fetch(`${ctx.baseUrl}/api/v1/audit-events?actorUserId=not-a-uuid`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(badActor.status).toBe(400);

    const badPageSize = await fetch(`${ctx.baseUrl}/api/v1/audit-events?pageSize=250`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(badPageSize.status).toBe(400);

    // No write endpoints exist on /api/v1/audit-events
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      const writeRes = await fetch(`${ctx.baseUrl}/api/v1/audit-events`, {
        method,
        headers: {
          Authorization: `Bearer ${owner.token}`,
          'Content-Type': 'application/json',
        },
        body: method === 'DELETE' ? undefined : JSON.stringify({ action: 'tamper' }),
      });
      expect(writeRes.status).toBe(404);
    }
  });
});
