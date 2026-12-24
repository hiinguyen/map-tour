import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, resolveLocalDataset } from './app.js';
import { pool } from './db.js';
import { env } from './env.js';
import { MIGRATIONS_DIR, REPO_ROOT } from './test/pgHarness.js';

describe('API smoke integration tests', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = createApp();
    server = await new Promise<http.Server>((resolve, reject) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    await pool.end();
  });

  it('GET /api/health returns 200 { status: "ok" }', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ status: 'ok' });
    expect('dataset' in body).toBe(false);
  });

  it('GET /api/health exposes dataset only for valid LOCAL_DATASET ("ephemeral" | "persistent")', async () => {
    const previous = process.env.LOCAL_DATASET;
    try {
      expect(resolveLocalDataset(undefined)).toBeUndefined();
      expect(resolveLocalDataset('ephemeral')).toBe('ephemeral');
      expect(resolveLocalDataset('persistent')).toBe('persistent');
      expect(resolveLocalDataset('production')).toBeUndefined();

      process.env.LOCAL_DATASET = 'ephemeral';
      const ephRes = await fetch(`${baseUrl}/api/health`);
      expect(ephRes.status).toBe(200);
      await expect(ephRes.json()).resolves.toEqual({ status: 'ok', dataset: 'ephemeral' });

      process.env.LOCAL_DATASET = 'persistent';
      const persRes = await fetch(`${baseUrl}/api/health`);
      expect(persRes.status).toBe(200);
      await expect(persRes.json()).resolves.toEqual({ status: 'ok', dataset: 'persistent' });

      process.env.LOCAL_DATASET = 'unexpected-value';
      const invalidRes = await fetch(`${baseUrl}/api/health`);
      expect(invalidRes.status).toBe(200);
      const invalidBody = (await invalidRes.json()) as Record<string, unknown>;
      expect(invalidBody).toEqual({ status: 'ok' });
      expect('dataset' in invalidBody).toBe(false);

      delete process.env.LOCAL_DATASET;
      const absentRes = await fetch(`${baseUrl}/api/health`);
      expect(absentRes.status).toBe(200);
      const absentBody = (await absentRes.json()) as Record<string, unknown>;
      expect(absentBody).toEqual({ status: 'ok' });
      expect('dataset' in absentBody).toBe(false);
    } finally {
      if (previous === undefined) {
        delete process.env.LOCAL_DATASET;
      } else {
        process.env.LOCAL_DATASET = previous;
      }
    }
  });

  it('acceptance and category probe scripts refuse non-ephemeral servers with exit 2 and no writes', async () => {
    const previous = process.env.LOCAL_DATASET;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-guard-test-'));
    const keyFile = path.join(tmpDir, 'key.txt');
    await fs.writeFile(keyFile, `${env.adminImportKey}\n`, 'utf-8');

    const runScript = (scriptRelPath: string, args: string[]) =>
      new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(REPO_ROOT, scriptRelPath), ...args], {
          cwd: REPO_ROOT,
          env: { ...process.env, BASE: baseUrl, KEY_FILE: keyFile },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf-8');
        });
        child.on('error', reject);
        child.on('exit', (code) => resolve({ code, stderr }));
      });

    try {
      const beforeCount = Number(
        (await pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM survey_records')).rows[0].count,
      );

      for (const mode of ['persistent', undefined] as const) {
        if (mode === undefined) {
          delete process.env.LOCAL_DATASET;
        } else {
          process.env.LOCAL_DATASET = mode;
        }

        const acc = await runScript('docs/module-4.1/acceptance/claude_acceptance.mjs', []);
        expect(acc.code).toBe(2);
        expect(acc.stderr).toContain('Từ chối chạy: máy chủ đích không phải cơ sở dữ liệu tạm (ephemeral)');

        const probe = await runScript('docs/module-4.1/acceptance/category_probe.mjs', [keyFile]);
        expect(probe.code).toBe(2);
        expect(probe.stderr).toContain('Từ chối chạy: máy chủ đích không phải cơ sở dữ liệu tạm (ephemeral)');
      }

      const afterCount = Number(
        (await pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM survey_records')).rows[0].count,
      );
      expect(afterCount).toBe(beforeCount);
    } finally {
      if (previous === undefined) {
        delete process.env.LOCAL_DATASET;
      } else {
        process.env.LOCAL_DATASET = previous;
      }
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('GET /api/villages returns 200 and contains seeded villages', async () => {
    const res = await fetch(`${baseUrl}/api/villages`);
    expect(res.status).toBe(200);
    const villages = (await res.json()) as Array<{ id: string; slug: string; name: string }>;
    expect(Array.isArray(villages)).toBe(true);
    expect(villages.length).toBeGreaterThan(0);
    expect(villages.some((v) => v.name === 'Làng Ước Lễ')).toBe(true);
  });

  it('GET /api/admin/generic-entities enforces x-admin-key', async () => {
    const noKeyRes = await fetch(`${baseUrl}/api/admin/generic-entities`);
    expect(noKeyRes.status).toBe(401);

    const wrongKeyRes = await fetch(`${baseUrl}/api/admin/generic-entities`, {
      headers: { 'x-admin-key': 'wrong-admin-key' },
    });
    expect(wrongKeyRes.status).toBe(401);

    expect(env.adminImportKey).toBeTruthy();
    const validKeyRes = await fetch(`${baseUrl}/api/admin/generic-entities`, {
      headers: { 'x-admin-key': env.adminImportKey! },
    });
    expect(validKeyRes.status).toBe(200);
    const entities = (await validKeyRes.json()) as unknown[];
    expect(Array.isArray(entities)).toBe(true);
    expect(entities.length).toBeGreaterThan(0);
  });

  it('schema_migrations contains every migrations/0*.sql filename', async () => {
    const entries = await fs.readdir(MIGRATIONS_DIR, { withFileTypes: true });
    const expectedFiles = entries
      .filter((entry) => entry.isFile() && /^0.*\.sql$/.test(entry.name))
      .map((entry) => entry.name)
      .sort();

    expect(expectedFiles.length).toBeGreaterThan(0);

    const result = await pool.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations ORDER BY filename',
    );
    const appliedFiles = result.rows.map((row) => row.filename).sort();

    for (const expected of expectedFiles) {
      expect(appliedFiles).toContain(expected);
    }
    expect(appliedFiles).toEqual(expectedFiles);
  });
});
