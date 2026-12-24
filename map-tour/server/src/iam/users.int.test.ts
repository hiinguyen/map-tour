import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { env } from '../env.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';

describe('AT-IAM-03: User & Business Role Admin APIs (UC-ADM-01) + Legacy Key 401 enforcement', () => {
  let ctx: IamTestContext;
  let villageId: string;
  let sysAdmin: { userId: string; token: string };
  let owner: { userId: string; token: string };
  let target: { userId: string; email: string; token: string };

  beforeAll(async () => {
    ctx = await startIamTestServer(pool);
    villageId = (
      await pool.query<{ id: string }>('SELECT id FROM villages ORDER BY name ASC LIMIT 1')
    ).rows[0].id;

    owner = await ctx.createUserWithToken({
      prefix: 'usr-owner',
      adminGrant: { profileCode: 'OWNER', scopeType: 'global' },
    });
    sysAdmin = await ctx.createUserWithToken({
      prefix: 'usr-sysadmin',
      adminGrant: { profileCode: 'SYSTEM_ADMIN', scopeType: 'global' },
    });
    target = await ctx.createUserWithToken({
      prefix: 'usr-target',
      businessRole: 'ROLE_TOURIST',
    });
    await pool.query(`UPDATE users SET full_name = 'Nguyễn Thị Làng Nghề' WHERE id = $1`, [
      target.userId,
    ]);
  });

  afterAll(async () => {
    await ctx.cleanup();
    await pool.end();
  });

  it('rejects legacy x-admin-key with 401 on EVERY IAM endpoint', async () => {
    process.env.AUTH_LEGACY_ADMIN_KEY = 'enabled';
    const iamEndpoints: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/api/v1/users' },
      { method: 'GET', path: `/api/v1/users/${target.userId}` },
      { method: 'POST', path: `/api/v1/users/${target.userId}/status` },
      { method: 'POST', path: `/api/v1/users/${target.userId}/sessions/revoke-all` },
      { method: 'POST', path: `/api/v1/users/${target.userId}/roles` },
      { method: 'POST', path: `/api/v1/users/${target.userId}/admin-grants` },
      { method: 'GET', path: '/api/v1/roles' },
      { method: 'GET', path: '/api/v1/admin-profiles' },
      { method: 'POST', path: '/api/v1/admin-profiles' },
      { method: 'GET', path: '/api/v1/tenants' },
      { method: 'GET', path: '/api/v1/tenants/mine' },
      { method: 'POST', path: '/api/v1/tenants' },
      { method: 'GET', path: '/api/v1/audit-events' },
    ];

    for (const ep of iamEndpoints) {
      const res = await fetch(`${ctx.baseUrl}${ep.path}`, {
        method: ep.method,
        headers: { 'x-admin-key': env.adminImportKey! },
      });
      expect(res.status, `Legacy key must get 401 on ${ep.method} ${ep.path}`).toBe(401);
    }
  });

  it('searches users accent-insensitively, filters by status/role/profile, and returns detailed user info', async () => {
    // Accent-insensitive search "nguyen thi lang nghe"
    const searchRes = await fetch(
      `${ctx.baseUrl}/api/v1/users?q=${encodeURIComponent('nguyen thi lang nghe')}&status=active&role=ROLE_TOURIST&page=1&pageSize=20`,
      { headers: { Authorization: `Bearer ${sysAdmin.token}` } },
    );
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as {
      items: Array<{ id: string; fullName: string; email: string }>;
      total: number;
    };
    expect(searchBody.total).toBeGreaterThanOrEqual(1);
    expect(searchBody.items.some((u) => u.id === target.userId)).toBe(true);

    // Filter by profile=SYSTEM_ADMIN
    const profileRes = await fetch(`${ctx.baseUrl}/api/v1/users?profile=SYSTEM_ADMIN`, {
      headers: { Authorization: `Bearer ${sysAdmin.token}` },
    });
    expect(profileRes.status).toBe(200);
    const profileBody = (await profileRes.json()) as { items: Array<{ id: string }> };
    expect(profileBody.items.some((u) => u.id === sysAdmin.userId)).toBe(true);
    expect(profileBody.items.some((u) => u.id === target.userId)).toBe(false);

    // Reject pageSize > 100
    const badPageSize = await fetch(`${ctx.baseUrl}/api/v1/users?pageSize=101`, {
      headers: { Authorization: `Bearer ${sysAdmin.token}` },
    });
    expect(badPageSize.status).toBe(400);

    // GET /api/v1/users/:id detail
    const detailRes = await fetch(`${ctx.baseUrl}/api/v1/users/${target.userId}`, {
      headers: { Authorization: `Bearer ${sysAdmin.token}` },
    });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      user: { id: string; revision: number };
      roles: unknown[];
      adminGrants: unknown[];
      memberships: unknown[];
      sessionSummary: { activeCount: number };
      recentAuditEvents: unknown[];
    };
    expect(detail.user.id).toBe(target.userId);
    expect(detail.sessionSummary.activeCount).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(detail.recentAuditEvents)).toBe(true);
  });

  it('locks/unlocks/deactivates/reactivates users with reason, optimistic revision, immediate session revocation, and audit', async () => {
    // Missing reason for lock => 400
    const noReason = await fetch(`${ctx.baseUrl}/api/v1/users/${target.userId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'lock' }),
    });
    expect(noReason.status).toBe(400);

    // Stale revision => 409 revision_conflict
    const staleRev = await fetch(`${ctx.baseUrl}/api/v1/users/${target.userId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'lock', reason: 'Vi phạm nội quy', revision: 999 }),
    });
    expect(staleRev.status).toBe(409);
    expect((await staleRev.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'revision_conflict' },
    });

    // Self-lock blocked => 409 cannot_self_lock
    const selfLock = await fetch(`${ctx.baseUrl}/api/v1/users/${owner.userId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'lock', reason: 'Self test' }),
    });
    expect(selfLock.status).toBe(409);
    expect((await selfLock.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'cannot_self_lock' },
    });

    // Lock target -> succeeds and revokes target's active session immediately
    const lockRes = await fetch(`${ctx.baseUrl}/api/v1/users/${target.userId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'lock', reason: 'Nghi ngờ lạm dụng', revision: 1 }),
    });
    expect(lockRes.status).toBe(200);
    const lockedBody = (await lockRes.json()) as { user: { status: string; revision: number } };
    expect(lockedBody.user.status).toBe('locked');
    expect(lockedBody.user.revision).toBe(2);

    // Target's existing access token fails IMMEDIATELY
    const targetMe = await fetch(`${ctx.baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${target.token}` },
    });
    expect(targetMe.status).toBe(401);

    // Unlock target
    const unlockRes = await fetch(`${ctx.baseUrl}/api/v1/users/${target.userId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'unlock', revision: 2 }),
    });
    expect(unlockRes.status).toBe(200);
    expect(((await unlockRes.json()) as { user: { status: string } }).user.status).toBe('active');

    // Deactivate & reactivate target
    const deactRes = await fetch(`${ctx.baseUrl}/api/v1/users/${target.userId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'deactivate', reason: 'Theo yêu cầu người dùng' }),
    });
    expect(deactRes.status).toBe(200);

    const reactRes = await fetch(`${ctx.baseUrl}/api/v1/users/${target.userId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'reactivate' }),
    });
    expect(reactRes.status).toBe(200);

    // Verify semantic audit events with before/after exist
    const audits = await pool.query<{ action: string; before: unknown; after: unknown }>(
      `SELECT action, before, after FROM iam_audit_events
        WHERE target_id = $1 AND action IN ('iam.user.lock','iam.user.unlock','iam.user.deactivate','iam.user.reactivate')`,
      [target.userId],
    );
    const actions = new Set(audits.rows.map((r) => r.action));
    expect(actions.has('iam.user.lock')).toBe(true);
    expect(actions.has('iam.user.unlock')).toBe(true);
    expect(actions.has('iam.user.deactivate')).toBe(true);
    expect(actions.has('iam.user.reactivate')).toBe(true);
    expect(audits.rows.every((r) => r.before !== null && r.after !== null)).toBe(true);
  });

  it('grants/revokes business roles, rejects derived roles, and revokes all user sessions', async () => {
    const fresh = await ctx.createUserWithToken({
      prefix: 'usr-roles',
      businessRole: 'ROLE_TOURIST',
    });

    // Rejects derived/admin roles
    for (const derived of ['ROLE_MERCHANT', 'ROLE_TOUR_OPERATOR', 'ROLE_ADMIN']) {
      const bad = await fetch(`${ctx.baseUrl}/api/v1/users/${fresh.userId}/roles`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sysAdmin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ role: derived }),
      });
      expect(bad.status).toBe(400);
      expect((await bad.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'derived_role_not_assignable' },
      });
    }

    // Grant ROLE_RESIDENT with villageId & ROLE_GOV_OFFICER with villageIds
    const grantRes = await fetch(`${ctx.baseUrl}/api/v1/users/${fresh.userId}/roles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ role: 'ROLE_RESIDENT', villageId }),
    });
    expect(grantRes.status).toBe(201);
    expect(((await grantRes.json()) as { user: { roles: string[] } }).user.roles).toContain(
      'ROLE_RESIDENT',
    );

    const grantGov = await fetch(`${ctx.baseUrl}/api/v1/users/${fresh.userId}/roles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'ROLE_GOV_OFFICER',
        villageIds: [villageId],
        reason: 'Phân công kiểm thử địa bàn làng nghề',
      }),
    });
    expect(grantGov.status).toBe(201);

    // Revoke ROLE_GOV_OFFICER
    const revGov = await fetch(
      `${ctx.baseUrl}/api/v1/users/${fresh.userId}/roles/ROLE_GOV_OFFICER/revoke`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysAdmin.token}` },
      },
    );
    expect(revGov.status).toBe(200);
    expect(((await revGov.json()) as { user: { roles: string[] } }).user.roles).not.toContain(
      'ROLE_GOV_OFFICER',
    );

    // Revoke all sessions of fresh user -> access token immediately 401
    const revokeAllRes = await fetch(
      `${ctx.baseUrl}/api/v1/users/${fresh.userId}/sessions/revoke-all`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysAdmin.token}` },
      },
    );
    expect(revokeAllRes.status).toBe(200);
    const freshMe = await fetch(`${ctx.baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${fresh.token}` },
    });
    expect(freshMe.status).toBe(401);
  });
});
