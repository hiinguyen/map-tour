import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const keyFilePath =
  process.env.E2E_ADMIN_KEY_FILE ?? path.join(os.tmpdir(), 'map-tour-e2e-admin-key.txt');
const ownerFilePath =
  process.env.E2E_OWNER_FILE ?? path.join(os.tmpdir(), 'map-tour-e2e-owner.txt');

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  outputDir: 'test-results',
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:5173',
    locale: 'vi-VN',
    video: 'on',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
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
        CORS_ORIGIN: 'http://127.0.0.1:5173',
        // E2E suite runs 10+ specs creating public records from 127.0.0.1 within minutes;
        // lift in-memory rate limits above default 10/hr for E2E (rate limiting itself is
        // verified in server integration tests with low env limits).
        SURVEY_RATE_LIMIT_CREATE: '200',
        SURVEY_RATE_LIMIT_WRITE: '2000',
        AUTH_LOGIN_RATE_LIMIT_MAX: '200',
        AUTH_REGISTER_RATE_LIMIT_MAX: '200',
        AUTH_MFA_VERIFY_RATE_LIMIT_MAX: '200',
      },
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 5173 --strictPort',
      url: 'http://127.0.0.1:5173',
      timeout: 60_000,
      reuseExistingServer: false,
      env: {
        ...process.env,
        VITE_API_PROXY_TARGET: 'http://127.0.0.1:8787',
      },
    },
  ],
});
