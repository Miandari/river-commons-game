// The play site as a site (docs/PLAY.md sections 5 to 7): what SITE changes and what it never
// touches on the research server, the databases that refuse each other, the pages each site
// serves, the play API's bodies, headers and errors, the admin card and the export.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ADMIN_PATHS, bearer, PLAY_PATHS, TAB_HEADER, type AdminOverview, type AdminPlaySite } from '@river/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';
import { Db, PLAY_DATABASE, RESEARCH_DATABASE, SITE_MARKS } from '../../src/db/index.js';
import { PLAY_SITE_MIGRATIONS } from '../../src/db/migrations/index.js';
import { exportStudy } from '../../src/export/index.js';
import { NO_PLAY_FILE, StartupError } from '../../src/server.js';
import { makeConfigDir, tempDir } from '../helpers/config.js';
import { CLIENT_INDEX_HTML, makeClientDir, startTestServer, TEST_ADMIN_TOKEN, type TestServer } from '../helpers/server.js';
import { eventually } from '../rooms/helpers.js';
import { PLAY_HTML, PlayBrowser, PREVIEW_PNG, playClientDir, playConfigDir, playDirs, startPlayServer, type PlayServer } from './helpers.js';

const admin = (url: string, path: string) => fetch(`${url}${path}`, { headers: { authorization: bearer(TEST_ADMIN_TOKEN) } });

describe('the research server', () => {
  let research: TestServer;
  beforeAll(async () => {
    // config/play is there, and broken: a research server never reads it.
    const config = makeConfigDir();
    const client = makeClientDir();
    writeFileSync(join(client, 'play.html'), PLAY_HTML);
    writeFileSync(join(client, 'play-preview.png'), PREVIEW_PNG);
    const play = playConfigDir();
    rmSync(join(config, 'play'), { recursive: true, force: true });
    const { cpSync } = await import('node:fs');
    cpSync(join(play, 'play'), join(config, 'play'), { recursive: true });
    writeFileSync(join(config, 'play', 'play.yaml'), 'rules: [this is: not valid');
    research = await startTestServer({ dirs: { config, data: tempDir('data'), client } });
  });
  afterAll(async () => {
    await research?.stop();
  });

  it('starts with a broken config/play/ and has no play table or play condition', () => {
    const sqlite = research.deps.db.sqlite;
    const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'play_*'").pluck().all();
    expect(tables).toEqual([]);
    expect(sqlite.prepare("SELECT COUNT(*) FROM conditions WHERE id LIKE 'play-%'").pluck().get()).toBe(0);
    expect(sqlite.prepare("SELECT COUNT(*) FROM studies WHERE id = 'play'").pluck().get()).toBe(0);
    expect(sqlite.prepare('SELECT COUNT(*) FROM migrations WHERE id >= 300').pluck().get()).toBe(0);
    expect(research.server.play).toBeNull();
  });

  it('answers not_found on /api/play and serves today\'s index.html on /', async () => {
    const visit = await fetch(`${research.url}${PLAY_PATHS.visit}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(visit.status).toBe(404);
    expect(await visit.json()).toMatchObject({ error: 'not_found' });
    expect(await (await fetch(`${research.url}/`)).text()).toBe(CLIENT_INDEX_HTML);
    expect((await fetch(`${research.url}/j/K7RW3F9M`)).status).toBe(404);
  });

  it('does not serve play.html or the play site\'s preview picture, however they are asked for', async () => {
    for (const path of ['/play.html', '/PLAY.html', '/pl%61y.html', '/assets/../play.html', '/./play.html', '/play-preview.png', '/PLAY-preview.png', '/play%2Dpreview.png', '/assets/../play-preview.png']) {
      const page = await fetch(`${research.url}${path}`);
      expect(page.status, path).toBe(404);
      expect(await page.text()).not.toContain('Clean Up');
    }
    expect((await fetch(`${research.url}/index.html`)).status).toBe(200);
  });

  it('has no play card in its admin pages', async () => {
    const overview = (await (await admin(research.url, ADMIN_PATHS.overview)).json()) as AdminOverview;
    expect(overview.play).toBeNull();
    expect((await admin(research.url, ADMIN_PATHS.play)).status).toBe(404);
  });
});

describe('environment and databases', () => {
  it('a play site refuses a bucket and backups', () => {
    expect(parseEnv({ SITE: 'play', GCS_BUCKET: 'river-data' })).toEqual({
      ok: false,
      problems: ['GCS_BUCKET: The play site makes no backups and uploads nothing: leave GCS_BUCKET empty and BACKUP_MINUTES at 0 for it.'],
    });
    expect(parseEnv({ SITE: 'play', BACKUP_MINUTES: '30' })).toMatchObject({ ok: false, problems: [expect.stringMatching(/^BACKUP_MINUTES: The play site makes no backups/)] });
    expect(parseEnv({ SITE: 'play' })).toMatchObject({ ok: true, env: { site: 'play', backupMinutes: 0 } });
    expect(parseEnv({})).toMatchObject({ ok: true, env: { site: 'research', backupMinutes: 30 } });
    expect(parseEnv({ SITE: 'games' })).toEqual({ ok: false, problems: ['SITE: must be research or play'] });
  });

  it('each server refuses the other\'s database, before anything is written', () => {
    const dir = mkdtempSync(join(tmpdir(), 'river-site-db-'));
    try {
      const research = join(dir, 'research.sqlite');
      const db = Db.open(research);
      db.sqlite.prepare("INSERT INTO studies (id, title, platform, config_json, config_hash, first_loaded_at, loaded_at) VALUES ('s', 't', 'lab', '{}', 'h', 1, 1)").run();
      db.sqlite.prepare("INSERT INTO conditions (id, label, map_id, settings_json, settings_hash, map_json, first_loaded_at, loaded_at) VALUES ('c', '', 'm', '{}', 'h', '{}', 1, 1)").run();
      db.sqlite
        .prepare(
          "INSERT INTO sessions (id, study_id, platform, participant_id, platform_ids_json, condition_id, step, step_at, tab, device_json, device_problems_json, created_at, updated_at) VALUES ('s-1', 's', 'lab', 'p', '{}', 'c', 'pre', 1, 't', '{}', '[]', 1, 1)",
        )
        .run();
      db.close();
      expect(() => Db.open(research, PLAY_SITE_MIGRATIONS)).toThrow(RESEARCH_DATABASE);
      const play = join(dir, 'play.sqlite');
      Db.open(play, PLAY_SITE_MIGRATIONS).close();
      expect(() => Db.open(play)).toThrow(PLAY_DATABASE);
      // Nothing was added to either by the refused open.
      const check = Db.open(research);
      expect(check.sqlite.prepare("SELECT COUNT(*) FROM sqlite_master WHERE name GLOB 'play_*'").pluck().get()).toBe(0);
      check.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a play server refuses a research database with no sessions yet, and a research server one that names study play', () => {
    const dir = mkdtempSync(join(tmpdir(), 'river-site-db-'));
    try {
      // From before the site marks: studies and conditions synced, no session.
      const research = join(dir, 'research.sqlite');
      const db = Db.open(research);
      db.sqlite.prepare("INSERT INTO studies (id, title, platform, config_json, config_hash, first_loaded_at, loaded_at) VALUES ('s', 't', 'lab', '{}', 'h', 1, 1)").run();
      db.sqlite.pragma('application_id = 0');
      db.close();
      expect(() => Db.open(research, PLAY_SITE_MIGRATIONS)).toThrow(RESEARCH_DATABASE);
      const check = Db.open(research);
      expect(check.sqlite.prepare('SELECT COUNT(*) FROM migrations WHERE id >= 300').pluck().get()).toBe(0);
      check.close();

      const play = join(dir, 'play.sqlite');
      const playDb = Db.open(play, PLAY_SITE_MIGRATIONS);
      playDb.sqlite.prepare("INSERT INTO studies (id, title, platform, config_json, config_hash, first_loaded_at, loaded_at) VALUES ('play', 'Play site', 'play', '{}', 'h', 1, 1)").run();
      playDb.sqlite.pragma('application_id = 0');
      playDb.sqlite.exec('DELETE FROM migrations WHERE id >= 300');
      playDb.close();
      expect(() => Db.open(play)).toThrow(PLAY_DATABASE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an empty folder opened by one site is refused by the other, also while the first has it open', () => {
    const dir = mkdtempSync(join(tmpdir(), 'river-site-db-'));
    try {
      const first = join(dir, 'a.sqlite');
      const research = Db.open(first);
      expect(() => Db.open(first, PLAY_SITE_MIGRATIONS)).toThrow(RESEARCH_DATABASE);
      research.close();
      expect(() => Db.open(first, PLAY_SITE_MIGRATIONS)).toThrow(RESEARCH_DATABASE);
      Db.open(first).close();

      const second = join(dir, 'b.sqlite');
      const play = Db.open(second, PLAY_SITE_MIGRATIONS);
      expect(() => Db.open(second)).toThrow(PLAY_DATABASE);
      play.close();
      expect(() => Db.open(second)).toThrow(PLAY_DATABASE);
      Db.open(second, PLAY_SITE_MIGRATIONS).close();
      expect(SITE_MARKS).toEqual({ research: 0x52435253, play: 0x52435053 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a play site will not start without config/play/play.yaml', async () => {
    const dirs = playDirs();
    rmSync(join(dirs.config, 'play', 'play.yaml'));
    const error = await startTestServer({ dirs, env: { SITE: 'play' } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StartupError);
    expect((error as StartupError).lines[0]).toBe(NO_PLAY_FILE);
    expect(NO_PLAY_FILE).toBe('SITE is play, but there is no config/play/play.yaml.');
    for (const dir of Object.values(dirs)) rmSync(dir, { recursive: true, force: true });
  });
});

describe('the play site', () => {
  let server: PlayServer;
  beforeAll(async () => {
    const dirs = { config: playConfigDir(), data: tempDir('play-data'), client: playClientDir() };
    // A play site starts with no study files at all.
    rmSync(join(dirs.config, 'studies'), { recursive: true, force: true });
    server = await startPlayServer({ dirs });
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('runs only its built-in study, with the play tables', () => {
    expect(server.deps.catalog.studyIds()).toEqual(['play']);
    const sqlite = server.deps.db.sqlite;
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'play_*' ORDER BY name").pluck().all()).toEqual([
      'play_daily',
      'play_games',
      'play_seats',
      'play_visitors',
    ]);
    expect(sqlite.prepare('SELECT id FROM conditions ORDER BY id').pluck().all()).toEqual(['play-health', 'play-long', 'play-points']);
    expect(server.log.some((l) => l.message.startsWith('Study link'))).toBe(false);
  });

  it('serves play.html for / and /j/<code>, with the play file\'s name and description in its head, and index.html for the admin pages', async () => {
    for (const path of ['/', '/j/K7RW3F9M', '/play.html']) {
      const page = await fetch(`${server.url}${path}`);
      expect(page.status, path).toBe(200);
      expect(page.headers.get('cache-control')).toBe('no-cache');
      expect(page.headers.get('content-type')).toMatch(/^text\/html/);
      const html = await page.text();
      expect(html).toContain('<title>Clean Up</title>');
      expect(html).toContain('<meta name="description" content="A short game in your browser: eat oranges in an orchard, and take trash out of the river so that they keep growing." />');
      expect(html).toContain('<meta property="og:title" content="Clean Up" />');
      expect(html).not.toContain('<!-- play-head -->');
      // No PUBLIC_URL here: a preview needs whole addresses, so the picture and the address are left out.
      expect(html).not.toContain('og:image"');
      expect(html).not.toContain('og:url');
      expect(html).toContain('<meta name="twitter:card" content="summary" />');
      expect(html).toContain('<div id="play"></div>');
    }
    for (const path of ['/admin', '/admin/games', '/s/pilot']) expect(await (await fetch(`${server.url}${path}`)).text()).toBe(CLIENT_INDEX_HTML);
  });

  it('serves the link preview picture, which other sites may show', async () => {
    const picture = await fetch(`${server.url}/play-preview.png`);
    expect(picture.status).toBe(200);
    expect(picture.headers.get('content-type')).toBe('image/png');
    expect(picture.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(Buffer.from(await picture.arrayBuffer())).toEqual(PREVIEW_PNG);
    // Everything else stays same-origin.
    expect((await fetch(`${server.url}/favicon.svg`)).headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('sends the site\'s name and the credit with the visit answer', async () => {
    const visit = await new PlayBrowser(server).visit();
    expect(visit.body.config.name).toBe('Clean Up');
    expect(visit.body.config.credit).toEqual({
      text: 'Clean Up was first made at DeepMind to study cooperation between AI agents. This version is for people, and its code is open.',
      link: { text: 'its code is open', url: 'https://github.com/Miandari/river-commons-game' },
    });
    expect(visit.body.config.notice.link).toEqual({ text: 'About this project', url: 'https://miandari.dev/#clean-up-game' });
  });

  it('answers with no-store, reads 4 kB bodies at most, and refuses what it cannot read', async () => {
    const browser = new PlayBrowser(server);
    const visit = await browser.visit();
    expect(visit.headers.get('cache-control')).toBe('no-store');
    const big = await browser.call('POST', PLAY_PATHS.join, { code: 'K7RW3F9M', name: 'x'.repeat(5000) });
    expect(big.status).toBe(413);
    expect(big.body).toMatchObject({ error: 'invalid' });
    const odd = await browser.call('POST', PLAY_PATHS.solo, { preset: 'mixed', rules: 'points', seats: 3 });
    expect(odd).toMatchObject({ status: 422, body: { error: 'invalid', message: 'The page sent something the server could not read. Please reload the page.' } });
    const unknown = await browser.call('POST', PLAY_PATHS.solo, { preset: 'crowd', rules: 'points' });
    expect(unknown).toMatchObject({ status: 422, body: { error: 'invalid' } });
    const noTab = await fetch(`${server.url}${PLAY_PATHS.solo}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ preset: 'mixed', rules: 'points' }) });
    expect(noTab.status).toBe(422);
    expect(((await noTab.json()) as { message: string }).message).toBe('The page did not say which tab it is open in. Please reload the page.');
    const noVisitor = await fetch(`${server.url}${PLAY_PATHS.place}`, { headers: { [TAB_HEADER]: 'tab-1' } });
    expect(noVisitor.status).toBe(401);
    expect(await noVisitor.json()).toMatchObject({ error: 'no_session', message: 'This page lost track of your game. Please reload the page.' });
  });

  it('asks a refused browser to wait (Retry-After) and says why', async () => {
    server.readings.set({ loopDelayMs: 500 });
    try {
      const browser = new PlayBrowser(server);
      await browser.visit();
      const refused = await browser.solo();
      expect(refused.status).toBe(503);
      expect(refused.headers.get('retry-after')).toBe('60');
      expect(refused.body).toMatchObject({ error: 'play_busy', busy: 'site', message: 'A new game can start as soon as one ends. This usually takes a few minutes.' });
      expect(browser.token).toBeNull();
    } finally {
      server.readings.set({ loopDelayMs: 0 });
    }
  });

  it('pausing play in the admin pages refuses new games with play_closed; resuming takes them again', async () => {
    expect((await fetch(`${server.url}${ADMIN_PATHS.pause('play')}`, { method: 'POST', headers: { authorization: bearer(TEST_ADMIN_TOKEN) } })).status).toBe(200);
    const browser = new PlayBrowser(server);
    expect((await browser.visit()).body.playClosed).toBe('paused');
    expect((await browser.solo()).body).toMatchObject({ error: 'play_closed', why: 'paused' });
    await fetch(`${server.url}${ADMIN_PATHS.resume('play')}`, { method: 'POST', headers: { authorization: bearer(TEST_ADMIN_TOKEN) } });
    expect((await browser.visit()).body.playClosed).toBeNull();
    expect((await browser.solo()).body.place.at).toBe('game');
  });

  it('shows the play card on its admin overview, with no name, address or code', async () => {
    const browser = new PlayBrowser(server, undefined, '203.0.113.77');
    await browser.visit();
    const made = await browser.create({ size: 2, rules: 'points', fill: 'eaters' });
    const code = made.body.place.at === 'lobby' ? made.body.place.code : '';
    // A lobby counts once someone has joined its room.
    const lobby = await browser.lobby();
    await lobby.inbox.first('lobby');
    const card = (await (await admin(server.url, ADMIN_PATHS.play)).json()) as AdminPlaySite;
    expect(card).toMatchObject({
      accepting: true,
      paused: false,
      lobbies: { open: 1, limit: 500 },
      refusing: null,
      loopDelay: { limitMs: 40 },
      disk: { minFreeMegabytes: 5000 },
      data: { keepDays: 30, keepGames: 3000 },
    });
    expect(card.running.limitWithPeople).toBe(10);
    expect(card.games.today.solo).toBeGreaterThanOrEqual(0);
    const overview = (await (await admin(server.url, ADMIN_PATHS.overview)).json()) as AdminOverview;
    expect(overview.play).toMatchObject({ lobbies: { open: 1 } });
    expect(overview.studies.map((s) => s.id)).toEqual(['play']);
    const text = JSON.stringify([card, overview]);
    expect(text).not.toContain(code);
    expect(text).not.toContain('203.0.113.77');
    await lobby.room.leave();
    await browser.leave();
  });

  it('logs a throwing lobby hook and stays up', async () => {
    const play = server.server.play!;
    const message = play.message.bind(play);
    play.message = () => {
      throw new Error('a lobby message broke');
    };
    try {
      const browser = new PlayBrowser(server);
      await browser.visit();
      await browser.create();
      const lobby = await browser.lobby();
      lobby.room.send('ready', { ready: true });
      await eventually(() => server.log.some((l) => l.level === 'error' && l.message.includes('onMessage failed')) || undefined);
      expect((await fetch(`${server.url}/api/health`)).status).toBe(200);
      expect(lobby.room.connection.isOpen).toBe(true);
      await lobby.room.leave();
      await browser.leave();
    } finally {
      play.message = message;
    }
  });

  it('exports study play with its two play files', async () => {
    const browser = new PlayBrowser(server);
    await browser.visit();
    const solo = await browser.solo('fixers', 'points');
    if (solo.body.place.at !== 'game') throw new Error('no game');
    const gameId = solo.body.place.game.gameId;
    await eventually(() => server.deps.db.games.get(gameId)?.status === 'ended' || undefined, 30_000, 100);
    const dir = mkdtempSync(join(tmpdir(), 'river-play-export-'));
    try {
      const manifest = await exportStudy(server.deps.db.sqlite, 'play', dir, { includePrivate: false });
      expect(manifest.files['play_games.csv']).toBeGreaterThanOrEqual(1);
      const games = readFileSync(join(dir, 'play_games.csv'), 'utf8');
      expect(games.split('\n')[0]).toBe('game_id,mode,rules,preset,fill,lobby_id,people,computers,ended_early,pruned_at');
      expect(games).toContain(`${gameId},solo,points,fixers,`);
      const seats = readFileSync(join(dir, 'play_seats.csv'), 'utf8');
      expect(seats.split('\n')[0]).toBe('game_id,seat,visitor_id,kind');
      expect(seats).toContain(`${gameId},2,,fixer`);
      expect(readdirSync(dir)).not.toContain('private');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
