import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'pg';
import type { TestProject } from 'vitest/node';
import { applyPgTestEnv, REPO_ROOT, startPgHarness } from './pgHarness.js';

// Same as integrationGlobalSetup, but after migrations the least-privilege role model (ops/db-roles/10_apply.sql)
// is applied and the API under test connects as map_tour_api (NOSUPERUSER, DML only).
export async function setup(project: TestProject): Promise<() => Promise<void>> {
  const harness = await startPgHarness();
  const admin = new Client({
    host: harness.host, port: harness.port, database: harness.database, user: harness.user, password: harness.password,
  });
  await admin.connect();
  const password = crypto.randomBytes(18).toString('hex');
  try {
    const rolesDir = path.join(REPO_ROOT, 'ops', 'db-roles');
    const read = async (file: string) => (await fs.readFile(path.join(rolesDir, file), 'utf8')).replace(/^\\set .*$/gm, '');
    await admin.query(await read('10_apply.sql'));
    await admin.query(await read('20_verify.sql'));
    await admin.query(`ALTER ROLE map_tour_api PASSWORD '${password}'`);
    const role = await admin.query<{ rolsuper: boolean }>(`SELECT rolsuper FROM pg_roles WHERE rolname = 'map_tour_api'`);
    if (role.rows[0]?.rolsuper !== false) throw new Error('map_tour_api must exist and must not be a superuser');
  } finally {
    await admin.end();
  }
  const env = {
    ...harness.env,
    POSTGRES_USER: 'map_tour_api',
    POSTGRES_PASSWORD: password,
    PG_TEST_ADMIN_USER: harness.user,
    PG_TEST_ADMIN_PASSWORD: harness.password,
  };
  applyPgTestEnv(env);
  project.provide('pgTestEnv', env);
  return async () => {
    await harness.stop();
  };
}
