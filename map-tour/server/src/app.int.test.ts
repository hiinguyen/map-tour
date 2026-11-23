import fs from 'node:fs/promises';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { pool } from './db.js';
import { env } from './env.js';
import { MIGRATIONS_DIR } from './test/pgHarness.js';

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
    await expect(res.json()).resolves.toEqual({ status: 'ok' });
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
