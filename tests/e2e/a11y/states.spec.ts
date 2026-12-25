// The screens off the main path, checked like the main ones (every size, light and dark, reduced
// motion; layout, contrast, structure, words, keyboard): each done screen (declined, failed quiz,
// left the waiting room, waited too long), a missed ready check, another tab taking over, a paused
// study, a broken link, an unknown study, the bare site, the lab's typed id, a phone, a narrow
// window and 200% zoom at the start, and the banner when the server cannot be reached.
import { expect, test, type Browser, type TestInfo } from '@playwright/test';
import { auditScreen, Findings } from './lib/audit.js';
import { BASE_VARIANT, Capture, FLOW_VARIANTS } from './lib/capture.js';
import { admin, BASE, newIds, outDir, prolificLink } from './lib/env.js';
import { noteTitle, stepOf } from './lib/flow.js';
import { active, focusAfter, tabTo, walkTabs } from './lib/keyboard.js';
import { recordLiveRegions, takeLiveEvents } from './lib/live.js';
import { newPerson, partner, signal, waitForH1, type Person } from './lib/people.js';

const phoneOnly = FLOW_VARIANTS.filter((v) => v.id.startsWith('w360'));

/** One test's findings, a person, their capture, and a helper to check the current screen. */
async function setUp(browser: Browser, name: string, options: Parameters<typeof newPerson>[1] = {}) {
  const findings = new Findings(name, outDir(name));
  const person = await newPerson(browser, options);
  await recordLiveRegions(person.context);
  const cap = await Capture.open(person.page);
  const check = async (screen: string, variants = FLOW_VARIANTS, step?: string, walk = true) => {
    await auditScreen(cap, findings, screen, { variants, ...(step ? { step: stepOf(step) } : {}) });
    await noteTitle(person.page, findings, screen);
    if (walk) await walkTabs(person.page, cap, findings, screen);
  };
  /** Notes status regions that came with their words already in them, then fails on what broke a rule. */
  const wrapUp = async (testInfo: TestInfo) => {
    const events = await takeLiveEvents(person.page).catch(() => []);
    for (const e of events.filter((x) => x.kind === 'inserted' && x.role !== 'alert')) {
      findings.add({ screen: name, variant: '', check: 'live', level: 'advice', detail: `a status region was added with its words already in it, so it may not be read out: "${e.text.slice(0, 100)}"` });
    }
    findings.finish(testInfo);
  };
  return { findings, person, cap, check, wrapUp, page: person.page };
}

async function close(...people: Person[]) {
  for (const p of people) await p.context.close();
}

test('declined: the done screen after "I do not agree"', async ({ browser }, testInfo) => {
  const { findings, person, check, page, wrapUp } = await setUp(browser, 'state-declined');
  await page.goto(prolificLink('local-test'));
  await waitForH1(page, 'Consent to take part');
  await tabTo(page, 'I do not agree');
  await page.keyboard.press('Enter');
  await waitForH1(page, 'You chose not to take part');
  if (!(await focusAfter(page))) findings.add({ screen: 'done-declined', variant: '', check: 'focus', level: 'fail', detail: 'focus is lost after "I do not agree"' });
  await check('done-declined', FLOW_VARIANTS, 'done');
  await wrapUp(testInfo);
  await close(person);
});

test('failed quiz: the second wrong try ends the study', async ({ browser }, testInfo) => {
  const { findings, person, check, page, wrapUp } = await setUp(browser, 'state-failed-quiz');
  await partner(page, prolificLink('local-test'), { studyId: 'local-test', failQuiz: true });
  await waitForH1(page, 'Thank you for your time');
  await check('done-failed-quiz', FLOW_VARIANTS, 'done');
  await wrapUp(testInfo);
  await close(person);
});

test('leaving the waiting room with the keyboard, and its done screen', async ({ browser }, testInfo) => {
  const { findings, person, cap, check, page, wrapUp } = await setUp(browser, 'state-left');
  await partner(page, prolificLink('local-test'), { studyId: 'local-test', stopAt: 'Waiting for other players' });
  await tabTo(page, 'Leave the study');
  await page.keyboard.press('Enter');
  const asked = await active(page);
  if (!asked || !/Leaving ends the study/.test(asked.name)) findings.add({ screen: 'waiting-leave-asked', variant: '', check: 'focus', level: 'fail', detail: `after "Leave the study" focus is on ${asked ? `"${asked.name}"` : 'the page'}, expected the sentence that says what leaving does` });
  await walkTabs(page, cap, findings, 'waiting-leave-asked');
  await tabTo(page, 'Leave now');
  await page.keyboard.press('Enter');
  await waitForH1(page, 'You left the waiting room');
  await expect(page.getByText('You are paid for the time you waited.')).toBeVisible();
  await check('done-left', FLOW_VARIANTS, 'done');
  await wrapUp(testInfo);
  await close(person);
});

test('waiting past the limit: the no-group done screen', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const { findings, person, check, page, wrapUp } = await setUp(browser, 'state-timed-out');
  await partner(page, prolificLink('local-test'), { studyId: 'local-test', stopAt: 'Waiting for other players' });
  await waitForH1(page, 'No group this time', 90_000);
  await check('done-timed-out', FLOW_VARIANTS, 'done');
  await wrapUp(testInfo);
  await close(person);
});

test('a missed ready check: "Are you still there?" and the notice for the one who pressed Start', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const { findings, person, cap, check, page, wrapUp } = await setUp(browser, 'state-missed-check');
  const other = await newPerson(browser);
  const otherCap = await Capture.open(other.page);
  const ready = signal();
  await Promise.all([
    partner(page, prolificLink('local-test'), { studyId: 'local-test', stopAt: 'Your group is ready' }),
    partner(other.page, prolificLink('local-test'), { studyId: 'local-test', stopAt: 'Your group is ready' }).then(() => ready.open()),
  ]);
  await ready.promise;
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  // The other one never presses Start; the check runs out after 10 s.
  await waitForH1(other.page, 'Are you still there?', 30_000);
  if (!(await focusAfter(other.page))) findings.add({ screen: 'still-there', variant: '', check: 'focus', level: 'fail', detail: 'focus is lost when "Are you still there?" appears' });
  await auditScreen(otherCap, findings, 'still-there', { variants: FLOW_VARIANTS, step: stepOf('waiting') });
  await walkTabs(other.page, otherCap, findings, 'still-there');
  await waitForH1(page, 'Waiting for other players', 30_000);
  await expect(page.getByText('Not everyone pressed Start in time')).toBeVisible();
  void cap;
  await check('waiting-after-missed-check', FLOW_VARIANTS, 'waiting', false);
  await other.page.getByRole('button', { name: 'Leave the study' }).click();
  await waitForH1(other.page, 'You left the waiting room');
  await otherCap.detach();
  await wrapUp(testInfo);
  await close(person, other);
});

test('another tab takes over, and taking it back with the keyboard', async ({ browser }, testInfo) => {
  const { findings, person, check, page, wrapUp } = await setUp(browser, 'state-taken-over');
  const link = prolificLink('local-test');
  await page.goto(link);
  await waitForH1(page, 'Consent to take part');
  const second = await person.context.newPage();
  await second.goto(link);
  await waitForH1(second, 'Consent to take part');
  // The browser tells the first tab through local storage when the second opens the study, so it
  // says so at once, without waiting for a press.
  await page.bringToFront();
  await waitForH1(page, 'This study is open in another tab', 20_000);
  if (!(await focusAfter(page))) findings.add({ screen: 'taken-over', variant: '', check: 'focus', level: 'fail', detail: 'focus is lost when the takeover screen appears' });
  await check('taken-over');
  await tabTo(page, 'Go on in this tab');
  await page.keyboard.press('Enter');
  await waitForH1(page, 'Consent to take part');
  if (!(await focusAfter(page))) findings.add({ screen: 'taken-over', variant: '', check: 'focus', level: 'fail', detail: 'focus is lost after "Go on in this tab"' });
  await wrapUp(testInfo);
  await close(person);
});

test('a paused study', async ({ browser }, testInfo) => {
  const { findings, person, check, page, wrapUp } = await setUp(browser, 'state-paused');
  await admin('POST', '/studies/pilot-prolific/pause');
  try {
    await page.goto(prolificLink('pilot-prolific'));
    await waitForH1(page, 'Not open right now');
    await expect(page.getByText('The study is paused for now.')).toBeVisible();
    await check('paused');
  } finally {
    await admin('POST', '/studies/pilot-prolific/resume');
  }
  await wrapUp(testInfo);
  await close(person);
});

test('a broken link, an unknown study, the bare site and the lab start', async ({ browser }, testInfo) => {
  const { findings, person, check, page, wrapUp } = await setUp(browser, 'state-errors');
  await page.goto(`${BASE}/s/local-test`);
  await waitForH1(page, 'This study link is not complete');
  await check('bad-link');
  const ids = newIds();
  await page.goto(`${BASE}/s/no-such-study?PROLIFIC_PID=${ids.pid}&STUDY_ID=${ids.studyId}&SESSION_ID=${ids.sessionId}`);
  await waitForH1(page, 'There is no study here');
  await check('unknown-study');
  await page.goto(`${BASE}/`);
  await waitForH1(page, 'Online studies');
  await check('landing');
  await page.goto(`${BASE}/s/lab`);
  await waitForH1(page, 'Start a session');
  await check('lab-typed-id');
  await tabTo(page, 'Start');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('Please type the participant ID.');
  const focus = await active(page);
  if (focus?.name !== 'Participant ID') findings.add({ screen: 'lab-typed-id-error', variant: '', check: 'focus', level: 'advice', detail: `after the empty Start, focus stays on "${focus?.name}" instead of moving to the box that needs the ID` });
  await check('lab-typed-id-error', FLOW_VARIANTS, undefined, false);
  await wrapUp(testInfo);
  await close(person);
});

const PHONE = {
  viewport: { width: 360, height: 740 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 3,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
};

test('a phone: "Please use a computer" at the first step and later', async ({ browser }, testInfo) => {
  const { findings, person, cap, page, wrapUp } = await setUp(browser, 'state-phone', PHONE);
  const ids = newIds();
  await page.goto(prolificLink('local-test', ids));
  await waitForH1(page, 'Please use a computer');
  await auditScreen(cap, findings, 'phone-first-step', { variants: phoneOnly.map((v) => ({ ...v, dpr: 3, mobile: true })), restore: false });
  await noteTitle(page, findings, 'phone-first-step');
  // On a computer, agree, then open the same link on the phone again.
  const desk = await newPerson(browser);
  await desk.page.goto(prolificLink('local-test', ids));
  await waitForH1(desk.page, 'Consent to take part');
  await desk.page.getByRole('button', { name: 'I agree' }).click();
  await waitForH1(desk.page, 'Before the game');
  await page.goto(prolificLink('local-test', ids));
  await waitForH1(page, 'Please use a computer');
  await expect(page.getByText('You will go on from where you are now.')).toBeVisible();
  await auditScreen(cap, findings, 'phone-later-step', { variants: phoneOnly.map((v) => ({ ...v, dpr: 3, mobile: true })), restore: false });
  await wrapUp(testInfo);
  await close(person, desk);
});

test('a narrow window at the start, 200% zoom at the start, and going on once wide enough', async ({ browser }, testInfo) => {
  const { findings, person, cap, page, wrapUp } = await setUp(browser, 'state-narrow', { viewport: { width: 360, height: 740 } });
  await page.goto(prolificLink('local-test'));
  await waitForH1(page, 'Please make the window wider');
  await auditScreen(cap, findings, 'narrow-window', { variants: phoneOnly, restore: false });
  await noteTitle(page, findings, 'narrow-window');
  await cap.setVariant(BASE_VARIANT);
  await waitForH1(page, 'Consent to take part', 10_000);
  const landed = await focusAfter(page);
  if (landed?.tag !== 'h1') findings.add({ screen: 'narrow-window', variant: '', check: 'focus', level: 'fail', detail: `once the window is wide enough, focus is on ${landed ? `"${landed.name}"` : 'the page'}, not the new title` });

  // 200% zoom on a 1280 x 800 laptop: 640 CSS pixels wide. The study asks for a window at least
  // 900 wide (device.minWidth), and a narrower one is a device problem (SPEC 9), so the start screen
  // asks for more room. The window cannot be made wider here; zooming out is what helps, so the
  // screen must say how. That the study waits for it is noted for the researchers.
  const zoomed = await newPerson(browser, { viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 });
  const zoomCap = await Capture.open(zoomed.page);
  await zoomed.page.goto(prolificLink('local-test'));
  await waitForH1(zoomed.page, /./);
  const title = (await zoomed.page.locator('h1').textContent()) ?? '';
  if (title === 'Please make the window wider') {
    const words = (await zoomed.page.locator('main').innerText()).replace(/\s+/g, ' ');
    const zoom = { screen: 'zoom200-start', variant: 'zoom200-light', check: 'look' } as const;
    if (!/zooming out/i.test(words) || !/minus key/i.test(words)) {
      findings.add({ ...zoom, level: 'fail', detail: `at 200% zoom on a 1280 x 800 laptop the window cannot be made wider, and the screen does not say how to zoom out: "${words.slice(0, 220)}"` });
    }
    findings.add({ ...zoom, level: 'advice', detail: `at 200% zoom on a 1280 x 800 laptop the study goes on only once the page is zoomed out (it asks for 900 pixels): "${words.slice(0, 220)}"` });
    await auditScreen(zoomCap, findings, 'zoom200-start', { variants: FLOW_VARIANTS.filter((v) => v.id.startsWith('zoom200')), restore: false });
  }
  await zoomCap.detach();
  await wrapUp(testInfo);
  await close(person, zoomed);
});

test('the banner when the server cannot be reached', async ({ browser }, testInfo) => {
  const { findings, person, cap, page, wrapUp } = await setUp(browser, 'state-unreachable');
  await page.goto(prolificLink('local-test'));
  await waitForH1(page, 'Consent to take part');
  await page.route('**/api/session/step', (route) => route.abort('connectionrefused'));
  await page.getByRole('button', { name: 'I agree' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'The server cannot be reached right now' })).toHaveCount(1);
  await auditScreen(cap, findings, 'unreachable', { variants: FLOW_VARIANTS, step: stepOf('consent') });
  await walkTabs(page, cap, findings, 'unreachable');
  await page.unroute('**/api/session/step');
  await tabTo(page, 'Try now');
  await page.keyboard.press('Enter');
  await waitForH1(page, 'Before the game', 20_000);
  await wrapUp(testInfo);
  await close(person);
});
