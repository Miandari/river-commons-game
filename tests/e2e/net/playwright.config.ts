// Playwright for the network tests (SPEC 13 "Network"): a chaos proxy between the clients and the
// production server (apps/server/dist). Each test file starts its own server on its own port, with
// a fresh data folder and a config assembled from config/ plus fixtures/, so it needs no
// webServer here. Run from the repository root:
//
//   npx playwright test -c tests/e2e/net
//
// Ports 2630 to 2639 are this folder's (NET_PORT_BASE moves them). NET_TMP sets where temporary folders go. The browser test
// needs a client build with the debug hook (apps/client/src/game/debug.ts): NET_CLIENT_DIR, or
// apps/client/dist if it has the hook, or the test builds one into a temporary folder.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  workers: 1,
  fullyParallel: false,
  timeout: 300_000,
  reporter: [['list']],
  // Results and traces stay out of the repository.
  outputDir: join(process.env.NET_TMP ?? tmpdir(), 'river-net-results'),
  use: { viewport: { width: 1280, height: 800 } },
});
