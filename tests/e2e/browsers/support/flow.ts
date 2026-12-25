// Moving through the study: the right quiz answers, a partner who goes through every step without
// checks, and the browser events a test cannot cause for real in a headless browser (losing window
// focus, hiding the tab).
import type { Page } from '@playwright/test';
import { studyQuiz } from '@river/shared';
import { loadStudy } from '@river/shared/node';
import type { Participant } from './participant.js';
import { assembleConfig } from './servers.js';

export interface QuizAnswer {
  text: string;
  answer: string;
}

export function quizAnswers(studyId: string): QuizAnswer[] {
  const loaded = loadStudy(studyId, assembleConfig());
  const condition = [...loaded.conditions.values()][0]!;
  return studyQuiz(loaded.study, { settings: condition.settings, map: condition.map }).map((q: QuizAnswer) => ({ text: q.text, answer: q.answer }));
}

export async function answerQuiz(page: Page, answers: readonly QuizAnswer[]): Promise<void> {
  for (const q of answers) {
    await page.locator('fieldset', { hasText: q.text }).locator(`input[type=radio][value="${q.answer}"]`).check();
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const KEYS = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD'];

interface Seen {
  h1: string;
  card: string;
  buttons: string[];
  game: boolean;
  doneLink: string | null;
}

async function seen(page: Page): Promise<Seen | null> {
  return page
    .evaluate(() => {
      const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
      const visible = (el: Element) => el.getBoundingClientRect().width > 0;
      const link = Array.from(document.querySelectorAll('a[href]')).find((a) => /prolific/i.test((a as HTMLAnchorElement).href));
      return {
        h1: clean(document.querySelector('h1')?.textContent),
        card: clean(document.querySelector('.rc-card h2')?.textContent),
        buttons: Array.from(document.querySelectorAll('button')).filter(visible).map((b) => clean(b.textContent)),
        game: Boolean(document.querySelector('.rc-game')),
        doneLink: link ? (link as HTMLAnchorElement).href : null,
      };
    })
    .catch(() => null);
}

/**
 * The second player: goes through every step as quickly as it can, waits before the practice round
 * until `atPractice` resolves (so both reach the waiting room close together), plays with random
 * keys, and stops on the done screen. Resolves with the done screen's link.
 */
export async function runPartner(person: Participant, quiz: readonly QuizAnswer[], atPractice: Promise<void>, deadlineMs = 240_000): Promise<string> {
  const { page } = person;
  await page.goto(person.link);
  const deadline = Date.now() + deadlineMs;
  let lastKey = 0;
  while (Date.now() < deadline) {
    const s = await seen(page);
    if (!s) {
      await sleep(200);
      continue;
    }
    // A covered button (WebKit's demo canvas lies over the instruction buttons) is pressed with the keyboard.
    const click = async (name: string) => {
      const button = page.getByRole('button', { name, exact: true }).first();
      try {
        await button.click({ timeout: 3000 });
      } catch {
        await button.focus().catch(() => undefined);
        await page.keyboard.press('Enter').catch(() => undefined);
      }
    };
    if (s.doneLink) return s.doneLink;
    if (s.game) {
      if (['The practice round is over', 'The game is over', 'You ran out of health'].includes(s.card)) await click('Continue');
      else if (s.buttons.includes('End practice')) await click('End practice');
      else if (s.buttons.includes('Click here to keep playing')) await click('Click here to keep playing');
      else if (Date.now() - lastKey > 500) {
        await page.keyboard.press(KEYS[Math.floor(Math.random() * KEYS.length)]!);
        lastKey = Date.now();
      }
      await sleep(150);
      continue;
    }
    if (s.buttons.includes('I agree')) await click('I agree');
    else if (s.h1 === 'Before the game') {
      await page.getByLabel('Yes', { exact: true }).check().catch(() => undefined);
      await click('Continue');
    } else if (s.h1 === 'Questions about the rules') {
      await answerQuiz(page, quiz);
      await click('Check my answers');
    } else if (s.h1 === 'Practice round') {
      await atPractice;
      await click('Start the practice round');
    } else if (s.h1 === 'Your group is ready') await click('Start');
    else if (s.h1 === 'After the game') {
      const likert = page.locator('.likert input[type=radio][value="4"]').first();
      if (await likert.count()) await likert.check().catch(() => undefined);
      await click('Continue');
    } else if (s.buttons.includes('Next')) await click('Next');
    else if (s.buttons.includes('Go to the quiz')) await click('Go to the quiz');
    await sleep(250);
  }
  throw new Error(`${person.name} did not reach the done screen in time`);
}

/**
 * The window loses focus. Headless browsers keep every page focused (Playwright emulates focus), so
 * this does what the browser would: document.hasFocus() turns false and the window gets a blur event.
 */
export async function loseFocus(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __xbHasFocus?: () => boolean };
    w.__xbHasFocus ??= Document.prototype.hasFocus;
    Document.prototype.hasFocus = () => false;
    window.dispatchEvent(new FocusEvent('blur'));
  });
}

/** The window gets focus back, as a browser does when the participant clicks into it. */
export async function regainFocus(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __xbHasFocus?: () => boolean };
    if (w.__xbHasFocus) Document.prototype.hasFocus = w.__xbHasFocus;
    window.dispatchEvent(new FocusEvent('focus'));
  });
}

/** The next pointer press anywhere gives the window its focus back (before the page sees the click). */
export async function regainFocusOnNextPress(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __xbHasFocus?: () => boolean };
    window.addEventListener(
      'pointerdown',
      () => {
        if (w.__xbHasFocus) Document.prototype.hasFocus = w.__xbHasFocus;
        window.dispatchEvent(new FocusEvent('focus'));
      },
      { capture: true, once: true },
    );
  });
}

/** The tab is hidden (another tab in front, a minimised window), as document.hidden and visibilitychange say. */
export async function hideTab(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

export async function showTab(page: Page): Promise<void> {
  await page.evaluate(() => {
    delete (document as unknown as Record<string, unknown>).hidden;
    delete (document as unknown as Record<string, unknown>).visibilityState;
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** Makes the page taller than the window and scrolls it, so a key that scrolls would show. Returns the scroll position. */
export async function makeScrollable(page: Page): Promise<number> {
  return page.evaluate(() => {
    const tall = document.createElement('div');
    tall.id = 'xb-tall';
    tall.style.height = '3000px';
    tall.setAttribute('aria-hidden', 'true');
    document.body.appendChild(tall);
    window.scrollTo(0, 120);
    return window.scrollY;
  });
}

export async function removeScrollable(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.getElementById('xb-tall')?.remove();
    window.scrollTo(0, 0);
  });
}

export async function scrollY(page: Page): Promise<number> {
  return page.evaluate(() => window.scrollY);
}

/** The xb-solo study: consent, the one-seat ready check, and into the game until its countdown is over. */
export async function enterSoloGame(person: Participant, link = person.link): Promise<void> {
  const { page } = person;
  await page.goto(link);
  await page.getByRole('button', { name: 'I agree' }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click({ timeout: 30_000 });
  await page.locator('.rc-hud .rc-letter').first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.locator('.rc-count').waitFor({ state: 'detached', timeout: 15_000 });
}

/** The HUD's time left, in seconds. */
export async function timeLeft(page: Page): Promise<number | null> {
  const text = await page.locator('.rc-stat', { hasText: 'Time left' }).locator('.rc-stat-value').textContent({ timeout: 2000 }).catch(() => null);
  const match = text ? /^(\d+):(\d\d)$/.exec(text.trim()) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** The title of the card over the field, or '' when there is none. */
export async function fieldCard(page: Page): Promise<string> {
  return page.evaluate(() => (document.querySelector('.rc-card h2')?.textContent ?? '').trim()).catch(() => '');
}
