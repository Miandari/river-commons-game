// Every screen of a whole session, checked at 360 x 740 (flow screens), 1280 x 800, 1920 x 1080 and
// 200% zoom on 1280 x 800, light and dark, with reduced motion: nothing scrolling sideways, cut off
// or overlapping; text at 4.5:1 (large 3:1) and control outlines at 3:1 measured on the rendered
// page; landmarks, headings, labels, groups, live regions, the dots and the title; the word rules.
// The study (fixtures/studies/a11y-look.yaml) has every question type and the busiest HUD.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { auditScreen, Findings, liveRegions } from './lib/audit.js';
import { Capture, FLOW_VARIANTS, GAME_VARIANTS } from './lib/capture.js';
import { outDir, prolificLink } from './lib/env.js';
import { motionIn, noteTitle, runningAnimations, stepOf } from './lib/flow.js';
import { active, tabTo, walkTabs } from './lib/keyboard.js';
import { recordLiveRegions, takeLiveEvents, type LiveEvent } from './lib/live.js';
import { h1, newPerson, partner, quizAnswers, signal, waitForH1 } from './lib/people.js';

const STUDY = 'a11y-look';
const byId = (ids: string[]) => FLOW_VARIANTS.filter((v) => ids.includes(v.id));

test('every screen of a session at every size, light and dark, with reduced motion', async ({ browser }, testInfo) => {
  test.setTimeout(1_500_000);
  const findings = new Findings('look', outDir('look'));
  const a = await newPerson(browser);
  const b = await newPerson(browser);
  await recordLiveRegions(a.context);
  const page = a.page;
  const heard: Array<LiveEvent & { screen: string }> = [];
  const listen = async (screen: string) => heard.push(...(await takeLiveEvents(page)).map((e) => ({ ...e, screen })));
  const cap = await Capture.open(page);
  const quiz = quizAnswers(STUDY);
  const bMayPractise = signal();
  const bMayStart = signal();
  const partnerRun = partner(b.page, prolificLink(STUDY), { studyId: STUDY, beforePractice: bMayPractise.promise, beforeStart: bMayStart.promise, play: true });
  partnerRun.catch(() => undefined);
  const note = (screen: string, detail: string, check: 'live' | 'focus' | 'look' | 'title' = 'live', level: 'fail' | 'advice' = 'fail') =>
    findings.add({ screen, variant: cap.variant.id, check, level, detail });
  const flow = async (screen: string, step: string, extra: { walk?: boolean } = {}) => {
    await listen(screen);
    await auditScreen(cap, findings, screen, { variants: FLOW_VARIANTS, step: stepOf(step) });
    await noteTitle(page, findings, screen);
    const moving = await runningAnimations(page);
    for (const m of moving) note(screen, `an animation runs with reduced motion on: ${m}`, 'look');
    if (extra.walk) await walkTabs(page, cap, findings, screen);
  };
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();

  // ---------------------------------------------------------------- consent
  await page.goto(prolificLink(STUDY));
  await waitForH1(page, 'Consent to take part');
  await flow('consent', 'consent', { walk: true });
  await click('I agree');

  // ---------------------------------------------------------------- questions before, page 1, then its errors
  await waitForH1(page, 'Before the game');
  await flow('pre-1', 'pre', { walk: true });
  await click('Next');
  await expect(page.getByRole('status').filter({ hasText: 'answers need a change' })).toHaveCount(1);
  const afterErrors = await active(page);
  if (afterErrors?.name !== 'How old are you?') note('pre-1-errors', `after a check finds problems, focus is on "${afterErrors?.name}", expected the first question with a problem`, 'focus');
  for (const [id, name] of [
    ['q-age-input', 'the number box'],
    ['q-gender', 'the radio group'],
    ['q-games', 'the checkbox group'],
  ] as const) {
    const described = await page.evaluate((i) => {
      const el = document.getElementById(i)!;
      return (el.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((d) => document.getElementById(d)?.textContent ?? '')
        .join(' ');
    }, id);
    if (!/Please/.test(described)) note('pre-1-errors', `the problem message is not tied to ${name} with aria-describedby (it reads "${described}")`);
  }
  await listen('pre-1-errors');
  await flow('pre-1-errors', 'pre');
  await page.getByLabel('How old are you?').fill('30');
  await page.getByLabel('Woman').check();
  await page.getByLabel('Card games').check();
  await click('Next');

  // ---------------------------------------------------------------- page 2: the slider and a long text
  await page.getByRole('heading', { name: 'Page 2 of 2' }).waitFor();
  await flow('pre-2', 'pre', { walk: true });
  await tabTo(page, 'About how many hours a week do you play games?', { role: 'slider' });
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('slider')).toHaveAttribute('aria-valuetext', '20 hours');
  await page.keyboard.press('End');
  await expect(page.getByRole('slider')).toHaveAttribute('aria-valuenow', '40');
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('slider')).toHaveAttribute('aria-valuenow', '39');
  await auditScreen(cap, findings, 'pre-2-answered', { variants: byId(['w360-light', 'w1280-dark', 'zoom200-light']), step: stepOf('pre') });
  await click('Continue');

  // ---------------------------------------------------------------- instructions, every page
  await page.waitForFunction(() => (document.querySelector('h1')?.textContent ?? '') !== 'Before the game');
  for (let i = 1; i < 30; i++) {
    const title = await h1(page);
    const screen = `instr-${String(i).padStart(2, '0')}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    await flow(screen, 'instructions', { walk: i === 1 });
    const demo = await page.locator('.rc-demo-field').count();
    if (demo) {
      const moving = await motionIn(page, cap, '.rc-demo-field');
      if (moving && moving > 0.002) note(screen, `the demo keeps moving with reduced motion on (${(moving * 100).toFixed(1)}% of it changed in 1.5 s) and has no way to pause it`, 'look', 'advice');
    }
    const last = await page.getByRole('button', { name: 'Go to the quiz' }).count();
    await click(last ? 'Go to the quiz' : 'Next');
    if (last) break;
    await page.waitForFunction((before) => (document.querySelector('h1')?.textContent ?? '') !== before, title);
  }

  // ---------------------------------------------------------------- quiz, a wrong try, then right
  await waitForH1(page, 'Questions about the rules');
  await flow('quiz', 'quiz', { walk: true });
  await click('Check my answers');
  await expect(page.getByRole('status').filter({ hasText: 'have no answer yet' })).toHaveCount(1);
  await listen('quiz-missing');
  await auditScreen(cap, findings, 'quiz-missing', { variants: byId(['w360-light', 'w1280-light', 'zoom200-dark']), step: stepOf('quiz') });
  for (const [i, q] of quiz.entries()) {
    const label = i === 0 ? q.choices.find((c) => c !== q.answer)! : q.answer;
    await page.locator('fieldset.question').nth(i).getByLabel(label, { exact: true }).check();
  }
  await click('Check my answers');
  await page.getByText(/answers were right/).waitFor();
  const focusAfterTry = await active(page);
  if (focusAfterTry?.tag === 'h1') note('quiz-retry', 'after a wrong try the screen is drawn anew with the result already in its status region and focus on the title, so a screen reader hears the title but likely not "N of M answers were right"', 'live', 'advice');
  await flow('quiz-retry', 'quiz');
  await page.locator('fieldset.question').first().getByLabel(quiz[0]!.answer, { exact: true }).check();
  await click('Check my answers');

  // ---------------------------------------------------------------- practice
  await waitForH1(page, 'Practice round');
  await flow('practice-intro', 'practice');
  await click('Start the practice round');
  await page.waitForSelector('.rc-game .rc-hud');
  await page.waitForFunction(() => !document.querySelector('.rc-card'), null, { timeout: 20_000 });
  for (const key of ['ArrowUp', 'ArrowRight']) await page.keyboard.press(key);
  await auditScreen(cap, findings, 'practice-field', { variants: GAME_VARIANTS, field: true });
  await noteTitle(page, findings, 'practice-field');
  await click('End practice');
  await page.locator('.rc-card h2').waitFor();
  await auditScreen(cap, findings, 'practice-result', { variants: GAME_VARIANTS, field: true });
  await click('Continue');

  // ---------------------------------------------------------------- waiting, alone
  await waitForH1(page, 'Waiting for other players');
  await page.getByText(/of 2\u00a0players are here/).waitFor();
  await flow('waiting', 'waiting', { walk: true });
  const picture = await motionIn(page, cap, '.field-picture');
  if (picture && picture > 0.002) note('waiting', `the orchard picture keeps moving with reduced motion on (${(picture * 100).toFixed(1)}% changed in 1.5 s); FIELD.md says it becomes a still`, 'look');
  await page.getByRole('button', { name: 'Leave the study' }).click();
  const leaveFocus = await active(page);
  if (!leaveFocus) note('waiting-leave-asked', 'after "Leave the study", focus is lost', 'focus');
  await auditScreen(cap, findings, 'waiting-leave-asked', { variants: byId(['w360-light', 'w1280-dark', 'zoom200-light']), step: stepOf('waiting') });
  await click('Keep waiting');

  // ---------------------------------------------------------------- the ready check
  bMayPractise.open();
  await waitForH1(page, 'Your group is ready', 120_000);
  expect(await page.title(), 'the tab title says the game is ready').toBe('Your game is ready to start');
  const startFocus = await active(page);
  if (startFocus?.name !== 'Start') note('ready-check', `in the ready check focus is on "${startFocus?.name}", not Start`, 'focus');
  await flow('ready-check', 'waiting');
  await click('Start');
  await waitForH1(page, 'You are ready');
  await flow('ready-pressed', 'waiting');
  bMayStart.open();

  // ---------------------------------------------------------------- the game
  // Whatever comes first is checked as it shows: the countdown, play, running out of health (after
  // 30 s without an orange), the break (which can come early when everyone is out), the result.
  await page.waitForSelector('.rc-game .rc-hud', { timeout: 60_000 });
  const few = GAME_VARIANTS.filter((v) => v.id.startsWith('w1280') || v.id === 'zoom200-light');
  const done = new Set<string>();
  const gameEnds = Date.now() + 300_000;
  while (Date.now() < gameEnds) {
    const now = await page.evaluate(() => ({
      card: (document.querySelector('.rc-card h2')?.textContent ?? '').trim(),
      count: Boolean(document.querySelector('.rc-count')),
      banner: (document.querySelector('.rc-banner')?.textContent ?? '').trim(),
      button: Boolean(document.querySelector('.rc-card button')),
      timer: (document.querySelector('.rc-hud .rc-stat-value')?.textContent ?? '').trim(),
    }));
    await listen('game');
    if (now.card === 'The game is over' && now.button) break;
    if (/^Round \d+ is over$/.test(now.card) && !done.has('break')) {
      done.add('break');
      await auditScreen(cap, findings, 'game-break', { variants: few, field: true });
    } else if (/ran out of health/.test(now.banner) && !done.has('out')) {
      done.add('out');
      await auditScreen(cap, findings, 'game-out', { variants: few, field: true });
    } else if (now.count && !done.has('countdown')) {
      done.add('countdown');
      await auditScreen(cap, findings, 'game-countdown', { variants: GAME_VARIANTS.slice(0, 1), field: true });
    } else if (!now.card && !now.count && !now.banner && now.timer && now.timer !== '0:50' && !done.has('play')) {
      done.add('play');
      await noteTitle(page, findings, 'game-play');
      await auditScreen(cap, findings, 'game-play', { variants: GAME_VARIANTS, field: true });
    }
    await page.waitForTimeout(200);
  }
  for (const part of ['play', 'break']) if (!done.has(part)) note('game', `the game ended before its ${part} screen could be checked`, 'look', 'advice');
  await page.locator('.rc-card button').waitFor();
  await listen('game-result');
  await auditScreen(cap, findings, 'game-result', { variants: GAME_VARIANTS, field: true });
  await click('Continue');

  // ---------------------------------------------------------------- questions after, with errors
  await waitForH1(page, 'After the game');
  await flow('post', 'post', { walk: true });
  await click('Continue');
  await expect(page.getByRole('status').filter({ hasText: 'answers need a change' })).toHaveCount(1);
  await listen('post-errors');
  await auditScreen(cap, findings, 'post-errors', { variants: byId(['w360-light', 'w1280-light', 'w1280-dark', 'zoom200-light']), step: stepOf('post') });
  await tabTo(page, /^1\b/, { role: 'radio' });
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await tabTo(page, 'About how much of your time did you spend removing trash?', { role: 'slider' });
  await page.keyboard.press('Home');
  await expect(page.getByRole('slider')).toHaveAttribute('aria-valuetext', '0%');
  await click('Continue');

  // ---------------------------------------------------------------- done
  await waitForH1(page, 'Thank you');
  await flow('done', 'done', { walk: true });
  const regions = await liveRegions(page);
  if (!regions.length) note('done', 'the done screen has no live region for the copy result');

  await listen('done');
  // Errors and status changes must reach screen readers: as new words in a region already there.
  for (const [screen, words] of [
    ['pre-1-errors', /answers need a change/],
    ['quiz-missing', /have no answer yet/],
    ['post-errors', /answers need a change/],
  ] as const) {
    const event = heard.find((e) => words.test(e.text));
    if (!event) note(screen, `"${words.source}" never reached a live region`, 'live');
    else if (event.kind === 'inserted' && event.role !== 'alert') note(screen, `"${event.text}" came in a status region added with its words, which screen readers often skip`, 'live');
  }
  const skipped = new Map<string, Set<string>>();
  for (const e of heard.filter((x) => x.kind === 'inserted' && x.role !== 'alert')) {
    const key = e.text.replace(/\d+/g, 'N').slice(0, 90);
    skipped.set(key, (skipped.get(key) ?? new Set()).add(e.screen));
  }
  for (const [text, screens] of skipped) {
    findings.add({ screen: [...screens].join(', '), variant: '', check: 'live', level: 'advice', detail: `a status region was added with its words already in it, so it may not be read out: "${text}"` });
  }
  writeFileSync(join(findings.dir, 'live-events.json'), JSON.stringify(heard, null, 2));

  const titles = new Set(findings.titles.map((t) => t.title));
  if (titles.size <= 2) {
    findings.add({
      screen: 'all',
      variant: '',
      check: 'title',
      level: 'fail',
      detail: `the tab title does not follow the screen: it is ${[...titles].map((t) => `"${t}"`).join(' or ')} on all ${findings.titles.length} screens (only the ready check changes it)`,
    });
  }
  await partnerRun.catch((e) => findings.add({ screen: 'partner', variant: '', check: 'look', level: 'advice', detail: `the partner did not finish: ${String(e)}` }));
  for (const e of a.errors) findings.add({ screen: 'console', variant: '', check: 'look', level: 'advice', detail: e });
  findings.finish(testInfo);
  await cap.detach();
  await a.context.close();
  await b.context.close();
});
