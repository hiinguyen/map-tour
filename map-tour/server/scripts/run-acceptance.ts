import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFreePort } from '../src/test/pgHarness.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(THIS_DIR, '..');
const REPO_ROOT = path.resolve(SERVER_ROOT, '../..');
const DEV_LOCAL_SCRIPT = path.join(THIS_DIR, 'dev-local.ts');
const ACCEPTANCE_SCRIPT = path.join(REPO_ROOT, 'docs/module-4.1/acceptance/claude_acceptance.mjs');
const PROBE_SCRIPT = path.join(REPO_ROOT, 'docs/module-4.1/acceptance/category_probe.mjs');

const READY_TIMEOUT_MS = 120_000;
const SHUTDOWN_TIMEOUT_MS = 15_000;
// Never collide with persistent dev:local (8787/8788).
const RESERVED_LOCAL_PORTS = new Set([8787, 8788]);

async function allocateIsolatedPort(host: string): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = await getFreePort(host);
    if (!RESERVED_LOCAL_PORTS.has(port)) {
      return port;
    }
  }
  throw new Error('Failed to allocate a free non-reserved port for ephemeral acceptance API');
}

async function waitForEphemeralHealth(
  baseUrl: string,
  keyFilePath: string,
  serverProc: ChildProcess,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (serverProc.exitCode !== null || serverProc.signalCode !== null) {
      throw new Error(
        `dev-local exited early before becoming ready (code=${serverProc.exitCode}, signal=${serverProc.signalCode})`,
      );
    }

    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const body = (await res.json()) as { status?: string; dataset?: string };
        if (body.status === 'ok' && body.dataset === 'ephemeral') {
          const key = (await fs.readFile(keyFilePath, 'utf-8').catch(() => '')).trim();
          if (key.length > 0) {
            return;
          }
        } else {
          throw new Error(
            `Unexpected /api/health payload from ephemeral server: ${JSON.stringify(body)}`,
          );
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Unexpected /api/health')) {
        throw err;
      }
      // Server is still booting; retry until deadline.
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for ${baseUrl}/api/health (dataset: ephemeral)`,
  );
}

function runNodeScript(
  scriptPath: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: REPO_ROOT,
      env,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (signal) {
        resolve(1);
        return;
      }
      resolve(code ?? 1);
    });
  });
}

async function shutdownServer(serverProc: ChildProcess): Promise<void> {
  if (serverProc.exitCode !== null || serverProc.signalCode !== null) {
    return;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(sigtermTimer);
      clearTimeout(sigkillTimer);
      resolve();
    };

    serverProc.once('exit', finish);
    serverProc.kill('SIGINT');

    const sigtermTimer = setTimeout(() => {
      if (serverProc.exitCode === null && serverProc.signalCode === null) {
        serverProc.kill('SIGTERM');
      }
    }, Math.floor(SHUTDOWN_TIMEOUT_MS / 2));

    const sigkillTimer = setTimeout(() => {
      if (serverProc.exitCode === null && serverProc.signalCode === null) {
        serverProc.kill('SIGKILL');
      }
      finish();
    }, SHUTDOWN_TIMEOUT_MS);
  });
}

async function main(): Promise<void> {
  const host = '127.0.0.1';
  const apiPort = await allocateIsolatedPort(host);
  const baseUrl = `http://${host}:${apiPort}`;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-acceptance-'));
  const keyFilePath = path.join(tmpDir, 'admin-key.txt');

  const serverEnv: NodeJS.ProcessEnv = {
    ...process.env,
    API_PORT: String(apiPort),
    CORS_ORIGIN: 'http://127.0.0.1:5173',
    // Lift public survey rate limits above default 10/hr, matching map-tour/playwright.config.ts.
    SURVEY_RATE_LIMIT_CREATE: '200',
    SURVEY_RATE_LIMIT_WRITE: '2000',
  };
  delete serverEnv.LOCAL_DATASET;

  // Run dev-local directly under node + tsx loader so SIGINT reaches dev-local's cleanup handler.
  const serverProc = spawn(
    process.execPath,
    ['--import', 'tsx', DEV_LOCAL_SCRIPT, '--ephemeral', '--port', String(apiPort), '--key-file', keyFilePath],
    {
      cwd: SERVER_ROOT,
      env: serverEnv,
      stdio: 'inherit',
    },
  );

  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    await shutdownServer(serverProc);
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  };

  const handleSignal = (signal: NodeJS.Signals) => {
    void cleanup().finally(() => {
      process.exit(signal === 'SIGINT' ? 130 : 143);
    });
  };
  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);

  let exitCode = 0;
  try {
    await waitForEphemeralHealth(baseUrl, keyFilePath, serverProc, READY_TIMEOUT_MS);

    const scriptEnv: NodeJS.ProcessEnv = {
      ...process.env,
      BASE: baseUrl,
      KEY_FILE: keyFilePath,
    };

    console.log(`\n=== Running claude_acceptance.mjs against ${baseUrl} (ephemeral) ===`);
    const acceptanceCode = await runNodeScript(ACCEPTANCE_SCRIPT, [], scriptEnv);

    console.log(`\n=== Running category_probe.mjs against ${baseUrl} (ephemeral) ===`);
    const probeCode = await runNodeScript(PROBE_SCRIPT, [keyFilePath], scriptEnv);

    exitCode = acceptanceCode !== 0 ? acceptanceCode : probeCode;
  } finally {
    process.removeListener('SIGINT', handleSignal);
    process.removeListener('SIGTERM', handleSignal);
    await cleanup();
  }

  process.exit(exitCode);
}

main().catch((err) => {
  console.error('run-acceptance failed:', err);
  process.exit(1);
});
