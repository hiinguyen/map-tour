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

interface CookieJar {
  refresh?: string;
  csrf?: string;
  rawSetCookies: string[];
}

function extractCookies(res: Response): CookieJar {
  const rawSetCookies =
    typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const jar: CookieJar = { rawSetCookies };
  for (const header of rawSetCookies) {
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

function cookieHeaderFrom(jar: { refresh?: string; csrf?: string }): string {
  const parts: string[] = [];
  if (jar.refresh !== undefined) parts.push(`mt_refresh=${encodeURIComponent(jar.refresh)}`);
  if (jar.csrf !== undefined) parts.push(`mt_csrf=${encodeURIComponent(jar.csrf)}`);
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
  });
}

describe('IAM Auth, Sessions, Gateway Context & Security integration tests (AT-IAM-01)', () => {
  let server: http.Server;
  let baseUrl: string;
  let unconfiguredServer: http.Server;
  let unconfiguredBaseUrl: string;
  let tmpDir: string;
  let keyFilePath: string;
  let sampleVillageId: string;
  let sampleVillageSlug: string;
  let sampleVillageName: string;
  const createdUserIds: string[] = [];
  const createdSurveyIds: string[] = [];
  const allowedOrigin = env.corsOrigin;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-iam-test-'));
    keyFilePath = path.join(tmpDir, 'ed25519-test.pem');
    await fs.writeFile(keyFilePath, generateEd25519PrivateKeyPem(), { mode: 0o600 });
    const mfaKeyFilePath = path.join(tmpDir, 'mfa-key.b64');
    await fs.writeFile(mfaKeyFilePath, generateMfaEncryptionKeyBase64(), { mode: 0o600 });

    const configuredApp = createApp({
      authKeyProvider: createFileKeyProvider(() => keyFilePath),
      authMfaKeyProvider: createFileMfaKeyProvider(() => mfaKeyFilePath),
      authCorsOrigin: allowedOrigin,
      authLoginRateLimitMax: 200,
      authRegisterRateLimitMax: 200,
      authMfaVerifyRateLimitMax: 200,
    });
    const started = await startServer(configuredApp);
    server = started.server;
    baseUrl = started.baseUrl;

    const unconfiguredApp = createApp({
      authKeyProvider: createFileKeyProvider(() => undefined),
      authCorsOrigin: allowedOrigin,
    });
    const startedUnconf = await startServer(unconfiguredApp);
    unconfiguredServer = startedUnconf.server;
    unconfiguredBaseUrl = startedUnconf.baseUrl;

    const vRes = await pool.query<{ id: string; slug: string; name: string }>(
      `SELECT id, slug, name FROM villages WHERE slug IS NOT NULL ORDER BY name ASC LIMIT 1`,
    );
    expect(vRes.rowCount).toBe(1);
    sampleVillageId = vRes.rows[0].id;
    sampleVillageSlug = vRes.rows[0].slug;
    sampleVillageName = vRes.rows[0].name;
  });

  afterAll(async () => {
    if (createdSurveyIds.length > 0) {
      await pool.query(`DELETE FROM survey_records WHERE id = ANY($1::uuid[])`, [createdSurveyIds]);
    }
    if (createdUserIds.length > 0) {
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
    }
    await stopServer(server);
    await stopServer(unconfiguredServer);
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    await pool.end();
  });

  async function registerAndLogin(opts: {
    accountType: 'tourist' | 'resident';
    email: string;
    fullName: string;
    password: string;
    phone?: string;
    villageSlug?: string;
  }) {
    const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    });
    expect(regRes.status).toBe(202);
    expect(extractCookies(regRes).rawSetCookies).toHaveLength(0);

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: opts.email, password: opts.password }),
    });
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as {
      accessToken: string;
      expiresIn: number;
      user: {
        id: string;
        email: string;
        fullName: string;
        phone: string | null;
        status: string;
        roles: string[];
        adminProfiles: unknown[];
        tenants: unknown[];
        permissions: string[];
      };
    };
    const cookies = extractCookies(loginRes);
    return { loginRes, loginBody, cookies };
  }

  it('serves /auth/config (with mfaRequiredForAdmins & production registration default), publishes public-only JWKS, and returns 503 auth_not_configured when key file is missing', async () => {
    const cfgRes = await fetch(`${baseUrl}/api/v1/auth/config`, {
      headers: { Origin: allowedOrigin },
    });
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.headers.get('access-control-allow-origin')).toBe(allowedOrigin);
    expect(cfgRes.headers.get('access-control-allow-credentials')).toBe('true');
    const cfg = (await cfgRes.json()) as Record<string, unknown>;
    expect(typeof cfg.registrationOpen).toBe('boolean');
    expect(cfg.mfaRequiredForAdmins).toBe(true);
    expect(typeof cfg.legacyAdminKeyEnabled).toBe('boolean');
    expect(typeof cfg.accessTtlSeconds).toBe('number');

    // NODE_ENV=production default closes registration unless AUTH_REGISTRATION_OPEN is explicitly set
    const prevNodeEnv = process.env.NODE_ENV;
    const prevRegOpen = process.env.AUTH_REGISTRATION_OPEN;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.AUTH_REGISTRATION_OPEN;

      const prodCfg = (await (await fetch(`${baseUrl}/api/v1/auth/config`)).json()) as {
        registrationOpen: boolean;
        mfaRequiredForAdmins: boolean;
      };
      expect(prodCfg.registrationOpen).toBe(false);
      expect(prodCfg.mfaRequiredForAdmins).toBe(true);

      const closedReg = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountType: 'tourist',
          email: `closed.${crypto.randomBytes(4).toString('hex')}@example.com`,
          fullName: 'Closed Prod User',
          password: 'Strong-Prod-Password#2026',
        }),
      });
      expect(closedReg.status).toBe(403);
      expect((await closedReg.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'registration_closed' },
      });

      // Explicit AUTH_REGISTRATION_OPEN=true overrides NODE_ENV=production
      process.env.AUTH_REGISTRATION_OPEN = 'true';
      const overrideCfg = (await (await fetch(`${baseUrl}/api/v1/auth/config`)).json()) as {
        registrationOpen: boolean;
      };
      expect(overrideCfg.registrationOpen).toBe(true);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevRegOpen === undefined) delete process.env.AUTH_REGISTRATION_OPEN;
      else process.env.AUTH_REGISTRATION_OPEN = prevRegOpen;
    }

    const jwksRes = await fetch(`${baseUrl}/api/v1/auth/jwks.json`);
    expect(jwksRes.status).toBe(200);
    const jwks = (await jwksRes.json()) as { keys: Array<Record<string, unknown>> };
    expect(jwks.keys).toHaveLength(1);
    expect(jwks.keys[0].kty).toBe('OKP');
    expect(jwks.keys[0].crv).toBe('Ed25519');
    expect(jwks.keys[0].alg).toBe('EdDSA');
    expect('d' in jwks.keys[0]).toBe(false);

    // Unconfigured server: returns 503 auth_not_configured without crashing
    const unconfJwks = await fetch(`${unconfiguredBaseUrl}/api/v1/auth/jwks.json`);
    expect(unconfJwks.status).toBe(503);
    expect((await unconfJwks.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'auth_not_configured' },
    });

    const unconfLogin = await fetch(`${unconfiguredBaseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.com', password: 'StrongPassword#2026' }),
    });
    expect(unconfLogin.status).toBe(503);
    expect((await unconfLogin.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'auth_not_configured' },
    });

    const unconfMe = await fetch(`${unconfiguredBaseUrl}/api/v1/users/me`);
    expect(unconfMe.status).toBe(503);
    expect((await unconfMe.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'auth_not_configured' },
    });
  });

  it('registers tourist and resident with anti-enumeration 202 (byte-identical new vs duplicate, no tokens/cookies, existing account untouched)', async () => {
    const suffix = crypto.randomBytes(4).toString('hex');
    const touristEmail = `Tourist.${suffix}@Example.com`;
    const residentEmail = `resident.${suffix}@example.com`;
    const pw = 'Strong-Tourist-Pass#2026';
    const attackerPw = 'Attacker-Different-Pass#2026';

    // Rejects weak/common password (400 does not depend on existence)
    const weakRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountType: 'tourist',
        email: touristEmail,
        fullName: 'Du Khach',
        password: 'password123',
      }),
    });
    expect(weakRes.status).toBe(400);
    expect((await weakRes.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'weak_password' },
    });

    // Rejects forbidden account types (merchant/admin)
    for (const badType of ['merchant', 'tour_operator', 'admin', 'gov_officer']) {
      const badRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountType: badType,
          email: `bad.${badType}.${suffix}@example.com`,
          fullName: 'Bad Type',
          password: pw,
        }),
      });
      expect(badRes.status).toBe(400);
      expect((await badRes.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'invalid_account_type' },
      });
    }

    // Rejects resident with missing or unknown villageSlug
    const badVillageRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountType: 'resident',
        email: residentEmail,
        fullName: 'Nguoi Dan',
        password: pw,
        villageSlug: 'khong-ton-tai-slug',
      }),
    });
    expect(badVillageRes.status).toBe(400);
    expect((await badVillageRes.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'invalid_village' },
    });

    // Helper to extract comparable headers (everything except Date and X-Correlation-Id)
    const comparableHeaders = (res: Response): Record<string, string> => {
      const out: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (lower === 'date' || lower === 'x-correlation-id') return;
        out[lower] = value;
      });
      return out;
    };

    // Register NEW tourist => 202 accepted, NO tokens, NO Set-Cookie
    const regTouristRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountType: 'tourist',
        email: touristEmail,
        fullName: 'Nguyen Du Khach',
        phone: '0912345678',
        password: pw,
      }),
    });
    expect(regTouristRes.status).toBe(202);
    const newRawBody = await regTouristRes.text();
    const newHeaders = comparableHeaders(regTouristRes);
    expect(extractCookies(regTouristRes).rawSetCookies).toHaveLength(0);
    expect(JSON.parse(newRawBody)).toEqual({
      status: 'accepted',
      message:
        'Đã ghi nhận yêu cầu đăng ký. Nếu thông tin hợp lệ, bạn có thể đăng nhập bằng email và mật khẩu vừa đặt.',
    });

    // Register EXISTING email (case-insensitive) with DIFFERENT password/name/role =>
    // MUST be byte-identical status, body, and headers (except Date/X-Correlation-Id), NO Set-Cookie
    const dupRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountType: 'resident',
        email: touristEmail.toLowerCase(),
        fullName: 'Attacker Overwrite Name',
        phone: '0999999999',
        password: attackerPw,
        villageSlug: sampleVillageSlug,
      }),
    });
    expect(dupRes.status).toBe(202);
    const dupRawBody = await dupRes.text();
    const dupHeaders = comparableHeaders(dupRes);
    expect(extractCookies(dupRes).rawSetCookies).toHaveLength(0);
    expect(dupRawBody).toBe(newRawBody);
    expect(dupHeaders).toEqual(newHeaders);

    // Attacker's password MUST NOT log in to existing account
    const attackerLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: touristEmail.toLowerCase(), password: attackerPw }),
    });
    expect(attackerLogin.status).toBe(401);

    // Original user logs in with original password; name/phone/roles are untouched
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: touristEmail, password: pw }),
    });
    expect(loginRes.status).toBe(200);
    const touristBody = (await loginRes.json()) as {
      accessToken: string;
      expiresIn: number;
      user: {
        id: string;
        email: string;
        fullName: string;
        phone: string | null;
        status: string;
        roles: string[];
        adminProfiles: unknown[];
        tenants: unknown[];
        permissions: string[];
      };
    };
    createdUserIds.push(touristBody.user.id);
    expect(touristBody.accessToken).toBeTruthy();
    expect(touristBody.user.fullName).toBe('Nguyen Du Khach');
    expect(touristBody.user.phone).toBe('0912345678');
    expect(touristBody.user.roles).toEqual(['ROLE_TOURIST']);
    expect(touristBody.user.adminProfiles).toEqual([]);
    expect(touristBody.user.tenants).toEqual([]);
    expect(touristBody.user.permissions).toEqual([
      'contribution.C',
      'contribution.V@own',
      'profile.C@own',
      'profile.U@own',
      'profile.V@own',
    ]);
    expect('password_hash' in touristBody.user).toBe(false);

    // Check cookie attributes on login Set-Cookie
    const cookies = extractCookies(loginRes);
    const refreshSetCookie = cookies.rawSetCookies.find((c) => c.startsWith('mt_refresh='));
    const csrfSetCookie = cookies.rawSetCookies.find((c) => c.startsWith('mt_csrf='));
    expect(refreshSetCookie).toMatch(/HttpOnly/i);
    expect(refreshSetCookie).toMatch(/SameSite=Strict/i);
    expect(refreshSetCookie).toMatch(/Path=\/api\/v1\/auth/i);
    expect(csrfSetCookie).not.toMatch(/HttpOnly/i);
    expect(csrfSetCookie).toMatch(/SameSite=Strict/i);

    // Verify audit events: auth.register (success) AND auth.register_duplicate (anonymous, denied, target = existing user)
    const regAudits = await pool.query<{
      action: string;
      actor_kind: string;
      actor_user_id: string | null;
      target_id: string | null;
      outcome: string;
    }>(
      `SELECT action, actor_kind, actor_user_id, target_id, outcome
         FROM iam_audit_events
        WHERE target_id = $1
          AND action IN ('auth.register', 'auth.register_duplicate')
        ORDER BY id ASC`,
      [touristBody.user.id],
    );
    expect(regAudits.rows).toHaveLength(2);
    expect(regAudits.rows[0]).toMatchObject({
      action: 'auth.register',
      actor_kind: 'user',
      actor_user_id: touristBody.user.id,
      target_id: touristBody.user.id,
      outcome: 'success',
    });
    expect(regAudits.rows[1]).toMatchObject({
      action: 'auth.register_duplicate',
      actor_kind: 'anonymous',
      actor_user_id: null,
      target_id: touristBody.user.id,
      outcome: 'denied',
    });

    // Register resident with valid villageSlug OK (202) and login afterwards
    const resident = await registerAndLogin({
      accountType: 'resident',
      email: residentEmail,
      fullName: 'Tran Nguoi Dan',
      password: pw,
      villageSlug: sampleVillageSlug,
    });
    createdUserIds.push(resident.loginBody.user.id);
    expect(resident.loginBody.user.roles).toEqual(['ROLE_RESIDENT']);

    // GET /api/v1/auth/me works identically to /api/v1/users/me
    const authMeRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${resident.loginBody.accessToken}` },
    });
    expect(authMeRes.status).toBe(200);
    expect(((await authMeRes.json()) as { user: { id: string } }).user.id).toBe(
      resident.loginBody.user.id,
    );
  });

  it('handles login, brute-force lockout, admin-locked 403-only-after-correct-password, and deactivated user invalidation', async () => {
    const suffix = crypto.randomBytes(4).toString('hex');
    const email = `bf.${suffix}@example.com`;
    const pw = 'BruteForce-Safe-Pass#2026';

    const { loginBody: regBody, cookies: regCookies } = await registerAndLogin({
      accountType: 'tourist',
      email,
      fullName: 'BF User',
      password: pw,
    });
    const userId = regBody.user.id;
    createdUserIds.push(userId);

    // Unknown email => 401 invalid_credentials
    const unknownRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `nobody.${suffix}@example.com`, password: pw }),
    });
    expect(unknownRes.status).toBe(401);
    expect((await unknownRes.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'invalid_credentials' },
    });

    // 5 consecutive wrong passwords trigger temporary lockout
    for (let i = 0; i < 5; i += 1) {
      const failRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'Wrong-Password-Attempt!' }),
      });
      expect(failRes.status).toBe(401);
      expect((await failRes.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'invalid_credentials' },
      });
    }

    // Even with CORRECT password while temporarily locked => still generic 401 invalid_credentials
    const lockedTryRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: pw }),
    });
    expect(lockedTryRes.status).toBe(401);
    expect((await lockedTryRes.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'invalid_credentials' },
    });

    // Clear temporary lockout and test admin-locked account:
    await pool.query(
      `UPDATE users SET failed_login_count = 0, locked_until = NULL, status = 'locked' WHERE id = $1`,
      [userId],
    );

    // Wrong password on admin-locked account MUST NOT reveal lock (still 401 invalid_credentials)
    const adminLockedWrongPw = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'Wrong-Password-Still!' }),
    });
    expect(adminLockedWrongPw.status).toBe(401);
    expect((await adminLockedWrongPw.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'invalid_credentials' },
    });

    // Correct password on admin-locked account => 403 account_locked
    const adminLockedRightPw = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: pw }),
    });
    expect(adminLockedRightPw.status).toBe(403);
    expect((await adminLockedRightPw.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'account_locked' },
    });

    // Existing unexpired access token fails IMMEDIATELY on next request
    const meWhileLocked = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${regBody.accessToken}` },
    });
    expect(meWhileLocked.status).toBe(401);

    // Deactivated account: refresh fails and login fails
    await pool.query(`UPDATE users SET status = 'deactivated' WHERE id = $1`, [userId]);
    const refreshDeactivated = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: allowedOrigin,
        Cookie: cookieHeaderFrom(regCookies),
        'X-CSRF-Token': regCookies.csrf!,
      },
    });
    expect(refreshDeactivated.status).toBe(401);

    const loginDeactivated = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: pw }),
    });
    expect(loginDeactivated.status).toBe(403);
    expect((await loginDeactivated.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'account_deactivated' },
    });

    // F1: Verify every auth.login_failed audit event attributes the caller as anonymous (never the victim user)
    const failedAudits = await pool.query<{
      actor_user_id: string | null;
      actor_kind: string;
      actor_label: string | null;
      target_type: string | null;
      target_id: string | null;
      detail: Record<string, unknown> | null;
    }>(
      `SELECT actor_user_id, actor_kind, actor_label, target_type, target_id, detail
         FROM iam_audit_events
        WHERE action = 'auth.login_failed'
          AND target_id = $1`,
      [userId],
    );
    expect(failedAudits.rowCount).toBeGreaterThanOrEqual(8);
    const reasons = new Set<string>();
    for (const row of failedAudits.rows) {
      expect(row.actor_kind).toBe('anonymous');
      expect(row.actor_user_id).toBeNull();
      expect(row.actor_label).toBeNull();
      expect(row.target_type).toBe('user');
      expect(row.target_id).toBe(userId);
      expect(row.detail?.emailNormalized).toBe(email.toLowerCase());
      if (typeof row.detail?.reason === 'string') {
        reasons.add(row.detail.reason);
      }
    }
    expect(reasons.has('wrong_password')).toBe(true);
    expect(reasons.has('temporarily_locked')).toBe(true);
    expect(reasons.has('account_locked')).toBe(true);
    expect(reasons.has('account_deactivated')).toBe(true);
  });

  it('counts 12 parallel wrong-password attempts atomically without race under-counting and locks out subsequent correct password with generic 401', async () => {
    const suffix = crypto.randomBytes(4).toString('hex');
    const email = `bf-race.${suffix}@example.com`;
    const pw = 'Parallel-Race-Safe#2026!';

    const { loginBody: regBody } = await registerAndLogin({
      accountType: 'tourist',
      email,
      fullName: 'Race Test User',
      password: pw,
    });
    const userId = regBody.user.id;
    createdUserIds.push(userId);

    // Fire 12 concurrent wrong-password logins (rate limit is raised to 200 on test server)
    const parallelResponses = await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        fetch(`${baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password: `Wrong-Parallel-Pass-${idx}!` }),
        }),
      ),
    );
    for (const res of parallelResponses) {
      expect(res.status).toBe(401);
      expect((await res.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'invalid_credentials' },
      });
    }

    const dbState = await pool.query<{ failed_login_count: number; locked_until: Date | null }>(
      `SELECT failed_login_count, locked_until FROM users WHERE id = $1`,
      [userId],
    );
    // Each attempt is either counted by the atomic UPDATE, or, if it read the user row after the
    // lock was set (threshold 5), rejected as temporarily locked without counting. How many land in
    // each bucket depends on scheduling, so assert the invariant rather than an exact count.
    const lockAudits = await pool.query<{ reason: string | null }>(
      `SELECT detail->>'reason' AS reason
         FROM iam_audit_events
        WHERE action = 'auth.login_failed'
          AND target_id = $1`,
      [userId],
    );
    const lockedRejections = lockAudits.rows.filter((row) => row.reason === 'temporarily_locked').length;
    expect(lockAudits.rowCount).toBe(12);
    expect(dbState.rows[0].failed_login_count).toBeGreaterThanOrEqual(5);
    expect(dbState.rows[0].failed_login_count + lockedRejections).toBe(12);
    expect(dbState.rows[0].locked_until).not.toBeNull();
    expect(new Date(dbState.rows[0].locked_until!).getTime()).toBeGreaterThan(Date.now());

    // Subsequent login with the CORRECT password must return generic 401 invalid_credentials
    const correctWhileLocked = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: pw }),
    });
    expect(correctWhileLocked.status).toBe(401);
    expect((await correctWhileLocked.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'invalid_credentials' },
    });
  });

  it('rotates refresh tokens, detects reuse to revoke the whole family, enforces CSRF/Origin, and supports logout', async () => {
    const suffix = crypto.randomBytes(4).toString('hex');
    const email = `rot.${suffix}@example.com`;
    const pw = 'Refresh-Rotate-Pass#2026';

    const { loginBody: regBody, cookies: cookies1 } = await registerAndLogin({
      accountType: 'tourist',
      email,
      fullName: 'Rotate User',
      password: pw,
    });
    createdUserIds.push(regBody.user.id);

    // CSRF missing => 403
    const csrfMissing = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: allowedOrigin,
        Cookie: cookieHeaderFrom(cookies1),
      },
    });
    expect(csrfMissing.status).toBe(403);

    // CSRF mismatch => 403
    const csrfMismatch = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: allowedOrigin,
        Cookie: cookieHeaderFrom(cookies1),
        'X-CSRF-Token': 'wrong-csrf-token',
      },
    });
    expect(csrfMismatch.status).toBe(403);

    // Bad Origin => 403
    const badOrigin = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: 'https://attacker.example',
        Cookie: cookieHeaderFrom(cookies1),
        'X-CSRF-Token': cookies1.csrf!,
      },
    });
    expect(badOrigin.status).toBe(403);

    // Valid refresh rotates tokens
    const refreshOk = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: allowedOrigin,
        Cookie: cookieHeaderFrom(cookies1),
        'X-CSRF-Token': cookies1.csrf!,
      },
    });
    expect(refreshOk.status).toBe(200);
    const cookies2 = extractCookies(refreshOk);
    expect(cookies2.refresh).toBeTruthy();
    expect(cookies2.refresh).not.toBe(cookies1.refresh);

    // Replay OLD refresh token (cookies1) => 401 AND revokes entire family (cookies2 also fails!)
    const reuseRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: allowedOrigin,
        Cookie: cookieHeaderFrom(cookies1),
        'X-CSRF-Token': cookies1.csrf!,
      },
    });
    expect(reuseRes.status).toBe(401);

    const familyRevokedCheck = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: allowedOrigin,
        Cookie: cookieHeaderFrom(cookies2),
        'X-CSRF-Token': cookies2.csrf!,
      },
    });
    expect(familyRevokedCheck.status).toBe(401);

    // Audit recorded auth.refresh_reuse
    const reuseAudit = await pool.query(
      `SELECT 1 FROM iam_audit_events WHERE action = 'auth.refresh_reuse' AND actor_user_id = $1`,
      [regBody.user.id],
    );
    expect(reuseAudit.rowCount).toBeGreaterThanOrEqual(1);

    // Login again and logout
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: pw }),
    });
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as { accessToken: string };
    const loginCookies = extractCookies(loginRes);

    // Logout without CSRF => 403
    const logoutBadCsrf = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: {
        Origin: allowedOrigin,
        Cookie: cookieHeaderFrom(loginCookies),
      },
    });
    expect(logoutBadCsrf.status).toBe(403);

    // Valid logout
    const logoutOk = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: {
        Origin: allowedOrigin,
        Authorization: `Bearer ${loginBody.accessToken}`,
        Cookie: cookieHeaderFrom(loginCookies),
        'X-CSRF-Token': loginCookies.csrf!,
      },
    });
    expect(logoutOk.status).toBe(200);

    // Access token from logged-out session fails immediately
    const meAfterLogout = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${loginBody.accessToken}` },
    });
    expect(meAfterLogout.status).toBe(401);
  });

  it('supports profile GET/PATCH, password change revoking other sessions, immediate session revocation, and /users/me/contributions privacy', async () => {
    const suffix = crypto.randomBytes(4).toString('hex');
    const email = `me.${suffix}@example.com`;
    const pw1 = 'Profile-Password-One#2026';
    const pw2 = 'Profile-Password-Two#2026';

    const { loginBody: sessA } = await registerAndLogin({
      accountType: 'tourist',
      email,
      fullName: 'Initial Name',
      password: pw1,
    });
    const userId = sessA.user.id;
    createdUserIds.push(userId);

    // Create a second session B
    const loginBRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: pw1 }),
    });
    expect(loginBRes.status).toBe(200);
    const sessB = (await loginBRes.json()) as { accessToken: string };

    // Create a third session C to test explicit single-session revoke
    const loginCRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: pw1 }),
    });
    expect(loginCRes.status).toBe(200);
    const sessC = (await loginCRes.json()) as { accessToken: string };

    // GET /users/me
    const meGet = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${sessA.accessToken}` },
    });
    expect(meGet.status).toBe(200);
    expect(((await meGet.json()) as { user: { fullName: string } }).user.fullName).toBe(
      'Initial Name',
    );

    // PATCH /users/me: email change rejected
    const patchEmail = await fetch(`${baseUrl}/api/v1/users/me`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${sessA.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: 'new@example.com' }),
    });
    expect(patchEmail.status).toBe(400);
    expect((await patchEmail.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'email_change_not_supported' },
    });

    // PATCH /users/me: fullName & phone updated
    const patchOk = await fetch(`${baseUrl}/api/v1/users/me`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${sessA.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fullName: 'Updated Name', phone: '0987654321' }),
    });
    expect(patchOk.status).toBe(200);
    const patched = (await patchOk.json()) as { user: { fullName: string; phone: string } };
    expect(patched.user.fullName).toBe('Updated Name');
    expect(patched.user.phone).toBe('0987654321');

    // List sessions from C, revoke session C's ID via session A -> session C fails IMMEDIATELY
    const listRes = await fetch(`${baseUrl}/api/v1/users/me/sessions`, {
      headers: { Authorization: `Bearer ${sessC.accessToken}` },
    });
    expect(listRes.status).toBe(200);
    const sessionsList = (await listRes.json()) as {
      items: Array<{ id: string; current: boolean }>;
    };
    expect(sessionsList.items.length).toBe(3);
    const sessionCId = sessionsList.items.find((s) => s.current)!.id;

    const revokeCRes = await fetch(`${baseUrl}/api/v1/users/me/sessions/${sessionCId}/revoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessA.accessToken}` },
    });
    expect(revokeCRes.status).toBe(200);

    // Unexpired access token for C is rejected immediately!
    const meWithRevokedC = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${sessC.accessToken}` },
    });
    expect(meWithRevokedC.status).toBe(401);

    // Change password from session A -> revokes session B while keeping A alive
    const changePwRes = await fetch(`${baseUrl}/api/v1/users/me/password`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sessA.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ currentPassword: pw1, newPassword: pw2 }),
    });
    expect(changePwRes.status).toBe(200);
    expect((await changePwRes.json()) as { revokedOtherSessions: number }).toMatchObject({
      revokedOtherSessions: 1,
    });

    // Session A still works; Session B is revoked immediately
    const meAStillOk = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${sessA.accessToken}` },
    });
    expect(meAStillOk.status).toBe(200);

    const meBRevoked = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${sessB.accessToken}` },
    });
    expect(meBRevoked.status).toBe(401);

    // Seed a survey_record linked to this user and verify /users/me/contributions DTO privacy
    const survRes = await pool.query<{ id: string }>(
      `INSERT INTO survey_records (
         form_key, form_version, village_id, title, status, source,
         contributor_user_id, contributor_name, consent_at, access_token_hash,
         review_note, reviewed_at, submitted_at, restricted_answers
       )
       VALUES (
         'kien_truc', '1.0', $1, 'My Contribution Title', 'returned', 'public',
         $2, 'Initial Name', now(), $3,
         'INTERNAL_REVIEW_NOTE_SECRET', now(), now(), '{"secret":"NO_LEAK"}'::jsonb
       )
       RETURNING id`,
      [sampleVillageId, userId, crypto.createHash('sha256').update(crypto.randomBytes(16)).digest('hex')],
    );
    createdSurveyIds.push(survRes.rows[0].id);

    const contribRes = await fetch(`${baseUrl}/api/v1/users/me/contributions`, {
      headers: { Authorization: `Bearer ${sessA.accessToken}` },
    });
    expect(contribRes.status).toBe(200);
    const contribRaw = await contribRes.text();
    expect(contribRaw).not.toContain('INTERNAL_REVIEW_NOTE_SECRET');
    expect(contribRaw).not.toContain('NO_LEAK');
    const contribJson = JSON.parse(contribRaw) as {
      items: Array<Record<string, unknown>>;
    };
    expect(contribJson.items).toHaveLength(1);
    expect(contribJson.items[0]).toMatchObject({
      id: survRes.rows[0].id,
      formKey: 'kien_truc',
      title: 'My Contribution Title',
      villageName: sampleVillageName,
      status: 'returned',
    });
    expect('reviewNote' in contribJson.items[0]).toBe(false);
    expect('media' in contribJson.items[0]).toBe(false);

    // Revoke all sessions revokes A as well
    const revokeAllRes = await fetch(`${baseUrl}/api/v1/users/me/sessions/revoke-all`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessA.accessToken}` },
    });
    expect(revokeAllRes.status).toBe(200);
    const meAAfterAll = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${sessA.accessToken}` },
    });
    expect(meAAfterAll.status).toBe(401);
  });

  it('strips spoofed X-User-Id/X-Tenant-Id/X-User-Roles headers, normalizes X-Correlation-Id, and leaves public /api/v1 CORS/405 unchanged', async () => {
    // 1. Spoofed headers without Bearer token => 401
    const spoofUnauth = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: {
        'X-User-Id': crypto.randomUUID(),
        'X-Tenant-Id': crypto.randomUUID(),
        'X-User-Roles': 'ROLE_ADMIN',
      },
    });
    expect(spoofUnauth.status).toBe(401);

    // 2. Spoofed headers WITH tourist Bearer token => still tourist only
    const suffix = crypto.randomBytes(4).toString('hex');
    const { loginBody: regBody } = await registerAndLogin({
      accountType: 'tourist',
      email: `spoof.${suffix}@example.com`,
      fullName: 'Normal Tourist',
      password: 'Spoof-Check-Password#2026',
    });
    createdUserIds.push(regBody.user.id);

    const spoofWithToken = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: {
        Authorization: `Bearer ${regBody.accessToken}`,
        'X-User-Id': crypto.randomUUID(),
        'X-Tenant-Id': crypto.randomUUID(),
        'X-User-Roles': 'ROLE_ADMIN,OWNER',
      },
    });
    expect(spoofWithToken.status).toBe(200);
    const spoofBody = (await spoofWithToken.json()) as {
      user: { id: string; roles: string[]; adminProfiles: unknown[] };
    };
    expect(spoofBody.user.id).toBe(regBody.user.id);
    expect(spoofBody.user.roles).toEqual(['ROLE_TOURIST']);
    expect(spoofBody.user.adminProfiles).toEqual([]);

    // 3. Correlation ID: valid UUID preserved; invalid/malicious value replaced with a valid UUID
    const validUuid = crypto.randomUUID();
    const validCorrRes = await fetch(`${baseUrl}/api/v1/auth/config`, {
      headers: { 'X-Correlation-Id': validUuid },
    });
    expect(validCorrRes.headers.get('x-correlation-id')).toBe(validUuid);

    const badCorrRes = await fetch(`${baseUrl}/api/v1/auth/config`, {
      headers: { 'X-Correlation-Id': 'not-a-uuid-and-suspicious-value' },
    });
    const generatedCorr = badCorrRes.headers.get('x-correlation-id');
    expect(generatedCorr).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(generatedCorr).not.toBe('not-a-uuid-and-suspicious-value');

    // 4. Public /api/v1 CORS (*) and 405 Method Not Allowed remain unchanged
    const pubRes = await fetch(`${baseUrl}/api/v1/villages`, {
      headers: { Origin: 'https://external-partner.example' },
    });
    expect(pubRes.status).toBe(200);
    expect(pubRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(pubRes.headers.get('access-control-allow-credentials')).toBeNull();

    const pub405 = await fetch(`${baseUrl}/api/v1/villages`, { method: 'POST' });
    expect(pub405.status).toBe(405);
  });

  it('derives ROLE_ADMIN + auth.admin_login for active admin grants and derives ROLE_MERCHANT only for active tenants', async () => {
    const suffix = crypto.randomBytes(4).toString('hex');
    const email = `admin-tenant.${suffix}@example.com`;
    const pw = 'Admin-Tenant-Derived#2026';

    const { loginBody: regBody } = await registerAndLogin({
      accountType: 'tourist',
      email,
      fullName: 'Derived Role User',
      password: pw,
    });
    const userId = regBody.user.id;
    createdUserIds.push(userId);

    // Grant DATA_EDITOR scoped to sampleVillageId
    await pool.query(
      `INSERT INTO admin_grants (user_id, profile_code, scope_type, scope_village_ids, status)
       VALUES ($1, 'DATA_EDITOR', 'village', ARRAY[$2::uuid], 'active')`,
      [userId, sampleVillageId],
    );

    // Create a pending merchant tenant (should NOT derive ROLE_MERCHANT yet)
    const tenantRes = await pool.query<{ id: string }>(
      `INSERT INTO tenants (kind, name, village_id, status, created_by)
       VALUES ('merchant', 'Test Craft Shop', $1, 'pending', $2)
       RETURNING id`,
      [sampleVillageId, userId],
    );
    const tenantId = tenantRes.rows[0].id;
    await pool.query(
      `INSERT INTO tenant_memberships (tenant_id, user_id, member_role, status)
       VALUES ($1, $2, 'owner', 'active')`,
      [tenantId, userId],
    );

    try {
      // Initial login before MFA enrolment returns mfaEnrollmentRequired and withholds ROLE_ADMIN
      const loginNoMfa = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: pw }),
      });
      expect(loginNoMfa.status).toBe(200);
      const noMfaBody = (await loginNoMfa.json()) as {
        accessToken: string;
        mfaEnrollmentRequired?: boolean;
        user: { roles: string[]; adminProfiles: unknown[] };
      };
      expect(noMfaBody.mfaEnrollmentRequired).toBe(true);
      expect(noMfaBody.user.roles).not.toContain('ROLE_ADMIN');
      expect(noMfaBody.user.adminProfiles).toEqual([]);

      // Enrol TOTP + confirm, then log in via MFA challenge
      const setupRes = await fetch(`${baseUrl}/api/v1/users/me/mfa/totp/setup`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${noMfaBody.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ currentPassword: pw }),
      });
      expect(setupRes.status).toBe(200);
      const { secretBase32 } = (await setupRes.json()) as { secretBase32: string };
      const totp = new OTPAuth.TOTP({
        issuer: 'Map-Tour',
        label: email,
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
        secret: OTPAuth.Secret.fromBase32(secretBase32),
      });

      const confirmRes = await fetch(`${baseUrl}/api/v1/users/me/mfa/totp/confirm`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${noMfaBody.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ code: totp.generate() }),
      });
      expect(confirmRes.status).toBe(200);
      const confirmBody = (await confirmRes.json()) as { recoveryCodes: string[] };

      const loginChallengeRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: pw }),
      });
      expect(loginChallengeRes.status).toBe(200);
      const challengeBody = (await loginChallengeRes.json()) as {
        mfaRequired: boolean;
        challengeToken: string;
      };
      expect(challengeBody.mfaRequired).toBe(true);

      const loginPending = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeToken: challengeBody.challengeToken,
          recoveryCode: confirmBody.recoveryCodes[0],
        }),
      });
      expect(loginPending.status).toBe(200);
      const pendingBody = (await loginPending.json()) as {
        accessToken: string;
        user: {
          roles: string[];
          adminProfiles: Array<{ code: string; scopeType: string; villageIds: string[] }>;
          tenants: Array<{ id: string; status: string; memberRole: string }>;
          permissions: string[];
        };
      };
      expect(pendingBody.user.roles).toContain('ROLE_ADMIN');
      expect(pendingBody.user.roles).not.toContain('ROLE_MERCHANT');
      expect(pendingBody.user.adminProfiles).toEqual([
        { code: 'DATA_EDITOR', scopeType: 'village', villageIds: [sampleVillageId] },
      ]);
      expect(pendingBody.user.permissions).toContain('resource.C@village');
      expect(pendingBody.user.permissions).not.toContain('resource.A@village');
      expect(pendingBody.user.permissions).not.toContain('resource.A@global');
      expect(pendingBody.user.tenants).toHaveLength(1);
      expect(pendingBody.user.tenants[0].status).toBe('pending');

      // Both auth.login and auth.admin_login must be recorded
      const adminAudit = await pool.query<{ action: string }>(
        `SELECT action FROM iam_audit_events
          WHERE actor_user_id = $1 AND action IN ('auth.login', 'auth.admin_login')`,
        [userId],
      );
      const actions = new Set(adminAudit.rows.map((r) => r.action));
      expect(actions.has('auth.login')).toBe(true);
      expect(actions.has('auth.admin_login')).toBe(true);

      // Activate tenant -> ROLE_MERCHANT is derived immediately on /users/me!
      await pool.query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [tenantId]);
      const meActive = await fetch(`${baseUrl}/api/v1/users/me`, {
        headers: { Authorization: `Bearer ${pendingBody.accessToken}` },
      });
      expect(meActive.status).toBe(200);
      const activeUser = ((await meActive.json()) as { user: { roles: string[] } }).user;
      expect(activeUser.roles).toContain('ROLE_MERCHANT');
    } finally {
      await pool.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    }
  });
});
