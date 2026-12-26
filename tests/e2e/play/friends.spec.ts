// Playing with friends (docs/PLAY.md section 1, "Friends", and section 5, the lobby): three browsers
// through a whole evening (make the group, the invite link, a code typed on the first page, names,
// ready, Start with a computer player in the empty place, the game with names, the results, play
// again together); a refresh and a second tab in the lobby and in a game; the creator leaving;
// joining while a game runs; codes that are wrong, unknown, full, removed or closed. The friends'
// lobby is a "group" in the pages' words; a "game" is only the match.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { formatCode } from '@river/shared';
import type { Page } from '@playwright/test';
import { readDb } from '../support/db.js';
import { button, expectHeading, joinedGame, playFor, playStarted } from '../support/screens.js';
import {
  codeField,
  createLobby,
  expectLobby,
  expectTitleFollows,
  hudNames,
  joinByLink,
  leaveGameButton,
  lobbyPlaces,
  openPlay,
  playToResult,
  pressReady,
  pressStartGame,
  problemLine,
  readyButton,
  resultEntries,
  saveName,
  SITE_NAME,
  startButton,
  typeCode,
  walkAbout,
} from '../support/play-screens.js';
import { playGames, playSeats } from '../support/play-site.js';
import { expect, expectCleanPages, test } from './fixtures.js';

const CLIPBOARD = { permissions: ['clipboard-read', 'clipboard-write'] };

/** The code as someone might type it from a message: small letters, a dash and spaces. */
const typedLoosely = (code: string) => ` ${code.slice(0, 4).toLowerCase()} - ${code.slice(4).toLowerCase()} `;

/** The polite live region of the lobby, which says what changed. */
const said = (page: Page) => page.locator('main p[role="status"][aria-live="polite"]').first();

test('three friends: create, invite by link and by code, names, Start with a computer player, results, play again together', async ({ site, people }) => {
  const server = await site.play();
  const kim = await people.add('Kim', { context: CLIPBOARD });
  const sam = await people.add('Sam');
  const lee = await people.add('Lee');

  // Kim makes a group for 4 with the default rules and computer players in the empty places.
  await openPlay(kim.page, server.url);
  const code = await createLobby(kim.page);
  await expectHeading(kim.page, 'Waiting for friends');
  await expectTitleFollows(kim.page);
  await expect(kim.page.locator('.play-link')).toHaveText(`${server.url}/j/${code}`);
  await expect(kim.page.getByText(`Code: ${code.split('').join(' ')}`)).toBeAttached();
  await expect(kim.page.getByText('4 players. Points. Empty places get computer players: People-like.')).toBeVisible();
  await button(kim.page, 'Copy the link').click();
  await expect(kim.page.getByText('The link is copied.')).toBeVisible();
  expect(await kim.page.evaluate('navigator.clipboard.readText()')).toBe(`${server.url}/j/${code}`);
  await saveName(kim.page, 'Kimora');
  // Computer players take the empty places, so the count says both, as the rows do.
  await expect(kim.page.getByRole('heading', { name: /^Players, 1\sperson and 3\scomputer players$/ })).toBeVisible();

  // Sam opens the invite link: the page joins nothing until Join the group.
  await openPlay(sam.page, server.url, `/j/${code}`, 'Join a group');
  await expectTitleFollows(sam.page);
  await expect(sam.page.getByText(`You have the code of a group: ${formatCode(code)}.`, { exact: true })).toBeVisible();
  await expect(button(sam.page, 'Make your own group instead')).toBeVisible();
  await expect(kim.page.getByRole('heading', { name: /^Players, 1\sperson and 3\scomputer players$/ }), 'opening the link joins nothing').toBeVisible();
  await sam.page.getByLabel('Your name').fill('Samwise');
  await button(sam.page, 'Join the group').click();
  await expectLobby(sam.page);
  await expect(sam.page, 'the link is taken out of the address once joined').toHaveURL(`${server.url}/`);
  await expect(said(kim.page)).toHaveText('Samwise joined.');

  // Lee types the code on the first page, as read out over the phone, into the field named "Group code".
  await openPlay(lee.page, server.url);
  await expect(lee.page.getByText('Have a code from a friend?', { exact: true })).toBeVisible();
  await expect(codeField(lee.page)).toBeVisible();
  await typeCode(lee.page, typedLoosely(code));
  await expectLobby(lee.page);
  await saveName(lee.page, 'Leeloo');
  await expect(kim.page.getByRole('heading', { name: /^Players, 3\speople and 1\scomputer player$/ })).toBeVisible();
  await expect.poll(() => lobbyPlaces(kim.page)).toEqual([
    'A: Kimora (you), starts the games',
    'B: Samwise, not ready yet',
    'C: Leeloo, not ready yet',
    'D: Computer player: People-like',
  ]);
  await expect.poll(() => lobbyPlaces(sam.page)).toEqual(['A: Kimora, starts the games', 'B: Samwise (you), not ready yet', 'C: Leeloo, not ready yet', 'D: Computer player: People-like']);
  await expect(sam.page.getByText('Kimora starts the game when everyone is ready.')).toBeVisible();
  await expect(kim.page.getByText(/^Samwise and Leeloo are not ready yet\. Start leaves out players who are not ready; they can play the next game\.$/)).toBeVisible();

  await pressReady(sam.page);
  await expect(sam.page.getByText('You are ready. The game starts when Kimora presses Start.')).toBeVisible();
  await pressReady(lee.page);
  await expect(said(kim.page)).toHaveText('Leeloo is ready.');
  await expect.poll(() => lobbyPlaces(kim.page)).toEqual(['A: Kimora (you), starts the games', 'B: Samwise, ready', 'C: Leeloo, ready', 'D: Computer player: People-like']);

  // Kim starts: the three of them and a computer player in the fourth place.
  await pressStartGame(kim.page);
  const letters = await Promise.all([kim, sam, lee].map((p) => joinedGame(p.page, 45_000)));
  expect(letters).toEqual(['A', 'B', 'C']);
  await playStarted(kim.page);
  await expect.poll(() => hudNames(kim.page), { message: 'the names show in the bar, from the game\'s players' }).toEqual(['Samwise', 'Leeloo']);
  await expect.poll(() => hudNames(sam.page)).toEqual(['Kimora', 'Leeloo']);
  await expect(kim.page.locator('.rc-hud .rc-chip-note')).toHaveText(['(computer)']);
  // A refresh in the game keeps the seat and the names.
  await lee.page.reload();
  expect(await joinedGame(lee.page)).toBe('C');
  await expect.poll(() => hudNames(lee.page)).toEqual(['Kimora', 'Samwise']);

  await Promise.all([kim, sam, lee].map((p) => playToResult(p.page, 'friends')));
  const entries = await resultEntries(kim.page);
  expect(entries.map((e) => e.title)).toEqual(['A, you', 'B, Samwise', 'C, Leeloo', 'D, People-like']);
  expect(entries[3]!.about).toBe('Goes to the river and leaves it at random, as often as people did in a 2023 study.');
  expect((await resultEntries(sam.page)).map((e) => e.title)).toEqual(['A, Kimora', 'B, you', 'C, Leeloo', 'D, People-like']);
  await expect(kim.page.locator('main .lead').first()).toHaveText(/^Your group ate .+ in 20\sseconds\.$/);

  // Play again together: back to the lobby, the others marked ready; the last game is shown there.
  for (const p of [sam, lee, kim]) await button(p.page, 'Play again together').click();
  for (const p of [kim, sam, lee]) await expectLobby(p.page);
  await expect(kim.page.getByRole('heading', { name: 'Last game' })).toBeVisible();
  await expect(readyButton(sam.page)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => lobbyPlaces(kim.page)).toEqual(['A: Kimora (you), starts the games', 'B: Samwise, ready', 'C: Leeloo, ready', 'D: Computer player: People-like']);
  await pressStartGame(kim.page);
  expect(await Promise.all([kim, sam, lee].map((p) => joinedGame(p.page, 45_000)))).toEqual(['A', 'B', 'C']);
  await Promise.all([kim, sam, lee].map((p) => playToResult(p.page, 'friends')));

  // What was saved: two games of one lobby, three people and the computer player, and no name anywhere.
  const games = playGames(server.dataDir);
  expect(games.map((g) => [g.mode, g.rules, g.fill, g.people, g.computers])).toEqual([
    ['friends', 'points', 'people_like', 3, 1],
    ['friends', 'points', 'people_like', 3, 1],
  ]);
  expect(games[1]!.lobby_id).toBe(games[0]!.lobby_id);
  expect(games[0]!.lobby_id).not.toContain(code);
  const seats = playSeats(server.dataDir, games[0]!.game_id);
  expect(seats.map((s) => s.kind)).toEqual([null, null, null, 'people_like']);
  expect(new Set(seats.slice(0, 3).map((s) => s.visitor_id)).size).toBe(3);
  expectNoNames(server.dataDir, server.logs, ['Kimora', 'Samwise', 'Leeloo']);
  expectCleanPages(people.all);
});

test('a refresh and a second tab, in the lobby and in a game', async ({ site, people }) => {
  const server = await site.play();
  const a = await people.add('A');
  const b = await people.add('B');
  await openPlay(a.page, server.url);
  const code = await createLobby(a.page, { size: 2, fill: null });
  await expect(a.page.getByText('2 players. Points. Empty places stay empty.')).toBeVisible();
  await joinByLink(b.page, server.url, code, 'Bo');
  await expectHeading(a.page, 'Everyone is here');

  // In the lobby: a refresh comes back to the same place, with the name.
  await b.page.reload();
  await expectHeading(b.page, 'Everyone is here');
  await expect.poll(() => lobbyPlaces(b.page)).toEqual(['A: Player A, starts the games', 'B: Bo (you), not ready yet']);
  // A second tab says so and moves the lobby only when asked; the first tab then says so.
  b.link = `${server.url}/`;
  const bFirst = await b.openSecondTab();
  // A group is not a game ("game" is only the match): the screen names what the other tab has.
  await expectHeading(b.page, 'Your group is open in another tab');
  await expectHeading(bFirst, 'Everyone is here');
  await button(b.page, 'Play here instead').click();
  await expectHeading(b.page, 'Everyone is here');
  await expectHeading(bFirst, 'Your group is open in another tab', 20_000);
  await expect.poll(() => lobbyPlaces(a.page), { message: 'B is here, not away' }).toEqual(['A: Player A (you), starts the games', 'B: Bo, not ready yet']);

  await pressReady(b.page);
  await pressStartGame(a.page);
  expect(await joinedGame(a.page, 45_000)).toBe('A');
  expect(await joinedGame(b.page, 45_000)).toBe('B');
  await playStarted(a.page);
  await expect(a.page.locator('.rc-hud .rc-chip'), 'a game of two, without computer players').toHaveCount(1);

  // In the game: a refresh, then a second tab that takes over when asked.
  await a.page.reload();
  expect(await joinedGame(a.page)).toBe('A');
  await expect.poll(() => hudNames(a.page)).toEqual(['Bo']);
  a.link = `${server.url}/`;
  const aFirst = await a.openSecondTab();
  await expectHeading(a.page, 'The game is open in another tab');
  await button(a.page, 'Play here instead').click();
  expect(await joinedGame(a.page)).toBe('A');
  await expectHeading(aFirst, 'The game is open in another tab', 20_000);
  await walkAbout(a.page);
  await Promise.all([playToResult(a.page, 'friends'), playToResult(b.page, 'friends')]);
  expect((await resultEntries(a.page)).map((e) => e.title)).toEqual(['A, you', 'B, Bo']);
  expect(playGames(server.dataDir).map((g) => [g.people, g.computers, g.fill])).toEqual([[2, 0, null]]);
  expectCleanPages(people.all);
});

test('the creator leaves: the next one starts the games, and "Join it again" brings them back', async ({ site, people }) => {
  const server = await site.play();
  const kim = await people.add('Kim');
  const sam = await people.add('Sam');
  const lee = await people.add('Lee');
  await openPlay(kim.page, server.url);
  const code = await createLobby(kim.page, { size: 3, fill: 'Helpers' });
  await saveName(kim.page, 'Kimora');
  await joinByLink(sam.page, server.url, code, 'Samwise');
  await joinByLink(lee.page, server.url, code, 'Leeloo');
  await expect(lee.page.getByText('Kimora starts the game when everyone is ready.')).toBeVisible();

  await button(kim.page, 'Leave this group').click();
  await expectHeading(kim.page, SITE_NAME);
  await expect(kim.page.getByText(`You left the group ${formatCode(code)}.`)).toBeVisible();
  // Samwise has been there longest: he starts the games now, and is told so.
  await expect(said(sam.page)).toContainText('Kimora left. You now start the games.');
  await expect(startButton(sam.page)).toBeVisible();
  await expect(said(lee.page)).toContainText('Kimora left. Samwise now starts the games.');
  await expect(lee.page.getByText('Samwise starts the game when everyone is ready.')).toBeVisible();
  await expect.poll(() => lobbyPlaces(lee.page)).toEqual(['A: Samwise, starts the games', 'B: Leeloo (you), not ready yet', 'C: Computer player: Helper']);

  // The undo: Kim joins again, at the end, with her name kept in this browser.
  await button(kim.page, 'Join it again').click();
  await expectLobby(kim.page);
  await expect.poll(() => lobbyPlaces(sam.page)).toEqual(['A: Samwise (you), starts the games', 'B: Leeloo, not ready yet', 'C: Kimora, not ready yet']);
  await expect(readyButton(kim.page)).toBeVisible();

  // The new creator starts a game with whoever is ready.
  await pressReady(lee.page);
  await pressStartGame(sam.page);
  expect(await joinedGame(sam.page, 45_000)).toBe('A');
  expect(await joinedGame(lee.page, 45_000)).toBe('B');
  await expectHeading(kim.page, 'A game is under way');
  const games = playGames(server.dataDir);
  expect(games.map((g) => [g.people, g.computers])).toEqual([[2, 1]]);
  expect(playSeats(server.dataDir, games[0]!.game_id).map((s) => s.kind)).toEqual([null, null, 'helper']);
  expectCleanPages(people.all);
});

test('joining while a game runs: the newcomer waits, sees the last game, and plays the next one', async ({ site, people }) => {
  const server = await site.play();
  const a = await people.add('A');
  const b = await people.add('B');
  const c = await people.add('C');
  await openPlay(a.page, server.url);
  const code = await createLobby(a.page, { size: 3, fill: 'Only eaters' });
  await joinByLink(b.page, server.url, code);
  await pressReady(b.page);
  await pressStartGame(a.page);
  await Promise.all([joinedGame(a.page, 45_000), joinedGame(b.page, 45_000)]);

  // Right away, while the 20-second game runs.
  await joinByLink(c.page, server.url, code, 'Cleo');
  await expectHeading(c.page, 'A game is under way');
  await expect(button(c.page, 'How to play')).toBeVisible();
  // Everyone else's game goes on; Leave the game in a game with friends goes back to the lobby.
  await playFor(b.page, 2000);
  await leaveGameButton(b.page).click();
  await expectHeading(b.page, 'A game is under way');
  await playToResult(a.page, 'friends');

  // The game is over: the newcomer sees it in the lobby's Last game.
  await expectHeading(c.page, /^(Waiting for friends|Everyone is here)$/, 45_000);
  await expect(c.page.getByRole('heading', { name: 'Last game' })).toBeVisible();
  await expect(c.page.getByRole('list', { name: 'Players' }).locator('li')).toHaveCount(3);
  await button(a.page, 'Play again together').click();
  await expectLobby(a.page);
  await pressReady(b.page);
  await pressReady(c.page);
  await pressStartGame(a.page);
  expect(await Promise.all([a, b, c].map((p) => joinedGame(p.page, 45_000)))).toEqual(['A', 'B', 'C']);
  const games = playGames(server.dataDir);
  expect(games.map((g) => [g.people, g.computers])).toEqual([
    [2, 1],
    [3, 0],
  ]);
  expectCleanPages(people.all);
});

test('codes that do not work: not a code, unknown, full, removed and let back, and a group that closed', async ({ site, people }) => {
  const server = await site.play();
  const a = await people.add('A');
  const b = await people.add('B');
  const c = await people.add('C');
  await openPlay(c.page, server.url);

  // Not a code: said at once, without asking the server.
  await typeCode(c.page, 'HELLO');
  await expect(problemLine(c.page)).toHaveText('A code has 8 characters: the numbers 2 to 9 and the letters F, K, M, R, T, W and Y.');
  await openPlay(c.page, server.url, '/j/HELLO1');
  await expect(problemLine(c.page)).toHaveText('A code has 8 characters: the numbers 2 to 9 and the letters F, K, M, R, T, W and Y.');
  await expect(c.page).toHaveURL(`${server.url}/`);
  // A code no group has.
  await typeCode(c.page, '2222 3333');
  await expect(problemLine(c.page)).toHaveText('There is no open group with this code. Check the code, or ask for a new one.');

  // A full group: two places, two people.
  await openPlay(a.page, server.url);
  const code = await createLobby(a.page, { size: 2, fill: null });
  await joinByLink(b.page, server.url, code, 'Bo');
  await typeCode(c.page, code);
  await expect(problemLine(c.page)).toHaveText('This group is full. Ask the person who made it to make a new one, or make your own.');

  // The creator takes Bo out; Bo cannot join again until the creator lets them.
  await button(a.page, 'Remove Bo').click();
  await expectHeading(b.page, SITE_NAME);
  await expect(b.page.getByText(`The person who made the group ${formatCode(code)} took you out of it.`)).toBeVisible();
  await expect(a.page.getByText('Bo was removed. They cannot join again with the code.')).toBeVisible();
  await typeCode(b.page, code);
  await expect(problemLine(b.page)).toHaveText('The person who made this group took you out of it.');
  await button(a.page, 'Let them join again').click();
  await expect(a.page.getByText('Bo was removed. They cannot join again with the code.')).toHaveCount(0);
  await expect(button(a.page, 'Let them join again')).toHaveCount(0);
  await typeCode(b.page, code);
  await expectLobby(b.page);
  await expectHeading(a.page, 'Everyone is here');

  // Everyone leaves: the group closes and its code works no more.
  await button(b.page, 'Leave this group').click();
  await expectHeading(b.page, SITE_NAME);
  await button(a.page, 'Leave this group').click();
  await expectHeading(a.page, SITE_NAME);
  await expect(a.page.getByText(`You left the group ${formatCode(code)}.`)).toHaveCount(0);
  await openPlay(c.page, server.url);
  await typeCode(c.page, code);
  await expect(problemLine(c.page)).toHaveText('There is no open group with this code. Check the code, or ask for a new one.');
  // Nobody who only tried codes became a visitor.
  expect(readDb(server.dataDir, (db) => (db.prepare('SELECT COUNT(*) AS n FROM play_visitors').get() as { n: number }).n)).toBe(2);
  expectCleanPages(people.all);
});

test('a group nobody starts a game in closes after its idle time, and its code is gone', async ({ site, people }) => {
  test.setTimeout(240_000);
  const server = await site.play({ limits: { lobbyIdleMinutes: 1 } });
  const a = await people.add('A');
  const b = await people.add('B');
  const c = await people.add('C');
  await openPlay(a.page, server.url);
  const code = await createLobby(a.page);
  await joinByLink(b.page, server.url, code);
  const closed = `The group ${formatCode(code)} closed because nobody started a game for 1\u00a0minute.`;
  for (const p of [a, b]) {
    await expectHeading(p.page, SITE_NAME, 100_000);
    await expect(p.page.locator('.play-note')).toHaveText(closed.replace('\u00a0', ' '));
  }
  // A refresh still says it (the words are kept in the tab).
  await a.page.reload();
  await expect(a.page.locator('.play-note')).toContainText('closed because nobody started a game');
  await openPlay(c.page, server.url);
  await typeCode(c.page, code);
  await expect(problemLine(c.page)).toHaveText('There is no open group with this code. Check the code, or ask for a new one.');
  expectCleanPages(people.all);
});

/** No name typed in a lobby is in the database or the server's log (docs/PLAY.md section 4). */
function expectNoNames(dataDir: string, logs: readonly string[], names: readonly string[]): void {
  const found = readDb(dataDir, (db) => {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name);
    const hits: string[] = [];
    for (const table of tables) {
      for (const row of db.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>) {
        const text = JSON.stringify(row);
        for (const name of names) if (text.includes(name)) hits.push(`${table}: ${name}`);
      }
    }
    return hits;
  });
  expect(found, 'names in the database').toEqual([]);
  expect(logs.filter((line) => names.some((n) => line.includes(n))), 'names in the server log').toEqual([]);
  const archive = join(dataDir, 'archive');
  const bundles = existsSync(archive) ? readdirSync(archive, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()) : [];
  for (const file of bundles) {
    const raw = readFileSync(join(file.parentPath, file.name));
    const text = (file.name.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8');
    for (const name of names) expect(text.includes(name), `${name} in the archive file ${file.name}`).toBe(false);
  }
}
