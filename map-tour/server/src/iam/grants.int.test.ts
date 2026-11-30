import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';
import { enrollActiveTotpDirect } from './mfaService.js';
import { loadPrincipal } from './principal.js';
import { createSession } from './sessions.js';
import { signAccessToken } from './tokens.js';

describe('AT-IAM-03: Admin Profiles, Admin Grants, Owner Protection & Escalation Prevention', () => {
  let ctx: IamTestContext;
  let villageId: string;
  let owner: { userId: string; token: string };
  let ownerGrantId: string;
  let sysAdmin: { userId: string; token: string };
  let tourist: { userId: string; token: string };
  const createdProfiles: string[] = [];

  beforeAll(async () => {
    ctx = await startIamTestServer(pool);
    villageId = (
      await pool.query<{ id: string }>('SELECT id FROM villages ORDER BY name ASC LIMIT 1')
    ).rows[0].id;

    // Ensure only our test OWNER is active so we can reliably test 409 last_owner
    await pool.query(
      `UPDATE admin_grants SET status = 'revoked', revoked_at = now(), reason = 'test_reset'
        WHERE profile_code = 'OWNER' AND status = 'active'`,
    );

    owner = await ctx.createUserWithToken({
      prefix: 'gr-owner',
      adminGrant: { profileCode: 'OWNER', scopeType: 'global' },
    });
    ownerGrantId = (
      await pool.query<{ id: string }>(
        `SELECT id FROM admin_grants WHERE user_id = $1 AND profile_code = 'OWNER' AND status = 'active'`,
        [owner.userId],
      )
    ).rows[0].id;

    sysAdmin = await ctx.createUserWithToken({
      prefix: 'gr-sysadmin',
      adminGrant: { profileCode: 'SYSTEM_ADMIN', scopeType: 'global' },
    });

    tourist = await ctx.createUserWithToken({
      prefix: 'gr-tourist',
      businessRole: 'ROLE_TOURIST',
    });
  });

  afterAll(async () => {
    if (createdProfiles.length > 0) {
      await pool.query(
        `DELETE FROM admin_grants WHERE profile_code = ANY($1::text[])`,
        [createdProfiles],
      );
      await pool.query(
        `DELETE FROM admin_profiles WHERE code = ANY($1::text[])`,
        [createdProfiles],
      );
    }
    await ctx.cleanup();
    await pool.end();
  });

  it('lists roles & admin profiles, blocks system profile mutation, blocks dangerous/ceiling-exceeding perms, and blocks archiving profile in use', async () => {
    // GET /api/v1/roles & /api/v1/admin-profiles
    const rolesRes = await fetch(`${ctx.baseUrl}/api/v1/roles`, {
      headers: { Authorization: `Bearer ${sysAdmin.token}` },
    });
    expect(rolesRes.status).toBe(200);
    const rolesBody = (await rolesRes.json()) as { items: Array<{ code: string }> };
    expect(rolesBody.items.map((r) => r.code)).toEqual([
      'ROLE_TOURIST',
      'ROLE_RESIDENT',
      'ROLE_MERCHANT',
      'ROLE_TOUR_OPERATOR',
      'ROLE_GOV_OFFICER',
      'ROLE_ADMIN',
    ]);

    const profilesRes = await fetch(`${ctx.baseUrl}/api/v1/admin-profiles`, {
      headers: { Authorization: `Bearer ${sysAdmin.token}` },
    });
    expect(profilesRes.status).toBe(200);
    expect(((await profilesRes.json()) as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(
      5,
    );

    // SYSTEM_ADMIN cannot create/edit custom profiles (403)
    const sysCreate = await fetch(`${ctx.baseUrl}/api/v1/admin-profiles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        code: 'SYS_ATTEMPT',
        name: 'Forbidden',
        permissions: ['village.V'],
      }),
    });
    expect(sysCreate.status).toBe(403);

    // System profile immutable => 409 system_profile
    const editSystem = await fetch(`${ctx.baseUrl}/api/v1/admin-profiles/DATA_EDITOR`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Hacked' }),
    });
    expect(editSystem.status).toBe(409);
    expect((await editSystem.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'system_profile' },
    });

    const archiveSystem = await fetch(`${ctx.baseUrl}/api/v1/admin-profiles/OWNER/archive`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(archiveSystem.status).toBe(409);
    expect((await archiveSystem.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'system_profile' },
    });

    // Dangerous permissions rejected => 400 dangerous_permission with list
    const dangerousRes = await fetch(`${ctx.baseUrl}/api/v1/admin-profiles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        code: 'DANGEROUS_CUSTOM',
        name: 'Dangerous',
        permissions: ['village.V', 'iam_grant.C', 'iam_profile.U'],
      }),
    });
    expect(dangerousRes.status).toBe(400);
    expect((await dangerousRes.json()) as Record<string, unknown>).toMatchObject({
      error: {
        code: 'dangerous_permission',
        details: { dangerousPermissions: ['iam_grant.C', 'iam_profile.U'] },
      },
    });

    // Exceeds Admin ceiling => 400 exceeds_admin_ceiling
    const ceilingRes = await fetch(`${ctx.baseUrl}/api/v1/admin-profiles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        code: 'CEILING_CUSTOM',
        name: 'Over Ceiling',
        permissions: ['booking.C', 'payment.C'],
      }),
    });
    expect(ceilingRes.status).toBe(400);
    expect((await ceilingRes.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'exceeds_admin_ceiling' },
    });

    // Valid custom profile creation + update + archive-in-use (409) + archive + restore
    const customCode = `CUSTOM_VIEWER_${Date.now().toString().slice(-4)}`;
    createdProfiles.push(customCode);

    const createOk = await fetch(`${ctx.baseUrl}/api/v1/admin-profiles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        code: customCode,
        name: 'Custom Viewer',
        description: 'Xem tài nguyên',
        permissions: ['resource.V', 'contribution.V'],
      }),
    });
    expect(createOk.status).toBe(201);

    const patchOk = await fetch(`${ctx.baseUrl}/api/v1/admin-profiles/${customCode}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Custom Viewer Updated',
        permissions: ['resource.V', 'contribution.V', 'village.V'],
      }),
    });
    expect(patchOk.status).toBe(200);

    // Grant custom profile to tourist -> archive MUST fail with 409 profile_in_use
    const grantCustom = await fetch(`${ctx.baseUrl}/api/v1/users/${tourist.userId}/admin-grants`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        profileCode: customCode,
        scopeType: 'village',
        villageIds: [villageId],
        reason: 'Assign custom viewer',
      }),
    });
    expect(grantCustom.status).toBe(201);
    const grantCustomId = ((await grantCustom.json()) as { grant: { id: string } }).grant.id;

    const archiveInUse = await fetch(`${ctx.baseUrl}/api/v1/admin-profiles/${customCode}/archive`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(archiveInUse.status).toBe(409);
    expect((await archiveInUse.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'profile_in_use' },
    });

    // Revoke grant -> archive succeeds -> restore succeeds
    const revokeCustom = await fetch(
      `${ctx.baseUrl}/api/v1/users/${tourist.userId}/admin-grants/${grantCustomId}/revoke`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${owner.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: 'End assignment' }),
      },
    );
    expect(revokeCustom.status).toBe(200);

    const archiveOk = await fetch(`${ctx.baseUrl}/api/v1/admin-profiles/${customCode}/archive`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(archiveOk.status).toBe(200);
    expect(((await archiveOk.json()) as { profile: { status: string } }).profile.status).toBe(
      'archived',
    );

    const restoreOk = await fetch(`${ctx.baseUrl}/api/v1/admin-profiles/${customCode}/restore`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(restoreOk.status).toBe(200);
    expect(((await restoreOk.json()) as { profile: { status: string } }).profile.status).toBe(
      'active',
    );
  });

  it('enforces OWNER protection, blocks SYSTEM_ADMIN from altering admins, and applies grant/revoke immediately without re-login', async () => {
    // 1. SYSTEM_ADMIN cannot grant admin profiles (403)
    const sysGrant = await fetch(`${ctx.baseUrl}/api/v1/users/${tourist.userId}/admin-grants`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        profileCode: 'DATA_EDITOR',
        scopeType: 'global',
        reason: 'Privilege escalation attempt',
      }),
    });
    expect(sysGrant.status).toBe(403);

    // 2. SYSTEM_ADMIN cannot lock, revoke sessions, or change roles of an admin user (403 admin_target_requires_owner)
    const sysLockOwner = await fetch(`${ctx.baseUrl}/api/v1/users/${owner.userId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'lock', reason: 'Attempt to lock owner' }),
    });
    expect(sysLockOwner.status).toBe(403);
    expect((await sysLockOwner.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'admin_target_requires_owner' },
    });

    const sysRevokeOwnerSessions = await fetch(
      `${ctx.baseUrl}/api/v1/users/${owner.userId}/sessions/revoke-all`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysAdmin.token}` },
      },
    );
    expect(sysRevokeOwnerSessions.status).toBe(403);
    expect((await sysRevokeOwnerSessions.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'admin_target_requires_owner' },
    });

    const sysChangeOwnerRole = await fetch(`${ctx.baseUrl}/api/v1/users/${owner.userId}/roles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdmin.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ role: 'ROLE_TOURIST' }),
    });
    expect(sysChangeOwnerRole.status).toBe(403);
    expect((await sysChangeOwnerRole.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'admin_target_requires_owner' },
    });

    // 3. OWNER cannot grant to self (403 cannot_self_grant)
    const selfGrant = await fetch(`${ctx.baseUrl}/api/v1/users/${owner.userId}/admin-grants`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        profileCode: 'DATA_EDITOR',
        scopeType: 'global',
        reason: 'Self grant',
      }),
    });
    expect(selfGrant.status).toBe(403);
    expect((await selfGrant.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'cannot_self_grant' },
    });

    // 4. OWNER cannot be granted with village scope (400 owner_requires_global_scope)
    const villageOwner = await fetch(`${ctx.baseUrl}/api/v1/users/${tourist.userId}/admin-grants`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        profileCode: 'OWNER',
        scopeType: 'village',
        villageIds: [villageId],
        reason: 'Invalid village owner',
      }),
    });
    expect(villageOwner.status).toBe(400);
    expect((await villageOwner.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'owner_requires_global_scope' },
    });

    // 5. Revoking the LAST active OWNER grant => 409 last_owner
    const revokeLastOwner = await fetch(
      `${ctx.baseUrl}/api/v1/users/${owner.userId}/admin-grants/${ownerGrantId}/revoke`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${owner.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Try removing last owner' }),
      },
    );
    expect(revokeLastOwner.status).toBe(409);
    expect((await revokeLastOwner.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'last_owner' },
    });

    // 6. Mid-session grant requires a fresh MFA-verified login; grant revocation stays immediate!
    const beforeGrant = await fetch(`${ctx.baseUrl}/api/admin/surveys/forms`, {
      headers: { Authorization: `Bearer ${tourist.token}` },
    });
    expect(beforeGrant.status).toBe(403);

    const grantEditor = await fetch(`${ctx.baseUrl}/api/v1/users/${tourist.userId}/admin-grants`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        profileCode: 'DATA_EDITOR',
        scopeType: 'village',
        villageIds: [villageId],
        reason: 'Promote to village editor',
      }),
    });
    expect(grantEditor.status).toBe(201);
    const editorGrantId = ((await grantEditor.json()) as { grant: { id: string } }).grant.id;

    // Existing non-MFA session MUST NOT gain admin access mid-session
    const afterGrantSameSession = await fetch(`${ctx.baseUrl}/api/admin/surveys/forms`, {
      headers: { Authorization: `Bearer ${tourist.token}` },
    });
    expect(afterGrantSameSession.status).toBe(403);
    expect((await afterGrantSameSession.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'mfa_enrollment_required' },
    });

    // After enrolling MFA and creating a fresh MFA-verified privileged session -> 200
    await enrollActiveTotpDirect(pool, ctx.mfaKeyProvider, tourist.userId);
    const freshSession = await createSession(pool, {
      userId: tourist.userId,
      privileged: true,
      mfaVerifiedAt: 'now',
    });
    const freshPrincipal = await loadPrincipal(pool, tourist.userId, {
      sessionId: freshSession.sessionId,
      mfaConfigured: true,
    });
    const keyMaterial = await ctx.keyProvider.getKeyMaterial();
    const freshSigned = await signAccessToken({
      userId: tourist.userId,
      sessionId: freshSession.sessionId,
      roles: freshPrincipal!.roles,
      keyMaterial,
    });

    const afterMfaRelogin = await fetch(`${ctx.baseUrl}/api/admin/surveys/forms`, {
      headers: { Authorization: `Bearer ${freshSigned.token}` },
    });
    expect(afterMfaRelogin.status).toBe(200);

    // Revoke grant -> immediately 403 again with the SAME MFA-verified token!
    const revokeEditor = await fetch(
      `${ctx.baseUrl}/api/v1/users/${tourist.userId}/admin-grants/${editorGrantId}/revoke`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${owner.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Revoke editor access' }),
      },
    );
    expect(revokeEditor.status).toBe(200);

    const afterRevoke = await fetch(`${ctx.baseUrl}/api/admin/surveys/forms`, {
      headers: { Authorization: `Bearer ${freshSigned.token}` },
    });
    expect(afterRevoke.status).toBe(403);
  });
});
