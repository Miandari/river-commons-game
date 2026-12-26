// When the play site has no room (docs/PLAY.md sections 1 and 7): the busy screen when the site's
// cap on games is reached, and when one network has its share; a Start in a lobby refused for the
// same reason; too many lobbies; and play paused by the owner in the admin pages. Refused calls
// show in Chromium as "Failed to load resource" console lines; the pages themselves must not throw.
import type { AdminOverview, AdminPlaySite } from '@river/shared';
import { adminJson, pauseStudy, resumeStudy } from '../support/admin.js';
import { button, expectHeading, playStarted } from '../support/screens.js';
import { createLobby, keepPlaying, leaveGameButton, openPlay, practiseAlone, pressStartGame, problemLine, SITE_NAME, startSolo, toReady } from '../support/play-screens.js';
import { playGames } from '../support/play-site.js';
import { expect, expectCleanPages, test } from './fixtures.js';

test('the busy screen when the site runs as many games as it may, and a game once one ends', async ({ site, people }) => {
  // Games of 2 minutes, so the first one still holds the site's only place however slow the machine.
  const server = await site.play({ limits: { games: 1 }, practiceSeconds: 5, longGames: true });
  const first = await people.add('first');
  const second = await people.add('second');
  await openPlay(first.page, server.url);
  await toReady(first.page);
  await startSolo(first.page);
  // The first game holds the place only while it is played: its player presses keys meanwhile.
  const stopPlaying = keepPlaying(first.page);

  await openPlay(second.page, server.url);
  await toReady(second.page);
  await button(second.page, 'Start the game').click();
  await expectHeading(second.page, 'Lots of games are running');
  await expect(second.page.getByText('A new game can start as soon as one ends. This usually takes a few minutes.')).toBeVisible();
  await expect(second.page).toHaveTitle(`Lots of games are running: ${SITE_NAME}`);
  // A game never begins by itself in a tab nobody may be watching: Try again is pressed by the person.
  await button(second.page, 'Try again').click();
  await expectHeading(second.page, 'Lots of games are running');
  await button(second.page, 'Practice meanwhile').click();
  await practiseAlone(second.page);
  await expectHeading(second.page, 'Ready to play');

  // A Start in a lobby is refused for the same reason, in the lobby's words.
  const third = await people.add('third');
  await openPlay(third.page, server.url);
  await createLobby(third.page);
  await pressStartGame(third.page);
  await expect(problemLine(third.page)).toHaveText('Many games are running, so this one cannot start yet. Try again in a minute.');

  const card = await adminJson<AdminPlaySite>(server, '/api/admin/play');
  expect(card.running).toMatchObject({ withPeople: 1, limitWithPeople: 1 });
  expect(card.refusing).not.toBeNull();
  expect(card.busyToday.site).toBeGreaterThanOrEqual(2);

  // The first game ends (its player leaves it): now there is room.
  await stopPlaying();
  await playStarted(first.page);
  await leaveGameButton(first.page).click();
  await expectHeading(first.page, /^You ate /);
  await startSolo(second.page);
  expect(playGames(server.dataDir).map((g) => g.mode)).toEqual(['solo', 'solo']);
  expectCleanPages(people.all);
});

test('the busy screen for one network that has its share of games', async ({ site, people }) => {
  const server = await site.play({ limits: { perAddress: { games: 1 } }, longGames: true });
  const first = await people.add('first');
  const second = await people.add('second');
  await openPlay(first.page, server.url);
  await toReady(first.page);
  await startSolo(first.page);
  await openPlay(second.page, server.url);
  await toReady(second.page);
  await button(second.page, 'Start the game').click();
  await expectHeading(second.page, 'Many games from your network');
  // The line under the title does not say the title again.
  await expect(second.page.getByText('A new one can start when one of them ends. This usually takes a few minutes.')).toBeVisible();
  await expect(button(second.page, 'Back to the start')).toBeVisible();
  await expect(button(second.page, 'Try again')).toBeVisible();
  await expect(button(second.page, 'Practice meanwhile')).toBeVisible();
  expect((await adminJson<AdminPlaySite>(server, '/api/admin/play')).busyToday.address).toBe(1);
  expectCleanPages(people.all);
});

test('too many groups open: Create says so where Make the group was pressed', async ({ site, people }) => {
  const server = await site.play({ limits: { lobbies: 1 } });
  const first = await people.add('first');
  const second = await people.add('second');
  await openPlay(first.page, server.url);
  await createLobby(first.page);
  await openPlay(second.page, server.url);
  await button(second.page, 'Play with friends').click();
  await button(second.page, 'Make the group').click();
  await expect(problemLine(second.page)).toHaveText('Many groups are open now. Try again in a few minutes.');
  await expectHeading(second.page, 'Play with friends');
  expect((await adminJson<AdminPlaySite>(server, '/api/admin/play')).busyToday.lobbies).toBe(1);
  expectCleanPages(people.all);
});

test('play paused in the admin pages: no new game, the calm screen, and a game once resumed', async ({ site, people }) => {
  const server = await site.play();
  const overview = await adminJson<AdminOverview>(server, '/api/admin/overview');
  expect(overview.studies.map((s) => s.id)).toEqual(['play']);
  expect(overview.play).toBeTruthy();
  const page = (await people.add('visitor')).page;
  await openPlay(page, server.url);
  await toReady(page);
  await pauseStudy(server, 'play');
  expect((await adminJson<AdminPlaySite>(server, '/api/admin/play')).paused).toBe(true);
  await button(page, 'Start the game').click();
  await expectHeading(page, 'Play is closed for now');
  await expect(page.getByText('Please come back later.')).toBeVisible();
  await resumeStudy(server, 'play');
  await button(page, 'Try again').click();
  await expectHeading(page, 'Ready to play');
  expect(await startSolo(page)).toBe('A');
  expectCleanPages(people.all);
});

test('the screen of play paused checks again by itself, and goes on once play opens again', async ({ site, people }) => {
  // docs/PLAY.md section 1: "checks again by itself every 30 seconds, as the paused study screen does".
  const server = await site.play();
  const page = (await people.add('visitor')).page;
  await openPlay(page, server.url);
  await toReady(page);
  await pauseStudy(server, 'play');
  await button(page, 'Start the game').click();
  await expectHeading(page, 'Play is closed for now');
  await resumeStudy(server, 'play');
  await expect(async () => {
    expect(((await page.locator('h1').textContent()) ?? '').trim(), 'the page has gone on by itself').not.toBe('Play is closed for now');
  }).toPass({ timeout: 45_000, intervals: [2000] });
  // Back where the person was; no game started by itself.
  await expectHeading(page, 'Ready to play');
  expect(playGames(server.dataDir)).toEqual([]);
  expectCleanPages(people.all);
});
