import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { pool } from '../db.js';
import {
  computeTotpFromCredentialsFile,
  DEMO_ACCOUNT_SPECS,
  DEMO_NAME_PREFIX,
  LOCAL_TEST_DB_MARKER,
  queryCurrentDatabaseMarker,
  resolveGitRepoTopLevel,
  seedRoleAccounts,
  type DemoCredentialsFile,
} from './demoRoleAccounts.js';
import { createFileKeyProvider, generateEd25519PrivateKeyPem } from './keys.js';
import { createFileMfaKeyProvider, generateMfaEncryptionKeyBase64 } from './mfaCrypto.js';
import { loadPrincipal } from './principal.js';
import { getFreePort } from '../test/pgHarness.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(THIS_DIR, '../..');
const TSX_BIN = path.join(SERVER_ROOT, 'node_modules/.bin/tsx');
const DEMO_TOTP_SCRIPT = path.join(SERVER_ROOT, 'scripts/demo-totp.ts');
const DEV_LOCAL_SCRIPT = path.join(SERVER_ROOT, 'scripts/dev-local.ts');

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

function runScript(
  scriptPath: string,
  args: string[],
  extraEnv?: Record<string, string | undefined>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    if (extraEnv) {
      for (const [k, v] of Object.entries(extraEnv)) {
        if (v === undefined) delete childEnv[k];
        else childEnv[k] = v;
      }
    }
    const child = spawn(TSX_BIN, [scriptPath, ...args], {
      cwd: SERVER_ROOT,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8');
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function setCurrentDbComment(comment: string | null): Promise<void> {
  const dbRes = await pool.query<{ name: string }>(`SELECT current_database() AS name`);
  const dbName = dbRes.rows[0].name;
  const safeIdent = `"${dbName.replace(/"/g, '""')}"`;
  if (comment === null) {
    await pool.query(`COMMENT ON DATABASE ${safeIdent} IS NULL`);
  } else {
    const escaped = comment.replace(/'/g, "''");
    await pool.query(`COMMENT ON DATABASE ${safeIdent} IS '${escaped}'`);
  }
}

describe('AT-TESTACC-01: Reproducible demo role accounts seeder, guards, idempotency & demo:totp', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let prevRegistrationOpen: string | undefined;
  const demoEmails = DEMO_ACCOUNT_SPECS.map((s) => s.email.toLowerCase());

  async function cleanupDemoAccounts(): Promise<void> {
    await pool.query(
      `DELETE FROM tenants
        WHERE name IN ('[Kiểm thử] Hộ kinh doanh', '[Kiểm thử] Đơn vị lữ hành')`,
    );
    await pool.query(`DELETE FROM users WHERE email_normalized = ANY($1::text[])`, [demoEmails]);
  }

  beforeAll(async () => {
    prevRegistrationOpen = process.env.AUTH_REGISTRATION_OPEN;
    process.env.AUTH_REGISTRATION_OPEN = 'true';

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-demo-seed-test-'));
    const jwtKeyFile = path.join(tmpDir, 'jwt.pem');
    const mfaKeyFile = path.join(tmpDir, 'mfa.key');
    await fs.writeFile(jwtKeyFile, generateEd25519PrivateKeyPem(), { mode: 0o600 });
    await fs.writeFile(mfaKeyFile, `${generateMfaEncryptionKeyBase64()}\n`, { mode: 0o600 });

    const app = createApp({
      authKeyProvider: createFileKeyProvider(() => jwtKeyFile),
      authMfaKeyProvider: createFileMfaKeyProvider(() => mfaKeyFile),
      authLoginRateLimitMax: 200,
      authRegisterRateLimitMax: 200,
      authMfaVerifyRateLimitMax: 200,
    });
    const started = await startServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    await cleanupDemoAccounts();
    // Ensure no leftover active OWNER blocks bootstrap
    await pool.query(
      `UPDATE admin_grants
          SET status = 'revoked', revoked_at = now(), reason = 'demo_test_setup'
        WHERE profile_code = 'OWNER' AND status = 'active'`,
    );
  });

  afterAll(async () => {
    if (prevRegistrationOpen === undefined) {
      delete process.env.AUTH_REGISTRATION_OPEN;
    } else {
      process.env.AUTH_REGISTRATION_OPEN = prevRegistrationOpen;
    }
    await cleanupDemoAccounts().catch(() => undefined);
    await setCurrentDbComment(null).catch(() => undefined);
    await stopServer(server);
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('enforces all environment, database marker, and outside-repo guards and creates nothing on refusal', async () => {
    const outCreds = path.join(tmpDir, 'guard-test', 'creds.json');
    const repoRoot = resolveGitRepoTopLevel();
    const insideRepoCreds = path.join(repoRoot, 'demo-creds-should-be-blocked.json');

    // 1. Refuses without database marker
    await setCurrentDbComment(null);
    await expect(
      seedRoleAccounts({
        pool,
        baseUrl,
        credentialsFile: outCreds,
        dbHost: '127.0.0.1',
        isEmbeddedLocalCluster: true,
        nodeEnv: 'development',
      }),
    ).rejects.toThrow(/database marker/i);

    // Set marker for remaining guard checks
    await setCurrentDbComment(LOCAL_TEST_DB_MARKER);
    expect(await queryCurrentDatabaseMarker(pool)).toBe(LOCAL_TEST_DB_MARKER);

    // 2. Refuses when NODE_ENV=production
    await expect(
      seedRoleAccounts({
        pool,
        baseUrl,
        credentialsFile: outCreds,
        dbHost: '127.0.0.1',
        isEmbeddedLocalCluster: true,
        nodeEnv: 'production',
      }),
    ).rejects.toThrow(/NODE_ENV=production/i);

    // 2b. dev-local script itself refuses NODE_ENV=production immediately
    const devLocalProd = await runScript(DEV_LOCAL_SCRIPT, ['--ephemeral'], {
      NODE_ENV: 'production',
    });
    expect(devLocalProd.code).toBe(1);
    expect(devLocalProd.stderr).toMatch(/NODE_ENV=production/i);

    // 3. Refuses non-local database host
    await expect(
      seedRoleAccounts({
        pool,
        baseUrl,
        credentialsFile: outCreds,
        dbHost: 'db.prod.example.com',
        isEmbeddedLocalCluster: false,
        nodeEnv: 'development',
      }),
    ).rejects.toThrow(/non-local database host/i);

    // 4. Refuses credentials path inside the git repository
    await expect(
      seedRoleAccounts({
        pool,
        baseUrl,
        credentialsFile: insideRepoCreds,
        dbHost: '127.0.0.1',
        isEmbeddedLocalCluster: true,
        nodeEnv: 'development',
      }),
    ).rejects.toThrow(/inside the git repository/i);

    // 5. Refuses when registration is closed
    process.env.AUTH_REGISTRATION_OPEN = 'false';
    try {
      await expect(
        seedRoleAccounts({
          pool,
          baseUrl,
          credentialsFile: outCreds,
          dbHost: '127.0.0.1',
          isEmbeddedLocalCluster: true,
          nodeEnv: 'development',
        }),
      ).rejects.toThrow(/registration is closed/i);
    } finally {
      process.env.AUTH_REGISTRATION_OPEN = 'true';
    }

    // Verify zero demo accounts were created and no credentials files exist
    const countRes = await pool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM users WHERE email_normalized = ANY($1::text[])`,
      [demoEmails],
    );
    expect(Number(countRes.rows[0].cnt)).toBe(0);
    await expect(fs.access(outCreds)).rejects.toThrow();
    await expect(fs.access(insideRepoCreds)).rejects.toThrow();
  });

  it('creates all 10 accounts with expected roles/grants/tenants/jurisdiction/MFA, writes 0600 file, prints zero secrets, is idempotent on 2nd run, and works with demo:totp', async () => {
    await setCurrentDbComment(LOCAL_TEST_DB_MARKER);
    const credsDir = path.join(tmpDir, 'secured-creds');
    const credsPath = path.join(credsDir, 'demo-role-accounts.json');

    const stdoutRun1: string[] = [];
    const run1 = await seedRoleAccounts({
      pool,
      baseUrl,
      credentialsFile: credsPath,
      dbHost: '127.0.0.1',
      isEmbeddedLocalCluster: true,
      nodeEnv: 'development',
      writeStdout: (line) => stdoutRun1.push(line),
    });

    // All 10 accounts created
    expect(run1.outcomes).toHaveLength(10);
    for (const o of run1.outcomes) {
      expect(o.status).toBe('created');
    }

    // File permissions: parent dir 0700, credentials file 0600
    const dirStat = await fs.stat(credsDir);
    const fileStat = await fs.stat(credsPath);
    expect(dirStat.mode & 0o777).toBe(0o700);
    expect(fileStat.mode & 0o777).toBe(0o600);

    // Validate credentials file JSON structure & secret hygiene
    const credsJson = JSON.parse(await fs.readFile(credsPath, 'utf-8')) as DemoCredentialsFile;
    expect(credsJson.marker).toBe(LOCAL_TEST_DB_MARKER);
    expect(credsJson.baseUrl).toBe(baseUrl);
    expect(credsJson.accounts).toHaveLength(10);

    const passwords = new Set<string>();
    const combinedStdout1 = stdoutRun1.join('\n');
    for (const acc of credsJson.accounts) {
      expect(acc.email).toMatch(/\.test$/);
      expect(acc.password.length).toBeGreaterThanOrEqual(20);
      passwords.add(acc.password);
      // Stdout MUST NEVER contain any password, TOTP secret, or recovery code
      expect(combinedStdout1).not.toContain(acc.password);
      if (acc.mfa) {
        expect(acc.mfa.totpSecret.length).toBeGreaterThanOrEqual(16);
        expect(acc.mfa.recoveryCodes).toHaveLength(10);
        expect(combinedStdout1).not.toContain(acc.mfa.totpSecret);
        for (const rc of acc.mfa.recoveryCodes) {
          expect(combinedStdout1).not.toContain(rc);
        }
      }
    }
    expect(passwords.size).toBe(10);

    // Verify DB state for every single account T01–T10
    const villagesRes = await pool.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM villages ORDER BY slug ASC LIMIT 1`,
    );
    const firstVillage = villagesRes.rows[0];

    const byId = new Map(credsJson.accounts.map((a) => [a.id, a]));
    const dbUsersRes = await pool.query<{
      id: string;
      email_normalized: string;
      full_name: string;
      password_hash: string;
    }>(
      `SELECT id, email_normalized, full_name, password_hash
         FROM users
        WHERE email_normalized = ANY($1::text[])
        ORDER BY email_normalized ASC`,
      [demoEmails],
    );
    expect(dbUsersRes.rowCount).toBe(10);
    const userByEmail = new Map(dbUsersRes.rows.map((u) => [u.email_normalized, u]));

    for (const row of dbUsersRes.rows) {
      expect(row.full_name.startsWith(DEMO_NAME_PREFIX)).toBe(true);
    }

    // T01: tourist
    const p01 = await loadPrincipal(pool, userByEmail.get(byId.get('T01')!.email)!.id);
    expect(p01!.roles).toEqual(['ROLE_TOURIST']);
    expect(p01!.adminGrants).toEqual([]);
    expect(p01!.mfaEnabled).toBe(false);
    expect(byId.get('T01')!.mfa).toBeNull();

    // T02: resident linked to first village
    const p02 = await loadPrincipal(pool, userByEmail.get(byId.get('T02')!.email)!.id);
    expect(p02!.roles).toContain('ROLE_RESIDENT');
    expect(p02!.businessRoles.some((r) => r.roleCode === 'ROLE_RESIDENT' && r.villageId === firstVillage.id)).toBe(true);
    expect(p02!.adminGrants).toEqual([]);
    expect(p02!.mfaEnabled).toBe(false);

    // T03: approved merchant tenant
    const p03 = await loadPrincipal(pool, userByEmail.get(byId.get('T03')!.email)!.id);
    expect(p03!.roles).toContain('ROLE_MERCHANT');
    expect(p03!.tenants).toEqual([
      expect.objectContaining({
        kind: 'merchant',
        name: '[Kiểm thử] Hộ kinh doanh',
        status: 'active',
        villageId: firstVillage.id,
        memberRole: 'owner',
      }),
    ]);

    // T04: approved tour_operator tenant
    const p04 = await loadPrincipal(pool, userByEmail.get(byId.get('T04')!.email)!.id);
    expect(p04!.roles).toContain('ROLE_TOUR_OPERATOR');
    expect(p04!.tenants).toEqual([
      expect.objectContaining({
        kind: 'tour_operator',
        name: '[Kiểm thử] Đơn vị lữ hành',
        status: 'active',
        villageId: firstVillage.id,
        memberRole: 'owner',
      }),
    ]);

    // T05: ROLE_GOV_OFFICER scoped to exact first village
    const p05 = await loadPrincipal(pool, userByEmail.get(byId.get('T05')!.email)!.id);
    expect(p05!.roles).toContain('ROLE_GOV_OFFICER');
    expect(p05!.govJurisdiction.map((v) => v.id)).toEqual([firstVillage.id]);
    expect(p05!.adminGrants).toEqual([]);
    expect(byId.get('T05')!.mfa).toBeNull();

    // T06–T10: admin profiles + active TOTP MFA
    const expectedAdminProfiles: Array<[string, string]> = [
      ['T06', 'OWNER'],
      ['T07', 'SYSTEM_ADMIN'],
      ['T08', 'CONTENT_MODERATOR'],
      ['T09', 'DATA_EDITOR'],
      ['T10', 'DATA_AI_OPERATOR'],
    ];
    for (const [id, profileCode] of expectedAdminProfiles) {
      const entry = byId.get(id)!;
      expect(entry.mfa).not.toBeNull();
      const principal = await loadPrincipal(pool, userByEmail.get(entry.email)!.id);
      expect(principal!.mfaEnabled).toBe(true);
      expect(principal!.adminGrants).toEqual([
        expect.objectContaining({
          code: profileCode,
          scopeType: 'global',
        }),
      ]);
    }

    // Snapshot password hashes, MFA secrets, grant IDs, and tenant IDs BEFORE 2nd run
    const snapshotBefore = await Promise.all([
      pool.query(
        `SELECT email_normalized, password_hash FROM users WHERE email_normalized = ANY($1::text[]) ORDER BY email_normalized`,
        [demoEmails],
      ),
      pool.query(
        `SELECT u.email_normalized, f.id, f.secret_ciphertext, f.status
           FROM user_mfa_factors f
           JOIN users u ON u.id = f.user_id
          WHERE u.email_normalized = ANY($1::text[])
          ORDER BY u.email_normalized, f.id`,
        [demoEmails],
      ),
      pool.query(
        `SELECT u.email_normalized, g.id, g.profile_code, g.scope_type, g.status
           FROM admin_grants g
           JOIN users u ON u.id = g.user_id
          WHERE u.email_normalized = ANY($1::text[])
          ORDER BY u.email_normalized, g.id`,
        [demoEmails],
      ),
      pool.query(
        `SELECT id, kind, name, status FROM tenants WHERE name IN ('[Kiểm thử] Hộ kinh doanh', '[Kiểm thử] Đơn vị lữ hành') ORDER BY id`,
      ),
    ]);

    // ---- Second run: MUST be strictly idempotent (zero changes) ----
    const stdoutRun2: string[] = [];
    const run2 = await seedRoleAccounts({
      pool,
      baseUrl,
      credentialsFile: credsPath,
      dbHost: '127.0.0.1',
      isEmbeddedLocalCluster: true,
      nodeEnv: 'development',
      writeStdout: (line) => stdoutRun2.push(line),
    });

    expect(run2.outcomes).toHaveLength(10);
    for (const o of run2.outcomes) {
      expect(o.status).toBe('unchanged');
    }
    const combinedStdout2 = stdoutRun2.join('\n');
    for (const acc of credsJson.accounts) {
      expect(combinedStdout2).not.toContain(acc.password);
      if (acc.mfa) {
        expect(combinedStdout2).not.toContain(acc.mfa.totpSecret);
      }
    }

    const snapshotAfter = await Promise.all([
      pool.query(
        `SELECT email_normalized, password_hash FROM users WHERE email_normalized = ANY($1::text[]) ORDER BY email_normalized`,
        [demoEmails],
      ),
      pool.query(
        `SELECT u.email_normalized, f.id, f.secret_ciphertext, f.status
           FROM user_mfa_factors f
           JOIN users u ON u.id = f.user_id
          WHERE u.email_normalized = ANY($1::text[])
          ORDER BY u.email_normalized, f.id`,
        [demoEmails],
      ),
      pool.query(
        `SELECT u.email_normalized, g.id, g.profile_code, g.scope_type, g.status
           FROM admin_grants g
           JOIN users u ON u.id = g.user_id
          WHERE u.email_normalized = ANY($1::text[])
          ORDER BY u.email_normalized, g.id`,
        [demoEmails],
      ),
      pool.query(
        `SELECT id, kind, name, status FROM tenants WHERE name IN ('[Kiểm thử] Hộ kinh doanh', '[Kiểm thử] Đơn vị lữ hành') ORDER BY id`,
      ),
    ]);

    expect(snapshotAfter[0].rows).toEqual(snapshotBefore[0].rows);
    expect(snapshotAfter[1].rows).toEqual(snapshotBefore[1].rows);
    expect(snapshotAfter[2].rows).toEqual(snapshotBefore[2].rows);
    expect(snapshotAfter[3].rows).toEqual(snapshotBefore[3].rows);

    // ---- Existing user missing from credentials file -> skipped ("exists, credentials unknown"), not reset ----
    const partialCredsPath = path.join(tmpDir, 'partial-creds.json');
    const withoutTourist: DemoCredentialsFile = {
      ...credsJson,
      accounts: credsJson.accounts.filter((a) => a.id !== 'T01'),
    };
    await fs.writeFile(partialCredsPath, JSON.stringify(withoutTourist, null, 2), { mode: 0o600 });
    const runPartial = await seedRoleAccounts({
      pool,
      baseUrl,
      credentialsFile: partialCredsPath,
      dbHost: '127.0.0.1',
      isEmbeddedLocalCluster: true,
      nodeEnv: 'development',
      writeStdout: () => undefined,
    });
    const t01Outcome = runPartial.outcomes.find((o) => o.id === 'T01');
    expect(t01Outcome?.status).toBe('skipped');
    expect(t01Outcome?.detail).toContain('exists, credentials unknown');

    const t01HashAfter = await pool.query<{ password_hash: string }>(
      `SELECT password_hash FROM users WHERE email_normalized = 'demo.tourist@maptour.test'`,
    );
    expect(t01HashAfter.rows[0].password_hash).toBe(
      userByEmail.get('demo.tourist@maptour.test')!.password_hash,
    );

    // ---- Active Owner already exists without credentials -> stops with explanation ----
    const freshCredsPath = path.join(tmpDir, 'fresh-creds-owner-exists.json');
    await expect(
      seedRoleAccounts({
        pool,
        baseUrl,
        credentialsFile: freshCredsPath,
        dbHost: '127.0.0.1',
        isEmbeddedLocalCluster: true,
        nodeEnv: 'development',
        writeStdout: () => undefined,
      }),
    ).rejects.toThrow(/active OWNER account/i);

    // ---- Helper `demo:totp`: generates valid 6-digit code + seconds remaining & refuses files inside repo ----
    const totpDirect = await computeTotpFromCredentialsFile(credsPath, 'demo.owner@maptour.test');
    expect(totpDirect.code).toMatch(/^\d{6}$/);
    expect(totpDirect.secondsRemaining).toBeGreaterThanOrEqual(1);
    expect(totpDirect.secondsRemaining).toBeLessThanOrEqual(30);

    const totpCli = await runScript(DEMO_TOTP_SCRIPT, [
      '--credentials-file',
      credsPath,
      '--email',
      'demo.owner@maptour.test',
    ]);
    expect(totpCli.code).toBe(0);
    expect(totpCli.stdout).toMatch(/Code:\s*\d{6}/);
    expect(totpCli.stdout).toMatch(/Expires in:\s*\d+s/);
    expect(totpCli.stdout).not.toContain(byId.get('T06')!.mfa!.totpSecret);
    expect(totpCli.stdout).not.toContain(byId.get('T06')!.password);

    const repoRoot = resolveGitRepoTopLevel();
    const totpInsideRepo = await runScript(DEMO_TOTP_SCRIPT, [
      '--credentials-file',
      path.join(repoRoot, 'inside.json'),
      '--email',
      'demo.owner@maptour.test',
    ]);
    expect(totpInsideRepo.code).toBe(1);
    expect(totpInsideRepo.stderr).toMatch(/inside the git repository/i);

    const totpNoMfa = await runScript(DEMO_TOTP_SCRIPT, [
      '--credentials-file',
      credsPath,
      '--email',
      'demo.tourist@maptour.test',
    ]);
    expect(totpNoMfa.code).toBe(1);
    expect(totpNoMfa.stderr).toMatch(/does not have TOTP MFA/i);
  });

  it('dev-local.ts --data-dir initializes persistent DB with marker, seeds 10 accounts via --seed-role-accounts, and prints zero secrets', async () => {
    const dataDir = path.join(tmpDir, 'dev-local-cluster');
    const credsPath = path.join(tmpDir, 'dev-local-creds', 'accounts.json');
    const apiPort = await getFreePort('127.0.0.1');

    const output = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(
          TSX_BIN,
          [
            DEV_LOCAL_SCRIPT,
            '--data-dir',
            dataDir,
            '--port',
            String(apiPort),
            '--seed-role-accounts',
            credsPath,
          ],
          {
            cwd: SERVER_ROOT,
            env: {
              ...process.env,
              NODE_ENV: 'development',
              AUTH_REGISTRATION_OPEN: 'true',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        let stdout = '';
        let stderr = '';
        let sentSigterm = false;
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error(`Timed out waiting for dev-local --seed-role-accounts.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
        }, 45_000);

        child.stdout.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf-8');
          if (!sentSigterm && stdout.includes('T10') && stdout.includes('demo.ai@maptour.test')) {
            sentSigterm = true;
            child.kill('SIGTERM');
          }
        });
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf-8');
        });
        child.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          resolve({ code, stdout, stderr });
        });
      },
    );

    expect(
      [0, 143, null],
      `dev-local stderr:\n${output.stderr}\nstdout:\n${output.stdout}`,
    ).toContain(output.code);
    expect(output.stdout).toContain(`LOCAL API READY http://127.0.0.1:${apiPort}`);
    expect(output.stdout).toContain('T01');
    expect(output.stdout).toContain('T10');

    const stat = await fs.stat(credsPath);
    expect(stat.mode & 0o777).toBe(0o600);
    const parsed = JSON.parse(await fs.readFile(credsPath, 'utf-8')) as DemoCredentialsFile;
    expect(parsed.marker).toBe(LOCAL_TEST_DB_MARKER);
    expect(parsed.accounts).toHaveLength(10);

    // Confirm persistent cluster data directory was created on disk
    await expect(fs.access(path.join(dataDir, 'data', 'PG_VERSION'))).resolves.toBeUndefined();

    // Confirm stdout/stderr contain ZERO passwords, TOTP secrets, or recovery codes
    for (const acc of parsed.accounts) {
      expect(output.stdout).not.toContain(acc.password);
      expect(output.stderr).not.toContain(acc.password);
      if (acc.mfa) {
        expect(output.stdout).not.toContain(acc.mfa.totpSecret);
        expect(output.stderr).not.toContain(acc.mfa.totpSecret);
        for (const rc of acc.mfa.recoveryCodes) {
          expect(output.stdout).not.toContain(rc);
          expect(output.stderr).not.toContain(rc);
        }
      }
    }
  }, 60_000);
});
