// Cross-browser end-to-end tests: the participant's whole way through a study in Chromium, Firefox
// and WebKit (Safari's engine), against the production build. Run from the repository root after
// `npm run build`:
//
//   npx playwright test -c tests/e2e/browsers/playwright.config.ts
//   XB_OUT=/some/folder npx playwright test -c tests/e2e/browsers/playwright.config.ts --project webkit
//
// Each browser gets its own server (ports 2651 to 2653, fresh data folders) so the two-seat queue of
// local-test only ever pairs participants of the same browser, and its own play site (ports 2694 to
// 2696, for play.spec.ts); XB_PORT_BASE moves the ports (see support/servers.ts). The "compare" project is the
// teardown of "setup": it runs after the three browser projects, also when some of their tests
// failed, and puts their screenshots side by side (XB_OUT/compare/index.html). E2E_RESEARCH_ONLY=1
// leaves the play sites and play.spec.ts out (support/play-site.ts).
import { defineConfig } from '@playwright/test';
import { join } from 'node:path';
import { playSiteEnv, researchOnly } from '../support/play-site.js';
import { ADMIN_TOKEN, assembleConfig, assemblePlaySiteConfig, baseUrl, BROWSERS, outDir, PLAY_PORT, playBaseUrl, prepareDataDir, REPO, SERVER_PORT } from './support/servers.js';

const configDir = assembleConfig();
const withPlay = !researchOnly();
const playConfigDir = withPlay ? assemblePlaySiteConfig() : null;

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
      testMatch: withPlay ? /(flow|network|platform|play)\.spec\.ts$/ : /(flow|network|platform)\.spec\.ts$/,
      dependencies: ['setup'],
      // Each engine with its own user agent (Playwright's device presets would claim Windows), at a laptop's size.
      use: { browserName: browser, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, baseURL: baseUrl(browser) },
    })),
    { name: 'compare', testMatch: /compare\.spec\.ts$/, use: { browserName: 'chromium' } },
  ],
  webServer: BROWSERS.flatMap((browser) => [
    {
      command: 'node --enable-source-maps apps/server/dist/index.js',
      cwd: REPO,
      url: `${baseUrl(browser)}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: 'ignore' as const,
      stderr: 'pipe' as const,
      env: serverEnv(SERVER_PORT[browser], prepareDataDir(browser), configDir),
    },
    // The play site, from the same build (play.spec.ts).
    ...(playConfigDir === null
      ? []
      : [
          {
            command: 'node --enable-source-maps apps/server/dist/index.js',
            cwd: REPO,
            url: `${playBaseUrl(browser)}/api/health`,
            reuseExistingServer: false,
            timeout: 60_000,
            stdout: 'ignore' as const,
            stderr: 'pipe' as const,
            env: { ...serverEnv(PLAY_PORT[browser], prepareDataDir(browser, true), playConfigDir), ...playSiteEnv(PLAY_PORT[browser]) },
          },
        ]),
  ]),
});

function serverEnv(port: number, dataDir: string, config: string): Record<string, string> {
  return {
    NODE_ENV: 'production',
    PORT: String(port),
    DATA_DIR: dataDir,
    CONFIG_DIR: config,
    CLIENT_DIR: join(REPO, 'apps', 'client', 'dist'),
    ADMIN_TOKEN,
    BACKUP_MINUTES: '0',
    DRAIN_SECONDS: '5',
  };
}
