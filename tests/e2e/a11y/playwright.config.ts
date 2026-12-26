// The accessibility and look suite (SPEC 11 and 13). It runs the production build against the real
// server, so `npm run build` comes first. Run it from the repo root:
//
//   npx playwright test -c tests/e2e/a11y
//
// The server starts on A11Y_PORT (default 2660) with a fresh data folder and a config folder made
// for this run: a copy of config/ plus the studies and conditions in ./fixtures. Both, the
// screenshots and the list of every problem found (findings.json, strings.json per test) go to
// A11Y_OUT (default: river-a11y in the system's temp folder). The play site's screens (play.spec.ts)
// come from a second server, SITE=play, on A11Y_PLAY_PORT (default 2697, or A11Y_PORT + 1 when
// A11Y_PORT is given) with the test play file of support/play-site.ts and its own data folder.
// E2E_RESEARCH_ONLY=1 leaves the play site and play.spec.ts out (support/play-site.ts).
// Tests share one server and its queues, so they run one at a time.
import { cpSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import { assemblePlayConfig, playSiteEnv, researchOnly } from '../support/play-site.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const playPort = process.env.A11Y_PLAY_PORT ?? (process.env.A11Y_PORT ? String(Number(process.env.A11Y_PORT) + 1) : '2697');
const port = process.env.A11Y_PORT ?? '2660';
const withPlay = !researchOnly();

// Workers read this file again; they inherit the main process's folders through the environment.
process.env.A11Y_PORT = port;
process.env.A11Y_PLAY_PORT = playPort;
process.env.A11Y_OUT ??= join(tmpdir(), 'river-a11y');
mkdirSync(process.env.A11Y_OUT, { recursive: true });
process.env.A11Y_DATA_DIR ??= mkdtempSync(join(process.env.A11Y_OUT, 'data-'));
process.env.A11Y_CONFIG_DIR ??= assembleConfig(process.env.A11Y_OUT);
if (withPlay) {
  process.env.A11Y_PLAY_DATA_DIR ??= mkdtempSync(join(process.env.A11Y_OUT, 'play-data-'));
  // A 5-second practice round, so its result card is reached quickly; health games with the growth
  // note at once and time to run out of health (play.spec.ts, the game states).
  process.env.A11Y_PLAY_CONFIG_DIR ??= assemblePlayConfig({ practiceSeconds: 5, fullRiver: true }, process.env.A11Y_OUT);
}

/** config/ with this suite's fixtures added, in a fresh folder under `out` (config/ itself is never touched). */
function assembleConfig(out: string): string {
  const dir = mkdtempSync(join(out, 'config-'));
  cpSync(join(root, 'config'), dir, { recursive: true });
  for (const kind of ['studies', 'conditions']) {
    const from = join(here, 'fixtures', kind);
    for (const file of readdirSync(from)) cpSync(join(from, file), join(dir, kind, file));
  }
  return dir;
}

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  testIgnore: withPlay ? [] : ['play.spec.ts'],
  workers: 1,
  timeout: 420_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  outputDir: join(process.env.A11Y_OUT, 'test-results'),
  use: {
    baseURL: `http://localhost:${port}`,
    browserName: 'chromium',
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'node --enable-source-maps apps/server/dist/index.js',
      cwd: root,
      url: `http://localhost:${port}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: serverEnv(port, process.env.A11Y_DATA_DIR, process.env.A11Y_CONFIG_DIR),
    },
    ...(withPlay
      ? [
          {
            command: 'node --enable-source-maps apps/server/dist/index.js',
            cwd: root,
            url: `http://localhost:${playPort}/api/health`,
            reuseExistingServer: false,
            timeout: 60_000,
            env: { ...serverEnv(playPort, process.env.A11Y_PLAY_DATA_DIR, process.env.A11Y_PLAY_CONFIG_DIR), ...playSiteEnv(Number(playPort)) },
          },
        ]
      : []),
  ],
});

function serverEnv(serverPort: string, dataDir = '', configDir = ''): Record<string, string> {
  return {
    NODE_ENV: 'production',
    PORT: serverPort,
    DATA_DIR: dataDir,
    CONFIG_DIR: configDir,
    CLIENT_DIR: join(root, 'apps', 'client', 'dist'),
    ADMIN_TOKEN: 'a11y-admin-token-0123456789',
    BACKUP_MINUTES: '0',
    DRAIN_SECONDS: '5',
    // Many browsers share one address here; the default per-minute limit is for real participants.
    API_RATE_PER_MINUTE: '100000',
  };
}
