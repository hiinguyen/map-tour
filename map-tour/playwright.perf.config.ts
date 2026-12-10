import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const keyFilePath =
  process.env.E2E_ADMIN_KEY_FILE ?? path.join(os.tmpdir(), 'map-tour-e2e-admin-key.txt');
const ownerFilePath =
  process.env.E2E_OWNER_FILE ?? path.join(os.tmpdir(), 'map-tour-e2e-owner.txt');

/**
 * Dedicated Playwright configuration for WP 3.4.6 production-build LCP measurements (AT-346-021).
 * Serves the production `dist/` bundle via `vite preview` on port 4173 proxied to an ephemeral
 * API server on port 8787. Does NOT modify default `playwright.config.ts`.
 *
 * Usage (from map-tour/):
 *   npm run build
 *   WP346_PERF=1 npx playwright test --config=playwright.perf.config.ts
 */
export default defineConfig({
  testDir: 'e2e',
  testMatch: ['work-profile-perf.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: {
    timeout: 15_000,
  },
  outputDir: 'test-results/work-profile-perf',
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    locale: 'vi-VN',
    video: 'off',
    screenshot: 'only-on-failure',
    trace: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: `npm --prefix server run dev:local -- --ephemeral --key-file "${keyFilePath}" --owner-file "${ownerFilePath}"`,
      url: 'http://127.0.0.1:8787/api/health',
      timeout: 120_000,
      reuseExistingServer: false,
      env: {
        ...process.env,
        API_PORT: '8787',
        CORS_ORIGIN: 'http://127.0.0.1:4173',
        SURVEY_RATE_LIMIT_CREATE: '200',
        SURVEY_RATE_LIMIT_WRITE: '2000',
        AUTH_LOGIN_RATE_LIMIT_MAX: '200',
        AUTH_REGISTER_RATE_LIMIT_MAX: '200',
        AUTH_MFA_VERIFY_RATE_LIMIT_MAX: '200',
      },
    },
    {
      command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
      url: 'http://127.0.0.1:4173',
      timeout: 60_000,
      reuseExistingServer: false,
      env: {
        ...process.env,
        VITE_API_PROXY_TARGET: 'http://127.0.0.1:8787',
      },
    },
  ],
});
