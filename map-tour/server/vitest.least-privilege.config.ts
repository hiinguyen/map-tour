import { defineConfig } from 'vitest/config';

// Runtime integration tests with the API connected as map_tour_api (ops/db-roles), not as a superuser.
// Excluded on purpose: migration tests and the demo seeder (they run DDL / need the database owner, which
// is the job of map_tour_migrator or an operator), and dbRoles.int.test.ts (it creates and drops the roles).
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'integration-least-privilege',
          environment: 'node',
          include: ['src/**/*.int.test.ts'],
          exclude: ['src/migrations0*.int.test.ts', 'src/iam/demoRoleAccounts.int.test.ts', 'src/dbRoles.int.test.ts'],
          globalSetup: ['./src/test/leastPrivilegeGlobalSetup.ts'],
          setupFiles: ['./src/test/integrationSetup.ts'],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
