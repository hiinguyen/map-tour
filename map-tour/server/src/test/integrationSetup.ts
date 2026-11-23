import { inject } from 'vitest';
import type {} from './integrationGlobalSetup.js';
import { applyPgTestEnv } from './pgHarness.js';

// Runs in each integration worker before any test file imports src/env.ts or src/app.ts,
// guaranteeing POSTGRES_*, ADMIN_IMPORT_KEY, and UPLOADS_DIR point at the ephemeral DB.
const pgTestEnv = inject('pgTestEnv');
if (!pgTestEnv) {
  throw new Error('Missing pgTestEnv from integrationGlobalSetup; run via vitest integration project.');
}
applyPgTestEnv(pgTestEnv);
