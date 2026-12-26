// A restart of the play site, as a deploy does it (docs/PLAY.md section 5, "At shutdown"): a game
// under way plays to its end, a lobby with no game closes at once with the site's words, a new game
// is refused with "The game is being updated"; once the new server is up the result of the game
// that finished is there (rebuilt from the database), and the refused page goes on by itself, as it
// says it will.
import { button, expectHeading, playStarted, playWhile } from '../support/screens.js';
import { gameOf } from '../support/db.js';
import { createLobby, endButton, openPlay, resultEntries, startSolo, toReady, SITE_NAME } from '../support/play-screens.js';
import { playGames } from '../support/play-site.js';
import { expect, test } from './fixtures.js';

test('a restart: the game under way finishes with its result, lobbies close, and new games wait for the new server', async ({ site, people }) => {
  test.setTimeout(300_000);
  const env = { DRAIN_SECONDS: '60' };
  const first = await site.play({}, { env });
  const player = await people.add('player');
  const host = await people.add('host');
  const waiting = await people.add('waiting');
  await openPlay(player.page, first.url);
  await toReady(player.page);
  await startSolo(player.page);
  await playStarted(player.page);
  await openPlay(host.page, first.url);
  await createLobby(host.page);
  await openPlay(waiting.page, first.url);
  await toReady(waiting.page);

  first.signal('SIGTERM');
  // The lobby has no game, so it closes at once, and its page says why.
  await expectHeading(host.page, SITE_NAME);
  await expect(host.page.getByText('The group closed because the site was updated. You can make a new one.')).toBeVisible();
  // No new game while the server stops.
  await button(waiting.page, 'Start the game').click();
  await expectHeading(waiting.page, 'The game is being updated');
  await expect(waiting.page.getByText('This page goes on by itself in a few minutes.')).toBeVisible();
  // The game under way plays to its end; the server goes once it is saved.
  const end = endButton(player.page, 'solo');
  await playWhile(player.page, async () => !(await end.isVisible().catch(() => false)), 90_000);
  await end.click();
  expect(await first.waitForExit(), 'the drain ends cleanly').toBe(0);
  const [game] = playGames(first.dataDir);
  expect(game).toMatchObject({ mode: 'solo', ended_early: null });
  expect(gameOf(first.dataDir, game!.game_id)).toMatchObject({ status: 'ended', end_reason: 'time' });

  // The new server, on the same data: the result of the game that finished, with what each was.
  const second = await site.play({}, { dataDir: first.dataDir, configDir: first.configDir, env });
  await expectHeading(player.page, /^You ate /, 60_000);
  expect((await resultEntries(player.page)).map((e) => e.title)).toEqual(['A, you', 'B, People-like', 'C, People-like', 'D, People-like']);
  // The refused page goes on by itself.
  await expect(async () => {
    expect(((await waiting.page.locator('h1').textContent()) ?? '').trim(), 'the page has gone on by itself').not.toBe('The game is being updated');
  }).toPass({ timeout: 90_000, intervals: [2000] });
  await expectHeading(waiting.page, 'Ready to play');
  await startSolo(waiting.page);
  expect(playGames(second.dataDir)).toHaveLength(2);
  // The pages that lost the server while it restarted logged the refused connections; nothing threw.
  expect(people.all.flatMap((p) => p.pageErrors)).toEqual([]);
});
