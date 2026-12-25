// Playwright for the end-to-end participant flows (SPEC 13): `npm run e2e` from the repository root.
// It drives the production build, so `npm run build` comes first. Every test starts its own server
// from apps/server/dist with a fresh data folder and a config folder made of config/ plus
// fixtures/config (support/server.ts), on its worker's port: E2E_PORT_BASE (2620) plus the worker's
// index. So tests run side by side, one server per worker.
//
//   E2E_WORKERS     workers (default 3; at most E2E_PORT_COUNT, 10)
//   E2E_TMP_DIR     where config copies and data folders go (default: the system's temp folder)
//   E2E_OUTPUT_DIR  traces and failure screenshots (default: test-results, which git ignores)
//   E2E_KEEP=1      keep each test's data and config folders
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'flows',
  fullyParallel: true,
  workers: Number(process.env.E2E_WORKERS ?? 3),
  // A whole flow for four people with a 25-second game takes about a minute and a half.
  timeout: 240_000,
  expect: { timeout: 10_000 },
  retries: 0,
  forbidOnly: true,
  reporter: [['list']],
  outputDir: process.env.E2E_OUTPUT_DIR ?? 'test-results',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium' }],
});
