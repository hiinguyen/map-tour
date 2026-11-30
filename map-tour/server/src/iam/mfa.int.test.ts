import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import * as OTPAuth from 'otpauth';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';
import { createFileKeyProvider, generateEd25519PrivateKeyPem } from './keys.js';
import {
  createFileMfaKeyProvider,
  generateMfaEncryptionKeyBase64,
} from './mfaCrypto.js';
import { enrollActiveTotpDirect } from './mfaService.js';
import { operatorResetMfa, operatorResetPassword } from './operatorRecovery.js';
import { hashPassword } from './passwords.js';
import { loadPrincipal } from './principal.js';
import { createSession } from './sessions.js';
import { signAccessToken } from './tokens.js';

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

function generateTotp(secretBase32: string, email: string, timestampMs: number): string {
  return new OTPAuth.TOTP({
    issuer: 'Map-Tour',
    label: email,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  }).generate({ timestamp: timestampMs });
}

describe('AT-IAM-07: MFA (TOTP) for privileged accounts, secret hygiene, admin reset, CLI recovery & no first-Owner takeover', () => {
  let tmpDir: string;
  let keyFilePath: string;
  let mfaKeyFilePath: string;
  let server: http.Server;
  let baseUrl: string;
  let noMfaKeyServer: http.Server;
  let noMfaKeyBaseUrl: string;
  let clockMs = Math.floor(Date.now() / 30_000) * 30_000 + 5_000;
  let villageId: string;
  const createdUserIds: string[] = [];

  async function seedUser(opts: {
    prefix: string;
    password: string;
    adminProfile?: string;
    scopeType?: 'global' | 'village';
    villageIds?: string[];
  }) {
    const suffix = crypto.randomBytes(4).toString('hex');
    const email = `${opts.prefix}.${suffix}@mfa.test`;
    const passwordHash = await hashPassword(opts.password);
    const uRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, email_normalized, full_name, password_hash, status)
       VALUES ($1, $2, $3, $4, 'active')
       RETURNING id`,
      [email, email.toLowerCase(), `MFA ${opts.prefix}`, passwordHash],
    );
    const userId = uRes.rows[0].id;
    createdUserIds.push(userId);
    await pool.query(
      `INSERT INTO user_roles (user_id, role_code, verification, status)
       VALUES ($1, 'ROLE_TOURIST', 'self_declared', 'active')`,
      [userId],
    );
    if (opts.adminProfile) {
      const scopeType = opts.scopeType ?? 'global';
      await pool.query(
        `INSERT INTO admin_grants (user_id, profile_code, scope_type, scope_village_ids, status)
         VALUES ($1, $2, $3, $4::uuid[], 'active')`,
        [userId, opts.adminProfile, scopeType, scopeType === 'village' ? opts.villageIds ?? [] : []],
      );
    }
    return { userId, email, password: opts.password };
  }

  async function loginPassword(url: string, email: string, password: string) {
    return fetch(`${url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
  }

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-iam-mfa-'));
    keyFilePath = path.join(tmpDir, 'ed25519.pem');
    await fs.writeFile(keyFilePath, generateEd25519PrivateKeyPem(), { mode: 0o600 });
    mfaKeyFilePath = path.join(tmpDir, 'mfa-key.b64');
    await fs.writeFile(mfaKeyFilePath, generateMfaEncryptionKeyBase64(), { mode: 0o600 });

    const keyProvider = createFileKeyProvider(() => keyFilePath);
    const mfaKeyProvider = createFileMfaKeyProvider(() => mfaKeyFilePath);

    const app = createApp({
      authKeyProvider: keyProvider,
      authMfaKeyProvider: mfaKeyProvider,
      authMfaNow: () => clockMs,
      authLoginRateLimitMax: 500,
      authRegisterRateLimitMax: 500,
      authMfaVerifyRateLimitMax: 200,
    });
    const started = await startServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    const noMfaKeyApp = createApp({
      authKeyProvider: keyProvider,
      authMfaKeyProvider: createFileMfaKeyProvider(() => undefined),
      authMfaNow: () => clockMs,
      authLoginRateLimitMax: 500,
      authMfaVerifyRateLimitMax: 200,
    });
    const startedNoKey = await startServer(noMfaKeyApp);
    noMfaKeyServer = startedNoKey.server;
    noMfaKeyBaseUrl = startedNoKey.baseUrl;

    villageId = (
      await pool.query<{ id: string }>('SELECT id FROM villages ORDER BY name ASC LIMIT 1')
    ).rows[0].id;
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
    }
    await stopServer(server);
    await stopServer(noMfaKeyServer);
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    await pool.end();
  });

  it('enforces privileged-without-MFA 403 on admin/IAM routes while allowing own profile, then completes TOTP enrolment, recovery codes once, login challenge, replay rejection, recovery single-use, regeneration, and secret hygiene', async () => {
    const pw = 'Admin-Mfa-Lifecycle#2026';
    const admin = await seedUser({
      prefix: 'mfa-admin',
      password: pw,
      adminProfile: 'DATA_EDITOR',
      scopeType: 'village',
      villageIds: [villageId],
    });

    const consoleLogSpy = vi.spyOn(console, 'log');
    const consoleErrorSpy = vi.spyOn(console, 'error');
    const consoleWarnSpy = vi.spyOn(console, 'warn');

    try {
      // 1. Login twice before MFA enrolment -> both get mfaEnrollmentRequired: true, NO admin grants
      const loginA = await loginPassword(baseUrl, admin.email, pw);
      expect(loginA.status).toBe(200);
      const bodyA = (await loginA.json()) as {
        accessToken: string;
        mfaEnrollmentRequired?: boolean;
        user: { roles: string[]; adminProfiles: unknown[]; mfaEnabled?: boolean; mfaEnrollmentRequired?: boolean };
      };
      expect(bodyA.mfaEnrollmentRequired).toBe(true);
      expect(bodyA.user.mfaEnabled).toBe(false);
      expect(bodyA.user.mfaEnrollmentRequired).toBe(true);
      expect(bodyA.user.roles).not.toContain('ROLE_ADMIN');
      expect(bodyA.user.adminProfiles).toEqual([]);

      const loginB = await loginPassword(baseUrl, admin.email, pw);
      expect(loginB.status).toBe(200);
      const bodyB = (await loginB.json()) as { accessToken: string };

      // 2. Privileged-without-MFA: /api/admin/* and IAM admin routes => 403 mfa_enrollment_required
      const adminRoute = await fetch(`${baseUrl}/api/admin/surveys/forms`, {
        headers: { Authorization: `Bearer ${bodyA.accessToken}` },
      });
      expect(adminRoute.status).toBe(403);
      expect((await adminRoute.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'mfa_enrollment_required' },
      });

      const iamRoute = await fetch(`${baseUrl}/api/v1/users`, {
        headers: { Authorization: `Bearer ${bodyA.accessToken}` },
      });
      expect(iamRoute.status).toBe(403);
      expect((await iamRoute.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'mfa_enrollment_required' },
      });

      // Own profile & /auth/me & /users/me/mfa WORK
      const authMe = await fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${bodyA.accessToken}` },
      });
      expect(authMe.status).toBe(200);
      expect((await authMe.json()) as Record<string, unknown>).toMatchObject({
        mfaEnrollmentRequired: true,
      });

      const patchMe = await fetch(`${baseUrl}/api/v1/users/me`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${bodyA.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fullName: 'MFA Admin Renamed' }),
      });
      expect(patchMe.status).toBe(200);

      // 3. Setup TOTP: wrong password => 401; right password => otpauthUri + secretBase32
      const setupWrongPw = await fetch(`${baseUrl}/api/v1/users/me/mfa/totp/setup`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bodyA.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ currentPassword: 'Wrong-Password#2026' }),
      });
      expect(setupWrongPw.status).toBe(401);

      const setupOk = await fetch(`${baseUrl}/api/v1/users/me/mfa/totp/setup`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bodyA.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ currentPassword: pw }),
      });
      expect(setupOk.status).toBe(200);
      const setupBody = (await setupOk.json()) as { otpauthUri: string; secretBase32: string };
      expect(setupBody.otpauthUri).toContain('otpauth://totp/');
      expect(setupBody.otpauthUri).toContain('issuer=Map-Tour');
      expect(setupBody.otpauthUri).toContain(encodeURIComponent(admin.email));
      expect(setupBody.secretBase32).toMatch(/^[A-Z2-7]{16,}$/);

      // DB ciphertext MUST NOT equal plaintext secretBase32 (neither utf8 nor raw bytes)
      const factorDb = await pool.query<{
        secret_ciphertext: Buffer;
        secret_iv: Buffer;
        secret_tag: Buffer;
        key_id: string;
        status: string;
      }>(
        `SELECT secret_ciphertext, secret_iv, secret_tag, key_id, status
           FROM user_mfa_factors
          WHERE user_id = $1 AND type = 'totp'`,
        [admin.userId],
      );
      expect(factorDb.rowCount).toBe(1);
      expect(factorDb.rows[0].status).toBe('pending');
      expect(factorDb.rows[0].secret_ciphertext.toString('utf8')).not.toContain(
        setupBody.secretBase32,
      );
      expect(factorDb.rows[0].secret_iv.length).toBe(12);
      expect(factorDb.rows[0].secret_tag.length).toBe(16);
      expect(factorDb.rows[0].key_id).toMatch(/^[0-9a-f]{8}$/);

      // 4. Confirm TOTP: wrong code => 401; valid code => activates factor, returns 10 recovery codes (>= 50 bits), upgrades session A, revokes session B
      const confirmWrong = await fetch(`${baseUrl}/api/v1/users/me/mfa/totp/confirm`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bodyA.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ code: '000000' }),
      });
      expect(confirmWrong.status).toBe(401);

      const confirmStepCode = generateTotp(setupBody.secretBase32, admin.email, clockMs);
      const confirmOk = await fetch(`${baseUrl}/api/v1/users/me/mfa/totp/confirm`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bodyA.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ code: confirmStepCode }),
      });
      expect(confirmOk.status).toBe(200);
      const confirmBody = (await confirmOk.json()) as {
        recoveryCodes: string[];
        user: { roles: string[]; mfaEnabled: boolean; mfaEnrollmentRequired?: boolean };
      };
      expect(confirmBody.recoveryCodes).toHaveLength(10);
      for (const rc of confirmBody.recoveryCodes) {
        // 12 chars from 32-char alphabet (XXXX-XXXX-XXXX) = 60 bits >= 50 bits
        expect(rc).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      }
      expect(confirmBody.user.mfaEnabled).toBe(true);
      expect(confirmBody.user.roles).toContain('ROLE_ADMIN');

      // Session A is upgraded and NOW can call /api/admin/surveys/forms -> 200
      const adminAfterConfirm = await fetch(`${baseUrl}/api/admin/surveys/forms`, {
        headers: { Authorization: `Bearer ${bodyA.accessToken}` },
      });
      expect(adminAfterConfirm.status).toBe(200);

      // Session B (other session) was revoked immediately!
      const sessionBAfterConfirm = await fetch(`${baseUrl}/api/v1/users/me`, {
        headers: { Authorization: `Bearer ${bodyB.accessToken}` },
      });
      expect(sessionBAfterConfirm.status).toBe(401);
      expect((await sessionBAfterConfirm.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'session_revoked' },
      });

      // GET /users/me/mfa returns status/createdAt/remaining count, NEVER secrets or recovery codes
      const statusRes = await fetch(`${baseUrl}/api/v1/users/me/mfa`, {
        headers: { Authorization: `Bearer ${bodyA.accessToken}` },
      });
      expect(statusRes.status).toBe(200);
      const statusRaw = await statusRes.text();
      expect(statusRaw).not.toContain(setupBody.secretBase32);
      for (const rc of confirmBody.recoveryCodes) {
        expect(statusRaw).not.toContain(rc);
      }
      const statusJson = JSON.parse(statusRaw) as {
        enabled: boolean;
        status: string;
        required: boolean;
        createdAt: string;
        activatedAt: string;
        remainingRecoveryCodes: number;
      };
      expect(statusJson).toMatchObject({
        enabled: true,
        status: 'active',
        required: true,
        remainingRecoveryCodes: 10,
      });
      expect(statusJson.createdAt).toBeTruthy();
      expect(statusJson.activatedAt).toBeTruthy();

      // 5. Login with active TOTP -> 200 { mfaRequired: true, challengeToken, expiresIn: 300 }, NO tokens, NO Set-Cookie, NO new session yet
      const sessionsBeforeChallenge = (
        await pool.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM auth_sessions WHERE user_id = $1`, [
          admin.userId,
        ])
      ).rows[0].c;

      const loginChallenge = await loginPassword(baseUrl, admin.email, pw);
      expect(loginChallenge.status).toBe(200);
      const setCookies =
        typeof loginChallenge.headers.getSetCookie === 'function'
          ? loginChallenge.headers.getSetCookie()
          : [];
      expect(setCookies).toHaveLength(0);
      const challengeBody = (await loginChallenge.json()) as {
        mfaRequired: boolean;
        challengeToken: string;
        expiresIn: number;
        accessToken?: string;
      };
      expect(challengeBody.mfaRequired).toBe(true);
      expect(challengeBody.challengeToken).toBeTruthy();
      expect(challengeBody.expiresIn).toBe(300);
      expect(challengeBody.accessToken).toBeUndefined();

      const sessionsAfterChallenge = (
        await pool.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM auth_sessions WHERE user_id = $1`, [
          admin.userId,
        ])
      ).rows[0].c;
      expect(sessionsAfterChallenge).toBe(sessionsBeforeChallenge);

      // 6. Replay of the SAME TOTP step used during confirm MUST BE REJECTED!
      const replayRes = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeToken: challengeBody.challengeToken,
          code: confirmStepCode,
        }),
      });
      expect(replayRes.status).toBe(401);
      expect((await replayRes.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'invalid_mfa_code' },
      });

      // Advance clock by 30s -> new TOTP step succeeds and returns tokens + cookies
      clockMs += 30_000;
      const nextCode = generateTotp(setupBody.secretBase32, admin.email, clockMs);
      const verifyOk = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeToken: challengeBody.challengeToken,
          code: nextCode,
        }),
      });
      expect(verifyOk.status).toBe(200);
      const verifyCookies =
        typeof verifyOk.headers.getSetCookie === 'function' ? verifyOk.headers.getSetCookie() : [];
      expect(verifyCookies.some((c) => c.startsWith('mt_refresh='))).toBe(true);
      expect(verifyCookies.some((c) => c.startsWith('mt_csrf='))).toBe(true);
      const verifyRaw = await verifyOk.text();
      expect(verifyRaw).not.toContain(setupBody.secretBase32);
      const verifyBody = JSON.parse(verifyRaw) as {
        accessToken: string;
        user: { roles: string[] };
      };
      expect(verifyBody.accessToken).toBeTruthy();
      expect(verifyBody.user.roles).toContain('ROLE_ADMIN');

      // 7. Recovery code single-use: first use succeeds, second use of same code fails!
      const ch2 = (await (await loginPassword(baseUrl, admin.email, pw)).json()) as {
        challengeToken: string;
      };
      const rc0 = confirmBody.recoveryCodes[0];
      const rcFirst = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: ch2.challengeToken, recoveryCode: rc0 }),
      });
      expect(rcFirst.status).toBe(200);
      const rcFirstBody = (await rcFirst.json()) as { accessToken: string };

      const statusAfterRc = (await (
        await fetch(`${baseUrl}/api/v1/users/me/mfa`, {
          headers: { Authorization: `Bearer ${rcFirstBody.accessToken}` },
        })
      ).json()) as { remainingRecoveryCodes: number };
      expect(statusAfterRc.remainingRecoveryCodes).toBe(9);

      const ch3 = (await (await loginPassword(baseUrl, admin.email, pw)).json()) as {
        challengeToken: string;
      };
      const rcSecond = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: ch3.challengeToken, recoveryCode: rc0 }),
      });
      expect(rcSecond.status).toBe(401);
      expect((await rcSecond.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'invalid_mfa_code' },
      });

      // 8. Regenerate recovery codes invalidates old unused codes
      clockMs += 30_000;
      const regenCode = generateTotp(setupBody.secretBase32, admin.email, clockMs);
      const regenRes = await fetch(`${baseUrl}/api/v1/users/me/mfa/recovery-codes`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${rcFirstBody.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ code: regenCode }),
      });
      expect(regenRes.status).toBe(200);
      const regenBody = (await regenRes.json()) as { recoveryCodes: string[] };
      expect(regenBody.recoveryCodes).toHaveLength(10);

      // Old unused recovery code (rc[1]) MUST now fail
      const oldUnusedRes = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeToken: ch3.challengeToken,
          recoveryCode: confirmBody.recoveryCodes[1],
        }),
      });
      expect(oldUnusedRes.status).toBe(401);

      // 9. Self-disable is FORBIDDEN while privileged (409 mfa_required_for_admin)
      clockMs += 30_000;
      const disablePriv = await fetch(`${baseUrl}/api/v1/users/me/mfa/disable`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${rcFirstBody.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          currentPassword: pw,
          code: generateTotp(setupBody.secretBase32, admin.email, clockMs),
        }),
      });
      expect(disablePriv.status).toBe(409);
      expect((await disablePriv.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'mfa_required_for_admin' },
      });

      // 10. Secret hygiene: secretBase32 & all recovery codes NEVER in audit events or console logs
      const allAudits = await pool.query<{ detail: unknown }>(
        `SELECT detail FROM iam_audit_events WHERE actor_user_id = $1::uuid OR target_id = $1::text`,
        [admin.userId],
      );
      const auditBlob = JSON.stringify(allAudits.rows);
      expect(auditBlob).not.toContain(setupBody.secretBase32);
      for (const rc of [...confirmBody.recoveryCodes, ...regenBody.recoveryCodes]) {
        expect(auditBlob).not.toContain(rc);
        expect(auditBlob).not.toContain(rc.replace(/-/g, ''));
      }

      const logBlob = [
        ...consoleLogSpy.mock.calls,
        ...consoleErrorSpy.mock.calls,
        ...consoleWarnSpy.mock.calls,
      ]
        .map((args) => args.map(String).join(' '))
        .join('\n');
      expect(logBlob).not.toContain(setupBody.secretBase32);
      for (const rc of [...confirmBody.recoveryCodes, ...regenBody.recoveryCodes]) {
        expect(logBlob).not.toContain(rc);
      }
    } finally {
      consoleLogSpy.mockRestore();
      consoleErrorSpy.mockRestore();
      consoleWarnSpy.mockRestore();
    }
  });

  it('rejects expired challenge, enforces 5-attempt challenge death + account lockout, enforces per-IP rate limit on /mfa/verify, and allows non-privileged self-disable', async () => {
    const pw = 'Challenge-Limits#2026';
    const tourist = await seedUser({ prefix: 'mfa-tourist', password: pw });

    // Enrol TOTP as tourist
    const loginRes = await loginPassword(baseUrl, tourist.email, pw);
    const { accessToken } = (await loginRes.json()) as { accessToken: string };
    const setupRes = await fetch(`${baseUrl}/api/v1/users/me/mfa/totp/setup`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword: pw }),
    });
    const { secretBase32 } = (await setupRes.json()) as { secretBase32: string };
    clockMs += 30_000;
    const confirmRes = await fetch(`${baseUrl}/api/v1/users/me/mfa/totp/confirm`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: generateTotp(secretBase32, tourist.email, clockMs) }),
    });
    expect(confirmRes.status).toBe(200);

    // 1. Expired challenge (+301s) => 401 invalid_mfa_code even with valid code
    const expCh = (await (await loginPassword(baseUrl, tourist.email, pw)).json()) as {
      challengeToken: string;
    };
    clockMs += 301_000;
    const expVerify = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challengeToken: expCh.challengeToken,
        code: generateTotp(secretBase32, tourist.email, clockMs),
      }),
    });
    expect(expVerify.status).toBe(401);
    expect((await expVerify.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'invalid_mfa_code' },
    });

    // 2. 5 wrong attempts kills challenge AND triggers user failed_login_count lockout
    const maxCh = (await (await loginPassword(baseUrl, tourist.email, pw)).json()) as {
      challengeToken: string;
    };
    for (let i = 0; i < 5; i += 1) {
      const bad = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: maxCh.challengeToken, code: '111111' }),
      });
      expect(bad.status).toBe(401);
      expect((await bad.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'invalid_mfa_code' },
      });
    }

    // 6th attempt with VALID code fails because challenge is dead AND user is locked out
    clockMs += 30_000;
    const sixth = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challengeToken: maxCh.challengeToken,
        code: generateTotp(secretBase32, tourist.email, clockMs),
      }),
    });
    expect(sixth.status).toBe(401);

    const userLock = await pool.query<{ failed_login_count: number; locked_until: Date | null }>(
      `SELECT failed_login_count, locked_until FROM users WHERE id = $1`,
      [tourist.userId],
    );
    expect(userLock.rows[0].failed_login_count).toBeGreaterThanOrEqual(5);
    expect(userLock.rows[0].locked_until).not.toBeNull();

    // Clear lockout and verify non-privileged user CAN self-disable with password + TOTP code
    await pool.query(`UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = $1`, [
      tourist.userId,
    ]);
    clockMs += 30_000;
    const disableOk = await fetch(`${baseUrl}/api/v1/users/me/mfa/disable`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentPassword: pw,
        code: generateTotp(secretBase32, tourist.email, clockMs),
      }),
    });
    expect(disableOk.status).toBe(200);

    // Next login for tourist no longer asks for MFA
    const postDisableLogin = await loginPassword(baseUrl, tourist.email, pw);
    expect(postDisableLogin.status).toBe(200);
    const postDisableBody = (await postDisableLogin.json()) as {
      mfaRequired?: boolean;
      accessToken?: string;
    };
    expect(postDisableBody.mfaRequired).toBeUndefined();
    expect(postDisableBody.accessToken).toBeTruthy();

    // 3. Per-IP rate limit on /api/v1/auth/mfa/verify
    const rlApp = createApp({
      authKeyProvider: createFileKeyProvider(() => keyFilePath),
      authMfaKeyProvider: createFileMfaKeyProvider(() => mfaKeyFilePath),
      authMfaVerifyRateLimitMax: 3,
    });
    const rlSrv = await startServer(rlApp);
    try {
      for (let i = 0; i < 3; i += 1) {
        const r = await fetch(`${rlSrv.baseUrl}/api/v1/auth/mfa/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ challengeToken: 'unknown', code: '123456' }),
        });
        expect(r.status).toBe(401);
      }
      const limited = await fetch(`${rlSrv.baseUrl}/api/v1/auth/mfa/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: 'unknown', code: '123456' }),
      });
      expect(limited.status).toBe(429);
      expect(limited.headers.get('retry-after')).toBeTruthy();
      expect((await limited.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'rate_limited' },
      });
    } finally {
      await stopServer(rlSrv.server);
    }
  });

  it('fails closed (503 mfa_not_configured) when MFA encryption key is missing', async () => {
    const pw = 'Missing-Key-Admin#2026';
    const admin = await seedUser({
      prefix: 'mfa-nokey',
      password: pw,
      adminProfile: 'DATA_EDITOR',
      scopeType: 'global',
    });

    // Login on server with missing MFA key -> still no admin capabilities
    const loginRes = await loginPassword(noMfaKeyBaseUrl, admin.email, pw);
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as {
      accessToken: string;
      user: { roles: string[]; adminProfiles: unknown[] };
    };
    expect(loginBody.user.roles).not.toContain('ROLE_ADMIN');
    expect(loginBody.user.adminProfiles).toEqual([]);

    // Admin route fails closed with 503 mfa_not_configured
    const adminRes = await fetch(`${noMfaKeyBaseUrl}/api/admin/surveys/forms`, {
      headers: { Authorization: `Bearer ${loginBody.accessToken}` },
    });
    expect(adminRes.status).toBe(503);
    expect((await adminRes.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'mfa_not_configured' },
    });

    // MFA setup endpoint returns 503 mfa_not_configured
    const setupRes = await fetch(`${noMfaKeyBaseUrl}/api/v1/users/me/mfa/totp/setup`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${loginBody.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ currentPassword: pw }),
    });
    expect(setupRes.status).toBe(503);
    expect((await setupRes.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'mfa_not_configured' },
    });

    // Even if user already has an active TOTP factor (enrolled on configured server), login on unconfigured server returns 503 mfa_not_configured
    const mfaKeyProvider = createFileMfaKeyProvider(() => mfaKeyFilePath);
    await enrollActiveTotpDirect(pool, mfaKeyProvider, admin.userId);
    const loginEnrolledNoKey = await loginPassword(noMfaKeyBaseUrl, admin.email, pw);
    expect(loginEnrolledNoKey.status).toBe(503);
    expect((await loginEnrolledNoKey.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'mfa_not_configured' },
    });
  });

  it('supports Owner reset of another admin, blocks self-reset and SYSTEM_ADMIN reset, and verifies operator recovery CLIs (with production guard)', async () => {
    const keyProvider = createFileKeyProvider(() => keyFilePath);
    const mfaKeyProvider = createFileMfaKeyProvider(() => mfaKeyFilePath);

    async function makeMfaAdminToken(userId: string) {
      await enrollActiveTotpDirect(pool, mfaKeyProvider, userId);
      const session = await createSession(pool, {
        userId,
        privileged: true,
        mfaVerifiedAt: 'now',
      });
      const principal = await loadPrincipal(pool, userId, {
        sessionId: session.sessionId,
        mfaConfigured: true,
      });
      const keyMaterial = await keyProvider.getKeyMaterial();
      const signed = await signAccessToken({
        userId,
        sessionId: session.sessionId,
        roles: principal!.roles,
        keyMaterial,
      });
      return signed.token;
    }

    const ownerPw = 'Owner-Reset-Pass#2026';
    const owner = await seedUser({ prefix: 'mfa-owner', password: ownerPw, adminProfile: 'OWNER' });
    const ownerToken = await makeMfaAdminToken(owner.userId);

    const sysAdmin = await seedUser({
      prefix: 'mfa-sysadmin',
      password: 'SysAdmin-Reset-Pass#2026',
      adminProfile: 'SYSTEM_ADMIN',
    });
    const sysAdminToken = await makeMfaAdminToken(sysAdmin.userId);

    const target = await seedUser({
      prefix: 'mfa-target',
      password: 'Target-Reset-Pass#2026',
      adminProfile: 'DATA_EDITOR',
    });
    const targetToken = await makeMfaAdminToken(target.userId);

    // 1. SYSTEM_ADMIN cannot reset target MFA (403)
    const sysReset = await fetch(`${baseUrl}/api/v1/users/${target.userId}/mfa/reset`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysAdminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'Unauthorized reset attempt' }),
    });
    expect(sysReset.status).toBe(403);

    // 2. OWNER cannot reset self (403 cannot_self_reset_mfa)
    const selfReset = await fetch(`${baseUrl}/api/v1/users/${owner.userId}/mfa/reset`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'Try resetting own MFA' }),
    });
    expect(selfReset.status).toBe(403);
    expect((await selfReset.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'cannot_self_reset_mfa' },
    });

    // 3. OWNER resets target admin MFA -> revokes factor, recovery codes, all sessions, audited
    const ownerReset = await fetch(`${baseUrl}/api/v1/users/${target.userId}/mfa/reset`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'Target lost authenticator device' }),
    });
    expect(ownerReset.status).toBe(200);
    expect((await ownerReset.json()) as Record<string, unknown>).toMatchObject({
      ok: true,
      revokedFactors: 1,
    });

    // Target's existing session is immediately revoked
    const targetAfterReset = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${targetToken}` },
    });
    expect(targetAfterReset.status).toBe(401);

    // Audit row written for iam.mfa.reset
    const resetAudit = await pool.query(
      `SELECT 1 FROM iam_audit_events
        WHERE action = 'iam.mfa.reset' AND actor_user_id = $1 AND target_id = $2`,
      [owner.userId, target.userId],
    );
    expect(resetAudit.rowCount).toBe(1);

    // 4. Operator recovery CLIs (last-Owner recovery): refuse in production without flag, work with flag
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      await expect(
        operatorResetMfa(pool, { email: owner.email, allowProduction: false }),
      ).rejects.toThrow(/--i-understand-this-is-production/);

      await expect(
        operatorResetPassword(pool, {
          email: owner.email,
          newPassword: 'New-Recovered-Owner-Pass#2026',
          allowProduction: false,
        }),
      ).rejects.toThrow(/--i-understand-this-is-production/);

      // With allowProduction: true, both succeed, revoke sessions, and write actor_kind='system' audit
      const mfaCliRes = await operatorResetMfa(pool, {
        email: owner.email,
        allowProduction: true,
      });
      expect(mfaCliRes.revokedFactors).toBe(1);
      expect(mfaCliRes.revokedSessions).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(mfaCliRes)).not.toContain('secret');

      // Owner's old session is revoked immediately
      const ownerAfterCli = await fetch(`${baseUrl}/api/v1/users/me`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      expect(ownerAfterCli.status).toBe(401);

      const newOwnerPw = 'Recovered-Owner-Password#2026';
      const pwCliRes = await operatorResetPassword(pool, {
        email: owner.email,
        newPassword: newOwnerPw,
        allowProduction: true,
      });
      expect(pwCliRes.userId).toBe(owner.userId);
      expect(JSON.stringify(pwCliRes)).not.toContain(newOwnerPw);

      // Owner can log in with the new password (and is prompted to re-enrol MFA)
      const ownerRelogin = await loginPassword(baseUrl, owner.email, newOwnerPw);
      expect(ownerRelogin.status).toBe(200);
      expect((await ownerRelogin.json()) as Record<string, unknown>).toMatchObject({
        mfaEnrollmentRequired: true,
      });

      const sysAudits = await pool.query<{ action: string; actor_kind: string }>(
        `SELECT action, actor_kind
           FROM iam_audit_events
          WHERE target_id = $1
            AND action IN ('iam.operator.mfa_reset', 'iam.operator.password_reset')
          ORDER BY action ASC`,
        [owner.userId],
      );
      expect(sysAudits.rows).toEqual([
        { action: 'iam.operator.mfa_reset', actor_kind: 'system' },
        { action: 'iam.operator.password_reset', actor_kind: 'system' },
      ]);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('prevents first-Owner takeover: with 0 active Owners, no HTTP path creates or grants OWNER', async () => {
    // Revoke all active OWNER grants so 0 active Owners exist in DB
    await pool.query(
      `UPDATE admin_grants SET status = 'revoked', revoked_at = now(), reason = 'zero_owner_test'
        WHERE profile_code = 'OWNER' AND status = 'active'`,
    );

    const activeOwners = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int AS c FROM admin_grants WHERE profile_code = 'OWNER' AND status = 'active'`,
    );
    expect(activeOwners.rows[0].c).toBe(0);

    const keyProvider = createFileKeyProvider(() => keyFilePath);
    const mfaKeyProvider = createFileMfaKeyProvider(() => mfaKeyFilePath);

    const sysAdmin = await seedUser({
      prefix: 'zero-sys',
      password: 'Zero-Owner-SysAdmin#2026',
      adminProfile: 'SYSTEM_ADMIN',
    });
    await enrollActiveTotpDirect(pool, mfaKeyProvider, sysAdmin.userId);
    const sysSession = await createSession(pool, {
      userId: sysAdmin.userId,
      privileged: true,
      mfaVerifiedAt: 'now',
    });
    const sysPrincipal = await loadPrincipal(pool, sysAdmin.userId, {
      sessionId: sysSession.sessionId,
      mfaConfigured: true,
    });
    const sysToken = (
      await signAccessToken({
        userId: sysAdmin.userId,
        sessionId: sysSession.sessionId,
        roles: sysPrincipal!.roles,
        keyMaterial: await keyProvider.getKeyMaterial(),
      })
    ).token;

    // 1. Register API cannot create OWNER/admin
    for (const accountType of ['owner', 'OWNER', 'admin']) {
      const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountType,
          email: `takeover.${accountType}.${crypto.randomBytes(3).toString('hex')}@mfa.test`,
          fullName: 'Takeover Attempt',
          password: 'Takeover-Attempt#2026',
        }),
      });
      expect(regRes.status).toBe(400);
    }

    // 2. Grants API cannot grant OWNER (anonymous => 401, SYSTEM_ADMIN => 403)
    const anonGrant = await fetch(`${baseUrl}/api/v1/users/${sysAdmin.userId}/admin-grants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileCode: 'OWNER', scopeType: 'global', reason: 'Takeover' }),
    });
    expect(anonGrant.status).toBe(401);

    const sysGrantOwner = await fetch(`${baseUrl}/api/v1/users/${sysAdmin.userId}/admin-grants`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ profileCode: 'OWNER', scopeType: 'global', reason: 'Takeover' }),
    });
    expect(sysGrantOwner.status).toBe(403);

    // 3. Admin profiles API cannot create an OWNER-like profile (anonymous => 401, SYSTEM_ADMIN => 403)
    const anonProfile = await fetch(`${baseUrl}/api/v1/admin-profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'FAKE_OWNER', name: 'Fake', permissions: ['iam_grant.C'] }),
    });
    expect(anonProfile.status).toBe(401);

    const sysProfile = await fetch(`${baseUrl}/api/v1/admin-profiles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sysToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ code: 'FAKE_OWNER', name: 'Fake', permissions: ['iam_grant.C'] }),
    });
    expect(sysProfile.status).toBe(403);

    // Confirm still 0 active Owners
    const ownersAfter = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int AS c FROM admin_grants WHERE profile_code = 'OWNER' AND status = 'active'`,
    );
    expect(ownersAfter.rows[0].c).toBe(0);
  });
});
