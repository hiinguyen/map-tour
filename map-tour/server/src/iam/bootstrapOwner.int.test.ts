import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { bootstrapOwner } from './bootstrapOwner.js';
import { loadPrincipal } from './principal.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(THIS_DIR, '../..');
const TSX_BIN = path.join(SERVER_ROOT, 'node_modules/.bin/tsx');
const SCRIPT_PATH = path.join(SERVER_ROOT, 'scripts/bootstrap-owner.ts');

function runBootstrapCli(
  args: string[],
  extraEnv: Record<string, string | undefined>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v === undefined) {
        delete childEnv[k];
      } else {
        childEnv[k] = v;
      }
    }

    const child = spawn(TSX_BIN, [SCRIPT_PATH, ...args], {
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
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

describe('IAM Owner bootstrap CLI & transaction (AT-IAM-01)', () => {
  const createdUserIds: string[] = [];

  beforeEach(async () => {
    // Ensure no active OWNER grant blocks each test case
    await pool.query(
      `UPDATE admin_grants
          SET status = 'revoked', revoked_at = now(), reason = 'test_cleanup'
        WHERE profile_code = 'OWNER' AND status = 'active'`,
    );
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
    }
    await pool.end();
  });

  it('creates user, global OWNER grant, and iam.owner_bootstrap audit in ONE transaction, and refuses a second bootstrap', async () => {
    const email = `owner-tx-${Date.now()}@example.com`;
    const result = await bootstrapOwner(pool, {
      email,
      fullName: 'Primary System Owner',
      password: 'UniqueOwnerPassword!2026#',
      nodeEnv: 'development',
    });
    createdUserIds.push(result.userId);

    const principal = await loadPrincipal(pool, result.userId);
    expect(principal).not.toBeNull();
    expect(principal!.roles).toContain('ROLE_ADMIN');
    expect(principal!.adminGrants).toHaveLength(1);
    expect(principal!.adminGrants[0].code).toBe('OWNER');
    expect(principal!.adminGrants[0].scopeType).toBe('global');
    expect(principal!.adminGrants[0].villageIds).toEqual([]);
    expect(principal!.permissions).toContain('iam_grant.C');
    expect(principal!.permissions).toContain('iam_user.U_admin');

    const auditRes = await pool.query<{
      action: string;
      actor_kind: string;
      outcome: string;
      target_id: string;
      detail: Record<string, unknown>;
    }>(
      `SELECT action, actor_kind, outcome, target_id, detail
         FROM iam_audit_events
        WHERE action = 'iam.owner_bootstrap'
          AND target_id = $1`,
      [result.userId],
    );
    expect(auditRes.rowCount).toBe(1);
    expect(auditRes.rows[0].actor_kind).toBe('system');
    expect(auditRes.rows[0].outcome).toBe('success');
    expect(JSON.stringify(auditRes.rows[0].detail)).not.toContain('UniqueOwnerPassword');

    // Second attempt while an active OWNER grant exists MUST be refused
    await expect(
      bootstrapOwner(pool, {
        email: `owner-second-${Date.now()}@example.com`,
        fullName: 'Duplicate Owner',
        password: 'AnotherStrongPassword!2026#',
        nodeEnv: 'development',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'owner_already_exists' });
  });

  it('refuses NODE_ENV=production without --i-understand-this-is-production and succeeds via CLI in non-production without echoing password', async () => {
    const secretPassword = 'CliOwner-Secret-Pass#2026!';
    const email = `owner-cli-${Date.now()}@example.com`;

    // 1. Refused in production without explicit flag
    const prodBlocked = await runBootstrapCli(
      ['--email', email, '--full-name', 'Prod Owner'],
      {
        NODE_ENV: 'production',
        IAM_BOOTSTRAP_PASSWORD: secretPassword,
      },
    );
    expect(prodBlocked.code).toBe(1);
    expect(prodBlocked.stderr).toMatch(/i-understand-this-is-production/i);
    expect(prodBlocked.stdout).not.toContain(secretPassword);
    expect(prodBlocked.stderr).not.toContain(secretPassword);

    // 2. Succeeds in test/dev env via CLI
    const ok = await runBootstrapCli(
      ['--email', email, '--full-name', 'CLI Owner'],
      {
        NODE_ENV: 'test',
        IAM_BOOTSTRAP_PASSWORD: secretPassword,
      },
    );
    expect(ok.code).toBe(0);
    expect(ok.stdout).toContain(email.toLowerCase());
    expect(ok.stdout).not.toContain(secretPassword);
    expect(ok.stderr).not.toContain(secretPassword);

    const userRes = await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE email_normalized = $1`,
      [email.toLowerCase()],
    );
    expect(userRes.rowCount).toBe(1);
    createdUserIds.push(userRes.rows[0].id);

    // 3. Running CLI a second time refuses because active OWNER exists
    const secondCli = await runBootstrapCli(
      ['--email', `owner-cli-2-${Date.now()}@example.com`, '--full-name', 'Second Owner'],
      {
        NODE_ENV: 'test',
        IAM_BOOTSTRAP_PASSWORD: 'SecondCli-Secret-Pass#2026!',
      },
    );
    expect(secondCli.code).toBe(1);
    expect(secondCli.stderr).toMatch(/OWNER/i);
  });
});
