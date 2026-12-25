// Participants: a browser context per person (nothing may leave this machine: every request to
// another host is answered here), the quiz's right answers, and a partner who clicks through the
// flow with the mouse so the person under test has someone to play with.
import type { Browser, BrowserContext, BrowserContextOptions, Page } from '@playwright/test';
import { studyQuiz } from '@river/shared';
import { loadStudy } from '@river/shared/node';
import { CONFIG_DIR } from './env.js';

export interface Person {
  context: BrowserContext;
  page: Page;
  /** Requests to other hosts, answered with a stand-in page. */
  external: string[];
  errors: string[];
}

export async function newPerson(browser: Browser, options: BrowserContextOptions = {}): Promise<Person> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', colorScheme: 'light', ...options });
  const external: string[] = [];
  const errors: string[] = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return route.continue();
    external.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Stand-in</title><p>stand-in</p>' });
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('GL Driver')) errors.push(`console.error: ${m.text()}`);
  });
  return { context, page, external, errors };
}

/** The right answer's label for each quiz question, in order (the browser never gets the answers). */
export function quizAnswers(studyId: string): Array<{ text: string; answer: string; index: number; choices: string[] }> {
  const loaded = loadStudy(studyId, CONFIG_DIR);
  const condition = [...loaded.conditions.values()][0]!;
  return studyQuiz(loaded.study, { settings: condition.settings, map: condition.map }).map((q) => ({
    text: q.text,
    answer: q.choices.find((c) => c.value === q.answer)!.label,
    index: q.choices.findIndex((c) => c.value === q.answer),
    choices: q.choices.map((c) => c.label),
  }));
}

export async function h1(page: Page): Promise<string> {
  return page.evaluate(() => (document.querySelector('h1')?.textContent ?? '').trim());
}

export async function waitForH1(page: Page, title: string | RegExp, timeout = 60_000): Promise<void> {
  await page.waitForFunction(
    ([want, isRe]) => {
      const now = (document.querySelector('h1')?.textContent ?? '').trim();
      return isRe ? new RegExp(want as string).test(now) : now === want;
    },
    [typeof title === 'string' ? title : title.source, typeof title !== 'string'] as const,
    { timeout },
  );
}

export interface PartnerPlan {
  studyId: string;
  /** Resolves when the partner may start the practice round (so both reach the queue together). */
  beforePractice?: Promise<void>;
  /** Resolves when the partner may press Start in a ready check. */
  beforeStart?: Promise<void>;
  /** Press keys during the game. */
  play?: boolean;
  /** Stop (and return) as soon as this screen title shows. */
  stopAt?: string;
  /** Answer the quiz wrongly every time. */
  failQuiz?: boolean;
}

/**
 * Clicks through the flow from the link to the done screen, as a participant with a mouse would,
 * and returns the done screen's title. Throws if it gets stuck.
 */
export async function partner(page: Page, link: string, plan: PartnerPlan): Promise<string> {
  const quiz = quizAnswers(plan.studyId);
  await page.goto(link);
  const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click({ timeout: 10_000 });
  const deadline = Date.now() + 600_000;
  let practiced = false;
  let keyAt = 0;
  while (Date.now() < deadline) {
    const s = await page
      .evaluate(() => ({
        h1: (document.querySelector('h1')?.textContent ?? '').trim(),
        card: (document.querySelector('.rc-card h2')?.textContent ?? '').trim(),
        game: Boolean(document.querySelector('.rc-game')),
        buttons: [...document.querySelectorAll('button')].filter((b) => b.offsetParent !== null).map((b) => (b.textContent ?? '').trim()),
        code: Boolean(document.querySelector('.code')),
      }))
      .catch(() => null);
    if (!s) {
      await page.waitForTimeout(200);
      continue;
    }
    if (!s.game && s.code) return s.h1;
    if (plan.stopAt && s.h1 === plan.stopAt) return s.h1;
    try {
      if (s.game) {
        if (['The practice round is over', 'The game is over', 'You ran out of health'].includes(s.card) && s.buttons.includes('Continue')) await click('Continue');
        else if (s.buttons.includes('End practice')) {
          if (!practiced) await page.waitForTimeout(1500);
          practiced = true;
          await click('End practice');
        } else if (s.buttons.includes('Click here to keep playing')) await click('Click here to keep playing');
        else if (plan.play && Date.now() - keyAt > 700) {
          await page.keyboard.press(['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'][Math.floor(Math.random() * 4)]!);
          keyAt = Date.now();
        }
      } else if (s.buttons.includes('I agree')) await click('I agree');
      else if (s.h1 === 'Before the game' || s.h1 === 'After the game') await answerAll(page, s.buttons.includes('Next') ? 'Next' : 'Continue');
      else if (s.h1 === 'Questions about the rules') {
        for (const q of quiz) {
          const label = plan.failQuiz ? q.choices.find((c) => c !== q.answer)! : q.answer;
          await page.locator('fieldset', { hasText: q.text }).getByLabel(label, { exact: true }).check();
        }
        await click('Check my answers');
      } else if (s.h1 === 'Practice round') {
        await plan.beforePractice;
        await click('Start the practice round');
      } else if (s.h1 === 'Your group is ready') {
        await plan.beforeStart;
        await click('Start');
      } else if (s.h1 === 'Are you still there?') await click('I am still here');
      else if (s.buttons.includes('Next')) await click('Next');
      else if (s.buttons.includes('Go to the quiz')) await click('Go to the quiz');
      else if (s.buttons.includes('Go to the practice round')) await click('Go to the practice round');
    } catch {
      // The screen changed under the click; look again.
    }
    await page.waitForTimeout(250);
  }
  throw new Error('the partner did not reach the done screen');
}

/** Answers every question on the page with something allowed, then presses the button. */
export async function answerAll(page: Page, button: string): Promise<void> {
  for (const fieldset of await page.locator('fieldset.question').all()) {
    const choice = fieldset.locator('input[type=radio], input[type=checkbox]');
    if ((await choice.count()) && !(await fieldset.locator('input:checked').count())) await choice.nth(Math.min(1, (await choice.count()) - 1)).check({ force: true });
  }
  for (const input of await page.locator('.question input.input[inputmode]').all()) if (!(await input.inputValue())) await input.fill('30');
  for (const slider of await page.getByRole('slider').all()) if ((await slider.getAttribute('aria-valuenow')) === null) await slider.press('ArrowRight');
  await page.getByRole('button', { name: button, exact: true }).click();
}

/** A deferred promise, for one participant to wait on another. */
export function signal(): { promise: Promise<void>; open(): void } {
  let open!: () => void;
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
}
