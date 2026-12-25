// The whole local-test flow with the keyboard alone (SPEC 11, Accessibility): from the link to the
// completion redirect, person A only presses Tab, Shift+Tab, Enter, Space and the arrow keys. On
// every screen the Tab order is walked both ways (every control reached, no trap, focus seen at
// each stop with 3:1 change), and after every step focus must land somewhere (not on the page).
// Person B clicks through with the mouse, so A has someone to play with.
import { expect, test, type Page } from '@playwright/test';
import { Findings } from './lib/audit.js';
import { Capture } from './lib/capture.js';
import { outDir, prolificLink } from './lib/env.js';
import { active, focusAfter, tabTo, walkTabs } from './lib/keyboard.js';
import { h1, newPerson, partner, quizAnswers, signal, waitForH1 } from './lib/people.js';

const STUDY = 'local-test';

test('local-test from the link to the completion code with the keyboard alone', async ({ browser }, testInfo) => {
  test.setTimeout(420_000);
  const findings = new Findings('keyboard', outDir('keyboard'));
  const a = await newPerson(browser, { permissions: ['clipboard-read', 'clipboard-write'] });
  const b = await newPerson(browser);
  const page = a.page;
  const cap = await Capture.open(page);
  const quiz = quizAnswers(STUDY);
  const aWaiting = signal();
  const partnerRun = partner(b.page, prolificLink(STUDY), { studyId: STUDY, beforePractice: aWaiting.promise, play: true });
  partnerRun.catch(() => undefined);

  /** After a key press that changes the screen: focus must be on something, not left on the page. */
  const landed = async (screen: string, expectFocus?: string | RegExp) => {
    const stop = await focusAfter(page, 2500);
    if (!stop) findings.add({ screen, variant: cap.variant.id, check: 'focus', level: 'fail', detail: 'focus is lost: after the key press nothing has focus (it is on the page itself)' });
    else if (expectFocus && !(typeof expectFocus === 'string' ? stop.name === expectFocus : expectFocus.test(stop.name)))
      findings.add({ screen, variant: cap.variant.id, check: 'focus', level: 'fail', detail: `focus went to ${stop.role} "${stop.name}", expected "${String(expectFocus)}"` });
    return stop;
  };
  const screen = async (name: string, title: string | RegExp, expectFocus?: string | RegExp) => {
    await waitForH1(page, title);
    await landed(name, expectFocus);
    await walkTabs(page, cap, findings, name);
    findings.titles.push({ screen: name, title: await page.title(), h1: await h1(page) });
  };
  const press = (key: string) => page.keyboard.press(key);

  await page.goto(prolificLink(STUDY));

  // Consent: the title takes focus, then Tab to "I agree".
  await screen('consent', 'Consent to take part', 'Consent to take part');
  await tabTo(page, 'I agree');
  await press('Enter');

  // Questions before: a radio group chosen with Space.
  await screen('pre', 'Before the game', 'Before the game');
  await tabTo(page, 'Yes', { role: 'radio' });
  await press('Space');
  expect(await page.getByRole('radio', { name: 'Yes' }).isChecked(), 'Space chooses the focused radio button').toBe(true);
  await tabTo(page, 'Continue');
  await press('Enter');

  // Instructions: Next until the last page.
  await page.waitForFunction(() => (document.querySelector('h1')?.textContent ?? '') !== 'Before the game');
  for (let i = 1; i < 30; i++) {
    const title = await h1(page);
    await screen(`instructions-${String(i).padStart(2, '0')}`, title, title);
    const last = await page.getByRole('button', { name: 'Go to the quiz' }).count();
    await tabTo(page, last ? 'Go to the quiz' : 'Next');
    await press('Enter');
    if (last) break;
    await page.waitForFunction((before) => (document.querySelector('h1')?.textContent ?? '') !== before, title);
  }

  // Quiz: Tab to each group, Space for the first choice, then the arrow keys to the right one.
  await screen('quiz', 'Questions about the rules', 'Questions about the rules');
  for (let q = 0; q < quiz.length; q++) {
    await tabToGroup(page, q);
    await press('Space');
    for (let i = 0; i < quiz[q]!.index; i++) await press('ArrowDown');
    const chosen = await page.locator('fieldset.question').nth(q).locator('input:checked').evaluate((el) => (el.closest('label')?.textContent ?? '').trim());
    expect(chosen, `quiz question ${q + 1} answered with the keyboard`).toBe(quiz[q]!.answer);
  }
  await tabTo(page, 'Check my answers');
  await press('Enter');

  // Practice: start it, move with the arrows, end it with Tab and Enter, Continue has focus.
  await screen('practice-intro', 'Practice round', 'Practice round');
  await tabTo(page, 'Start the practice round');
  await press('Enter');
  await page.waitForSelector('.rc-game .rc-hud');
  const inPractice = await active(page);
  findings.titles.push({ screen: 'practice-field', title: await page.title(), h1: await h1(page) });
  if (!inPractice) findings.add({ screen: 'practice-field', variant: cap.variant.id, check: 'focus', level: 'advice', detail: 'when the practice round starts, focus is left on the page (the keys still work; a screen reader is told nothing)' });
  await page.waitForTimeout(2500);
  for (const key of ['ArrowUp', 'ArrowLeft', 'KeyS', 'KeyD', 'ArrowRight']) {
    await press(key);
    await page.waitForTimeout(300);
  }
  // Space and Enter both press a focused button; during play the game holds Space for itself.
  await tabTo(page, 'Turn sound off');
  await press('Space');
  await page.waitForTimeout(300);
  if ((await active(page))?.name === 'Turn sound off') {
    findings.add({ screen: 'practice-field', variant: cap.variant.id, check: 'keyboard', level: 'advice', detail: 'during play Space does not press the focused button ("Turn sound off"); Enter does. The game takes Space (and prevents its default) even when a button has focus' });
    await press('Enter');
  }
  await tabTo(page, 'Turn sound on');
  await press('Enter');
  // The practice round of local-test lasts 10 s: walk the bar and end it early if it is still on.
  await walkTabs(page, cap, findings, 'practice-field', { look: false });
  if (await page.getByRole('button', { name: 'End practice' }).count()) {
    await tabTo(page, 'End practice');
    await press('Enter');
  }
  await page.waitForSelector('.rc-card h2');
  await landed('practice-result', 'Continue');
  await walkTabs(page, cap, findings, 'practice-result');
  await tabTo(page, 'Continue');
  await press('Enter');

  // Waiting: walk the screen, then let the partner come; Start takes focus in the ready check.
  await screen('waiting', 'Waiting for other players', 'Waiting for other players');
  aWaiting.open();
  await waitForH1(page, 'Your group is ready', 90_000);
  await landed('ready-check', 'Start');
  await walkTabs(page, cap, findings, 'ready-check', { look: false });
  await tabTo(page, 'Start');
  await press('Enter');

  // The game: arrows while it runs, Tab through the bar, then Continue on the result card.
  await page.waitForSelector('.rc-game .rc-hud', { timeout: 60_000 });
  await page.waitForFunction(() => !document.querySelector('.rc-card'), null, { timeout: 30_000 });
  findings.titles.push({ screen: 'game', title: await page.title(), h1: await h1(page) });
  const keys = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'KeyW', 'KeyA'];
  for (let i = 0; i < 12; i++) {
    await press(keys[i % keys.length]!);
    await page.waitForTimeout(400);
  }
  await walkTabs(page, cap, findings, 'game');
  // Back to the field: keys go to the window whatever has focus, so keep moving until the end.
  const ended = page.waitForSelector('.rc-card h2:text-is("The game is over")', { timeout: 90_000 });
  let over = false;
  void ended.then(() => (over = true));
  while (!over) {
    await press(keys[Math.floor(Math.random() * keys.length)]!);
    await page.waitForTimeout(500);
  }
  await page.waitForSelector('.rc-card button');
  await landed('game-result', 'Continue');
  await walkTabs(page, cap, findings, 'game-result');
  await tabTo(page, 'Continue');
  await press('Enter');

  // Questions after: a rating chosen with the arrow keys, and a typed note.
  await screen('post', 'After the game', 'After the game');
  await tabTo(page, /^1\b/, { role: 'radio' });
  await press('Space');
  for (let i = 0; i < 3; i++) await press('ArrowRight');
  expect(await page.locator('.likert input:checked').getAttribute('value'), 'the arrow keys move along the rating').toBe('4');
  await tabTo(page, /^Any notes\?/);
  await page.keyboard.type('Typed with the keyboard.');
  await tabTo(page, 'Continue');
  await press('Enter');

  // Done: copy the code, then follow the link (answered here, nothing leaves the machine).
  await screen('done', 'Thank you', 'Thank you');
  await tabTo(page, 'Copy code');
  await press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'The code is copied.' })).toHaveCount(1);
  const link = await tabTo(page, /Prolific/i);
  expect(link.tag).toBe('a');
  await Promise.all([page.waitForURL(/app\.prolific\.com/, { timeout: 15_000 }), press('Enter')]);
  expect(new URL(page.url()).searchParams.get('cc'), 'the completion code reaches the redirect').toBe('TESTDONE');

  await partnerRun.catch((e) => findings.add({ screen: 'partner', variant: '', check: 'keyboard', level: 'advice', detail: `the mouse partner did not finish: ${String(e)}` }));
  for (const e of a.errors) findings.add({ screen: 'console', variant: '', check: 'keyboard', level: 'advice', detail: e });
  findings.finish(testInfo);
  await cap.detach();
  await a.context.close();
  await b.context.close();
});

/** Tab until focus is on a radio button of the q-th question (counted from 0). */
async function tabToGroup(page: Page, q: number): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const inGroup = await page.evaluate((n) => {
      const el = document.activeElement;
      const fieldsets = [...document.querySelectorAll('fieldset.question')];
      return el instanceof HTMLInputElement && el.type === 'radio' && fieldsets.indexOf(el.closest('fieldset')!) === n;
    }, q);
    if (inGroup) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached quiz question ${q + 1}`);
}
