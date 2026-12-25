// Space held or pressed just as a round ends (R21): the result card's Continue used to take the
// focus at once, so the Space still held from play (the punish key in some conditions) pressed it
// when let go, and the result with its scores was gone before anyone saw it. Now Continue waits a
// second before it can be pressed and only then takes the focus. Checked in the practice round,
// which runs in the browser, and in a two-seat game, whose end comes from the server.
import type { Page } from '@playwright/test';
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import { expectDone, intoGame } from '../support/journeys.js';
import {
  agreeToConsent,
  answerBefore,
  answerQuiz,
  button,
  expectHeading,
  expectWaiting,
  playStarted,
  playToTheEnd,
  playWhile,
  readInstructions,
  resultCard,
  secondsLeft,
} from '../support/screens.js';
import { quizKey } from '../support/study.js';

/** How long Continue waits on a result (CONTINUE_DELAY_MS in apps/client/src/game/hud/Overlays.tsx). */
const GUARD_MS = 1000;

interface KeyLog {
  /** performance.now() when the result card with the title was first on the page. */
  cardAt: number | null;
  keys: Array<{ type: string; code: string; at: number; repeat: boolean }>;
}

/**
 * Records every key event and the moment the result card appears, in the page's own clock. A
 * string, as this folder's tsconfig has no DOM types (the page runs it as it is).
 */
async function watchKeys(page: Page, title: string): Promise<void> {
  await page.evaluate(`(() => {
    const log = { cardAt: null, keys: [] };
    window.__keyLog = log;
    for (const type of ['keydown', 'keyup']) {
      window.addEventListener(type, (e) => log.keys.push({ type, code: e.code, at: performance.now(), repeat: e.repeat }), true);
    }
    const seen = () => [...document.querySelectorAll('.rc-card h2')].some((h) => h.textContent === ${JSON.stringify(title)});
    new MutationObserver(() => {
      if (log.cardAt === null && seen()) log.cardAt = performance.now();
    }).observe(document.body, { childList: true, subtree: true });
  })()`);
}

function keyLog(page: Page): Promise<KeyLog> {
  return page.evaluate('window.__keyLog') as Promise<KeyLog>;
}

/**
 * From the last second of play: Space held down (repeating, as a held key does) until the result
 * card shows, let go at once, and pressed once more, all while Continue still waits.
 */
async function spaceThroughTheEnd(page: Page, title: string): Promise<void> {
  await watchKeys(page, title);
  await expect.poll(async () => ((await secondsLeft(page)) ?? 99) <= 1, { timeout: 60_000, intervals: [100] }).toBe(true);
  const card = resultCard(page).filter({ hasText: title });
  const until = Date.now() + 15_000;
  await page.keyboard.down('Space');
  while (!(await card.isVisible())) {
    if (Date.now() > until) throw new Error(`No "${title}" card within 15 s of the last second of play`);
    // A key held down sends keydown again and again (repeat: true).
    await page.keyboard.down('Space');
    await page.waitForTimeout(30);
  }
  // Let go: a key up on a focused button presses it.
  await page.keyboard.up('Space');
  await page.keyboard.press('Space');

  // The test is only sound if the keys came while Continue was still waiting.
  const log = await keyLog(page);
  expect(log.cardAt, 'the page saw the result card').not.toBeNull();
  const space = log.keys.filter((k) => k.code === 'Space');
  expect(space.some((k) => k.type === 'keydown' && k.at < log.cardAt!), 'Space was down as the round ended').toBe(true);
  const lastUp = space.filter((k) => k.type === 'keyup').at(-1)!;
  expect(lastUp.at - log.cardAt!, 'ms from the result to the last Space up (must be inside the wait)').toBeLessThan(GUARD_MS);
}

/** The card is still up well after the wait, with the score, and Continue has the focus. */
async function resultStaysUp(page: Page, title: string): Promise<void> {
  await page.waitForTimeout(GUARD_MS + 500);
  const card = resultCard(page).filter({ hasText: title });
  await expect(card).toBeVisible();
  await expect(card.getByText(/^You scored \d+ points?\.$/)).toBeVisible();
  const proceed = card.getByRole('button', { name: 'Continue' });
  await expect(proceed).toBeEnabled();
  await expect(proceed).toBeFocused();
}

test('Space held and pressed as the practice round ends: the result stays up until Continue is pressed', async ({ servers, people }) => {
  const STUDY = 'e2e-prolific';
  const server = await servers.start();
  const quiz = quizKey(STUDY, server.configDir);
  const a = await people.add('A');
  await a.open(server, STUDY);
  await agreeToConsent(a.page);
  await answerBefore(a.page);
  await readInstructions(a.page);
  await answerQuiz(a.page, quiz.right);
  await expectHeading(a.page, 'Practice round');
  await button(a.page, 'Start the practice round').click();
  await expect(button(a.page, 'End practice')).toBeVisible();

  const title = 'The practice round is over';
  await spaceThroughTheEnd(a.page, title);
  await resultStaysUp(a.page, title);
  // Pressed after the wait (Space on the focused Continue), it goes on.
  await a.page.keyboard.press('Space');
  await expectWaiting(a.page);
  expectNoPageErrors([a]);
});

test('Space held and pressed as a two-seat game ends: the result with both scores stays up until Continue is pressed', async ({ servers, people }) => {
  const STUDY = 'e2e-ready';
  const server = await servers.start();
  const a = await people.add('A');
  const b = await people.add('B');
  await intoGame(server, STUDY, [a, b]);
  await Promise.all([playStarted(a.page), playStarted(b.page)]);

  const title = 'The game is over';
  const other = (async () => {
    await playToTheEnd(b.page);
    await expectHeading(b.page, 'Thank you', 30_000);
  })();
  await playWhile(a.page, async () => ((await secondsLeft(a.page)) ?? 99) > 3, 60_000);
  await spaceThroughTheEnd(a.page, title);
  await resultStaysUp(a.page, title);
  await expect(resultCard(a.page).locator('.rc-results .rc-chip')).toHaveCount(2);
  await a.page.keyboard.press('Space');
  await expectDone(a, { title: 'Thank you', code: 'READYDONE', button: { label: 'Back to Prolific', host: 'app.prolific.com' } });
  await other;
  expectNoPageErrors([a, b]);
});
