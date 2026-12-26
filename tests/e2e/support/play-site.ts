// The play site for the end-to-end suites (docs/PLAY.md): a config folder whose play/ is made for
// tests (the shipped computer players and groups, the short rules of fixtures/play, and guards a
// busy laptop does not trip), the environment a SITE=play server needs, and its play tables.
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePlayFile, type PlayFile } from '@river/shared';
import { readDb } from './db.js';
import { CONFIG_SOURCE, E2E_DIR, tempRoot } from './paths.js';

export const PLAY_FIXTURES = join(E2E_DIR, 'fixtures', 'play');

type Limits = PlayFile['limits'];
export type PlayLimitsChange = Partial<Omit<Limits, 'perAddress'>> & { perAddress?: Partial<Limits['perAddress']> };

export interface PlayChange {
  limits?: PlayLimitsChange;
  /** Practice round length in seconds (the default is 45). */
  practiceSeconds?: number;
  /** Points games of 2 minutes instead of 20 seconds, for a game that must hold its place a while. */
  longGames?: boolean;
  /**
   * Health games of a minute with the river too full of trash for the oranges to grow from the
   * start (e2e-play-health-full), for the a11y suite's game states: the growth note at once, and a
   * player who stands still out of health after 30 seconds.
   */
  fullRiver?: boolean;
}

/** The shipped rules' words, on the 20-second conditions of fixtures/play/conditions (PlayChange picks the others there). */
const TEST_RULES = [
  { id: 'points', condition: 'e2e-play-points', label: 'Points', description: 'Eat oranges to score points. Nobody runs out.' },
  {
    id: 'health',
    condition: 'e2e-play-health',
    label: 'With health',
    description: 'Your health falls every second and an orange fills it up again. At 0 you are out for the rest of the game.',
  },
];

/**
 * Guards for a test machine. The event-loop guard (40 ms) trips on a busy laptop and the disk guard
 * (5000 MB) on a nearly full one, which would make the tests about the machine; the busy tests
 * lower `games` instead. Every browser of a test comes from one address, so the per-address limits
 * are raised too, unless a test sets them.
 */
const TEST_LIMITS: PlayLimitsChange = {
  loopDelayMs: 60_000,
  minFreeMegabytes: 1,
  perAddress: { games: 20, lobbies: 50, lobbiesPerHour: 1000, startsPerHour: 1000, codeTries: 1000, wrongCodes: 1000, newVisitorsPerHour: 1000 },
};

/** The play file a test runs with, as written to play/play.yaml. Every field left out has its default. */
export function testPlayFile(change: PlayChange = {}): Record<string, unknown> {
  const limits = { ...TEST_LIMITS, ...change.limits, perAddress: { ...TEST_LIMITS.perAddress, ...change.limits?.perAddress } };
  return {
    rules: TEST_RULES.map((r) => {
      if (change.longGames && r.id === 'points') return { ...r, condition: 'e2e-play-long' };
      if (change.fullRiver && r.id === 'health') return { ...r, condition: 'e2e-play-health-full' };
      return r;
    }),
    limits,
    ...(change.practiceSeconds ? { practice: { durationSeconds: change.practiceSeconds } } : {}),
  };
}

/** The play file with every default filled in, as the server reads it: what the pages should show. */
export function playFileOf(change: PlayChange = {}): PlayFile {
  const parsed = parsePlayFile(testPlayFile(change));
  if (!parsed.ok) throw new Error(`The test play file has problems: ${parsed.problems.join('; ')}`);
  return parsed.value;
}

/**
 * A copy of config/ (its maps and bot rates are shared with the play site) with the test play file
 * and the fixture conditions in play/, in a new folder under `parent`. config/ is never changed.
 */
export function assemblePlayConfig(change: PlayChange = {}, parent = tempRoot()): string {
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'river-play-config-'));
  cpSync(CONFIG_SOURCE, dir, { recursive: true });
  cpSync(join(PLAY_FIXTURES, 'conditions'), join(dir, 'play', 'conditions'), { recursive: true });
  // JSON is YAML, so the file needs no YAML writer.
  writeFileSync(join(dir, 'play', 'play.yaml'), `# Written by tests/e2e/support/play-site.ts for one test run.\n${JSON.stringify(testPlayFile(change), null, 2)}\n`);
  return dir;
}

/**
 * A copy of config/ as it ships, play/ included (its play.yaml and the 3-minute play conditions),
 * in a new folder under `parent`: for the tests of what the shipped files put on the pages (the
 * name, the credit, the notice, the oranges at the start). config/ is never changed.
 */
export function shippedPlayConfig(parent = tempRoot()): string {
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'river-play-shipped-'));
  cpSync(CONFIG_SOURCE, dir, { recursive: true });
  return dir;
}

/**
 * E2E_RESEARCH_ONLY=1 runs the look suites (a11y and browsers) without their play sites: no play
 * server starts and their play tests are left out, so a play site that does not start cannot stop
 * the checks of the studies' screens.
 */
export function researchOnly(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.E2E_RESEARCH_ONLY === '1';
}

/** What a server needs to be the play site on `port` (docs/PLAY.md section 5). */
export function playSiteEnv(port: number): Record<string, string> {
  return { SITE: 'play', PUBLIC_URL: `http://localhost:${port}` };
}

// ---------------------------------------------------------------- the play tables

export interface PlayGameRow {
  game_id: string;
  mode: 'solo' | 'friends';
  rules: string;
  preset: string | null;
  fill: string | null;
  lobby_id: string;
  people: number;
  computers: number;
  ended_early: string | null;
  pruned_at: number | null;
}

export interface PlaySeatRow {
  game_id: string;
  seat: number;
  visitor_id: string | null;
  kind: string | null;
}

/** Every play game the site recorded, oldest first. */
export function playGames(dataDir: string): PlayGameRow[] {
  return readDb(dataDir, (db) => db.prepare('SELECT p.* FROM play_games p JOIN games g ON g.id = p.game_id ORDER BY g.created_at, p.game_id').all() as PlayGameRow[]);
}

export function playSeats(dataDir: string, gameId: string): PlaySeatRow[] {
  return readDb(dataDir, (db) => db.prepare('SELECT * FROM play_seats WHERE game_id = ? ORDER BY seat').all(gameId) as PlaySeatRow[]);
}

/** The tables of a database, to tell a research database from a play one. */
export function tablesOf(dataDir: string): string[] {
  return readDb(dataDir, (db) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name));
}
