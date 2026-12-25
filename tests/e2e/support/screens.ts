// What a participant does on each screen, as a person would: read the heading, press the buttons,
// answer the questions. Each helper first checks it is on the screen it expects, so a test fails
// at the screen that was wrong.
import { expect, type Locator, type Page } from '@playwright/test';

/** Generous limits: four browsers and a game share the machine with other tests. */
export const SCREEN_MS = 20_000;

export function heading(page: Page): Locator {
  return page.locator('h1');
}

export async function expectHeading(page: Page, text: string | RegExp, timeout = SCREEN_MS): Promise<void> {
  await expect(heading(page)).toHaveText(text, { timeout });
}

/**
 * The participant-facing word rules (SPEC 11): no em dashes or exclamation marks, and none of the
 * words that would tell people what is being studied.
 */
export async function expectPlainWords(page: Page): Promise<void> {
  const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  expect(text, 'an em dash on a participant screen').not.toContain('\u2014');
  expect(text, 'an exclamation mark on a participant screen').not.toContain('!');
  expect(text).not.toMatch(/cooperat|\bfair|punish|commons/i);
}

export function button(within: Page | Locator, name: string): Locator {
  return within.getByRole('button', { name, exact: true });
}

export async function agreeToConsent(page: Page): Promise<void> {
  await expectHeading(page, 'Consent to take part');
  await button(page, 'I agree').click();
}

export async function declineConsent(page: Page): Promise<void> {
  await expectHeading(page, 'Consent to take part');
  await button(page, 'I do not agree').click();
}

/** The e2e-prolific question before the game: "Are you ready to start?" */
export async function answerBefore(page: Page): Promise<void> {
  await expectHeading(page, 'Before the game');
  await page.getByLabel('Yes', { exact: true }).check();
  await button(page, 'Continue').click();
}

/** Goes through every instruction page with Next, then the last page's button. */
export async function readInstructions(page: Page): Promise<string[]> {
  const counter = page.locator('.page-count');
  await expect(counter).toHaveText(/^Page 1 of \d+$/, { timeout: SCREEN_MS });
  const total = Number(/of (\d+)/.exec((await counter.textContent()) ?? '')![1]);
  const titles: string[] = [];
  for (let at = 1; at < total; at++) {
    titles.push((await heading(page).textContent()) ?? '');
    await button(page, 'Next').click();
    await expect(counter).toHaveText(`Page ${at + 1} of ${total}`);
  }
  titles.push((await heading(page).textContent()) ?? '');
  await button(page, 'Go to the quiz').click();
  return titles;
}

export interface QuizAnswer {
  text: string;
  value: string;
}

/** Chooses one answer per quiz question (found by its text) and checks them. */
export async function answerQuiz(page: Page, answers: readonly QuizAnswer[]): Promise<void> {
  await expectHeading(page, 'Questions about the rules');
  for (const answer of answers) {
    await page.locator('fieldset', { hasText: answer.text }).locator(`input[type=radio][value="${answer.value}"]`).check();
  }
  await button(page, 'Check my answers').click();
}

const KEYS = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'w', 'a', 's', 'd'];

export function randomKey(): string {
  return KEYS[Math.floor(Math.random() * KEYS.length)]!;
}

/** Starts the practice round, moves about a little, ends it and goes on. */
export async function practise(page: Page): Promise<void> {
  await expectHeading(page, 'Practice round');
  await button(page, 'Start the practice round').click();
  const end = button(page, 'End practice');
  await expect(end).toBeVisible({ timeout: SCREEN_MS });
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press(randomKey());
    await page.waitForTimeout(250);
  }
  await end.click();
  await expect(resultCard(page)).toContainText('The practice round is over', { timeout: SCREEN_MS });
  await resultCard(page).getByRole('button', { name: 'Continue' }).click();
}

export async function expectWaiting(page: Page, timeout = SCREEN_MS): Promise<void> {
  await expectHeading(page, 'Waiting for other players', timeout);
}

/**
 * Waits until the waiting room's picture of the field is drawn and the label font has loaded, so
 * nothing the page loads by itself is still on its way (for tests that then stop the server).
 */
export async function waitingPictureDrawn(page: Page): Promise<void> {
  await expect(page.locator('.field-picture canvas')).toBeVisible({ timeout: SCREEN_MS });
  await page.waitForFunction(`document.fonts.check('600 14px "IBM Plex Sans"')`, null, { timeout: SCREEN_MS });
}

/** Waits for the ready check and presses Start. */
export async function pressStart(page: Page, timeout = 60_000): Promise<void> {
  await expectHeading(page, 'Your group is ready', timeout);
  await button(page, 'Start').click();
}

// ---------------------------------------------------------------- the game

/** The card over the field (countdown, result, connection messages). */
export function resultCard(page: Page): Locator {
  return page.locator('.rc-card');
}

/** The own letter in the bar above the field. */
export function ownLetter(page: Page): Locator {
  return page.locator('.rc-hud .rc-stat').filter({ has: page.locator('.rc-stat-label', { hasText: /^You$/ }) }).locator('.rc-letter');
}

/** "Time left" in the bar above the field, as m:ss. */
export function timeLeft(page: Page): Locator {
  return page.locator('.rc-hud .rc-stat').filter({ has: page.locator('.rc-stat-label', { hasText: /^Time left$/ }) }).locator('.rc-stat-value');
}

/** Seconds left in play from the bar, or null when it is not shown. */
export async function secondsLeft(page: Page): Promise<number | null> {
  const text = await timeLeft(page).textContent({ timeout: 1000 }).catch(() => null);
  const match = text ? /^(\d+):(\d\d)$/.exec(text.trim()) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** Waits until the field is shown with the own letter, and returns the letter. */
export async function joinedGame(page: Page, timeout = 30_000): Promise<string> {
  await expect(ownLetter(page)).toHaveText(/^[A-Z]$/, { timeout });
  return (await ownLetter(page).textContent())!.trim();
}

/** Waits for the countdown to be over (play has started). */
export async function playStarted(page: Page, timeout = 30_000): Promise<void> {
  await joinedGame(page, timeout);
  await expect(page.locator('.rc-count')).toHaveCount(0, { timeout });
}

/**
 * Presses keys until `done` says so (checked between presses), clicking the focus veil if it shows.
 * Returns how many keys were pressed.
 */
export async function playWhile(page: Page, keepGoing: () => Promise<boolean>, timeout = 90_000): Promise<number> {
  const until = Date.now() + timeout;
  let presses = 0;
  while (await keepGoing()) {
    if (Date.now() > until) throw new Error(`Still playing after ${timeout / 1000} s`);
    const veil = page.getByRole('button', { name: 'Click here to keep playing' });
    if (await veil.isVisible().catch(() => false)) await veil.click();
    await page.keyboard.press(randomKey()).catch(() => undefined);
    presses += 1;
    await page.waitForTimeout(300);
  }
  return presses;
}

/** Plays (pressing keys) for about `ms` milliseconds of the game. */
export async function playFor(page: Page, ms: number): Promise<number> {
  const until = Date.now() + ms;
  return playWhile(page, async () => Date.now() < until, ms + 10_000);
}

/** The result card's Continue (the game is over for this person). */
export function continueOnResult(page: Page): Locator {
  return resultCard(page).getByRole('button', { name: 'Continue' });
}

/** Plays until the game is over, then presses Continue on the result. */
export async function playToTheEnd(page: Page, timeout = 120_000): Promise<void> {
  const result = continueOnResult(page);
  await playWhile(page, async () => !(await result.isVisible().catch(() => false)), timeout);
  await expect(resultCard(page)).toContainText('The game is over');
  await result.click();
}

// ---------------------------------------------------------------- after the game

/** The e2e questions after the game: a 5-point scale (and an optional note). */
export async function answerAfter(page: Page, note?: string): Promise<void> {
  await expectHeading(page, 'After the game', 30_000);
  const likert = page.locator('.likert input[type=radio][value="4"]');
  if (await likert.count()) await likert.first().check();
  if (note !== undefined) await page.getByLabel('Any notes?').fill(note);
  await button(page, 'Continue').click();
}

/** The done screen's completion code box, or null when there is none. */
export async function shownCode(page: Page): Promise<string | null> {
  const code = page.locator('.code-box .code');
  return (await code.count()) ? ((await code.textContent()) ?? '').trim() : null;
}

/** Presses the done screen's button and waits until the browser is at `host`. Returns the address. */
export async function followDoneButton(page: Page, label: string, host: string): Promise<URL> {
  const link = page.getByRole('link', { name: label, exact: true });
  await expect(link).toBeVisible({ timeout: SCREEN_MS });
  await link.click();
  await page.waitForURL((url) => url.hostname === host, { timeout: SCREEN_MS });
  return new URL(page.url());
}
