// SPEC 9 (Admin API) and 11 (Admin pages): sign in, the overview with a live queue and a live
// game, the live view of the game, the export download from the page, and a wrong token refused.
import { join } from 'node:path';
import { adminFetch, csvRecords, csvRows, exportRoot, filesIn, unpackExport } from '../support/admin.js';
import { signIn, studyCard } from '../support/admin-pages.js';
import { gameOf, sessionOf } from '../support/db.js';
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import { intoGame } from '../support/journeys.js';
import { answerAfter, expectHeading, expectWaiting, playStarted, playToTheEnd } from '../support/screens.js';

const STUDY = 'e2e-pair';

const EXPORT_FILES = [
  `events_${STUDY}.csv.gz`,
  `events_full_${STUDY}.csv.gz`,
  `positions_${STUDY}.csv.gz`,
  'games.csv',
  'rounds.csv',
  'players.csv',
  'player_rounds.csv',
  'sessions.csv',
  'answers.csv',
  'quiz_attempts.csv',
  'practice.csv',
  'instruction_pages.csv',
  'connections.csv',
  `settings/${STUDY}.json`,
  `settings/study-${STUDY}@<hash>.json`,
  'export.json',
];
const PRIVATE_FILES = ['private/id_map.csv', 'private/answers_text.csv', 'private/bonus_detail.csv', 'private/prolific_bonus.csv'];

/** The export's files, with the study file's version (named by its hash, not known here) as <hash>. */
function exportFiles(root: string): string[] {
  const version = new RegExp(`^settings/study-${STUDY}@[0-9a-f]+\\.json$`);
  return filesIn(root)
    .map((file) => (version.test(file) ? `settings/study-${STUDY}@<hash>.json` : file))
    .sort();
}

test('admin: sign in, see the live queue and game, watch it, download the export; a wrong token is refused', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  const b = await people.add('B');
  const c = await people.add('C');
  await intoGame(server, STUDY, [a, b]);
  await Promise.all([playStarted(a.page), playStarted(b.page)]);
  // A and B play to the end while the researcher looks; C waits alone.
  const playing = Promise.all(
    [a, b].map(async (person) => {
      await playToTheEnd(person.page);
      await answerAfter(person.page);
      await expectHeading(person.page, 'Thank you');
    }),
  );
  await c.open(server, STUDY);
  await expectWaiting(c.page);
  const gameId = sessionOf(server.dataDir, STUDY, a.participantId)!.game_id!;

  // A wrong token: the page says so, and the API answers 401 not_admin.
  const researcher = await people.add('researcher', { ids: {} });
  await signIn(researcher.page, server, 'not-the-admin-token-000');
  await expect(researcher.page.getByRole('alert')).toHaveText('The server did not accept this token. Please check it and try again.');
  const refused = await adminFetch(server, '/api/admin/overview', {}, 'not-the-admin-token-000');
  expect(refused.status).toBe(401);
  expect(await refused.json()).toMatchObject({ error: 'not_admin' });
  expect((await fetch(`${server.url}/api/admin/overview`)).status).toBe(401);

  // The right token: the overview shows the game and the queue.
  await signIn(researcher.page, server);
  const page = researcher.page;
  await expect(page.locator('#admin-live-title')).toHaveText('1 game running');
  await expect(page.locator('.admin-card-title', { hasText: gameId })).toBeVisible();
  await expect(page.locator('#admin-queues-title')).toHaveText('1 person waiting');
  const queue = page.locator('section[aria-labelledby="admin-queues-title"] .admin-card').filter({ hasText: `${STUDY}, e2e-pair` });
  await expect(queue.locator('.admin-card-state')).toHaveText('1 of 2 here');
  await expect(queue.getByText('Connected')).toBeVisible();

  // The live view: the field is drawn and moves; the tick goes up.
  await page.locator('.admin-card-title', { hasText: gameId }).click();
  const field = page.locator('.admin-watch-field canvas');
  await expect(field).toBeVisible({ timeout: 20_000 });
  const tickLine = page.locator('.admin-watch-tick');
  await expect(tickLine).toHaveText(/^Tick \d+/, { timeout: 20_000 });
  const firstTick = Number(/Tick ([\d,]+)/.exec((await tickLine.textContent())!)![1]!.replace(/,/g, ''));
  const firstFrame = await field.screenshot();
  await expect
    .poll(async () => Number(/Tick ([\d,]+)/.exec((await tickLine.textContent()) ?? '')?.[1]?.replace(/,/g, '') ?? 0), { timeout: 10_000 })
    .toBeGreaterThan(firstTick + 10);
  const laterFrame = await field.screenshot();
  // A drawn field is not one flat colour (that would compress to almost nothing), and it changes as players move.
  expect(firstFrame.length).toBeGreaterThan(5000);
  expect(laterFrame.equals(firstFrame)).toBe(false);

  await playing;
  await expect.poll(() => gameOf(server.dataDir, gameId)?.status, { timeout: 30_000 }).toBe('ended');

  // The export from the overview, without and then with the private files.
  await page.goto(`${server.url}/admin`);
  await expect(page.locator('h1')).toHaveText('Overview');
  const card = studyCard(page, STUDY);
  const download = async (label: string, suffix: string): Promise<string> => {
    const [file] = await Promise.all([page.waitForEvent('download'), card.getByRole('button', { name: label, exact: true }).click()]);
    expect(file.suggestedFilename()).toMatch(new RegExp(`^river-${STUDY}-\\d{8}-\\d{4}${suffix}\\.tar\\.gz$`));
    const root = exportRoot(unpackExport((await file.path())!));
    await expect(card.getByText(/^Saved river-/)).toBeVisible();
    return root;
  };
  const plain = await download('Download data', '');
  expect(exportFiles(plain)).toEqual([...EXPORT_FILES].sort());
  expect(csvRows(join(plain, `events_${STUDY}.csv.gz`))[0]).toEqual(['game_id', 't', 'player_id', 'event', 'x', 'y', 'value']);
  const games = csvRecords(join(plain, 'games.csv'));
  expect(games.map((g) => [g.game_id, g.status, g.end_reason, g.humans])).toEqual([[gameId, 'ended', 'time', '2']]);
  const sessions = csvRecords(join(plain, 'sessions.csv'));
  expect(sessions.map((s) => s.outcome || s.step).sort()).toEqual(['completed', 'completed', 'waiting'].sort());
  for (const person of [a, b, c]) expect(JSON.stringify(sessions)).not.toContain(person.participantId);

  const withPrivate = await download('Download with private files', '-private');
  expect(exportFiles(withPrivate)).toEqual([...EXPORT_FILES, ...PRIVATE_FILES].sort());
  const idMap = csvRecords(join(withPrivate, 'private', 'id_map.csv'));
  expect(idMap.map((r) => r.participant_id).sort()).toEqual([a, b, c].map((p) => p.participantId).sort());

  expectNoPageErrors([a, b, c, researcher]);
});

test('admin: ten wrong tokens shut the address out, even with the right token', async ({ servers, people }) => {
  const server = await servers.start();
  for (let i = 0; i < 10; i++) {
    const response = await adminFetch(server, '/api/admin/overview', {}, `wrong-token-number-${i}-0000`);
    expect(response.status).toBe(401);
  }
  const locked = await adminFetch(server, '/api/admin/overview');
  expect(locked.status).toBe(429);
  expect(locked.headers.get('retry-after')).toMatch(/^\d+$/);
  expect(await locked.json()).toMatchObject({ error: 'too_many_requests', message: 'Too many wrong admin tokens came from this address. Please wait 15 minutes and try again.' });

  // The sign-in page says the same in plain words.
  const researcher = await people.add('researcher', { ids: {} });
  await signIn(researcher.page, server, 'e2e-admin-token-0123456789-not');
  await expect(researcher.page.getByRole('alert')).toHaveText('Too many wrong admin tokens came from this address. Please wait 15 minutes and try again.');
  expectNoPageErrors([researcher]);
});
