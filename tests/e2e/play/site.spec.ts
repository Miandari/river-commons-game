// What makes the play site its own (docs/PLAY.md section 1): its name from the play file on the
// first page and in every title, the credit line with its link and the notice's link, the oranges
// on the field at the start, the link preview tags in play.html's head (and none in the studies'
// page), and the quiet line "The oranges have stopped growing" in a game whose river holds too much
// trash: said once in the polite live region, still with reduced motion, and never in a study.
import { PLAY_PATHS, type VisitResponse } from '@river/shared';
import type { Page } from '@playwright/test';
import { expectDone, intoGame } from '../support/journeys.js';
import { continueOnResult, expectHeading, playStarted } from '../support/screens.js';
import {
  chooseGroup,
  endButton,
  fieldLine,
  gameLiveLine,
  GROWTH_CUE,
  growthLine,
  openPlay,
  recordGameLines,
  SITE_NAME,
  startSolo,
  takeGameLines,
  toReady,
  type GameLines,
} from '../support/play-screens.js';
import { playFileOf, playGames, shippedPlayConfig } from '../support/play-site.js';
import { expect, expectCleanPages, test } from './fixtures.js';

/** What the owner chose for the shipped play file (config/play/play.yaml and its two conditions). */
const SHIPPED = {
  name: 'Clean Up',
  credit: {
    text: 'Clean Up was first made at DeepMind to study cooperation between AI agents. This version is for people, and its code is open.',
    link: { text: 'its code is open', url: 'https://github.com/Miandari/river-commons-game' },
  },
  noticeLink: { text: 'About this project', url: 'https://miandari.dev/#clean-up-game' },
  orangesAtStart: 8,
};

/** The words the play site never uses (docs/PLAY.md section 1); the credit alone may say what the original was made to study. */
const LOADED = /co-?operat|\bfair|punish|commons/i;

const PHONE = {
  viewport: { width: 360, height: 740 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
};

// The page's own code below runs in the browser, so it is a script's text: this workspace's code
// has no DOM library (the browser suites have their own tsconfig).

/** The page's words without the credit line (which may say what the original game was made to study). */
async function wordsWithoutCredit(page: Page): Promise<string> {
  return page.evaluate(`(() => {
    const copy = document.querySelector('main').cloneNode(true);
    copy.querySelectorAll('.play-credit').forEach((el) => el.remove());
    return (copy.textContent || '').replace(/\\s+/g, ' ');
  })()`) as Promise<string>;
}

test('the shipped play file: the name, the credit and its link, the notice\'s link, and 8 oranges at the start', async ({ site, people }) => {
  const server = await site.play({}, { configDir: shippedPlayConfig() });
  const page = (await people.add('visitor')).page;
  const visit = page.waitForResponse((r) => new URL(r.url()).pathname === PLAY_PATHS.visit && r.request().method() === 'POST');
  await openPlay(page, server.url, '/', SHIPPED.name);
  const answer = (await (await visit).json()) as VisitResponse;

  // The name, the credit and the notice come with the visit answer; the pages never write them.
  expect(answer.config.name).toBe(SHIPPED.name);
  expect(answer.config.credit).toEqual(SHIPPED.credit);
  expect(answer.config.notice.link).toEqual(SHIPPED.noticeLink);
  // Both rules start with oranges on the field, so a game's first seconds (and the picture of them) look like a game.
  expect(answer.config.rules.map((r) => [r.id, r.condition.settings.oranges.initial])).toEqual([
    ['points', SHIPPED.orangesAtStart],
    ['health', SHIPPED.orangesAtStart],
  ]);
  await expect(page).toHaveTitle(SHIPPED.name);
  await expect(page.locator('.play-picture canvas')).toBeVisible();

  // The credit: one quiet line, its link a part of the sentence.
  const credit = page.locator('main p.play-credit');
  await expect(credit).toHaveCount(1);
  await expect(credit).toHaveText(SHIPPED.credit.text);
  await expect(credit).toHaveClass(/(^|\s)quiet(\s|$)/);
  const code = credit.getByRole('link', { name: SHIPPED.credit.link.text, exact: true });
  await expect(code).toHaveAttribute('href', SHIPPED.credit.link.url);
  await expect(credit.getByRole('link')).toHaveCount(1);
  expect(await wordsWithoutCredit(page), 'no loaded word outside the credit line').not.toMatch(LOADED);
  // The notice, under the rest, with its link to the project page.
  const notice = page.getByRole('region', { name: 'What is recorded' });
  await expect(notice.getByRole('link', { name: SHIPPED.noticeLink.text, exact: true })).toHaveAttribute('href', SHIPPED.noticeLink.url);

  // The page as served has the name in its title before the visit answers.
  const html = await (await fetch(`${server.url}/`)).text();
  expect(html).toContain(`<title>${SHIPPED.name}</title>`);

  // A phone: the name in its heading and its title, and the same credit line.
  const phone = (await people.add('phone', { context: PHONE })).page;
  await openPlay(phone, server.url, '/', `${SHIPPED.name} needs a keyboard`);
  await expect(phone, 'the phone page\'s heading starts with the name, so it is the title alone').toHaveTitle(`${SHIPPED.name} needs a keyboard`);
  await expect(phone.locator('main p.play-credit')).toHaveText(SHIPPED.credit.text);
  await expect(phone.locator('main p.play-credit').getByRole('link', { name: SHIPPED.credit.link.text, exact: true })).toHaveAttribute('href', SHIPPED.credit.link.url);
  expect(await wordsWithoutCredit(phone)).not.toMatch(LOADED);
  expectCleanPages(people.all);
});

interface Head {
  title: string;
  /** Each meta tag's name or property in the head, with every content it has (a tag given twice has two). */
  meta: Record<string, string[]>;
  /** Meta tags the parser put in the body (a head the server broke). */
  inBody: number;
}

/** The head of a page as served (not as the app changes it), read by the browser's own parser. */
async function servedHead(page: Page, url: string): Promise<Head> {
  const reply = await fetch(url);
  expect(reply.status, url).toBe(200);
  const html = await reply.text();
  return page.evaluate(`((source) => {
    const doc = new DOMParser().parseFromString(source, 'text/html');
    const meta = {};
    for (const tag of doc.head.querySelectorAll('meta[name], meta[property]')) {
      const key = tag.getAttribute('property') || tag.getAttribute('name');
      (meta[key] = meta[key] || []).push(tag.getAttribute('content') || '');
    }
    return { title: doc.title, meta, inBody: doc.body.querySelectorAll('meta').length };
  })(${JSON.stringify(html)})`) as Promise<Head>;
}

/** A PNG's size from its header (the IHDR chunk follows the 8-byte signature). */
function pngSize(bytes: Buffer): { width: number; height: number } | null {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(signature) || bytes.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test('link previews: play.html names the site, its description and its picture at whole addresses, stays noindex, and the studies\' page has none of it', async ({ site, people }) => {
  const research = await site.research();
  const play = await site.play();
  const file = playFileOf();
  const page = (await people.add('reader')).page;
  await page.goto('about:blank');

  // The play site: / and an invite link are the same page, with the same head.
  for (const path of ['/', '/j/K7RW3F9M']) {
    const head = await servedHead(page, `${play.url}${path}`);
    const one = (key: string) => {
      expect(head.meta[key], `${path}: one ${key}`).toHaveLength(1);
      return head.meta[key]![0]!;
    };
    expect(head.title, path).toBe(SITE_NAME);
    expect(head.inBody, `${path}: every tag is in the head`).toBe(0);
    expect(one('robots'), `${path}: search engines still leave it out`).toBe('noindex, nofollow');
    expect(one('description')).toBe(file.description);
    expect(one('og:type')).toBe('website');
    expect(one('og:site_name')).toBe(SITE_NAME);
    expect(one('og:title')).toBe(SITE_NAME);
    expect(one('og:description')).toBe(file.description);
    // Whole addresses, from PUBLIC_URL (the test sites run with http://localhost:<port>).
    expect(one('og:url')).toBe(`${play.url}/`);
    expect(one('og:image')).toBe(`${play.url}/play-preview.png`);
    expect(new URL(one('og:image')).origin, 'the picture is on the play site').toBe(play.url);
    expect(one('og:image:type')).toBe('image/png');
    expect([one('og:image:width'), one('og:image:height')]).toEqual(['1200', '630']);
    expect(one('og:image:alt').length, 'the picture has words for who cannot see it').toBeGreaterThan(20);
    expect(one('twitter:card')).toBe('summary_large_image');
    expect(one('twitter:title')).toBe(SITE_NAME);
    expect(one('twitter:description')).toBe(file.description);
    expect(`${one('description')} ${one('og:image:alt')}`).not.toMatch(LOADED);
  }

  // The picture itself: there, a PNG of 1200 by 630, small, and other sites may show it.
  const image = await fetch(`${play.url}/play-preview.png`);
  expect(image.status).toBe(200);
  expect(image.headers.get('content-type')).toMatch(/^image\/png\b/);
  expect(image.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
  const bytes = Buffer.from(await image.arrayBuffer());
  expect(pngSize(bytes)).toEqual({ width: 1200, height: 630 });
  expect(bytes.length, 'the picture stays small').toBeLessThan(200_000);
  // In the browser too: the page can load it.
  await page.goto(`${play.url}/`);
  await expectHeading(page, SITE_NAME);
  const src = (await page.locator('meta[property="og:image"]').getAttribute('content'))!;
  const drawn = await page.evaluate(`(async () => {
    const img = new Image();
    img.src = ${JSON.stringify(src)};
    await img.decode();
    return { width: img.naturalWidth, height: img.naturalHeight };
  })()`);
  expect(drawn).toEqual({ width: 1200, height: 630 });

  // The research site: the studies' page (its landing and a study link) has no description and no
  // preview tags, keeps its own title and noindex, and has no preview picture.
  for (const path of ['/', `/s/local-test?PROLIFIC_PID=${'a'.repeat(24)}&STUDY_ID=${'b'.repeat(24)}&SESSION_ID=${'c'.repeat(24)}`]) {
    const head = await servedHead(page, `${research.url}${path}`);
    expect(head.title, path).toBe('The orchard game');
    expect(head.meta['robots'], path).toEqual(['noindex, nofollow']);
    expect(head.inBody, path).toBe(0);
    const extra = Object.keys(head.meta).filter((key) => key === 'description' || key.startsWith('og:') || key.startsWith('twitter:'));
    expect(extra, `${path}: the studies' page has no description or preview tags`).toEqual([]);
  }
  expect((await fetch(`${research.url}/play-preview.png`)).status, 'the research site has no preview picture').toBe(404);
  expectCleanPages(people.all);
});

/** Clicks the focus veil if the field shows it (the page lost focus to another test browser). */
async function keepFocus(page: Page): Promise<void> {
  const veil = page.getByRole('button', { name: 'Click here to keep playing' });
  if (await veil.isVisible().catch(() => false)) await veil.click().catch(() => undefined);
}

/** Waits, pressing no key, until `ready` passes (the field's focus veil is clicked away meanwhile). */
async function waitStill(page: Page, ready: () => Promise<void>, timeout: number): Promise<void> {
  await expect(async () => {
    await keepFocus(page);
    await ready();
  }).toPass({ timeout, intervals: [500] });
}

/** The live region said the cue once each time the line showed, and never twice in a row. */
function expectSaidOnce(lines: GameLines): void {
  expect(lines.recording, 'the page was recorded').toBe(true);
  const shown = lines.field.filter((t) => t === GROWTH_CUE).length;
  const said = lines.live.filter((t) => t === GROWTH_CUE).length;
  expect(shown, 'the line showed').toBeGreaterThanOrEqual(1);
  expect(said, `said once each time it showed (live region: ${JSON.stringify(lines.live)})`).toBe(shown);
  const again = lines.live.filter((t, i) => i > 0 && t !== '' && t === lines.live[i - 1]);
  expect(again, 'the live region is never written again with the same words').toEqual([]);
  expect(lines.remounts, 'the live region stays the same element, so nothing is read twice').toBe(0);
}

test('the oranges have stopped growing: a quiet line in a game with Only eaters, said once, still, and never in a study', async ({ site, people }) => {
  const research = await site.research();
  const play = await site.play();

  // The play site: Only eaters, who never take out trash, and a person who stands still. Trash comes
  // every 1 to 2 seconds, so within the 20-second game the river holds more than 5 pieces.
  const visitor = await people.add('visitor');
  await recordGameLines(visitor.context);
  const page = visitor.page;
  await openPlay(page, play.url);
  await toReady(page);
  await chooseGroup(page, 'Only eaters');
  await startSolo(page);
  await playStarted(page);
  await expect(page, 'the game screen takes the play site\'s name').toHaveTitle(`The game: ${SITE_NAME}`);
  await expect(fieldLine(page), 'nothing to say while the river is clean').toHaveCount(0);
  await waitStill(page, () => expect(fieldLine(page)).toHaveText(GROWTH_CUE, { timeout: 1000 }), 30_000);

  // Quiet: a line over the field, not an alert; its words are in the screen's one polite live region.
  await expect(gameLiveLine(page)).toHaveText(GROWTH_CUE);
  expect(await fieldLine(page).getAttribute('role')).toBeNull();
  expect(await fieldLine(page).getAttribute('aria-live')).toBeNull();
  await expect(page.locator('.rc-game [role="alert"]')).toHaveCount(0);
  await expect(page.locator('.rc-game [role="status"], .rc-game [aria-live="polite"], .rc-game [aria-live="assertive"]').filter({ hasText: GROWTH_CUE }), 'said in one place only').toHaveCount(1);
  // Still, with reduced motion (every test browser asks for it): no animation, and it stays where it is.
  expect(await page.evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches")).toBe(true);
  expect(await page.evaluate("document.querySelector('.rc-game .rc-banner').getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length")).toBe(0);
  const before = await fieldLine(page).boundingBox();
  await page.waitForTimeout(1000);
  if (await fieldLine(page).isVisible()) expect(await fieldLine(page).boundingBox(), 'the line does not move').toEqual(before);

  // To the end of the game, still pressing nothing: it was said once each time it showed.
  const end = endButton(page, 'solo');
  await waitStill(page, () => expect(end).toBeVisible({ timeout: 1000 }), 60_000);
  expectSaidOnce(await takeGameLines(page));
  await end.click();
  await expectHeading(page, /^You ate /, 30_000);
  await expect(growthLine(page)).toHaveText(/^The oranges stopped growing for about .+, because the river held more than 5\spieces of trash\.$/);
  expect(playGames(play.dataDir).map((g) => [g.preset, g.ended_early])).toEqual([['eaters', null]]);

  // A study whose river is too full for the oranges to grow from the start (fixtures/config,
  // e2e-full-river): the game says nothing about it, then the study goes on to its code.
  const participant = await people.add('participant');
  await recordGameLines(participant.context);
  await intoGame(research, 'e2e-full-river', [participant]);
  await playStarted(participant.page);
  await expect(participant.page, 'a study keeps its own name').toHaveTitle('The game: The orchard game');
  await waitStill(participant.page, () => expect(continueOnResult(participant.page)).toBeVisible({ timeout: 1000 }), 60_000);
  const lines = await takeGameLines(participant.page);
  expect(lines.recording, 'the study\'s page was recorded').toBe(true);
  expect(lines.field.filter(Boolean), 'no line over a study\'s field').toEqual([]);
  expect(lines.live.filter((t) => /stopped growing/.test(t)), 'nothing said about it in a study').toEqual([]);
  await continueOnResult(participant.page).click();
  await expectDone(participant, { title: 'Thank you', code: 'RIVERDONE', button: { label: 'Back to Prolific', host: 'app.prolific.com' } });
  expect(participant.pageErrors).toEqual([]);
  expectCleanPages([visitor]);
});
