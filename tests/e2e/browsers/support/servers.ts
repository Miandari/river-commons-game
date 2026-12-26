// Where each browser's server runs and keeps its data. The config file starts one production server
// per browser (so the local-test queue never pairs a Firefox participant with a WebKit one), each
// with a fresh data folder, from a config folder assembled at the start of the run: a copy of the
// repository's config/ plus this suite's fixtures.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemblePlayConfig } from '../../support/play-site.js';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

export type BrowserName = 'chromium' | 'firefox' | 'webkit';
export const BROWSERS: readonly BrowserName[] = ['chromium', 'firefox', 'webkit'];

/**
 * Ports 2650 to 2659 belong to this suite: a server per browser, and a cuttable proxy in front of
 * each. XB_PORT_BASE (default 2651) moves the six of them, for a run kept to another range.
 */
const PORT_BASE = Number(process.env.XB_PORT_BASE ?? 2651);
export const SERVER_PORT: Record<BrowserName, number> = { chromium: PORT_BASE, firefox: PORT_BASE + 1, webkit: PORT_BASE + 2 };
export const PROXY_PORT: Record<BrowserName, number> = { chromium: PORT_BASE + 3, firefox: PORT_BASE + 4, webkit: PORT_BASE + 5 };
/**
 * A play site per browser (play.spec.ts): ports 2694 to 2696, or the three after the proxies when
 * XB_PORT_BASE moves the suite (so a run kept to ten ports stays in them). XB_PLAY_PORT_BASE moves them alone.
 */
const PLAY_PORT_BASE = Number(process.env.XB_PLAY_PORT_BASE ?? (process.env.XB_PORT_BASE ? PORT_BASE + 6 : 2694));
export const PLAY_PORT: Record<BrowserName, number> = { chromium: PLAY_PORT_BASE, firefox: PLAY_PORT_BASE + 1, webkit: PLAY_PORT_BASE + 2 };

export const ADMIN_TOKEN = 'xb-admin-token-0123456789';

/**
 * The run's folder: config, data and results. The main process makes it once; Playwright's workers
 * read the config file again and inherit the folder through the environment.
 */
export function runDir(): string {
  process.env.XB_RUN_DIR ??= mkdtempSync(join(tmpdir(), 'river-xb-'));
  return process.env.XB_RUN_DIR;
}

/** Screenshots, layouts and composites; XB_OUT puts them somewhere else (outside the repo). */
export function outDir(): string {
  return process.env.XB_OUT ?? join(runDir(), 'out');
}

export function dataDir(browser: BrowserName): string {
  return join(runDir(), `data-${browser}`);
}

export function playDataDir(browser: BrowserName): string {
  return join(runDir(), `play-data-${browser}`);
}

/** Copies config/ and adds fixtures/conditions and fixtures/studies. Safe to call more than once. */
export function assembleConfig(): string {
  const target = join(runDir(), 'config');
  if (existsSync(join(target, 'studies', 'xb-solo.yaml'))) return target;
  cpSync(join(REPO, 'config'), target, { recursive: true });
  for (const kind of ['conditions', 'studies']) {
    for (const file of readdirSync(join(FIXTURES, kind))) cpSync(join(FIXTURES, kind, file), join(target, kind, file));
  }
  return target;
}

export function prepareDataDir(browser: BrowserName, play = false): string {
  const dir = play ? playDataDir(browser) : dataDir(browser);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** The play sites' config folder: config/ with the test play file (support/play-site.ts). Made once per run. */
export function assemblePlaySiteConfig(): string {
  process.env.XB_PLAY_CONFIG ??= assemblePlayConfig({}, runDir());
  return process.env.XB_PLAY_CONFIG;
}

export function browserOf(projectName: string): BrowserName {
  if ((BROWSERS as readonly string[]).includes(projectName)) return projectName as BrowserName;
  throw new Error(`${projectName} is not one of the browser projects`);
}

export function baseUrl(browser: BrowserName): string {
  return `http://localhost:${SERVER_PORT[browser]}`;
}

export function playBaseUrl(browser: BrowserName): string {
  return `http://localhost:${PLAY_PORT[browser]}`;
}
