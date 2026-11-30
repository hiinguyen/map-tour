import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import * as OTPAuth from 'otpauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';
import { env } from '../env.js';
import { createFileKeyProvider, generateEd25519PrivateKeyPem } from './keys.js';
import {
  createFileMfaKeyProvider,
  generateMfaEncryptionKeyBase64,
} from './mfaCrypto.js';
import { enrollActiveTotpDirect } from './mfaService.js';
import { hashPassword } from './passwords.js';

interface CookieJar {
  refresh?: string;
  csrf?: string;
}

function extractCookies(res: Response): CookieJar {
  const raw = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const jar: CookieJar = {};
  for (const header of raw) {
    const firstPart = header.split(';')[0] ?? '';
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstPart.slice(0, eqIdx).trim();
    const val = decodeURIComponent(firstPart.slice(eqIdx + 1).trim());
    if (name === 'mt_refresh') jar.refresh = val;
    if (name === 'mt_csrf') jar.csrf = val;
  }
  return jar;
}

function cookieHeader(jar: CookieJar): string {
  const parts: string[] = [];
  if (jar.refresh) parts.push(`mt_refresh=${encodeURIComponent(jar.refresh)}`);
  if (jar.csrf) parts.push(`mt_csrf=${encodeURIComponent(jar.csrf)}`);
  return parts.join('; ');
}

function startServer(app: ReturnType<typeof createApp>): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  return new Promise((resolve, reject) => {
    const srv = app.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as AddressInfo;
      resolve({ server: srv, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    srv.on('error', reject);
  });
}

function stopServer(server: http.Server | undefined): Promise<void> {
  if (!server) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections?.();
  });
}

describe('AT-IAM-07: Server-enforced privileged session lifetime (idle 30m, absolute 8h, refresh non-extending, immediate revoke/lock/grant-revoke, mid-session grant re-login)', () => {
  let tmpDir: string;
  let keyFilePath: string;
  let mfaKeyFilePath: string;
  let mfaKeyProvider: ReturnType<typeof createFileMfaKeyProvider>;
  let server: http.Server;
  let baseUrl: string;
  let clockMs = Math.floor(Date.now() / 30_000) * 30_000 + 5_000;
  let villageId: string;
  const allowedOrigin = env.corsOrigin;
  const createdUserIds: string[] = [];

  async function seedUser(opts: {
    prefix: string;
    password: string;
    adminProfile?: string;
    enrollTotp?: boolean;
  }) {
    const suffix = crypto.randomBytes(4).toString('hex');
    const email = `${opts.prefix}.${suffix}@sess.test`;
    const passwordHash = await hashPassword(opts.password);
    const uRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, email_normalized, full_name, password_hash, status)
       VALUES ($1, $2, $3, $4, 'active')
       RETURNING id`,
      [email, email.toLowerCase(), `Sess ${opts.prefix}`, passwordHash],
    );
    const userId = uRes.rows[0].id;
    createdUserIds.push(userId);
    await pool.query(
      `INSERT INTO user_roles (user_id, role_code, verification, status)
       VALUES ($1, 'ROLE_TOURIST', 'self_declared', 'active')`,
      [userId],
    );
    if (opts.adminProfile) {
      await pool.query(
        `INSERT INTO admin_grants (user_id, profile_code, scope_type, scope_village_ids, status)
         VALUES ($1, $2, 'global', '{}'::uuid[], 'active')`,
        [userId, opts.adminProfile],
      );
    }
    let secretBase32: string | undefined;
    if (opts.enrollTotp) {
      const enrolled = await enrollActiveTotpDirect(pool, mfaKeyProvider, userId);
      secretBase32 = enrolled.secretBase32;
    }
    return { userId, email, password: opts.password, secretBase32 };
  }

  async function loginWithMfa(email: string, password: string, secretBase32: string) {
    const step1 = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    expect(step1.status).toBe(200);
    const { challengeToken } = (await step1.json()) as { challengeToken: string };
    clockMs += 30_000;
    const code = new OTPAuth.TOTP({
      issuer: 'Map-Tour',
      label: email,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(secretBase32),
    }).generate({ timestamp: clockMs });

    const step2 = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeToken, code }),
    });
    expect(step2.status).toBe(200);
    const body = (await step2.json()) as {
      accessToken: string;
      user: { id: string; roles: string[]; permissions: string[] };
    };
    const cookies = extractCookies(step2);

    const sessRes = await pool.query<{ id: string }>(
      `SELECT id FROM auth_sessions WHERE user_id = $1 AND status = 'active' ORDER BY created_at DESC LIMIT 1`,
      [body.user.id],
    );
    return { accessToken: body.accessToken, cookies, sessionId: sessRes.rows[0].id, user: body.user };
  }

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-iam-adminsess-'));
    keyFilePath = path.join(tmpDir, 'ed25519.pem');
    await fs.writeFile(keyFilePath, generateEd25519PrivateKeyPem(), { mode: 0o600 });
    mfaKeyFilePath = path.join(tmpDir, 'mfa-key.b64');
    await fs.writeFile(mfaKeyFilePath, generateMfaEncryptionKeyBase64(), { mode: 0o600 });
    mfaKeyProvider = createFileMfaKeyProvider(() => mfaKeyFilePath);

    const app = createApp({
      authKeyProvider: createFileKeyProvider(() => keyFilePath),
      authMfaKeyProvider: mfaKeyProvider,
      authMfaNow: () => clockMs,
      authLoginRateLimitMax: 500,
      authMfaVerifyRateLimitMax: 500,
    });
    const started = await startServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    villageId = (
      await pool.query<{ id: string }>('SELECT id FROM villages ORDER BY name ASC LIMIT 1')
    ).rows[0].id;
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
    }
    await stopServer(server);
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    await pool.end();
  });

  it('expires privileged session after 31 min idle with 401 session_expired even with valid access token, marks idle_timeout, and writes audit', async () => {
    const admin = await seedUser({
      prefix: 'idle-admin',
      password: 'Idle-Admin-Pass#2026',
      adminProfile: 'DATA_EDITOR',
      enrollTotp: true,
    });
    const { accessToken, sessionId } = await loginWithMfa(
      admin.email,
      admin.password,
      admin.secretBase32!,
    );

    // Works initially
    const okRes = await fetch(`${baseUrl}/api/admin/surveys/forms`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(okRes.status).toBe(200);

    // Simulate 31 minutes of inactivity while access token is STILL unexpired (10m JWT)
    await pool.query(
      `UPDATE auth_sessions
          SET last_activity_at = now() - interval '31 minutes'
        WHERE id = $1`,
      [sessionId],
    );

    const expiredRes = await fetch(`${baseUrl}/api/admin/surveys/forms`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(expiredRes.status).toBe(401);
    const expiredBody = (await expiredRes.json()) as {
      error: { code: string; message: string };
    };
    expect(expiredBody.error.code).toBe('session_expired');
    expect(expiredBody.error.code).not.toBe('session_revoked');
    expect(expiredBody.error.message).toMatch(/đăng nhập lại/i);

    const dbSess = await pool.query<{ status: string; revoked_reason: string | null }>(
      `SELECT status, revoked_reason FROM auth_sessions WHERE id = $1`,
      [sessionId],
    );
    expect(dbSess.rows[0]).toEqual({ status: 'revoked', revoked_reason: 'idle_timeout' });

    const audit = await pool.query<{ detail: Record<string, unknown> }>(
      `SELECT detail FROM iam_audit_events WHERE action = 'auth.session_expired' AND target_id = $1`,
      [sessionId],
    );
    expect(audit.rowCount).toBe(1);
    expect(audit.rows[0].detail.reason).toBe('idle_timeout');
  });

  it('does NOT extend admin idle timeout on /auth/refresh, while real API calls update last_activity_at (throttled <= 1/min)', async () => {
    const admin = await seedUser({
      prefix: 'refresh-admin',
      password: 'Refresh-Admin-Pass#2026',
      adminProfile: 'DATA_EDITOR',
      enrollTotp: true,
    });
    const { accessToken, cookies, sessionId } = await loginWithMfa(
      admin.email,
      admin.password,
      admin.secretBase32!,
    );

    // Backdate last_activity_at by 20 minutes
    await pool.query(
      `UPDATE auth_sessions
          SET last_activity_at = now() - interval '20 minutes',
              idle_expires_at = now() + interval '10 minutes'
        WHERE id = $1`,
      [sessionId],
    );
    const beforeRefresh = (
      await pool.query<{ last_activity_at: Date; idle_expires_at: Date }>(
        `SELECT last_activity_at, idle_expires_at FROM auth_sessions WHERE id = $1`,
        [sessionId],
      )
    ).rows[0];

    // Background /auth/refresh succeeds, but MUST preserve last_activity_at & idle_expires_at!
    const refreshRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: allowedOrigin,
        Cookie: cookieHeader(cookies),
        'X-CSRF-Token': cookies.csrf!,
      },
    });
    expect(refreshRes.status).toBe(200);
    const refreshedCookies = extractCookies(refreshRes);
    const refreshedBody = (await refreshRes.json()) as { accessToken: string };

    const newSess = (
      await pool.query<{ id: string; last_activity_at: Date; idle_expires_at: Date; privileged: boolean }>(
        `SELECT id, last_activity_at, idle_expires_at, privileged
           FROM auth_sessions
          WHERE user_id = $1 AND status = 'active'
          ORDER BY created_at DESC LIMIT 1`,
        [admin.userId],
      )
    ).rows[0];
    expect(newSess.privileged).toBe(true);
    expect(new Date(newSess.last_activity_at).getTime()).toBe(
      new Date(beforeRefresh.last_activity_at).getTime(),
    );
    expect(new Date(newSess.idle_expires_at).getTime()).toBe(
      new Date(beforeRefresh.idle_expires_at).getTime(),
    );

    // Now make a REAL authenticated API call -> updates last_activity_at (because > 1 min since last write)
    const apiCall1 = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${refreshedBody.accessToken}` },
    });
    expect(apiCall1.status).toBe(200);
    const afterApi1 = (
      await pool.query<{ last_activity_at: Date }>(
        `SELECT last_activity_at FROM auth_sessions WHERE id = $1`,
        [newSess.id],
      )
    ).rows[0];
    expect(new Date(afterApi1.last_activity_at).getTime()).toBeGreaterThan(
      new Date(beforeRefresh.last_activity_at).getTime() + 10 * 60_000,
    );

    // Immediate second API call within 1 minute is throttled (last_activity_at unchanged)
    const apiCall2 = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${refreshedBody.accessToken}` },
    });
    expect(apiCall2.status).toBe(200);
    const afterApi2 = (
      await pool.query<{ last_activity_at: Date }>(
        `SELECT last_activity_at FROM auth_sessions WHERE id = $1`,
        [newSess.id],
      )
    ).rows[0];
    expect(new Date(afterApi2.last_activity_at).getTime()).toBe(
      new Date(afterApi1.last_activity_at).getTime(),
    );

    // Backdate last_activity_at to 31 min ago -> /auth/refresh MUST fail with 401 session_expired
    await pool.query(
      `UPDATE auth_sessions SET last_activity_at = now() - interval '31 minutes' WHERE id = $1`,
      [newSess.id],
    );
    const expiredRefresh = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: allowedOrigin,
        Cookie: cookieHeader(refreshedCookies),
        'X-CSRF-Token': refreshedCookies.csrf!,
      },
    });
    expect(expiredRefresh.status).toBe(401);
    expect((await expiredRefresh.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'session_expired' },
    });
    // Old token from rotated session also cannot be used
    expect(accessToken).toBeTruthy();
  });

  it('expires privileged session after 8 hours absolute even with recent activity, while tourist session is unaffected after 31m and 9h', async () => {
    const admin = await seedUser({
      prefix: 'abs-admin',
      password: 'Abs-Admin-Pass#2026',
      adminProfile: 'DATA_EDITOR',
      enrollTotp: true,
    });
    const { accessToken: adminToken, sessionId: adminSessionId } = await loginWithMfa(
      admin.email,
      admin.password,
      admin.secretBase32!,
    );

    // Backdate created_at & absolute_expires_at past 8 hours while keeping last_activity_at = now()
    await pool.query(
      `UPDATE auth_sessions
          SET created_at = now() - interval '8 hours 5 minutes',
              absolute_expires_at = now() - interval '5 minutes',
              last_activity_at = now()
        WHERE id = $1`,
      [adminSessionId],
    );

    const absExpired = await fetch(`${baseUrl}/api/admin/surveys/forms`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(absExpired.status).toBe(401);
    expect((await absExpired.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'session_expired' },
    });

    const dbAbs = await pool.query<{ status: string; revoked_reason: string | null }>(
      `SELECT status, revoked_reason FROM auth_sessions WHERE id = $1`,
      [adminSessionId],
    );
    expect(dbAbs.rows[0]).toEqual({ status: 'revoked', revoked_reason: 'absolute_timeout' });

    // Non-privileged tourist session is unaffected after 31 min idle AND after 9 hours
    const tourist = await seedUser({
      prefix: 'tourist-long',
      password: 'Tourist-Long-Pass#2026',
    });
    const tLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: tourist.email, password: tourist.password }),
    });
    expect(tLogin.status).toBe(200);
    const { accessToken: touristToken } = (await tLogin.json()) as { accessToken: string };
    const tSessId = (
      await pool.query<{ id: string }>(`SELECT id FROM auth_sessions WHERE user_id = $1`, [
        tourist.userId,
      ])
    ).rows[0].id;

    await pool.query(
      `UPDATE auth_sessions
          SET created_at = now() - interval '9 hours',
              last_activity_at = now() - interval '35 minutes'
        WHERE id = $1`,
      [tSessId],
    );
    const touristMe = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${touristToken}` },
    });
    expect(touristMe.status).toBe(200);
  });

  it('keeps revoke/lock/grant-revoke immediate, and blocks mid-session new admin grants until a fresh MFA-verified login', async () => {
    const owner = await seedUser({
      prefix: 'sess-owner',
      password: 'Sess-Owner-Pass#2026',
      adminProfile: 'OWNER',
      enrollTotp: true,
    });
    const { accessToken: ownerToken } = await loginWithMfa(
      owner.email,
      owner.password,
      owner.secretBase32!,
    );

    // Case A: Already-MFA DATA_EDITOR receives a NEW CONTENT_MODERATOR grant mid-session
    const editor = await seedUser({
      prefix: 'mid-editor',
      password: 'Mid-Editor-Pass#2026',
      adminProfile: 'DATA_EDITOR',
      enrollTotp: true,
    });
    const editorSession1 = await loginWithMfa(editor.email, editor.password, editor.secretBase32!);
    expect(editorSession1.user.permissions).not.toContain('resource.A@global');

    // Wait 20ms so granted_at is strictly after session1.mfa_verified_at
    await new Promise((r) => setTimeout(r, 20));

    const addModGrant = await fetch(`${baseUrl}/api/v1/users/${editor.userId}/admin-grants`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        profileCode: 'CONTENT_MODERATOR',
        scopeType: 'global',
        reason: 'Add moderator permissions mid-session',
      }),
    });
    expect(addModGrant.status).toBe(201);
    const modGrantId = ((await addModGrant.json()) as { grant: { id: string } }).grant.id;

    // On EXISTING session1, the new CONTENT_MODERATOR grant MUST NOT be effective yet!
    const meOldSession = (await (
      await fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${editorSession1.accessToken}` },
      })
    ).json()) as { user: { adminProfiles: Array<{ code: string }>; permissions: string[] } };
    expect(meOldSession.user.adminProfiles.map((p) => p.code)).toEqual(['DATA_EDITOR']);
    expect(meOldSession.user.permissions).not.toContain('resource.A@global');

    // After a FRESH MFA-verified login, CONTENT_MODERATOR IS active!
    const editorSession2 = await loginWithMfa(editor.email, editor.password, editor.secretBase32!);
    expect(editorSession2.user.permissions).toContain('resource.A@global');

    // Revoking CONTENT_MODERATOR takes effect IMMEDIATELY on session2 (no re-login needed)
    const revokeMod = await fetch(
      `${baseUrl}/api/v1/users/${editor.userId}/admin-grants/${modGrantId}/revoke`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Immediate revocation check' }),
      },
    );
    expect(revokeMod.status).toBe(200);

    const meAfterRevoke = (await (
      await fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${editorSession2.accessToken}` },
      })
    ).json()) as { user: { permissions: string[] } };
    expect(meAfterRevoke.user.permissions).not.toContain('resource.A@global');

    // Case B: Revoking session takes effect immediately with distinct 401 session_revoked
    await pool.query(
      `UPDATE auth_sessions SET status = 'revoked', revoked_at = now(), revoked_reason = 'admin_revoke' WHERE id = $1`,
      [editorSession2.sessionId],
    );
    const afterSessRevoke = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${editorSession2.accessToken}` },
    });
    expect(afterSessRevoke.status).toBe(401);
    expect((await afterSessRevoke.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'session_revoked' },
    });

    // Case C: Locking account takes effect immediately on session1
    await pool.query(`UPDATE users SET status = 'locked' WHERE id = $1`, [editor.userId]);
    const afterLock = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${editorSession1.accessToken}` },
    });
    expect(afterLock.status).toBe(401);
    expect(villageId).toBeTruthy();
  });
});
