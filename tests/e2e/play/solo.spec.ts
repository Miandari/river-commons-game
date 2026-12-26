// Playing with computer players (docs/PLAY.md section 1, "Solo"): a whole game against each group
// to the result that says what each computer player was; the pages the first time and not again;
// practice; the choice of computer players and rules on Ready itself; health rules; play again and
// other computer players; leaving a game; Back to the start (Leave How to play on its pages) and a friend's code; a refresh and
// a second tab during a game. Every game is 20 seconds (fixtures/play).
import { button, expectHeading, joinedGame, playFor, playStarted, secondsLeft } from '../support/screens.js';
import { playersOf, readDb } from '../support/db.js';
import {
  chooseGroup,
  createLobby,
  expectLobby,
  expectTitleFollows,
  groupRadios,
  growthLine,
  leaveGameButton,
  openPlay,
  pageCount,
  pagesTotal,
  practiseAlone,
  playToResult,
  readPages,
  readyAbout,
  readyChoice,
  readyLength,
  readyRadio,
  resultEntries,
  rulesRadios,
  SITE_NAME,
  skipPages,
  startSolo,
  toReady,
  typeCode,
  walkAbout,
} from '../support/play-screens.js';
import { playFileOf, playGames, playSeats } from '../support/play-site.js';
import { expect, expectCleanPages, test } from './fixtures.js';

const FILE = playFileOf();
const kindOf = (id: string) => FILE.kinds[id]!;
const OTHERS = ['B', 'C', 'D'];
const presetOf = (id: string) => FILE.solo.presets.find((p) => p.id === id)!;
const ruleOf = (id: string) => FILE.rules.find((r) => r.id === id)!;
/** Ready's first line, the same for every group: what the group is is said under its list. */
const READY_LINE = 'You play with 3 computer players. After the game you see what each one did.';
const KEYS = 'Use the arrow keys or the W, A, S and D keys to move.';

const oranges = (n: number) => (n === 0 ? 'no oranges' : n === 1 ? '1 orange' : `${n} oranges`);
const trash = (n: number) => (n === 0 ? 'no trash' : n === 1 ? '1 piece of trash' : `${n} pieces of trash`);

/** "4 oranges eaten. 2 pieces of trash taken out." as numbers. */
function counted(line: string): { eaten: number; cleaned: number } {
  const match = /^(No oranges|1 orange|(\d+) oranges) eaten\. (No trash|1 piece of trash|(\d+) pieces of trash) taken out\.$/.exec(line);
  if (!match) throw new Error(`not a line of what a player did: "${line}"`);
  const n = (word: string, digits: string | undefined) => (digits ? Number(digits) : word.startsWith('1 ') ? 1 : 0);
  return { eaten: n(match[1]!, match[2]), cleaned: n(match[3]!, match[4]) };
}

for (const preset of FILE.solo.presets) {
  test(`with the group "${preset.label}": a whole game, and the result says what each computer player was`, async ({ site, people }) => {
    const server = await site.play();
    const me = await people.add('visitor');
    const page = me.page;
    await openPlay(page, server.url);
    await toReady(page);
    if (preset.id !== FILE.solo.presets[0]!.id) await chooseGroup(page, preset.label);
    await expectHeading(page, 'Ready to play');
    await expect(page.getByText(READY_LINE, { exact: true })).toBeVisible();
    // The chosen group's description under the list, and said with the chosen radio.
    expect(await readyChoice(page)).toMatchObject({ group: preset.label, groupAbout: preset.description, rules: 'Points' });
    await expect(readyRadio(page, 'Computer players', preset.label)).toHaveAccessibleDescription(preset.description);

    expect(await startSolo(page), 'the person is always seat 1').toBe('A');
    // The bar says once that the others are computer players, and never which kind they are.
    const chips = page.locator('.rc-hud .rc-chip');
    await expect(chips).toHaveCount(3);
    await expect(page.locator('.rc-hud-others .rc-stat-label')).toHaveText("Computer players' points");
    await expect(page.locator('.rc-hud .rc-chip-note'), 'not on each of them as well').toHaveCount(0);
    for (const [i, letter] of OTHERS.entries()) await expect(chips.nth(i)).toHaveAttribute('aria-label', new RegExp(`^Player ${letter} \\(computer\\): \\d+ points?$`));
    const bar = (await page.locator('.rc-hud').textContent()) ?? '';
    for (const kind of Object.values(FILE.kinds)) expect(bar, 'the bar does not name the kinds').not.toContain(kind.label);
    await playToResult(page, 'solo');
    await expectTitleFollows(page);

    const [game] = playGames(server.dataDir);
    expect(game).toMatchObject({ mode: 'solo', rules: 'points', preset: preset.id, fill: null, people: 1, computers: 3, ended_early: null });
    const seats = playSeats(server.dataDir, game!.game_id);
    const kinds = seats.slice(1).map((s) => s.kind!);
    if (preset.seats) expect(kinds, 'the group sits in seat order').toEqual([...preset.seats]);
    else for (const kind of kinds) expect(preset.surprise, 'a surprise draws from its list').toContain(kind);
    expect(seats[0]).toMatchObject({ seat: 1, kind: null });
    expect(seats[0]!.visitor_id).toMatch(/^v-[0-9a-f]{16}$/);
    const players = playersOf(server.dataDir, game!.game_id);
    expect(players.map((p) => p.policy)).toEqual([null, ...kinds.map((k) => kindOf(k).bot.policy)]);

    // The reveal: each computer player's kind in seat order, and what a kind does once, on its first player.
    const entries = await resultEntries(page);
    expect(entries.map((e) => e.title)).toEqual(['A, you', ...kinds.map((k, i) => `${OTHERS[i]}, ${kindOf(k).label}`)]);
    const firstOfKind = (k: string, i: number) => kinds.findIndex((o) => kindOf(o).label === kindOf(k).label) === i;
    expect(entries.map((e) => e.about)).toEqual([null, ...kinds.map((k, i) => (firstOfKind(k, i) ? kindOf(k).about : null))]);
    const done = entries.map((e) => counted(e.lines[0]!));
    const eaten = done.reduce((s, d) => s + d.eaten, 0);
    const cleaned = done.reduce((s, d) => s + d.cleaned, 0);
    const mine = done[0]!;
    await expectHeading(page, `You ate ${oranges(mine.eaten)}${mine.cleaned > 0 ? ` and took out ${trash(mine.cleaned)}` : ''}`);
    // Alone with computer players nobody is in a group: the four players, counted.
    await expect(page.locator('main .lead').first()).toHaveText(`The four players ate ${oranges(eaten)} and took out ${trash(cleaned)} in 20 seconds.`);
    await expect(growthLine(page), 'how long the oranges could not grow').toBeVisible();
    expect(entries.every((e) => e.lines.length === 1), 'no health lines under points').toBe(true);
    await expect(page.locator('.play-players-after'), 'no health summary under points').toHaveCount(0);
    expectCleanPages(people.all);
  });
}

test('the first time: the pages with Skip the rest, practice, and a returning browser goes straight to Ready', async ({ site, people }) => {
  const server = await site.play({ practiceSeconds: 5 });
  const me = await people.add('visitor');
  const page = me.page;
  await openPlay(page, server.url);
  await expect(page).toHaveTitle(SITE_NAME);
  await expect(page.getByText('Oranges grow in an orchard beside a river. Walk into an orange to eat it and score a point.')).toBeVisible();
  await expect(page.getByText('A game lasts 20 seconds. You move with the arrow keys.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What is recorded' })).toBeVisible();

  await button(page, 'Play with computer players').click();
  const total = await pagesTotal(page);
  const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  expect(text, 'the field page of a game with computer players').toContain('The others are computer players.');
  expect(text).not.toMatch(/\bjoin|2 to 4/i);
  await button(page, 'Next').click();
  await expect(pageCount(page)).toHaveText(`Page 2 of ${total}`);
  await button(page, 'Back').click();
  await expect(pageCount(page)).toHaveText(`Page 1 of ${total}`);
  await skipPages(page);
  await expectHeading(page, 'Ready to play');
  await expectTitleFollows(page);
  await expect(page.getByText(READY_LINE, { exact: true })).toBeVisible();
  // The first visit has the first group and the first rules chosen.
  expect(await readyChoice(page)).toEqual({ group: 'People-like', groupAbout: presetOf('people_like').description, rules: 'Points', rulesAbout: ruleOf('points').description });
  await expect(readyLength(page)).toHaveText(`The game lasts 20 seconds. ${KEYS}`);
  expect(await page.evaluate('localStorage.getItem("river:play:read:points")'), 'skipping counts as read').not.toBeNull();

  // Practice, alone in the browser, then back to Ready.
  await button(page, 'Practice first').click();
  await practiseAlone(page);
  await expectHeading(page, 'Ready to play');

  // A refresh keeps the screen and the choices.
  await page.reload();
  await expectHeading(page, 'Ready to play');

  // A new tab of the same browser, later: the pages are not shown again.
  await page.close();
  me.page = await me.context.newPage();
  await openPlay(me.page, server.url);
  await button(me.page, 'Play with computer players').click();
  await expectHeading(me.page, 'Ready to play');
  await expect(pageCount(me.page)).toHaveCount(0);

  // Rules not read yet: choosing them stays on Ready (their pages are not forced first); How to
  // play beside Start shows them, read to the end this time, and comes back to Ready.
  await chooseGroup(me.page, 'Helpers', 'With health');
  await expect(pageCount(me.page)).toHaveCount(0);
  expect(await readyChoice(me.page)).toEqual({ group: 'Helpers', groupAbout: presetOf('helpers').description, rules: 'With health', rulesAbout: ruleOf('health').description });
  await expect(readyLength(me.page)).toHaveText(`The game lasts up to 20 seconds. It ends early if everyone runs out of health. ${KEYS}`);
  await button(me.page, 'How to play').click();
  const titles = await readPages(me.page);
  expect(titles.length, 'health adds its pages').toBeGreaterThan(total);
  await expectHeading(me.page, 'Ready to play');
  expect(await readyChoice(me.page), 'the choice is kept across the pages').toMatchObject({ group: 'Helpers', rules: 'With health' });
  // Play has made no visitor yet: looking and reading make none.
  expect(readDb(server.dataDir, (db) => (db.prepare('SELECT COUNT(*) AS n FROM play_visitors').get() as { n: number }).n)).toBe(0);
  expectCleanPages(people.all);
});

test('Ready holds the choice: two radio groups, one description each that changes in place, and Start in a 1280 by 720 window', async ({ site, people }) => {
  const server = await site.play();
  const me = await people.add('visitor', { context: { viewport: { width: 1280, height: 720 } } });
  const page = me.page;
  await openPlay(page, server.url);
  await toReady(page);

  // The choice is on Ready itself: real radio groups named "Computer players" and "Rules", every
  // group and both rules in the play file's order, each a one-line option. No separate screen.
  await expect(groupRadios(page)).toHaveCount(FILE.solo.presets.length);
  await expect(rulesRadios(page)).toHaveCount(FILE.rules.length);
  for (const [i, preset] of FILE.solo.presets.entries()) await expect(groupRadios(page).nth(i)).toHaveAccessibleName(preset.label);
  for (const [i, rule] of FILE.rules.entries()) await expect(rulesRadios(page).nth(i)).toHaveAccessibleName(rule.label);
  await expect(page.getByRole('button', { name: 'Change the computer players' }), 'no way to a separate screen').toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Change the computer players' })).toHaveCount(0);
  for (const option of await page.locator('.play-ready-groups label.play-option').all()) {
    const lines = await option.locator('.play-option-label').evaluate((el) => el.getClientRects().length);
    expect(lines, `"${await option.textContent()}" is one line`).toBe(1);
  }
  // One filled pill (Start the game); Practice first is outlined.
  const start = button(page, 'Start the game');
  await expect(page.locator('main button.button--primary')).toHaveText(['Start the game']);
  await expect(button(page, 'Practice first')).not.toHaveClass(/button--primary/);

  /** Where the parts that must not move are, and that Start is whole in the window without scrolling. */
  const places = async () => ({
    group: (await readyAbout(page, 'Computer players').boundingBox())!,
    rules: (await readyAbout(page, 'Rules').boundingBox())!,
    length: (await readyLength(page).boundingBox())!,
    start: (await start.boundingBox())!,
  });
  const startInWindow = async (what: string) => {
    expect(await page.evaluate('Math.round(window.scrollY)'), `${what}: the page has not scrolled`).toBe(0);
    await expect(start, `${what}: Start is in the window without scrolling`).toBeInViewport({ ratio: 1 });
  };
  await startInWindow('the first choice');
  const first = await places();

  // Each group: its description in the one place under the list, said with the chosen radio; the
  // other groups' descriptions are neither on the page as text nor said; nothing below moves.
  for (const preset of FILE.solo.presets) {
    await readyRadio(page, 'Computer players', preset.label).check();
    await expect(readyAbout(page, 'Computer players')).toHaveText(preset.description);
    await expect(readyRadio(page, 'Computer players', preset.label)).toHaveAccessibleDescription(preset.description);
    for (const other of FILE.solo.presets.filter((p) => p.id !== preset.id)) {
      await expect(page.getByText(other.description), `${other.label}'s words while ${preset.label} is chosen`).toHaveCount(0);
      await expect(readyRadio(page, 'Computer players', other.label)).toHaveAccessibleDescription('');
    }
    const now = await places();
    expect(now.group.y, `${preset.label}: the description stays in its place`).toBe(first.group.y);
    expect(now.group.height, `${preset.label}: its place keeps its height`).toBe(first.group.height);
    expect(now.start.y, `${preset.label}: Start does not move`).toBe(first.start.y);
    await startInWindow(preset.label);
  }
  // The rules: their description and the length line change in place too.
  for (const rule of [...FILE.rules].reverse()) {
    await readyRadio(page, 'Rules', rule.label).check();
    await expect(readyAbout(page, 'Rules')).toHaveText(rule.description);
    await expect(readyRadio(page, 'Rules', rule.label)).toHaveAccessibleDescription(rule.description);
    const health = rule.id === 'health';
    await expect(readyLength(page)).toHaveText(`The game lasts ${health ? 'up to 20 seconds. It ends early if everyone runs out of health.' : '20 seconds.'} ${KEYS}`);
    const now = await places();
    expect([now.rules.y, now.length.y, now.start.y], `${rule.label}: nothing below moves`).toEqual([first.rules.y, first.length.y, first.start.y]);
    await startInWindow(rule.label);
  }

  // The keyboard: the arrow keys move the choice within a group, as in any radio group.
  await readyRadio(page, 'Computer players', 'People-like').check();
  await readyRadio(page, 'Computer players', 'People-like').focus();
  await page.keyboard.press('ArrowDown');
  await expect(readyRadio(page, 'Computer players', 'Only eaters')).toBeChecked();
  await expect(readyRadio(page, 'Computer players', 'Only eaters')).toBeFocused();
  await expect(readyAbout(page, 'Computer players')).toHaveText(presetOf('eaters').description);
  await readyRadio(page, 'Rules', 'Points').focus();
  await page.keyboard.press('ArrowDown');
  await expect(readyRadio(page, 'Rules', 'With health')).toBeChecked();

  // The choice is kept in the tab: a refresh keeps it.
  await page.reload();
  expect(await readyChoice(page)).toEqual({ group: 'Only eaters', groupAbout: presetOf('eaters').description, rules: 'With health', rulesAbout: ruleOf('health').description });
  await startInWindow('after a refresh');
  // A tab that had the old Choose screen open (before the choice moved onto Ready) goes to Ready.
  await button(page, 'Back to the start').click();
  await expectHeading(page, SITE_NAME);
  await page.evaluate(() => sessionStorage.setItem('river:play:view', JSON.stringify({ name: 'choose' })));
  await page.reload();
  expect(await readyChoice(page), 'the old Choose screen opens as Ready, with the choice').toMatchObject({ group: 'Only eaters', rules: 'With health' });

  // Start plays the choice: Only eaters, with health. Leaving at once ends it.
  await startSolo(page);
  await expect(page.locator('.rc-hud')).toContainText('Health');
  await leaveGameButton(page).click();
  await expectHeading(page, /^You ate /);
  expect(playGames(server.dataDir).map((g) => [g.preset, g.rules])).toEqual([['eaters', 'health']]);
  const kinds = playSeats(server.dataDir, playGames(server.dataDir)[0]!.game_id).slice(1).map((s) => s.kind);
  expect(kinds).toEqual([...presetOf('eaters').seats!]);
  expectCleanPages(people.all);
});

test('with health: the result says who ran out of health and who lasted', async ({ site, people }) => {
  const server = await site.play();
  const page = (await people.add('visitor')).page;
  await openPlay(page, server.url);
  await toReady(page);
  await chooseGroup(page, 'Only eaters', 'With health');
  await startSolo(page);
  await expect(page.locator('.rc-hud')).toContainText('Health');
  await playToResult(page, 'solo');
  const entries = await resultEntries(page);
  expect(entries).toHaveLength(4);
  // Only who ran out says so on their row; one line under the list says it of everyone else.
  const out = entries.filter((e) => e.lines.length > 1);
  for (const entry of entries) expect(entry.lines.length, entry.title).toBeLessThanOrEqual(2);
  for (const entry of out) expect(entry.lines[1], entry.title).toMatch(/^Ran out of health at 0:\d\d\.$/);
  const after = page.locator('.play-players-after');
  if (out.length === entries.length) await expect(after, 'everyone ran out: nothing to say of the rest').toHaveCount(0);
  else await expect(after).toHaveText(out.length ? 'Nobody else ran out of health.' : 'Everyone lasted the whole game.');
  await expect(growthLine(page)).toBeVisible();
  expect(playGames(server.dataDir)[0]).toMatchObject({ rules: 'health', preset: 'eaters' });
  expectCleanPages(people.all);
});

test('leave a game, play again, try other computer players, and a refresh on the result', async ({ site, people }) => {
  const server = await site.play();
  const page = (await people.add('visitor')).page;
  await openPlay(page, server.url);
  await toReady(page);
  await startSolo(page);
  await playStarted(page);
  await playFor(page, 2000);
  // Leaving in a game with computer players ends it at once and shows how it stood.
  await leaveGameButton(page).click();
  await expectHeading(page, /^You ate /);
  await expect(page.locator('main .lead').first()).toHaveText(/^You left the game after [1-9]\d*\sseconds?\. This is how it stood\.$/);
  expect(playGames(server.dataDir)[0]).toMatchObject({ preset: 'people_like', ended_early: 'left' });

  await page.reload();
  await expectHeading(page, /^You ate /);
  await expect(page.locator('main .lead').first()).toHaveText(/^You left the game/);

  // Play again: the same group and rules, straight into a new game.
  await button(page, 'Play again').click();
  await joinedGame(page, 45_000);
  await leaveGameButton(page).click();
  await expectHeading(page, /^You ate /);
  let games = playGames(server.dataDir);
  expect(games.map((g) => g.preset)).toEqual(['people_like', 'people_like']);
  expect(playSeats(server.dataDir, games[1]!.game_id)[0]!.visitor_id, 'the same visitor').toBe(playSeats(server.dataDir, games[0]!.game_id)[0]!.visitor_id);

  // Try other computer players: Ready, without the pages, with the group just played chosen; then a whole game.
  await button(page, 'Try other computer players').click();
  await expectHeading(page, 'Ready to play');
  await expect(pageCount(page)).toHaveCount(0);
  await expect(readyRadio(page, 'Computer players', 'People-like')).toBeChecked();
  await chooseGroup(page, 'Last-minute fixers');
  await startSolo(page);
  await playToResult(page, 'solo');
  const entries = await resultEntries(page);
  expect(entries.slice(1).map((e) => e.title)).toEqual(['B, Last-minute fixer', 'C, Last-minute fixer', 'D, Last-minute fixer']);
  games = playGames(server.dataDir);
  expect(games.map((g) => [g.preset, g.ended_early])).toEqual([
    ['people_like', 'left'],
    ['people_like', 'left'],
    ['fixers', null],
  ]);
  // The other way out of a result: Play with friends.
  await button(page, 'Play with friends').click();
  await expectHeading(page, 'Play with friends');
  expectCleanPages(people.all);
});

test('Leave How to play, and Back to the start from Ready and a result, then a code from a friend', async ({ site, people }) => {
  const server = await site.play();
  const friend = await people.add('friend');
  const me = await people.add('visitor');
  await openPlay(friend.page, server.url);
  const code = await createLobby(friend.page, { size: 2, fill: null });
  const page = me.page;
  await openPlay(page, server.url);

  // Before a game it only changes the view. How to play, opened from the first page, leaves for it.
  await button(page, 'Play with computer players').click();
  await pagesTotal(page);
  await button(page, 'Leave How to play').click();
  await expectHeading(page, SITE_NAME);
  await toReady(page);
  await button(page, 'Back to the start').click();
  await expectHeading(page, SITE_NAME);
  // The choice made on Ready is kept when the first page is left and Ready comes back.
  await button(page, 'Play with computer players').click();
  await chooseGroup(page, 'Mixed', 'With health');
  await button(page, 'Back to the start').click();
  await expectHeading(page, SITE_NAME);
  // With health not read yet, its pages come first this time (skipped here).
  await toReady(page);
  expect(await readyChoice(page)).toMatchObject({ group: 'Mixed', rules: 'With health' });
  await chooseGroup(page, 'People-like', 'Points');
  await button(page, 'Back to the start').click();
  await expectHeading(page, SITE_NAME);
  expect(playGames(server.dataDir), 'no game was made').toEqual([]);

  // From a result it leaves the result: the server's place is the first page again, so a reload stays there.
  await button(page, 'Play with computer players').click();
  await startSolo(page);
  await playToResult(page, 'solo');
  const left = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/play/leave' && r.request().method() === 'POST');
  await button(page, 'Back to the start').click();
  expect((await left).ok(), 'the result is left on the server').toBe(true);
  await expectHeading(page, SITE_NAME);
  await page.reload();
  await expectHeading(page, SITE_NAME);

  // The friend's code, typed on the first page.
  await typeCode(page, code);
  await expectLobby(page);
  await expectHeading(friend.page, 'Everyone is here');
  expect(playGames(server.dataDir).map((g) => [g.mode, g.ended_early])).toEqual([['solo', null]]);
  expectCleanPages(people.all);
});

test('a refresh during a game comes back to it, and a second tab takes it over only when asked', async ({ site, people }) => {
  const server = await site.play();
  const me = await people.add('visitor');
  me.link = `${server.url}/`;
  await openPlay(me.page, server.url);
  await toReady(me.page);
  await startSolo(me.page);
  await walkAbout(me.page);
  const before = await secondsLeft(me.page);

  await me.page.reload();
  expect(await joinedGame(me.page), 'the same seat after a refresh').toBe('A');
  await expect.poll(() => secondsLeft(me.page), { message: 'the same game goes on' }).toBeLessThan(before ?? 20);

  // A second tab while this one plays: it says so and waits for "Play here instead".
  const first = await me.openSecondTab();
  await expectHeading(me.page, 'The game is open in another tab');
  await expectTitleFollows(me.page);
  await expect(first.locator('.rc-hud'), 'the first tab plays on meanwhile').toBeVisible();
  await button(me.page, 'Play here instead').click();
  expect(await joinedGame(me.page)).toBe('A');
  await expectHeading(first, 'The game is open in another tab', 20_000);
  await walkAbout(me.page);
  await playToResult(me.page, 'solo');
  expect(playGames(server.dataDir)).toHaveLength(1);
  expectCleanPages(people.all);
});
