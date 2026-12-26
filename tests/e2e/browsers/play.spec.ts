// The play site in Chromium, Firefox and WebKit (docs/PLAY.md section 9): a visitor through the
// first page, How to play with its demos, Ready with its choice of computer players and rules (Start
// in a 1280 by 720 window), a whole game with computer players and its result, with pictures of each screen in light and dark for the side by side (compare.spec.ts);
// then two visitors of the same engine through a game with friends (make the group, the invite
// link's page, the lobby's connection, a game together). Fields must draw and move, keys must reach the server
// and not scroll the page, and no console error, page error or CSP violation may come from the app.
import { expect, test, type Page } from '@playwright/test';
import { latestPlayGame, seatEvents } from './support/db.js';
import { sleep } from './support/flow.js';
import { appViolations, EVAL_PROBE, newParticipant, pageRecord, unexpectedConsole, type Participant } from './support/participant.js';
import { checkField, looksDrawn, snap as takeSnapshot } from './support/screens.js';
import { browserOf, playBaseUrl } from './support/servers.js';

const GAME_KEYS = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD'] as const;

test.describe.configure({ retries: 0 });

/** What every page of these tests must not have: the app's own console errors, page errors and CSP violations. */
function expectQuiet(people: readonly Participant[]): void {
  for (const p of people) {
    expect.soft(unexpectedConsole(p).filter((l) => !EVAL_PROBE.console.test(l.text)).map((l) => `${l.type}: ${l.text}`), `${p.name}: console`).toEqual([]);
    expect.soft(p.pageErrors, `${p.name}: page errors`).toEqual([]);
    expect.soft(appViolations(p).filter((v) => !EVAL_PROBE.violation(v)).map((v) => `${v.directive} ${v.blocked}`), `${p.name}: CSP`).toEqual([]);
    expect.soft(p.external, `${p.name}: requests to other hosts`).toEqual([]);
  }
}

const h1 = (page: Page) => page.locator('h1');
/** The play site's name (the test play file keeps the default). */
const SITE = 'Clean Up';
const CREDIT = 'Clean Up was first made at DeepMind to study cooperation between AI agents. This version is for people, and its code is open.';

/**
 * Every lobby gets a code of its own, and its letters have their own widths, so the code on screen
 * is set to one code in every engine before a picture: the side by side then compares the engines,
 * not the codes. Only the picture's copy of the page is changed; the lobby goes on with its own code.
 */
async function sameCode(page: Page): Promise<void> {
  await page.evaluate(() => {
    const set = (selector: string, text: (old: string) => string) => document.querySelectorAll(selector).forEach((el) => (el.textContent = text(el.textContent ?? '')));
    set('.play-code-big, .play-code-inline', () => 'K7RW 3F9M');
    set('.play-link', (old) => old.replace(/\/j\/\w+$/, '/j/K7RW3F9M'));
    document.querySelectorAll('.play-invite .visually-hidden').forEach((el) => (el.textContent = 'Code: K 7 R W 3 F 9 M'));
  });
}
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

test('the play site with computer players: the pages, Ready with its choice, a whole game and the result', async ({ browser }, testInfo) => {
  const engine = browserOf(testInfo.project.name);
  const base = playBaseUrl(engine);
  const me = await newParticipant(browser, { name: 'visitor', baseURL: base, study: 'play' });
  const page = me.page;
  const snap = async (key: string, animated = false) => {
    const shot = await takeSnapshot(page, engine, key, { animated });
    for (const scheme of ['light', 'dark'] as const) {
      expect.soft(shot.layouts[scheme].covered, `${key} (${scheme}): buttons and links are not covered`).toEqual([]);
      expect.soft(shot.layouts[scheme].doc.scrollWidth, `${key} (${scheme}): no sideways scrolling`).toBeLessThanOrEqual(shot.layouts[scheme].doc.clientWidth);
    }
  };
  const look = async (where: string, host: string) => {
    const check = await checkField(page.locator(host).first());
    expect.soft(looksDrawn(check.colours), `${where}: the field is drawn (${JSON.stringify(check.colours)})`).toBe(true);
    expect.soft(['webgl', 'webgl2', 'canvas'], `${where}: renderer`).toContain(check.renderer);
    return check;
  };

  try {
    await test.step('the first page: the name, the words, the credit, the fonts and the orchard picture', async () => {
      await page.goto(`${base}/`);
      await expect(h1(page)).toHaveText(SITE);
      await expect(page).toHaveTitle(SITE);
      await expect(page.locator('main p.play-credit')).toHaveText(CREDIT);
      await expect(page.locator('main p.play-credit').getByRole('link', { name: 'its code is open', exact: true })).toHaveAttribute('href', 'https://github.com/Miandari/river-commons-game');
      const fonts = await page.evaluate(async () => {
        await document.fonts.ready;
        return { heading: getComputedStyle(document.querySelector('h1')!).fontFamily, body: getComputedStyle(document.body).fontFamily };
      });
      expect.soft(fonts.heading, 'headings use Newsreader').toMatch(/^"?Newsreader"?/);
      expect.soft(fonts.body, 'text uses IBM Plex Sans').toMatch(/^"?IBM Plex Sans"?/);
      await look('the first page', '.play-picture');
      await snap('play-01-landing', true);
    });

    await test.step('How to play: the pages and a demo that moves, then Skip the rest', async () => {
      await click(page, 'Play with computer players');
      await expect(page.locator('.page-count')).toHaveText(/^Page 1 of \d+$/);
      await snap('play-02-how-to-play', true);
      for (let i = 1; i < 12 && !(await page.locator('.rc-demo-field').count()); i++) {
        await click(page, 'Next');
        await expect(page.locator('.page-count')).toHaveText(new RegExp(`^Page ${i + 1} of`));
      }
      const demo = await look('a demo of How to play', '.rc-demo-field');
      expect.soft(demo.moved, 'the demo moves').toBeGreaterThan(0.0005);
      await click(page, 'Skip the rest');
      await expect(h1(page)).toHaveText('Ready to play');
      await snap('play-03-ready');
    });

    await test.step('Ready: another group and other rules on the screen itself, Start in a 1280 by 720 window, and the choice survives a refresh', async () => {
      const groups = page.getByRole('group', { name: 'Computer players', exact: true });
      const rules = page.getByRole('group', { name: 'Rules', exact: true });
      const start = page.getByRole('button', { name: 'Start the game', exact: true });
      await expect(groups.getByRole('radio')).toHaveCount(6);
      await expect(rules.getByRole('radio')).toHaveCount(2);
      await page.setViewportSize({ width: 1280, height: 720 });
      try {
        for (const rule of ['With health', 'Points']) {
          await rules.getByRole('radio', { name: rule, exact: true }).check();
          for (const group of ['Surprise me', 'Helpers']) {
            await groups.getByRole('radio', { name: group, exact: true }).check();
            await expect(groups.getByRole('radio', { name: group, exact: true })).toBeChecked();
            await page.evaluate(() => window.scrollTo(0, 0));
            await expect.soft(start, `${group}, ${rule}: Start is whole in a 1280 by 720 window`).toBeInViewport({ ratio: 1 });
          }
        }
      } finally {
        await page.setViewportSize({ width: 1280, height: 800 });
      }
      await expect(groups.locator('.play-option-about p')).toHaveText('They take out trash whenever there is some.');
      await expect(groups.getByRole('radio', { name: 'Helpers', exact: true })).toHaveAccessibleDescription('They take out trash whenever there is some.');
      await snap('play-04-ready-helpers');
      await page.reload();
      await expect(h1(page)).toHaveText('Ready to play');
      await expect(groups.getByRole('radio', { name: 'Helpers', exact: true })).toBeChecked();
      await expect(rules.getByRole('radio', { name: 'Points', exact: true })).toBeChecked();
    });

    await test.step('the game: the field draws, keys reach the server and do not scroll', async () => {
      await click(page, 'Start the game');
      await expect(page.locator('.rc-hud .rc-letter').first()).toHaveText('A', { timeout: 30_000 });
      await page.locator('.rc-count').waitFor({ state: 'detached', timeout: 15_000 });
      const gameId = latestPlayGame(engine)!;
      const before = (await pageRecord(page)).keys.length;
      const movesBefore = seatEvents(engine, gameId, 1, ['move'], 'play').length;
      for (const key of GAME_KEYS) {
        await page.keyboard.press(key);
        await sleep(150);
      }
      const keys = (await pageRecord(page)).keys.slice(before);
      expect.soft(keys.filter((k) => !k.prevented).map((k) => k.code), 'every game key has its default prevented').toEqual([]);
      await expect.poll(() => seatEvents(engine, gameId, 1, ['move'], 'play').length - movesBefore, { message: 'the keys reached the server' }).toBeGreaterThan(0);
      await look('the game', '.rc-game .rc-field');
      await snap('play-05-game', true);
    });

    await test.step('the end of the game and the result with what each computer player was', async () => {
      const end = page.locator('.rc-card').getByRole('button', { name: 'See what each player did' });
      await end.waitFor({ timeout: 60_000 });
      await snap('play-06-game-over', true);
      await end.click();
      await expect(h1(page)).toHaveText(/^You ate /, { timeout: 30_000 });
      await expect(page.getByRole('list', { name: 'Players' }).locator('li')).toHaveCount(4);
      await expect(page.getByText('B, Helper')).toBeVisible();
      await takeSnapshot(page, engine, 'play-07-result', { varies: true });
      await page.reload();
      await expect(h1(page)).toHaveText(/^You ate /);
    });
  } finally {
    expectQuiet([me]);
    await me.context.close();
  }
});

test('the play site with friends: create, the invite link, the lobby and a game together', async ({ browser }, testInfo) => {
  const engine = browserOf(testInfo.project.name);
  const base = playBaseUrl(engine);
  const kim = await newParticipant(browser, { name: 'kim', baseURL: base, study: 'play', clipboard: 'record' });
  const sam = await newParticipant(browser, { name: 'sam', baseURL: base, study: 'play' });
  try {
    await kim.page.goto(`${base}/`);
    await click(kim.page, 'Play with friends');
    await expect(h1(kim.page)).toHaveText('Play with friends');
    await takeSnapshot(kim.page, engine, 'play-08-create');
    await click(kim.page, 'Make the group');
    await expect(h1(kim.page)).toHaveText('Waiting for friends');
    const link = ((await kim.page.locator('.play-link').textContent()) ?? '').trim();
    expect(link).toMatch(new RegExp(`^${base}/j/[2-9FKMRTWY]{8}$`));
    await click(kim.page, 'Copy the link');
    await expect(kim.page.getByText('The link is copied.')).toBeVisible();
    expect((await pageRecord(kim.page)).copied.at(-1)).toBe(link);
    await sameCode(kim.page);
    await takeSnapshot(kim.page, engine, 'play-09-lobby-creator');

    await sam.page.goto(link);
    await expect(h1(sam.page)).toHaveText('Join a group');
    await sameCode(sam.page);
    await takeSnapshot(sam.page, engine, 'play-10-join');
    await sam.page.getByLabel('Your name').fill('Samira');
    await click(sam.page, 'Join the group');
    await expect(h1(sam.page)).toHaveText('Waiting for friends');
    await expect(sam.page).toHaveURL(`${base}/`);
    await expect(kim.page.getByText('Samira, not ready yet')).toBeVisible();
    await click(sam.page, 'I am ready');
    await expect(sam.page.getByRole('button', { name: 'I am ready' })).toHaveAttribute('aria-pressed', 'true');
    await sameCode(sam.page);
    await takeSnapshot(sam.page, engine, 'play-11-lobby-member');
    await expect(kim.page.getByText('Samira, ready')).toBeVisible();
    await click(kim.page, 'Start the game');
    for (const p of [kim, sam]) await expect(p.page.locator('.rc-hud .rc-letter').first()).toBeVisible({ timeout: 30_000 });
    await expect(kim.page.locator('.rc-hud .rc-chip-name')).toHaveText(['Samira']);
    // Leave the game in a game with friends: back to the lobby, which says a game is under way.
    await sam.page.locator('.rc-count').waitFor({ state: 'detached', timeout: 15_000 });
    await sam.page.locator('.rc-hud').getByRole('button', { name: 'Leave the game' }).click();
    await expect(h1(sam.page)).toHaveText('A game is under way', { timeout: 20_000 });
    const end = kim.page.locator('.rc-card').getByRole('button', { name: 'See the results' });
    await end.waitFor({ timeout: 60_000 });
    await end.click();
    await expect(h1(kim.page)).toHaveText(/^You ate /, { timeout: 30_000 });
    await expect(kim.page.getByText('B, Samira')).toBeVisible();
    await expect(h1(sam.page)).toHaveText(/^(Waiting for friends|Everyone is here)$/, { timeout: 30_000 });
  } finally {
    expectQuiet([kim, sam]);
    await kim.context.close();
    await sam.context.close();
  }
});
