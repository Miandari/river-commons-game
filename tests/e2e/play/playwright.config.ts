// Playwright for the play site's end-to-end flows (docs/PLAY.md section 9), in Chromium against
// the production build, so `npm run build` comes first:
//
//   npx playwright test -c tests/e2e/play
//
// Every test starts its own SITE=play server from apps/server/dist with a fresh data folder and a
// config folder made of config/ with a test play file (support/play-site.ts: the shipped computer
// players and groups, 20-second rules from fixtures/play). Tests that compare with the studies
// start a research server beside it. Each worker has two ports (fixtures.ts).
//
//   PLAY_WORKERS     workers (default 2; at most PLAY_PORT_COUNT / 2)
//   PLAY_PORT_BASE   the first port (default 2690); PLAY_PORT_COUNT how many (default 4, 2690 to 2693)
//   E2E_TMP_DIR      where config copies and data folders go (default: the system's temp folder)
//   E2E_OUTPUT_DIR   traces and failure screenshots (default: test-results, which git ignores)
//   E2E_KEEP=1       keep each test's data and config folders (the replay step reads them)
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  fullyParallel: true,
  workers: Number(process.env.PLAY_WORKERS ?? 2),
  // A game is 23 seconds; the longest test (three browsers, two games) takes about two minutes.
  timeout: 300_000,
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
