import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { Client } from 'pg';
import {
  applyInitAndMigrations,
  applyPendingMigrations,
  getFreePort,
} from '../src/test/pgHarness.js';
import { generateEd25519PrivateKeyPem } from '../src/iam/keys.js';
import { generateMfaEncryptionKeyBase64 } from '../src/iam/mfaCrypto.js';

const LOCAL_TEST_DB_MARKER = 'map-tour-local-test';
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(THIS_DIR, '..');
const DEFAULT_PERSISTENT_DIR = path.join(SERVER_ROOT, '.local-pg');

interface CliOptions {
  ephemeral: boolean;
  dataDir: string | null;
  keyFile: string | null;
  ownerFile: string | null;
  seedRoleAccounts: string | null;
  apiPort: number;
}

interface StoredDbCredentials {
  user: string;
  password: string;
  database: string;
}

function parseCliArgs(argv: string[]): CliOptions {
  let ephemeral = false;
  let dataDir: string | null = null;
  let keyFile: string | null = null;
  let ownerFile: string | null = null;
  let seedRoleAccounts: string | null = null;
  let apiPort = Number(process.env.API_PORT ?? 8787);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--ephemeral') {
      ephemeral = true;
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--data-dir=')) {
      dataDir = path.resolve(arg.slice('--data-dir='.length));
    } else if (arg === '--key-file' && argv[i + 1]) {
      keyFile = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--key-file=')) {
      keyFile = path.resolve(arg.slice('--key-file='.length));
    } else if (arg === '--owner-file' && argv[i + 1]) {
      ownerFile = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--owner-file=')) {
      ownerFile = path.resolve(arg.slice('--owner-file='.length));
    } else if (arg === '--seed-role-accounts' && argv[i + 1]) {
      seedRoleAccounts = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--seed-role-accounts=')) {
      seedRoleAccounts = path.resolve(arg.slice('--seed-role-accounts='.length));
    } else if (arg === '--port' && argv[i + 1]) {
      apiPort = Number(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--port=')) {
      apiPort = Number(arg.slice('--port='.length));
    }
  }

  if (ephemeral && dataDir) {
    throw new Error('Cannot combine --ephemeral and --data-dir.');
  }

  if (!Number.isInteger(apiPort) || apiPort <= 0 || apiPort > 65535) {
    throw new Error(`Invalid API port: ${apiPort}`);
  }

  return { ephemeral, dataDir, keyFile, ownerFile, seedRoleAccounts, apiPort };
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function loadOrCreateAdminKey(keyFilePath: string, ephemeral: boolean): Promise<string> {
  await fs.mkdir(path.dirname(keyFilePath), { recursive: true });
  if (!ephemeral && (await pathExists(keyFilePath))) {
    const existing = (await fs.readFile(keyFilePath, 'utf-8')).trim();
    if (existing.length > 0) {
      return existing;
    }
  }
  const generated = crypto.randomBytes(24).toString('hex');
  await fs.writeFile(keyFilePath, `${generated}\n`, { encoding: 'utf-8', mode: 0o600 });
  return generated;
}

async function ensureLocalJwtKeyFile(jwtKeyPath: string, ephemeral: boolean): Promise<string> {
  await fs.mkdir(path.dirname(jwtKeyPath), { recursive: true });
  if (!ephemeral && (await pathExists(jwtKeyPath))) {
    return jwtKeyPath;
  }
  const pem = generateEd25519PrivateKeyPem();
  await fs.writeFile(jwtKeyPath, pem, { encoding: 'utf-8', mode: 0o600 });
  return jwtKeyPath;
}

async function ensureLocalMfaKeyFile(mfaKeyPath: string, ephemeral: boolean): Promise<string> {
  await fs.mkdir(path.dirname(mfaKeyPath), { recursive: true });
  if (!ephemeral && (await pathExists(mfaKeyPath))) {
    return mfaKeyPath;
  }
  const keyBase64 = generateMfaEncryptionKeyBase64();
  await fs.writeFile(mfaKeyPath, `${keyBase64}\n`, { encoding: 'utf-8', mode: 0o600 });
  return mfaKeyPath;
}

async function loadOrCreateDbCredentials(
  credsPath: string,
  hasExistingCluster: boolean,
): Promise<StoredDbCredentials> {
  if (hasExistingCluster && (await pathExists(credsPath))) {
    const raw = await fs.readFile(credsPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StoredDbCredentials>;
    if (parsed.user && parsed.password && parsed.database) {
      return {
        user: parsed.user,
        password: parsed.password,
        database: parsed.database,
      };
    }
  }

  const suffix = crypto.randomBytes(4).toString('hex');
  const creds: StoredDbCredentials = {
    user: `mt_local_${suffix}`,
    password: crypto.randomBytes(18).toString('hex'),
    database: 'map_tour_local',
  };
  await fs.mkdir(path.dirname(credsPath), { recursive: true });
  await fs.writeFile(credsPath, JSON.stringify(creds, null, 2), { encoding: 'utf-8', mode: 0o600 });
  return creds;
}

async function main() {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to start dev-local when NODE_ENV=production.');
    process.exit(1);
  }

  const options = parseCliArgs(process.argv.slice(2));
  const host = '127.0.0.1';
  const pgPort = await getFreePort(host);

  const baseDir = options.ephemeral
    ? await fs.mkdtemp(path.join(os.tmpdir(), 'mt-local-'))
    : (options.dataDir ?? DEFAULT_PERSISTENT_DIR);
  const dataDir = path.join(baseDir, 'data');
  // Keep Unix socket path short (< 107 bytes on Linux) by placing it under os.tmpdir()
  const socketDir = options.ephemeral
    ? path.join(baseDir, 's')
    : await fs.mkdtemp(path.join(os.tmpdir(), 'mt-pgs-'));
  const uploadsDir = path.join(baseDir, 'uploads');
  const surveyUploadsDir = path.join(baseDir, 'survey-uploads');
  const resourceUploadsDir = path.join(baseDir, 'resource-uploads');
  const keyFilePath = options.keyFile ?? path.join(baseDir, 'admin-key.txt');
  const defaultJwtKeyPath = path.join(baseDir, 'jwt-ed25519.pem');
  const defaultMfaKeyPath = path.join(baseDir, 'mfa-aes256.key');
  const credsPath = path.join(baseDir, 'db-credentials.json');

  await fs.mkdir(baseDir, { recursive: true });
  await fs.mkdir(socketDir, { recursive: true });
  await fs.mkdir(uploadsDir, { recursive: true });
  await fs.mkdir(surveyUploadsDir, { recursive: true });
  await fs.mkdir(resourceUploadsDir, { recursive: true });

  const hasExistingCluster = !options.ephemeral && (await pathExists(path.join(dataDir, 'PG_VERSION')));
  const creds = options.ephemeral
    ? {
        user: `mt_e2e_${crypto.randomBytes(4).toString('hex')}`,
        password: crypto.randomBytes(18).toString('hex'),
        database: 'map_tour_e2e',
      }
    : await loadOrCreateDbCredentials(credsPath, hasExistingCluster);

  const adminKey = await loadOrCreateAdminKey(keyFilePath, options.ephemeral);
  const jwtKeyFilePath = process.env.AUTH_JWT_PRIVATE_KEY_FILE?.trim()
    ? path.resolve(process.env.AUTH_JWT_PRIVATE_KEY_FILE.trim())
    : await ensureLocalJwtKeyFile(defaultJwtKeyPath, options.ephemeral);
  const mfaKeyFilePath = process.env.AUTH_MFA_ENCRYPTION_KEY_FILE?.trim()
    ? path.resolve(process.env.AUTH_MFA_ENCRYPTION_KEY_FILE.trim())
    : await ensureLocalMfaKeyFile(defaultMfaKeyPath, options.ephemeral);

  const pgLogs: string[] = [];
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    port: pgPort,
    user: creds.user,
    password: creds.password,
    persistent: !options.ephemeral,
    initdbFlags: ['--encoding=UTF8'],
    postgresFlags: ['-c', `listen_addresses=${host}`, '-k', socketDir],
    onLog: (msg) => {
      pgLogs.push(msg);
    },
    onError: (err) => {
      pgLogs.push(err instanceof Error ? err.message : String(err));
    },
  });

  let httpServer: http.Server | null = null;
  let dbPoolEnd: (() => Promise<void>) | null = null;
  let pgStarted = false;
  let shuttingDown = false;

  const cleanup = async (exitCode: number) => {
    if (shuttingDown) return;
    shuttingDown = true;

    try {
      if (httpServer) {
        const srv = httpServer;
        await new Promise<void>((resolve) => {
          srv.close(() => resolve());
          srv.closeAllConnections?.();
        });
      }
      if (dbPoolEnd) {
        await dbPoolEnd().catch(() => undefined);
      }
      if (pgStarted) {
        await pg.stop().catch(() => undefined);
      }
    } finally {
      if (options.ephemeral) {
        await fs.rm(baseDir, { recursive: true, force: true }).catch(() => undefined);
        if (options.keyFile) {
          await fs.rm(options.keyFile, { force: true }).catch(() => undefined);
        }
        if (options.ownerFile) {
          await fs.rm(options.ownerFile, { force: true }).catch(() => undefined);
        }
      } else {
        await fs.rm(socketDir, { recursive: true, force: true }).catch(() => undefined);
      }
      process.exit(exitCode);
    }
  };

  // Replace embedded-postgres's competing async-exit-hook SIGINT/SIGTERM listeners so
  // cleanup() always finishes stopping Postgres and removing the ephemeral temp dir
  // before the process exits.
  process.removeAllListeners('SIGINT');
  process.removeAllListeners('SIGTERM');
  process.on('SIGINT', () => {
    void cleanup(0);
  });
  process.on('SIGTERM', () => {
    void cleanup(0);
  });

  try {
    if (!hasExistingCluster) {
      await pg.initialise();
      await pg.start();
      pgStarted = true;
      await pg.createDatabase(creds.database);
    } else {
      await pg.start();
      pgStarted = true;
    }

    const client = new Client({
      host,
      port: pgPort,
      database: creds.database,
      user: creds.user,
      password: creds.password,
    });
    await client.connect();
    try {
      if (!hasExistingCluster) {
        await applyInitAndMigrations(client);
        const safeDbIdent = `"${creds.database.replace(/"/g, '""')}"`;
        await client.query(`COMMENT ON DATABASE ${safeDbIdent} IS '${LOCAL_TEST_DB_MARKER}'`);
      } else {
        await applyPendingMigrations(client);
      }
    } finally {
      await client.end();
    }

    // Set every required env var BEFORE importing app/env so production .env is never read
    process.env.POSTGRES_HOST = host;
    process.env.POSTGRES_PORT = String(pgPort);
    process.env.POSTGRES_DB = creds.database;
    process.env.POSTGRES_USER = creds.user;
    process.env.POSTGRES_PASSWORD = creds.password;
    process.env.API_PORT = String(options.apiPort);
    process.env.CORS_ORIGIN = process.env.CORS_ORIGIN ?? 'http://127.0.0.1:5173';
    process.env.OSRM_URL = process.env.OSRM_URL ?? 'http://127.0.0.1:5000';
    process.env.ADMIN_IMPORT_KEY = adminKey;
    process.env.AUTH_JWT_PRIVATE_KEY_FILE = jwtKeyFilePath;
    process.env.AUTH_MFA_ENCRYPTION_KEY_FILE = mfaKeyFilePath;
    process.env.AUTH_COOKIE_SECURE = process.env.AUTH_COOKIE_SECURE ?? 'false';
    process.env.UPLOADS_DIR = uploadsDir;
    process.env.SURVEY_UPLOADS_DIR = surveyUploadsDir;
    process.env.RESOURCE_UPLOADS_DIR = resourceUploadsDir;
    process.env.LOCAL_DATASET = options.ephemeral ? 'ephemeral' : 'persistent';

    const [
      { createApp },
      { pool },
      { bootstrapOwner },
      { defaultMfaKeyProvider },
      { enrollActiveTotpDirect },
      { seedRoleAccounts },
    ] = await Promise.all([
      import('../src/app.js'),
      import('../src/db.js'),
      import('../src/iam/bootstrapOwner.js'),
      import('../src/iam/mfaCrypto.js'),
      import('../src/iam/mfaService.js'),
      import('../src/iam/demoRoleAccounts.js'),
    ]);
    dbPoolEnd = () => pool.end();

    if (options.ephemeral && options.ownerFile) {
      const ownerEmail = 'owner@map-tour.local';
      const ownerPassword = crypto.randomBytes(18).toString('base64url');
      const bootstrapped = await bootstrapOwner(pool, {
        email: ownerEmail,
        fullName: 'Local Owner',
        password: ownerPassword,
      });
      const enrolled = await enrollActiveTotpDirect(pool, defaultMfaKeyProvider, bootstrapped.userId);
      await fs.mkdir(path.dirname(options.ownerFile), { recursive: true });
      await fs.writeFile(
        options.ownerFile,
        `${JSON.stringify({ email: ownerEmail, password: ownerPassword, totpSecret: enrolled.secretBase32 }, null, 2)}\n`,
        {
          encoding: 'utf-8',
          mode: 0o600,
        },
      );
    }

    const app = createApp();
    await new Promise<void>((resolve, reject) => {
      const server = app.listen(options.apiPort, host, () => {
        httpServer = server;
        resolve();
      });
      server.on('error', reject);
    });

    const apiBaseUrl = `http://${host}:${options.apiPort}`;
    console.log(`LOCAL API READY ${apiBaseUrl}`);
    console.log(`ADMIN KEY FILE: ${keyFilePath}`);
    if (options.ephemeral && options.ownerFile) {
      console.log(`OWNER FILE: ${options.ownerFile}`);
    }

    if (options.seedRoleAccounts) {
      await seedRoleAccounts({
        pool,
        baseUrl: apiBaseUrl,
        credentialsFile: options.seedRoleAccounts,
        dbHost: host,
        isEmbeddedLocalCluster: true,
        nodeEnv: process.env.NODE_ENV,
      });
    }
  } catch (error) {
    const tail = pgLogs.slice(-10).join('').trim();
    console.error('dev-local failed:', error);
    if (tail) {
      console.error('--- embedded-postgres log ---\n' + tail);
    }
    await cleanup(1);
  }
}

void main();
