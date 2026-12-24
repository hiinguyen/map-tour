import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { Client } from 'pg';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(THIS_DIR, '../../../..');
export const INIT_DIR = path.join(REPO_ROOT, 'init');
export const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');

const LEDGER_FILENAME = '000_migration_ledger.sql';
const NUMERIC_SQL_PATTERN = /^(\d+).*\.sql$/;

export interface PgTestEnv {
  POSTGRES_HOST: string;
  POSTGRES_PORT: string;
  POSTGRES_DB: string;
  POSTGRES_USER: string;
  POSTGRES_PASSWORD: string;
  ADMIN_IMPORT_KEY: string;
  UPLOADS_DIR: string;
  SURVEY_UPLOADS_DIR: string;
  RESOURCE_UPLOADS_DIR: string;
  /** Operator (superuser) credentials for test fixtures; set only by the least-privilege project. */
  PG_TEST_ADMIN_USER?: string;
  PG_TEST_ADMIN_PASSWORD?: string;
}

export interface PgHarness {
  env: PgTestEnv;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  adminImportKey: string;
  uploadsDir: string;
  surveyUploadsDir: string;
  resourceUploadsDir: string;
  tempDir: string;
  appliedMigrations: string[];
  stop: () => Promise<void>;
}

export function getFreePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to allocate a free TCP port for embedded-postgres')));
        return;
      }
      const { port } = address;
      server.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
          return;
        }
        resolve(port);
      });
    });
  });
}

function sortNumericSqlFiles(filenames: string[]): string[] {
  return [...filenames].sort((a, b) => {
    const aMatch = NUMERIC_SQL_PATTERN.exec(a);
    const bMatch = NUMERIC_SQL_PATTERN.exec(b);
    const aNum = aMatch ? Number.parseInt(aMatch[1], 10) : Number.MAX_SAFE_INTEGER;
    const bNum = bMatch ? Number.parseInt(bMatch[1], 10) : Number.MAX_SAFE_INTEGER;
    if (aNum !== bNum) {
      return aNum - bNum;
    }
    return a.localeCompare(b);
  });
}

async function listNumericSqlFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const sqlFiles = entries
    .filter((entry) => entry.isFile() && NUMERIC_SQL_PATTERN.test(entry.name))
    .map((entry) => entry.name);
  return sortNumericSqlFiles(sqlFiles);
}

async function execSqlFile(client: Client, dir: string, filename: string, label: string): Promise<void> {
  const fullPath = path.join(dir, filename);
  const sql = await fs.readFile(fullPath, 'utf-8');
  try {
    await client.query(sql);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to apply ${label} SQL file "${filename}": ${message}`, { cause: error });
  }
}

export async function applyInitFiles(client: Client): Promise<string[]> {
  const initFiles = await listNumericSqlFiles(INIT_DIR);
  for (const filename of initFiles) {
    await execSqlFile(client, INIT_DIR, filename, 'init');
  }
  return initFiles;
}

export async function applyPendingMigrations(client: Client): Promise<string[]> {
  // Ensure migrations/000_migration_ledger.sql is applied and recorded (mirrors scripts/migrate.sh)
  await execSqlFile(client, MIGRATIONS_DIR, LEDGER_FILENAME, 'migration');
  const ledgerInsert = await client.query<{ filename: string }>(
    'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING RETURNING filename',
    [LEDGER_FILENAME],
  );
  const appliedMigrations: string[] = [];
  if (ledgerInsert.rowCount && ledgerInsert.rowCount > 0) {
    appliedMigrations.push(LEDGER_FILENAME);
  }

  // Apply every migrations/[0-9]*.sql except 000 in numeric order, each exactly once
  const migrationFiles = (await listNumericSqlFiles(MIGRATIONS_DIR)).filter(
    (filename) => filename !== LEDGER_FILENAME,
  );

  for (const filename of migrationFiles) {
    const existing = await client.query<{ exists: number }>(
      'SELECT 1 AS exists FROM schema_migrations WHERE filename = $1',
      [filename],
    );
    if (existing.rowCount && existing.rowCount > 0) {
      continue;
    }

    await execSqlFile(client, MIGRATIONS_DIR, filename, 'migration');
    await client.query(
      'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING',
      [filename],
    );
    appliedMigrations.push(filename);
  }

  return appliedMigrations;
}

export async function applyInitAndMigrations(client: Client): Promise<string[]> {
  await applyInitFiles(client);
  return applyPendingMigrations(client);
}

export function applyPgTestEnv(envVars: PgTestEnv): void {
  for (const [key, value] of Object.entries(envVars)) {
    process.env[key] = value;
  }
}

export async function startPgHarness(): Promise<PgHarness> {
  const host = '127.0.0.1';
  const port = await getFreePort(host);
  const suffix = crypto.randomBytes(6).toString('hex');
  const user = `mt_${suffix}`;
  const password = crypto.randomBytes(18).toString('hex');
  const database = `mt_test_${suffix}`;
  const adminImportKey = crypto.randomBytes(24).toString('hex');

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-pg-'));
  const databaseDir = path.join(tempDir, 'db');
  const socketDir = path.join(tempDir, 's');
  const uploadsDir = path.join(tempDir, 'uploads');
  const surveyUploadsDir = path.join(tempDir, 'survey-uploads');
  const resourceUploadsDir = path.join(tempDir, 'resource-uploads');

  await fs.mkdir(socketDir, { recursive: true });
  await fs.mkdir(uploadsDir, { recursive: true });
  await fs.mkdir(surveyUploadsDir, { recursive: true });
  await fs.mkdir(resourceUploadsDir, { recursive: true });

  const pgLogs: string[] = [];
  const pg = new EmbeddedPostgres({
    databaseDir,
    port,
    user,
    password,
    persistent: false,
    initdbFlags: ['--encoding=UTF8'],
    postgresFlags: ['-c', `listen_addresses=${host}`, '-k', socketDir],
    onLog: (msg) => {
      pgLogs.push(msg);
    },
    onError: (err) => {
      pgLogs.push(err instanceof Error ? err.message : String(err));
    },
  });

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    try {
      await pg.stop();
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  };

  try {
    await pg.initialise();
    await pg.start();
    await pg.createDatabase(database);

    const client = new Client({
      host,
      port,
      database,
      user,
      password,
    });
    await client.connect();
    let appliedMigrations: string[];
    try {
      appliedMigrations = await applyInitAndMigrations(client);
    } finally {
      await client.end();
    }

    const envVars: PgTestEnv = {
      POSTGRES_HOST: host,
      POSTGRES_PORT: String(port),
      POSTGRES_DB: database,
      POSTGRES_USER: user,
      POSTGRES_PASSWORD: password,
      ADMIN_IMPORT_KEY: adminImportKey,
      UPLOADS_DIR: uploadsDir,
      SURVEY_UPLOADS_DIR: surveyUploadsDir,
      RESOURCE_UPLOADS_DIR: resourceUploadsDir,
    };

    return {
      env: envVars,
      host,
      port,
      database,
      user,
      password,
      adminImportKey,
      uploadsDir,
      surveyUploadsDir,
      resourceUploadsDir,
      tempDir,
      appliedMigrations,
      stop,
    };
  } catch (error) {
    await stop().catch(() => undefined);
    const tail = pgLogs.slice(-10).join('').trim();
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      tail ? `pgHarness failed: ${detail}\n--- embedded-postgres log ---\n${tail}` : `pgHarness failed: ${detail}`,
      { cause: error },
    );
  }
}
