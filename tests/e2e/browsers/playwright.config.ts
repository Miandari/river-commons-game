// Cross-browser end-to-end tests: the participant's whole way through a study in Chromium, Firefox
// and WebKit (Safari's engine), against the production build. Run from the repository root after
// `npm run build`:
//
//   npx playwright test -c tests/e2e/browsers/playwright.config.ts
//   XB_OUT=/some/folder npx playwright test -c tests/e2e/browsers/playwright.config.ts --project webkit
//
// Each browser gets its own server (ports 2651 to 2653, fresh data folders) so the two-seat queue of
// local-test only ever pairs participants of the same browser; XB_PORT_BASE moves the ports (see
// support/servers.ts). The "compare" project is the
// teardown of "setup": it runs after the three browser projects, also when some of their tests
// failed, and puts their screenshots side by side (XB_OUT/compare/index.html).
import { defineConfig } from '@playwright/test';
import { join } from 'node:path';
import { ADMIN_TOKEN, assembleConfig, baseUrl, BROWSERS, outDir, prepareDataDir, REPO, SERVER_PORT } from './support/servers.js';

const configDir = assembleConfig();

export default defineConfig({
  testDir: '.',
  outputDir: join(outDir(), 'results'),
  // One worker per browser; the files of one browser share its server, and each file uses its own study.
  workers: 3,
  fullyParallel: false,
  timeout: 300_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    viewport: { width: 1280, height: 800 },
    // Traces of these long multi-page tests are large and, on a busy machine, sometimes fail to
    // write; XB_TRACE=1 turns them on.
    trace: process.env.XB_TRACE ? 'retain-on-failure' : 'off',
    actionTimeout: 15_000,
  },
  projects: [
    { name: 'setup', testMatch: /setup\.spec\.ts$/, teardown: 'compare' },
    ...BROWSERS.map((browser) => ({
      name: browser,
      testMatch: /(flow|network|platform)\.spec\.ts$/,
      dependencies: ['setup'],
      // Each engine with its own user agent (Playwright's device presets would claim Windows), at a laptop's size.
      use: { browserName: browser, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, baseURL: baseUrl(browser) },
    })),
    { name: 'compare', testMatch: /compare\.spec\.ts$/, use: { browserName: 'chromium' } },
  ],
  webServer: BROWSERS.map((browser) => ({
    command: 'node --enable-source-maps apps/server/dist/index.js',
    cwd: REPO,
    url: `${baseUrl(browser)}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'ignore' as const,
    stderr: 'pipe' as const,
    env: {
      NODE_ENV: 'production',
      PORT: String(SERVER_PORT[browser]),
      DATA_DIR: prepareDataDir(browser),
      CONFIG_DIR: configDir,
      CLIENT_DIR: join(REPO, 'apps', 'client', 'dist'),
      ADMIN_TOKEN,
      BACKUP_MINUTES: '0',
      DRAIN_SECONDS: '5',
    },
  })),
});
