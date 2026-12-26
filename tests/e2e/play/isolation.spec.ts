// The play site beside a research server, from the same build (docs/PLAY.md, "The main choices" and
// section 6): play games never reach research data, counts or exports, the research server has no
// play pages or API, the play site has no studies, and a study runs to its completion code while a
// play game runs next to it.
import type { AdminOverview } from '@river/shared';
import { adminFetch, adminJson, csvRecords, downloadExport, exportRoot, filesIn } from '../support/admin.js';
import { gamesOf, readDb, sessionsOf } from '../support/db.js';
import { expectDone, intoGame } from '../support/journeys.js';
import { expectHeading, playToTheEnd } from '../support/screens.js';
import { openPlay, playToResult, startSolo, toReady } from '../support/play-screens.js';
import { playGames, tablesOf } from '../support/play-site.js';
import { expectNoPageErrors } from '../support/fixtures.js';
import { expect, expectCleanPages, test } from './fixtures.js';

const PLAY_TABLES = ['play_daily', 'play_games', 'play_seats', 'play_visitors'];

test('a study and a play game side by side: each server keeps only its own', async ({ site, people }) => {
  const research = await site.research();
  const play = await site.play();
  const participant = await people.add('participant');
  const visitor = await people.add('visitor');

  // Both at once: a study with computer players filling the group, and a game with computer players.
  await openPlay(visitor.page, play.url);
  await toReady(visitor.page);
  await startSolo(visitor.page);
  const [letter] = await intoGame(research, 'e2e-bots', [participant]);
  expect(letter).toBe('C');
  await Promise.all([
    playToTheEnd(participant.page).then(() => expectDone(participant, { title: 'Thank you', code: 'BOTSDONE', button: { label: 'Back to Prolific', host: 'app.prolific.com' } })),
    playToResult(visitor.page, 'solo'),
  ]);
  expectNoPageErrors([participant]);

  // The research database: no play table, no play study, condition or game.
  const researchTables = tablesOf(research.dataDir);
  for (const table of PLAY_TABLES) expect(researchTables, 'the research database has no play table').not.toContain(table);
  expect(readDb(research.dataDir, (db) => db.prepare("SELECT COUNT(*) AS n FROM studies WHERE id = 'play'").get()), 'no play study row').toEqual({ n: 0 });
  expect(readDb(research.dataDir, (db) => db.prepare("SELECT id FROM conditions WHERE id LIKE '%play%'").all()), 'no play condition row').toEqual([]);
  expect(readDb(research.dataDir, (db) => db.prepare('SELECT DISTINCT study_id AS s FROM games').all())).toEqual([{ s: 'e2e-bots' }]);
  expect(sessionsOf(research.dataDir, 'play')).toEqual([]);

  // The research admin pages and export: the study's own game only, no play card.
  const overview = await adminJson<AdminOverview>(research, '/api/admin/overview');
  expect(overview.studies.map((s) => s.id)).not.toContain('play');
  expect(overview.play ?? null).toBeNull();
  expect((await adminFetch(research, '/api/admin/play')).status).toBe(404);
  const bots = overview.studies.find((s) => s.id === 'e2e-bots')!;
  expect(bots.games).toMatchObject({ ended: 1 });
  const exported = exportRoot(await downloadExport(research, 'e2e-bots', false));
  expect(filesIn(exported).filter((f) => f.startsWith('play_')), 'a research export has no play files').toEqual([]);
  expect(csvRecords(`${exported}/games.csv`).map((g) => g.study_id ?? g.study)).not.toContain('play');
  expect(csvRecords(`${exported}/games.csv`)).toHaveLength(1);

  // The play database: the play study only, and no research session.
  expect(tablesOf(play.dataDir)).toEqual(expect.arrayContaining(PLAY_TABLES));
  expect(readDb(play.dataDir, (db) => db.prepare('SELECT DISTINCT study_id AS s FROM sessions').all())).toEqual([{ s: 'play' }]);
  expect(gamesOf(play.dataDir, 'e2e-bots')).toEqual([]);
  expect(playGames(play.dataDir)).toHaveLength(1);
  const playOverview = await adminJson<AdminOverview>(play, '/api/admin/overview');
  expect(playOverview.studies.map((s) => s.id)).toEqual(['play']);
  expect(playOverview.play?.games.today).toBeTruthy();
  const playExport = exportRoot(await downloadExport(play, 'play', false));
  expect(filesIn(playExport)).toEqual(expect.arrayContaining(['play_games.csv', 'play_seats.csv', 'games.csv', 'sessions.csv']));
  expect(csvRecords(`${playExport}/play_games.csv`).map((g) => g.mode)).toEqual(['solo']);
  expect(csvRecords(`${playExport}/play_seats.csv`)).toHaveLength(4);
  expectCleanPages([visitor]);
});

test('each server answers only its own pages and API', async ({ site, people }) => {
  const research = await site.research();
  const play = await site.play();
  const page = (await people.add('visitor')).page;

  // The research server: today's landing at /, no play API, no invite links.
  await page.goto(`${research.url}/`);
  await expectHeading(page, 'Online studies');
  const visit = await fetch(`${research.url}/api/play/visit`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-river-tab': 't' }, body: '{}' });
  expect(visit.status).toBe(404);
  expect(((await visit.json()) as { error: string }).error).toBe('not_found');
  expect((await fetch(`${research.url}/j/K7RW3F9M`)).status, 'an invite link is no page on the research server').toBe(404);

  // The play site: the play pages at / and /j/<code>, and no study at /s/.
  await openPlay(page, play.url);
  await openPlay(page, play.url, '/j/K7RW3F9M', 'Join a group');
  await page.goto(`${play.url}/s/local-test?PROLIFIC_PID=${'a'.repeat(24)}&STUDY_ID=${'b'.repeat(24)}&SESSION_ID=${'c'.repeat(24)}`);
  await expectHeading(page, 'There is no study here');
  const session = await fetch(`${play.url}/api/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-river-tab': 't' },
    body: JSON.stringify({ study: 'local-test', query: '?PROLIFIC_PID=x', device: { width: 1280, height: 800, mobile: false, pointer: 'fine' }, tab: 't' }),
  });
  expect(session.ok, 'the play site takes no study session').toBe(false);
  expect(sessionsOf(play.dataDir, 'local-test')).toEqual([]);
  // Its Content-Security-Policy names its own address.
  const landing = await fetch(`${play.url}/`);
  expect(landing.headers.get('content-security-policy') ?? '').toContain(`localhost:${site.playPort}`);
  // play.html is in the shared build folder, but only the play site serves it (docs/PLAY.md section 1).
  expect((await fetch(`${research.url}/play.html`)).status, 'the research server does not serve the play page').toBe(404);
  expectCleanPages(people.all);
});
