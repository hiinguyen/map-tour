import { Pool } from 'pg';
import { env } from '../env.js';

// Operator credentials for test FIXTURES that legitimately need a superuser: trigger bypass during cleanup
// (session_replication_role), CREATE/DROP DATABASE and backup/restore. The API under test never uses them.
// In the default integration project they equal the app credentials (a superuser). In the least-privilege
// project the app runs as map_tour_api and PG_TEST_ADMIN_* point at the harness superuser.
export function testAdminCredentials(): { user: string; password: string } {
  return {
    user: process.env.PG_TEST_ADMIN_USER || env.postgresUser,
    password: process.env.PG_TEST_ADMIN_PASSWORD || env.postgresPassword,
  };
}

export function usesSeparateTestAdmin(): boolean {
  return Boolean(process.env.PG_TEST_ADMIN_USER) && process.env.PG_TEST_ADMIN_USER !== env.postgresUser;
}

export function createTestAdminPool(): Pool {
  const { user, password } = testAdminCredentials();
  return new Pool({ host: env.postgresHost, port: env.postgresPort, database: env.postgresDb, user, password, max: 2 });
}
