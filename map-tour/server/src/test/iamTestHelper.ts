import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Pool } from 'pg';
import { createApp, type CreateAppOptions } from '../app.js';
import {
  createFileKeyProvider,
  generateEd25519PrivateKeyPem,
  type KeyProvider,
} from '../iam/keys.js';
import {
  createFileMfaKeyProvider,
  generateMfaEncryptionKeyBase64,
  type MfaKeyProvider,
} from '../iam/mfaCrypto.js';
import { enrollActiveTotpDirect } from '../iam/mfaService.js';
import { loadPrincipal } from '../iam/principal.js';
import { createSession } from '../iam/sessions.js';
import { signAccessToken } from '../iam/tokens.js';

export interface IamTestContext {
  baseUrl: string;
  server: http.Server;
  keyProvider: KeyProvider;
  keyFilePath: string;
  mfaKeyProvider: MfaKeyProvider;
  mfaKeyFilePath: string;
  tmpDir: string;
  createdUserIds: string[];
  createUserWithToken: (opts: {
    prefix: string;
    businessRole?: 'ROLE_TOURIST' | 'ROLE_RESIDENT' | 'ROLE_GOV_OFFICER';
    residentVillageId?: string;
    govVillageIds?: string[];
    adminGrant?: {
      profileCode: string;
      scopeType: 'global' | 'village';
      villageIds?: string[];
    };
  }) => Promise<{
    userId: string;
    email: string;
    token: string;
    sessionId: string;
    totpSecret?: string;
  }>;
  cleanup: () => Promise<void>;
}

export async function startIamTestServer(
  pool: Pool,
  appOptions?: Partial<CreateAppOptions>,
): Promise<IamTestContext> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-iam-at02-'));
  const keyFilePath = path.join(tmpDir, 'ed25519.pem');
  await fs.writeFile(keyFilePath, generateEd25519PrivateKeyPem(), { mode: 0o600 });
  const mfaKeyFilePath = path.join(tmpDir, 'mfa-key.b64');
  await fs.writeFile(mfaKeyFilePath, generateMfaEncryptionKeyBase64(), { mode: 0o600 });

  const keyProvider = appOptions?.authKeyProvider ?? createFileKeyProvider(() => keyFilePath);
  const mfaKeyProvider =
    appOptions?.authMfaKeyProvider ?? createFileMfaKeyProvider(() => mfaKeyFilePath);
  const app = createApp({
    authLoginRateLimitMax: 500,
    authRegisterRateLimitMax: 500,
    authMfaVerifyRateLimitMax: 500,
    ...appOptions,
    authKeyProvider: keyProvider,
    authMfaKeyProvider: mfaKeyProvider,
  });

  const server = await new Promise<http.Server>((resolve, reject) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.on('error', reject);
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const createdUserIds: string[] = [];

  async function createUserWithToken(opts: {
    prefix: string;
    businessRole?: 'ROLE_TOURIST' | 'ROLE_RESIDENT' | 'ROLE_GOV_OFFICER';
    residentVillageId?: string;
    govVillageIds?: string[];
    adminGrant?: {
      profileCode: string;
      scopeType: 'global' | 'village';
      villageIds?: string[];
    };
  }) {
    const suffix = crypto.randomBytes(4).toString('hex');
    const email = `${opts.prefix}.${suffix}@test.local`;
    const uRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, email_normalized, full_name, password_hash, status)
       VALUES ($1, $2, $3, '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', 'active')
       RETURNING id`,
      [email, email.toLowerCase(), `Test ${opts.prefix}`],
    );
    const userId = uRes.rows[0].id;
    createdUserIds.push(userId);

    if (opts.businessRole) {
      const govIds = opts.businessRole === 'ROLE_GOV_OFFICER' ? (opts.govVillageIds ?? []) : [];
      const singleVillageId =
        opts.businessRole === 'ROLE_RESIDENT'
          ? (opts.residentVillageId ?? null)
          : opts.businessRole === 'ROLE_GOV_OFFICER'
            ? (govIds[0] ?? null)
            : null;
      await pool.query(
        `INSERT INTO user_roles (user_id, role_code, village_id, scope_village_ids, verification, status)
         VALUES ($1, $2, $3, $4::uuid[], $5, 'active')`,
        [
          userId,
          opts.businessRole,
          singleVillageId,
          govIds,
          opts.businessRole === 'ROLE_GOV_OFFICER' ? 'admin_assigned' : 'self_declared',
        ],
      );
    }

    let totpSecret: string | undefined;
    if (opts.adminGrant) {
      await pool.query(
        `INSERT INTO admin_grants (user_id, profile_code, scope_type, scope_village_ids, status)
         VALUES ($1, $2, $3, $4::uuid[], 'active')`,
        [
          userId,
          opts.adminGrant.profileCode,
          opts.adminGrant.scopeType,
          opts.adminGrant.scopeType === 'village' ? opts.adminGrant.villageIds ?? [] : [],
        ],
      );
      if (await mfaKeyProvider.isConfigured()) {
        const enrolled = await enrollActiveTotpDirect(pool, mfaKeyProvider, userId);
        totpSecret = enrolled.secretBase32;
      }
    }

    const isPrivileged = Boolean(opts.adminGrant);
    const session = await createSession(pool, {
      userId,
      privileged: isPrivileged,
      mfaVerifiedAt: isPrivileged && totpSecret ? 'now' : null,
    });
    const principal = await loadPrincipal(pool, userId, {
      sessionId: session.sessionId,
      mfaConfigured: await mfaKeyProvider.isConfigured(),
    });
    const keyMaterial = await keyProvider.getKeyMaterial();
    const signed = await signAccessToken({
      userId,
      sessionId: session.sessionId,
      roles: principal!.roles,
      keyMaterial,
    });

    return { userId, email, token: signed.token, sessionId: session.sessionId, totpSecret };
  }

  async function cleanup() {
    if (createdUserIds.length > 0) {
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
      server.closeAllConnections?.();
    });
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }

  return {
    baseUrl,
    server,
    keyProvider,
    keyFilePath,
    mfaKeyProvider,
    mfaKeyFilePath,
    tmpDir,
    createdUserIds,
    createUserWithToken,
    cleanup,
  };
}
