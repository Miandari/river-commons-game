// What a visitor does on each play-site screen (docs/PLAY.md section 1), as a person would: read
// the heading, press the buttons, type a code or a name. Each helper first checks it is on the
// screen it expects, so a test fails at the screen that was wrong.
import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { button, expectHeading, heading, joinedGame, playWhile, randomKey, resultCard, SCREEN_MS } from './screens.js';

/** The play site's name, the shipped play file's `name` (the test play file keeps the default). The studies keep "The orchard game". */
export const SITE_NAME = 'Clean Up';

/** The tab title of a play screen: "<heading>: Clean Up"; a heading that starts with the name (the first page, the phone page) is the title alone. */
export function titleFor(h1: string, site = SITE_NAME): string {
  const plain = h1.replace(/\s+/g, ' ').trim();
  return plain.startsWith(site) ? plain : `${plain}: ${site}`;
}

/** The landing's heading is the site's name; every other screen's tab title is "<heading>: Clean Up". */
export async function expectTitleFollows(page: Page): Promise<void> {
  const h1 = ((await heading(page).textContent()) ?? '').trim();
  await expect(page).toHaveTitle(titleFor(h1));
}

/** Opens the landing (or another play path) and waits for its heading. */
export async function openPlay(page: Page, base: string, path = '/', h1: string | RegExp = SITE_NAME): Promise<void> {
  await page.goto(`${base}${path}`);
  await expectHeading(page, h1);
}

/** The line under the field, or under a button, that says what went wrong. */
export function problemLine(page: Page): Locator {
  return page.getByRole('alert');
}

// ---------------------------------------------------------------- how to play

export const pageCount = (page: Page) => page.locator('.page-count');

/** Total pages of the How to play pages on screen. */
export async function pagesTotal(page: Page): Promise<number> {
  await expect(pageCount(page)).toHaveText(/^Page \d+ of \d+$/, { timeout: SCREEN_MS });
  return Number(/of (\d+)/.exec((await pageCount(page).textContent()) ?? '')![1]);
}

/** On How to play: "Skip the rest" from the first page. */
export async function skipPages(page: Page): Promise<void> {
  await expect(pageCount(page)).toHaveText(/^Page 1 of \d+$/, { timeout: SCREEN_MS });
  await button(page, 'Skip the rest').click();
}

/** On How to play: every page with Next, then Go on. Returns the page titles. */
export async function readPages(page: Page): Promise<string[]> {
  const total = await pagesTotal(page);
  const titles: string[] = [];
  for (let at = 1; at <= total; at++) {
    await expect(pageCount(page)).toHaveText(`Page ${at} of ${total}`);
    titles.push(((await heading(page).textContent()) ?? '').trim());
    await button(page, at === total ? 'Go on' : 'Next').click();
  }
  return titles;
}

// ---------------------------------------------------------------- with computer players

/** From the landing: Play with computer players; the first time the pages come first, skipped here. Ends on Ready. */
export async function toReady(page: Page): Promise<void> {
  await expectHeading(page, SITE_NAME);
  await button(page, 'Play with computer players').click();
  let pages = false;
  await expect(async () => {
    pages = await pageCount(page).isVisible();
    expect(pages || ((await heading(page).textContent()) ?? '').trim() === 'Ready to play').toBe(true);
  }).toPass({ timeout: SCREEN_MS });
  if (pages) await skipPages(page);
  await expectHeading(page, 'Ready to play');
}

/** Ready's two radio groups: the computer players and the rules. */
export function groupRadios(page: Page): Locator {
  return page.getByRole('group', { name: 'Computer players', exact: true }).getByRole('radio');
}

export function rulesRadios(page: Page): Locator {
  return page.getByRole('group', { name: 'Rules', exact: true }).getByRole('radio');
}

/** On Ready: one radio of a group, by its label (each is one line, its description is said with it). */
export function readyRadio(page: Page, list: 'Computer players' | 'Rules', label: string): Locator {
  return page.getByRole('group', { name: list, exact: true }).getByRole('radio', { name: label, exact: true });
}

/** On Ready: the description under a list, the one place that says what the chosen option is. */
export function readyAbout(page: Page, list: 'Computer players' | 'Rules'): Locator {
  return page.getByRole('group', { name: list, exact: true }).locator('.play-option-about p');
}

/** On Ready: the line of how long the game lasts, and the keys. */
export function readyLength(page: Page): Locator {
  return page.locator('.play-ready-length p');
}

export interface ReadyChoice {
  group: string;
  groupAbout: string;
  rules: string;
  rulesAbout: string;
}

/** What Ready has chosen: the checked radio of each list, and the description shown under it. */
export async function readyChoice(page: Page): Promise<ReadyChoice> {
  await expectHeading(page, 'Ready to play');
  const label = async (list: 'Computer players' | 'Rules') => {
    const checked = page.getByRole('group', { name: list, exact: true }).locator('input[type=radio]:checked');
    await expect(checked).toHaveCount(1);
    return words(await checked.locator('xpath=ancestor::label[1]').textContent());
  };
  return {
    group: await label('Computer players'),
    groupAbout: words(await readyAbout(page, 'Computer players').textContent()),
    rules: await label('Rules'),
    rulesAbout: words(await readyAbout(page, 'Rules').textContent()),
  };
}

/**
 * On Ready: picks a group of computer players (and rules) by label, on Ready itself, and checks that
 * each list's description now says the chosen one's words. Ends on Ready: other rules do not show
 * their pages first (How to play is beside Start).
 */
export async function chooseGroup(page: Page, groupLabel: string, rulesLabel?: string): Promise<void> {
  await expectHeading(page, 'Ready to play');
  const group = readyRadio(page, 'Computer players', groupLabel);
  await group.check();
  await expect(group).toBeChecked();
  if (rulesLabel) {
    const rules = readyRadio(page, 'Rules', rulesLabel);
    await rules.check();
    await expect(rules).toBeChecked();
  }
  await expectHeading(page, 'Ready to play');
}

/** On Ready: Start the game, then the field with the own letter. Returns the letter. */
export async function startSolo(page: Page): Promise<string> {
  await expectHeading(page, 'Ready to play');
  await button(page, 'Start the game').click();
  return joinedGame(page, 45_000);
}

/** The button on the game's own result card: "See what each player did" (solo) or "See the results" (friends). */
export function endButton(page: Page, mode: 'solo' | 'friends'): Locator {
  return resultCard(page).getByRole('button', { name: mode === 'solo' ? 'See what each player did' : 'See the results', exact: true });
}

/** Walks about until the game's result card shows, then presses its button. Ends on the result page. */
export async function playToResult(page: Page, mode: 'solo' | 'friends', timeout = 90_000): Promise<void> {
  const end = endButton(page, mode);
  await playWhile(page, async () => !(await end.isVisible().catch(() => false)), timeout);
  await expect(resultCard(page)).toContainText('The game is over');
  await end.click();
  await expectHeading(page, /^You ate /, 30_000);
}

/** Walks about for a moment (keys in the game). */
export async function walkAbout(page: Page, presses = 4): Promise<void> {
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press(randomKey());
    await page.waitForTimeout(200);
  }
}

/** The practice round, alone in the browser: it starts at once, walk about until it is over, Continue. */
export async function practiseAlone(page: Page): Promise<void> {
  await expectHeading(page, 'Practice round');
  await expect(page.locator('.rc-hud')).toBeVisible({ timeout: SCREEN_MS });
  await walkAbout(page);
  await expect(resultCard(page)).toContainText('The practice round is over', { timeout: 60_000 });
  await resultCard(page).getByRole('button', { name: 'Continue', exact: true }).click();
}

/** On a result: the line under the summary that says how long the oranges could not grow. */
export function growthLine(page: Page): Locator {
  const words = /^The oranges (kept growing the whole game|stopped growing for about \d+\sseconds?, because the river held (more than \d+\spieces? of trash|too much trash))\.$/;
  return page.locator('main .screen-body p').filter({ hasText: words });
}

// ---------------------------------------------------------------- the growth cue

/** The play site's cue while the river holds too much trash for any orange to grow (docs/PLAY.md section 1). */
export const GROWTH_CUE = 'The oranges have stopped growing. The river holds more than 5 pieces of trash.';

/** The quiet line at the top of the field (out of health, the server restarting, the growth cue). */
export function fieldLine(page: Page): Locator {
  return page.locator('.rc-game .rc-banner');
}

/** The game screen's one polite live region: the words of the card or line now shown, read once each time they change. */
export function gameLiveLine(page: Page): Locator {
  return page.locator('.rc-game p.rc-sr[role="status"][aria-live="polite"]');
}

export interface GameLines {
  /** The recorder ran in this page (recordGameLines was called before it opened). */
  recording: boolean;
  /** The live region's words after each change that touched it, in order (a repeat in a row is a rewrite with the same words). */
  live: string[];
  /** How often the live region's element was replaced by another (each one may be read again). */
  remounts: number;
  /** The field line's words each time they changed ('' when the line went). */
  field: string[];
}

/**
 * Records, in every page of the context opened after this call, what the game screen's live region
 * and the field line say over time, to see how often a line is read out (takeGameLines).
 */
export async function recordGameLines(context: BrowserContext): Promise<void> {
  // Runs in the page, so it is a script's text: this workspace's own code has no DOM library.
  await context.addInitScript({ content: GAME_LINES_RECORDER });
}

/** The recorder recordGameLines puts in each page (window.__gameLines). */
const GAME_LINES_RECORDER = `(() => {
  const log = { live: [], remounts: 0, field: [] };
  window.__gameLines = log;
  const words = (el) => ((el && el.textContent) || '').replace(/\\s+/g, ' ').trim();
  let liveEl = null;
  let fieldWords = '';
  const start = () => {
    new MutationObserver((records) => {
      const live = document.querySelector('.rc-game p.rc-sr[role="status"]');
      // A region taken away and put back in one change (React made it again) may be read out again.
      if (live && liveEl && live !== liveEl) log.remounts++;
      liveEl = live;
      if (live && records.some((r) => live.contains(r.target))) log.live.push(words(live));
      const field = words(document.querySelector('.rc-game .rc-banner'));
      if (field !== fieldWords) {
        fieldWords = field;
        log.field.push(field);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();`;

/** What recordGameLines noted in this page so far. */
export async function takeGameLines(page: Page): Promise<GameLines> {
  return page.evaluate(`(() => {
    const log = window.__gameLines;
    return log ? { recording: true, live: [...log.live], remounts: log.remounts, field: [...log.field] } : { recording: false, live: [], remounts: 0, field: [] };
  })()`) as Promise<GameLines>;
}

/**
 * Presses keys in the game on `page` until the returned function is called. After its first 10
 * seconds a play game counts toward the site's limit on games only while someone in it presses
 * keys, and one with no key pressed for a minute stops (docs/PLAY.md section 7).
 */
export function keepPlaying(page: Page): () => Promise<void> {
  let playing = true;
  const done = playWhile(page, async () => playing, 10 * 60_000).then(
    () => null,
    (error: unknown) => error,
  );
  return async () => {
    playing = false;
    const error = await done;
    if (error) throw error;
  };
}

/** The "Leave the game" text button in the bar above the field. */
export function leaveGameButton(page: Page): Locator {
  return page.locator('.rc-hud').getByRole('button', { name: 'Leave the game', exact: true });
}

/** The names in the bar's list of the others (friends' games). */
export async function hudNames(page: Page): Promise<string[]> {
  return (await page.locator('.rc-hud .rc-chip-name').allTextContents()).map(words);
}

export interface ResultEntry {
  /** "A, you", "B, Helper", "C, Sam", "Player D". */
  title: string;
  /** The computer player's sentence, when there is one. */
  about: string | null;
  /** "4 oranges eaten. 2 pieces of trash taken out." and the health line, if any. */
  lines: string[];
}

/** The entries of the result's list of players, in seat order. */
export async function resultEntries(page: Page): Promise<ResultEntry[]> {
  const list = page.getByRole('list', { name: 'Players' });
  await expect(list).toBeVisible();
  const entries: ResultEntry[] = [];
  for (const item of await list.locator('li').all()) {
    const title = words(await item.locator('.play-player-title').textContent());
    const quiet = item.locator('.play-player-words p.quiet');
    const about = (await quiet.count()) ? words(await quiet.textContent()) : null;
    const lines = (await item.locator('.play-player-words p:not(.play-player-title):not(.quiet)').allTextContents()).map(words);
    entries.push({ title, about, lines });
  }
  return entries;
}

// ---------------------------------------------------------------- friends

export interface CreateChoice {
  size?: 4 | 3 | 2;
  rules?: string;
  /** A group label to fill empty places with, or null to leave them empty. Left out: the default group. */
  fill?: string | null;
}

/** From the landing: Play with friends, the choices, Make the group. Ends in the lobby. Returns the code. */
export async function createLobby(page: Page, choice: CreateChoice = {}): Promise<string> {
  await expectHeading(page, SITE_NAME);
  await button(page, 'Play with friends').click();
  await expectHeading(page, 'Play with friends');
  if (choice.size) await page.getByRole('group', { name: 'Players' }).getByRole('radio', { name: String(choice.size), exact: true }).check();
  if (choice.rules) await page.getByRole('group', { name: 'Rules' }).getByRole('radio', { name: new RegExp(`^${escape(choice.rules)}\\b`) }).check();
  if (choice.fill === null) await page.getByRole('group', { name: 'Empty places' }).getByRole('radio', { name: /^Leave them empty/ }).check();
  else if (choice.fill) {
    await page.getByRole('group', { name: 'Empty places' }).getByRole('radio', { name: /^Fill them with computer players/ }).check();
    await page.getByRole('group', { name: 'Which computer players' }).getByRole('radio', { name: new RegExp(`^${escape(choice.fill)}\\b`) }).check();
  }
  await button(page, 'Make the group').click();
  await expectHeading(page, /^(Waiting for friends|Everyone is here)$/);
  return lobbyCode(page);
}

/** The lobby's code, from its invite link. */
export async function lobbyCode(page: Page): Promise<string> {
  const link = page.locator('.play-link');
  await expect(link).toHaveText(/\/j\/[2-9FKMRTWY]{8}$/);
  return ((await link.textContent()) ?? '').trim().split('/j/')[1]!;
}

/** The invite link's page: the name (if any), Join the group. Ends in the lobby. */
export async function joinByLink(page: Page, base: string, code: string, name?: string): Promise<void> {
  await openPlay(page, base, `/j/${code}`, 'Join a group');
  if (name !== undefined) await page.getByLabel('Your name').fill(name);
  await button(page, 'Join the group').click();
  await expectLobby(page);
}

/** The landing's code field (label "Have a code from a friend?", accessible name "Group code"). */
export function codeField(page: Page): Locator {
  return page.getByRole('textbox', { name: 'Group code', exact: true });
}

/** The landing's code field: type the code (or a link), Join. Does not wait for the lobby. */
export async function typeCode(page: Page, code: string): Promise<void> {
  await expectHeading(page, SITE_NAME);
  await codeField(page).fill(code);
  await button(page, 'Join').click();
}

export async function expectLobby(page: Page, timeout = SCREEN_MS): Promise<void> {
  await expectHeading(page, /^(Waiting for friends|Everyone is here|A game is under way)$/, timeout);
}

/** In the lobby: type a name and Save the name. */
export async function saveName(page: Page, name: string): Promise<void> {
  const form = page.locator('form.play-your-name');
  await form.getByLabel('Your name').fill(name);
  await button(form, 'Save the name').click();
  await expect(form.getByText('Saved.', { exact: true })).toBeVisible();
}

/** The rows of the lobby's players, as read aloud ("A: Kim (you), starts the games"). */
export async function lobbyPlaces(page: Page): Promise<string[]> {
  return (await page.locator('.play-places li .play-place-words').allTextContents()).map(words);
}

export function readyButton(page: Page): Locator {
  return button(page, 'I am ready');
}

export function startButton(page: Page): Locator {
  return page.locator('.play-start').getByRole('button', { name: /^(Start the game|Starting the game)$/ });
}

/** A member presses I am ready and sees that it took. */
export async function pressReady(page: Page): Promise<void> {
  await expect(readyButton(page)).toHaveAttribute('aria-pressed', 'false');
  await readyButton(page).click();
  await expect(readyButton(page)).toHaveAttribute('aria-pressed', 'true');
}

/** The creator presses Start the game once it can be used. */
export async function pressStartGame(page: Page): Promise<void> {
  await expect(startButton(page)).not.toHaveAttribute('aria-disabled', 'true', { timeout: SCREEN_MS });
  await startButton(page).click();
}

/** Text with its spaces made plain: the pages keep a number and its word together with no-break spaces. */
export function words(text: string | null): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
