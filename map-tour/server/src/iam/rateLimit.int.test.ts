import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../app.js';
import { pool } from '../db.js';
import { parseTrustProxy } from '../env.js';
import { createFileKeyProvider, generateEd25519PrivateKeyPem, type KeyProvider } from './keys.js';
import {
  createFileMfaKeyProvider,
  generateMfaEncryptionKeyBase64,
  type MfaKeyProvider,
} from './mfaCrypto.js';
import { enrollActiveTotpDirect } from './mfaService.js';
import { hashPassword } from './passwords.js';
import { loadPrincipal } from './principal.js';
import { createSession } from './sessions.js';
import { signAccessToken } from './tokens.js';

interface RunningServer {
  server: http.Server;
  baseUrl: string;
  close: () => Promise<void>;
}

async function startTestApp(options: CreateAppOptions): Promise<RunningServer> {
  const app = createApp(options);
  const server = await new Promise<http.Server>((resolve, reject) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.on('error', reject);
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    server,
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections?.();
      }),
  };
}

describe('AT-IAM-06: Login & registration rate limiting + TRUST_PROXY (SECURITY_TEST_REPORT 17b)', () => {
  let tmpDir: string;
  let keyFilePath: string;
  let keyProvider: KeyProvider;
  let mfaKeyFilePath: string;
  let mfaKeyProvider: MfaKeyProvider;
  const createdUserIds: string[] = [];

  async function seedUser(prefix: string, password: string, adminProfile?: string) {
    const suffix = crypto.randomBytes(4).toString('hex');
    const email = `${prefix}.${suffix}@ratelimit.test`;
    const passwordHash = await hashPassword(password);
    const uRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, email_normalized, full_name, password_hash, status)
       VALUES ($1, $2, $3, $4, 'active')
       RETURNING id`,
      [email, email.toLowerCase(), `RL ${prefix}`, passwordHash],
    );
    const userId = uRes.rows[0].id;
    createdUserIds.push(userId);
    await pool.query(
      `INSERT INTO user_roles (user_id, role_code, verification, status)
       VALUES ($1, 'ROLE_TOURIST', 'self_declared', 'active')`,
      [userId],
    );
    if (adminProfile) {
      await pool.query(
        `INSERT INTO admin_grants (user_id, profile_code, scope_type, scope_village_ids, status)
         VALUES ($1, $2, 'global', '{}'::uuid[], 'active')`,
        [userId, adminProfile],
      );
      await enrollActiveTotpDirect(pool, mfaKeyProvider, userId);
    }
    return { userId, email, privileged: Boolean(adminProfile) };
  }

  async function issueAccessToken(userId: string, privileged = false): Promise<string> {
    const session = await createSession(pool, {
      userId,
      privileged,
      mfaVerifiedAt: privileged ? 'now' : null,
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

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-iam-rl-'));
    keyFilePath = path.join(tmpDir, 'ed25519.pem');
    await fs.writeFile(keyFilePath, generateEd25519PrivateKeyPem(), { mode: 0o600 });
    keyProvider = createFileKeyProvider(() => keyFilePath);
    mfaKeyFilePath = path.join(tmpDir, 'mfa-key.b64');
    await fs.writeFile(mfaKeyFilePath, generateMfaEncryptionKeyBase64(), { mode: 0o600 });
    mfaKeyProvider = createFileMfaKeyProvider(() => mfaKeyFilePath);
  });

  afterAll(async () => {
    delete process.env.TRUST_PROXY;
    if (createdUserIds.length > 0) {
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    await pool.end();
  });

  it('validates TRUST_PROXY startup configuration (unset => false, integer or loopback allowed, invalid throws)', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('   ')).toBe(false);
    expect(parseTrustProxy('loopback')).toBe('loopback');
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('2')).toBe(2);
    expect(parseTrustProxy('0')).toBe(0);

    for (const invalid of ['true', 'false', 'all', '-1', '1.5', '127.0.0.1', 'foo']) {
      expect(() => parseTrustProxy(invalid), `Expected startup error for TRUST_PROXY=${invalid}`).toThrow();
    }

    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      delete process.env.TRUST_PROXY;
      const defaultApp = createApp({ authKeyProvider: keyProvider });
      expect(defaultApp.get('trust proxy')).toBe(false);

      process.env.TRUST_PROXY = 'invalid-value';
      expect(() => createApp({ authKeyProvider: keyProvider })).toThrow(/TRUST_PROXY/);
    } finally {
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }
  });

  it('(a) enforces exact IP limit on 25 PARALLEL wrong logins with limit 20 => 20 non-429 and 5 x 429 with Retry-After', async () => {
    const srv = await startTestApp({
      authKeyProvider: keyProvider,
      authLoginRateLimitMax: 20,
      trustProxy: false,
    });
    try {
      const targetEmail = `parallel.${crypto.randomBytes(4).toString('hex')}@ratelimit.test`;
      const responses = await Promise.all(
        Array.from({ length: 25 }, (_, i) =>
          fetch(`${srv.baseUrl}/api/v1/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: targetEmail, password: `WrongPass#${i}-2026` }),
          }),
        ),
      );

      const non429 = responses.filter((r) => r.status !== 429);
      const rateLimited = responses.filter((r) => r.status === 429);

      expect(non429).toHaveLength(20);
      expect(rateLimited).toHaveLength(5);

      for (const r of non429) {
        expect(r.status).toBe(401);
      }
      for (const r of rateLimited) {
        const retryAfter = Number.parseInt(r.headers.get('retry-after') ?? '', 10);
        expect(Number.isFinite(retryAfter) && retryAfter >= 1).toBe(true);
        const body = (await r.json()) as { error?: { code?: string } };
        expect(body.error?.code).toBe('rate_limited');
      }
    } finally {
      await srv.close();
    }
  });

  it('(b) without TRUST_PROXY, rotating spoofed X-Forwarded-For does NOT bypass the IP rate limit', async () => {
    const prevTrustProxy = process.env.TRUST_PROXY;
    delete process.env.TRUST_PROXY;
    const srv = await startTestApp({
      authKeyProvider: keyProvider,
      authLoginRateLimitMax: 5,
    });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 8; i += 1) {
        const res = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': `203.0.113.${i + 1}`,
          },
          body: JSON.stringify({ email: `xff-noproxy-${i}@ratelimit.test`, password: 'WrongPassword#1' }),
        });
        statuses.push(res.status);
      }

      expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
      expect(statuses.slice(5).every((s) => s === 429)).toBe(true);
    } finally {
      await srv.close();
      if (prevTrustProxy !== undefined) process.env.TRUST_PROXY = prevTrustProxy;
    }
  });

  it('(c) with TRUST_PROXY=1, distinct X-Forwarded-For clients get distinct rate-limit buckets', async () => {
    const prevTrustProxy = process.env.TRUST_PROXY;
    process.env.TRUST_PROXY = '1';
    const srv = await startTestApp({
      authKeyProvider: keyProvider,
      authLoginRateLimitMax: 3,
    });
    try {
      // Client A exhausts its bucket (3 allowed, 4th => 429)
      for (let i = 0; i < 3; i += 1) {
        const res = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '198.51.100.10',
          },
          body: JSON.stringify({ email: 'client-a@ratelimit.test', password: 'WrongPassword#1' }),
        });
        expect(res.status).toBe(401);
      }
      const clientA4th = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '198.51.100.10',
        },
        body: JSON.stringify({ email: 'client-a@ratelimit.test', password: 'WrongPassword#1' }),
      });
      expect(clientA4th.status).toBe(429);

      // Client B has a separate bucket and is NOT rate-limited
      const clientB1st = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '198.51.100.20',
        },
        body: JSON.stringify({ email: 'client-b@ratelimit.test', password: 'WrongPassword#1' }),
      });
      expect(clientB1st.status).toBe(401);
    } finally {
      await srv.close();
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }
  });

  it('(d) "khoá nhầm" risk: 5 failures temporarily lock victim (~15m) with generic 401, admin unlock clears it, and attacker IP 429 is independent', async () => {
    const victimPw = 'Victim-Correct-Pass#2026';
    const victim = await seedUser('victim', victimPw);
    const sysAdmin = await seedUser('rl-sysadmin', 'Admin-Correct-Pass#2026', 'SYSTEM_ADMIN');
    const sysAdminToken = await issueAccessToken(sysAdmin.userId, true);

    const srv = await startTestApp({
      authKeyProvider: keyProvider,
      authMfaKeyProvider: mfaKeyProvider,
      authLoginRateLimitMax: 7,
      trustProxy: 1,
    });
    try {
      const attackerIp = '198.51.100.55';
      const victimIp = '198.51.100.99';

      // Attacker sends 5 wrong passwords on victim's email
      const beforeLockMs = Date.now();
      for (let i = 0; i < 5; i += 1) {
        const res = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': attackerIp,
          },
          body: JSON.stringify({ email: victim.email, password: `AttackerWrong#${i}` }),
        });
        expect(res.status).toBe(401);
      }

      // Assert temporary lockout in DB is ~15 minutes (14..16 min from now)
      const lockRow = await pool.query<{
        status: string;
        failed_login_count: number;
        locked_until: Date | null;
      }>(`SELECT status, failed_login_count, locked_until FROM users WHERE id = $1`, [victim.userId]);
      expect(lockRow.rows[0].status).toBe('active');
      expect(lockRow.rows[0].failed_login_count).toBe(5);
      expect(lockRow.rows[0].locked_until).not.toBeNull();
      const lockDeltaMin = (new Date(lockRow.rows[0].locked_until!).getTime() - beforeLockMs) / 60_000;
      expect(lockDeltaMin).toBeGreaterThanOrEqual(14);
      expect(lockDeltaMin).toBeLessThanOrEqual(16);

      // Victim logging in from their own clean IP with the CORRECT password gets generic 401 (no "locked" disclosure)
      const victimTry = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': victimIp,
        },
        body: JSON.stringify({ email: victim.email, password: victimPw }),
      });
      expect(victimTry.status).toBe(401);
      const victimTryText = await victimTry.text();
      expect(victimTryText).not.toMatch(/locked|khoá|khóa/i);
      expect(JSON.parse(victimTryText)).toMatchObject({
        error: { code: 'invalid_credentials' },
      });

      // Attacker IP hits 429 independently of the account lock (requests 6 & 7 pass limiter, 8th => 429)
      for (let i = 0; i < 2; i += 1) {
        const extra = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': attackerIp,
          },
          body: JSON.stringify({ email: `other-${i}@ratelimit.test`, password: 'WrongPassword#1' }),
        });
        expect(extra.status).toBe(401);
      }
      const attackerBlocked = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': attackerIp,
        },
        body: JSON.stringify({ email: 'another@ratelimit.test', password: 'WrongPassword#1' }),
      });
      expect(attackerBlocked.status).toBe(429);
      expect(attackerBlocked.headers.get('retry-after')).toBeTruthy();

      // Admin unlock clears the temporary lockout
      const unlockRes = await fetch(`${srv.baseUrl}/api/v1/users/${victim.userId}/status`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sysAdminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'unlock', reason: 'Mở khoá tạm sau brute-force' }),
      });
      expect(unlockRes.status).toBe(200);

      const afterUnlockRow = await pool.query<{
        failed_login_count: number;
        locked_until: Date | null;
      }>(`SELECT failed_login_count, locked_until FROM users WHERE id = $1`, [victim.userId]);
      expect(afterUnlockRow.rows[0].failed_login_count).toBe(0);
      expect(afterUnlockRow.rows[0].locked_until).toBeNull();

      // Victim can immediately log in again with their correct password
      const victimLoginOk = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': victimIp,
        },
        body: JSON.stringify({ email: victim.email, password: victimPw }),
      });
      expect(victimLoginOk.status).toBe(200);
    } finally {
      await srv.close();
    }
  });

  it('(e) restart limitation (in-memory): a new app instance starts with an empty IP rate-limit bucket', async () => {
    const srv1 = await startTestApp({
      authKeyProvider: keyProvider,
      authLoginRateLimitMax: 2,
      trustProxy: false,
    });
    try {
      for (let i = 0; i < 2; i += 1) {
        const r = await fetch(`${srv1.baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'restart@ratelimit.test', password: 'WrongPassword#1' }),
        });
        expect(r.status).toBe(401);
      }
      const blocked = await fetch(`${srv1.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'restart@ratelimit.test', password: 'WrongPassword#1' }),
      });
      expect(blocked.status).toBe(429);
    } finally {
      await srv1.close();
    }

    // Simulated restart: fresh app instance has an empty in-memory limiter
    const srv2 = await startTestApp({
      authKeyProvider: keyProvider,
      authLoginRateLimitMax: 2,
      trustProxy: false,
    });
    try {
      const afterRestart = await fetch(`${srv2.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'restart@ratelimit.test', password: 'WrongPassword#1' }),
      });
      expect(afterRestart.status).toBe(401);
    } finally {
      await srv2.close();
    }
  });

  it('(f) multi-process limitation: two app instances keep separate IP counters while per-account lockout in PostgreSQL IS shared', async () => {
    const sharedPw = 'Shared-Account-Pass#2026';
    const user = await seedUser('multiprocess', sharedPw);

    const srvA = await startTestApp({
      authKeyProvider: keyProvider,
      authLoginRateLimitMax: 4,
      trustProxy: false,
    });
    const srvB = await startTestApp({
      authKeyProvider: keyProvider,
      authLoginRateLimitMax: 4,
      trustProxy: false,
    });
    try {
      // Exhaust instance A's IP limit (4 wrong logins on user -> 5th on A returns 429)
      for (let i = 0; i < 4; i += 1) {
        const res = await fetch(`${srvA.baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: user.email, password: `WrongA#${i}` }),
        });
        expect(res.status).toBe(401);
      }
      const aBlocked = await fetch(`${srvA.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: user.email, password: 'WrongA#5' }),
      });
      expect(aBlocked.status).toBe(429);

      // Instance B has a SEPARATE in-memory IP counter (NOT 429), and this 5th failure triggers DB lockout
      const b5thFail = await fetch(`${srvB.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: user.email, password: 'WrongB#5' }),
      });
      expect(b5thFail.status).toBe(401);

      // Per-account lockout in PostgreSQL IS shared: correct password on instance B is now rejected with 401
      const bCorrectWhileLocked = await fetch(`${srvB.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: user.email, password: sharedPw }),
      });
      expect(bCorrectWhileLocked.status).toBe(401);
      expect((await bCorrectWhileLocked.json()) as Record<string, unknown>).toMatchObject({
        error: { code: 'invalid_credentials' },
      });
    } finally {
      await srvA.close();
      await srvB.close();
    }
  });

  it('enforces exact IP limit on PARALLEL /api/v1/auth/register requests with Retry-After', async () => {
    const srv = await startTestApp({
      authKeyProvider: keyProvider,
      authRegisterRateLimitMax: 5,
      trustProxy: false,
    });
    const suffix = crypto.randomBytes(4).toString('hex');
    const emails = Array.from({ length: 8 }, (_, i) => `reg-par-${i}.${suffix}@ratelimit.test`);

    try {
      const responses = await Promise.all(
        emails.map((email) =>
          fetch(`${srv.baseUrl}/api/v1/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              accountType: 'tourist',
              email,
              fullName: 'Parallel Reg',
              password: 'Strong-Register-Pass#2026',
            }),
          }),
        ),
      );

      const accepted = responses.filter((r) => r.status === 202);
      const limited = responses.filter((r) => r.status === 429);
      expect(accepted).toHaveLength(5);
      expect(limited).toHaveLength(3);

      for (const r of limited) {
        const retryAfter = Number.parseInt(r.headers.get('retry-after') ?? '', 10);
        expect(Number.isFinite(retryAfter) && retryAfter >= 1).toBe(true);
        const body = (await r.json()) as { error?: { code?: string } };
        expect(body.error?.code).toBe('rate_limited');
      }
    } finally {
      await pool.query(`DELETE FROM users WHERE email_normalized = ANY($1::text[])`, [
        emails.map((e) => e.toLowerCase()),
      ]);
      await srv.close();
    }
  });
});
