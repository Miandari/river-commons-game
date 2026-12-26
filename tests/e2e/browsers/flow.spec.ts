// The whole local-test study in one browser engine: one participant (checked at every screen, with
// pictures in light and dark) and a partner in the same engine who goes through quickly, so the
// two meet in the waiting room and play the 30-second game together. Along the way: fonts, the
// demos, practice, waiting picture and game field draw, keys reach the server and do not scroll,
// the focus veil, sound after a gesture, drafts and the session surviving a refresh, the copy
// button and the completion redirect. Console errors and CSP violations are collected throughout
// and checked at the end (soft checks, so one problem does not hide the rest).
import { expect, test, type Locator, type Page } from '@playwright/test';
import { seatEvents, sessionRow } from './support/db.js';
import {
  answerQuiz,
  loseFocus,
  makeScrollable,
  quizAnswers,
  regainFocus,
  regainFocusOnNextPress,
  removeScrollable,
  runPartner,
  scrollY,
  sleep,
} from './support/flow.js';
import { appViolations, audioSummary, newParticipant, pageRecord, unexpectedConsole, type Participant } from './support/participant.js';
import { checkField, looksDrawn, nextH1, slug, snap as takeSnapshot, type FieldCheck } from './support/screens.js';
import { browserOf, type BrowserName } from './support/servers.js';

const STUDY = 'local-test';
const DONE_URL = 'https://app.prolific.com/submissions/complete?cc=TESTDONE';
const GAME_KEYS = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD'] as const;
const KEY_DIRECTIONS = ['up', 'left', 'down', 'right', 'up', 'left', 'down', 'right'];

test.describe.configure({ retries: 0 });

test('a participant goes through the whole local-test study and plays a partner', async ({ browser, baseURL }, testInfo) => {
  const engine = browserOf(testInfo.project.name);
  const quiz = quizAnswers(STUDY);
  const me = await newParticipant(browser, { name: 'participant', baseURL: baseURL!, study: STUDY, clipboard: 'record' });
  const partner = await newParticipant(browser, { name: 'partner', baseURL: baseURL!, study: STUDY });
  let openPractice!: () => void;
  const partnerAtPractice = new Promise<void>((resolve) => (openPractice = resolve));
  const partnerDone = runPartner(partner, quiz, partnerAtPractice);
  partnerDone.catch(() => undefined);
  const page = me.page;
  const fields: Array<{ where: string } & FieldCheck> = [];
  /** The participant's audio contexts when the group was ready (the done page has none of its own). */
  let audioAtReady: string[] | null = null;
  /** Pictures in light and dark; nothing may cover a button or link, and no field may outgrow its box. */
  const snap = async (key: string, options: { animated?: boolean } = {}) => {
    const shot = await takeSnapshot(page, engine, key, options);
    for (const scheme of ['light', 'dark'] as const) {
      expect.soft(shot.layouts[scheme].covered, `${key} (${scheme}): buttons and links are not covered`).toEqual([]);
      expect.soft(shot.layouts[scheme].overflowing, `${key} (${scheme}): the field stays inside its box`).toEqual([]);
      expect.soft(shot.layouts[scheme].doc.scrollWidth, `${key} (${scheme}): no sideways scrolling`).toBeLessThanOrEqual(shot.layouts[scheme].doc.clientWidth);
    }
    return shot;
  };
  /** Clicks a button as a participant would; if something covers it, says so and uses the keyboard to go on. */
  const press = async (button: Locator, what: string) => {
    await button.scrollIntoViewIfNeeded();
    const coveredBy = await button.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return hit && !el.contains(hit) ? hit.tagName.toLowerCase() : null;
    });
    expect.soft(coveredBy, `${what}: nothing covers the button`).toBeNull();
    // A field still growing may cover the button only after the check, so a click that cannot land counts too.
    const clicked = coveredBy ? false : await button.click({ timeout: 4000 }).then(() => true, () => false);
    if (!clicked) {
      if (!coveredBy) expect.soft(false, `${what}: the button could not be clicked (something lies over it)`).toBe(true);
      await button.focus();
      await page.keyboard.press('Enter');
    }
  };
  const look = async (where: string, host: string) => {
    const check = await checkField(page.locator(host).first());
    fields.push({ where, ...check });
    expect.soft(looksDrawn(check.colours), `${where}: the field is drawn (${JSON.stringify(check.colours)})`).toBe(true);
    expect.soft(['webgl', 'webgl2', 'canvas'], `${where}: renderer`).toContain(check.renderer);
    return check;
  };

  try {
    await test.step('consent, and sound unlocks with the first click', async () => {
      await page.goto(me.link);
      await expect(page.locator('h1')).toHaveText('Consent to take part');
      await checkFonts(page, me);
      await snap('01-consent');
      expect((await pageRecord(page)).audio, 'no audio context before a gesture').toHaveLength(0);
      await page.getByRole('button', { name: 'I agree' }).click();
      await expect.poll(async () => (await pageRecord(page)).audio.length, { message: 'an audio context after the first click' }).toBe(1);
      await expect.poll(async () => (await pageRecord(page)).audio[0]?.state, { message: 'the audio context runs after the click' }).toBe('running');
    });

    await test.step('questions before: an answer survives a refresh', async () => {
      await expect(page.locator('h1')).toHaveText('Before the game');
      await snap('02-before-the-game');
      await page.getByLabel('Yes', { exact: true }).check();
      const token = await storedToken(page);
      const tab = await tabId(page);
      expect(token, 'the session token is in localStorage').toBeTruthy();
      expect(tab, 'the tab id is in sessionStorage').toBeTruthy();
      await page.reload();
      await expect(page.locator('h1')).toHaveText('Before the game');
      await expect.soft(page.getByLabel('Yes', { exact: true }), 'the draft answer is kept').toBeChecked();
      expect.soft(await storedToken(page), 'same token after a refresh').toBe(token);
      expect.soft(await tabId(page), 'same tab id after a refresh').toBe(tab);
      await expect.soft(page.getByText('You are back where you left off.'), 'no "back" notice after a quick refresh').toHaveCount(0);
      await page.getByLabel('Yes', { exact: true }).check();
      await page.getByRole('button', { name: 'Continue' }).click();
    });

    await test.step('instructions: every page, its demo drawn and moving, a refresh keeps the page', async () => {
      let title = await nextH1(page, 'Before the game');
      for (let i = 1; title !== 'Questions about the rules'; i++) {
        const host = (await page.locator('.rc-demo-field').count()) ? '.rc-demo-field' : (await page.locator('.rc-picture').count()) ? '.rc-picture' : null;
        if (host) await look(`instructions "${title}"`, host);
        await snap(`03-instructions-${String(i).padStart(2, '0')}-${slug(title)}`, { animated: Boolean(host) });
        if (i === 4) {
          await page.reload();
          await expect.soft(page.locator('h1'), 'a refresh keeps the instruction page').toHaveText(title);
        }
        await press(page.getByRole('button', { name: /^(Next|Go to the quiz)$/ }), `instructions "${title}"`);
        title = await nextH1(page, title);
      }
      // Some demos hold still for a moment (a player waiting while health drops), but most move.
      const demos = fields.filter((f) => f.where.startsWith('instructions') && f.where !== 'instructions "The field"');
      expect.soft(demos.filter((f) => f.moved > 0.0005).length, `most demos move (${demos.map((f) => f.moved.toFixed(4)).join(', ')})`).toBeGreaterThanOrEqual(Math.ceil(demos.length / 2));
    });

    await test.step('quiz', async () => {
      await snap('04-quiz');
      await answerQuiz(page, quiz);
      await page.getByRole('button', { name: 'Check my answers' }).click();
      await expect(page.locator('h1')).toHaveText('Practice round');
    });

    await test.step('practice: the field draws, keys count and do not scroll, the focus veil', async () => {
      await snap('05-practice-intro');
      await page.getByRole('button', { name: 'Start the practice round' }).click();
      await page.locator('.rc-game .rc-field canvas').waitFor({ state: 'visible', timeout: 20_000 });
      await page.locator('.rc-count').waitFor({ state: 'detached', timeout: 10_000 });
      // The practice round is 10 seconds: keys first, then the veil (the round waits under it), then pictures.
      const before = (await pageRecord(page)).keys.length;
      for (const key of GAME_KEYS) {
        await page.keyboard.press(key);
        await sleep(120);
      }
      const keys = (await pageRecord(page)).keys.slice(before);
      expect.soft(keys.filter((k) => !k.prevented).map((k) => k.code), 'practice: every game key has its default prevented').toEqual([]);
      await loseFocus(page);
      await expect.soft(page.getByRole('button', { name: 'Click here to keep playing' }), 'practice: the focus veil').toBeVisible();
      await snap('07-practice-focus-veil', { animated: true });
      await regainFocus(page);
      await expect.soft(page.getByRole('button', { name: 'Click here to keep playing' })).toHaveCount(0);
      await look('practice', '.rc-game .rc-field');
      await snap('06-practice-playing', { animated: true });
      const end = page.getByRole('button', { name: 'End practice' });
      if (await end.isVisible()) await end.click();
      await expect(page.locator('.rc-card h2')).toHaveText('The practice round is over', { timeout: 15_000 });
      await snap('08-practice-over', { animated: true });
      await page.getByRole('button', { name: 'Continue' }).click();
      const practice = me.steps.find((s): s is { step: 'practice'; summary: { presses: number } } => (s as { step?: string }).step === 'practice');
      expect.soft(practice?.summary.presses, 'practice: the eight key presses were counted').toBe(GAME_KEYS.length);
    });

    await test.step('waiting room: the picture draws, the ready check chimes and names the tab', async () => {
      await expect(page.locator('h1')).toHaveText('Waiting for other players');
      await look('waiting picture', '.rc-picture');
      await snap('09-waiting', { animated: true });
      // Now the partner may finish practice and come to the waiting room too.
      openPractice();
      const chimesBefore = (await pageRecord(page)).oscillators;
      await expect(page.locator('h1')).toHaveText('Your group is ready', { timeout: 45_000 });
      await expect.soft(page, 'the tab title says the game is ready').toHaveTitle('Your game is ready to start');
      await expect.poll(async () => (await pageRecord(page)).oscillators, { message: `the ready chime plays (oscillators before the check: ${chimesBefore})` }).toBeGreaterThan(chimesBefore);
      audioAtReady = audioSummary(await pageRecord(page));
      await snap('10-group-ready');
      await page.getByRole('button', { name: 'Start', exact: true }).click();
    });

    // The game is 30 seconds, so only what needs two players is checked here; the sound button and a
    // refresh in the game are in platform.spec.ts, in a longer game.
    await test.step('the game: field, keys reach the server and do not scroll, focus veil', async () => {
      await expect(page.locator('.rc-hud .rc-letter').first()).toBeVisible({ timeout: 30_000 });
      const seated = sessionRow(engine, me.sessionId!);
      expect(seated?.game_id, 'the session has a game').toBeTruthy();
      const gameId = seated!.game_id!;
      const seat = seated!.seat!;
      if (await page.locator('.rc-count').count()) await snap('11-game-countdown', { animated: true });
      await page.locator('.rc-count').waitFor({ state: 'detached', timeout: 10_000 });
      // What needs the game to be on comes first: pictures are slow on a busy machine.
      const movesBefore = seatEvents(engine, gameId, seat, ['move']).length;

      // Keys: no game key, Space or Page Down scrolls the page, and each direction reaches the engine.
      const scrolledTo = await makeScrollable(page);
      const keysBefore = (await pageRecord(page)).keys.length;
      for (const key of [...GAME_KEYS, 'Space', 'PageDown']) {
        await page.keyboard.press(key);
        await sleep(150);
      }
      expect.soft(await scrollY(page), 'game keys, Space and Page Down do not scroll the page').toBe(scrolledTo);
      const keys = (await pageRecord(page)).keys.slice(keysBefore);
      expect.soft(keys.filter((k) => !k.prevented).map((k) => k.code), 'every game key has its default prevented').toEqual([]);
      await removeScrollable(page);

      // Focus: the veil shows, a press under it goes nowhere, a click brings the game back.
      await loseFocus(page);
      const veil = page.getByRole('button', { name: 'Click here to keep playing' });
      await expect.soft(veil, 'the focus veil shows').toBeVisible();
      await page.keyboard.press('ArrowUp');
      await snap('13-game-focus-veil', { animated: true });
      await regainFocusOnNextPress(page);
      await veil.click();
      await expect.soft(veil, 'the veil goes after a click').toHaveCount(0);

      await look('game', '.rc-game .rc-field');
      await snap('12-game-playing', { animated: true });

      // What the server saw: the eight directions in order, and nothing from the press under the veil.
      await expect
        .poll(() => seatEvents(engine, gameId, seat, ['move']).slice(movesBefore).map((e) => e.value), { message: 'the eight presses reach the engine in order, and the one under the veil does not', timeout: 10_000 })
        .toEqual(KEY_DIRECTIONS);
      await expect
        .poll(() => seatEvents(engine, gameId, seat, ['tab_hidden', 'tab_visible']).map((e) => e.event), { message: 'the server logs the tab hidden and visible again', timeout: 10_000 })
        .toEqual(expect.arrayContaining(['tab_hidden', 'tab_visible']));

      await expect(page.locator('.rc-card h2')).toHaveText('The game is over', { timeout: 45_000 });
      await snap('14-game-over', { animated: true });
      await page.getByRole('button', { name: 'Continue' }).click();
    });

    await test.step('questions after: the game no longer holds the keys', async () => {
      await expect(page.locator('h1')).toHaveText('After the game');
      await snap('15-after-the-game');
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const before = (await pageRecord(page)).keys.length;
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Space');
      await sleep(100);
      const keys = (await pageRecord(page)).keys.slice(before);
      expect.soft(keys.filter((k) => k.prevented).map((k) => k.code), 'arrow keys and Space work normally after the game').toEqual([]);
      await page.locator('.likert input[type=radio][value="4"]').first().check();
      await page.locator('textarea, input[type=text]').first().fill('Notes from the cross-browser test.');
      await page.getByRole('button', { name: 'Continue' }).click();
    });

    await test.step('done: the code, the copy button and the redirect', async () => {
      await expect(page.locator('h1')).toHaveText('Thank you');
      await expect(page.locator('.code')).toHaveText('TESTDONE');
      await snap('16-done');
      await page.getByRole('button', { name: 'Copy code' }).click();
      await expect.soft(page.getByRole('button', { name: 'Copied' })).toBeVisible();
      expect.soft((await pageRecord(page)).copied, 'the code went to the clipboard').toEqual(['TESTDONE']);
      await snap('17-done-copied');
      const link = page.getByRole('link', { name: 'Back to Prolific' });
      await expect(link).toHaveAttribute('href', DONE_URL);
      await link.click();
      await page.waitForURL(DONE_URL, { timeout: 10_000 });
      expect(me.external, 'the only page outside this machine is the completion address').toEqual([DONE_URL]);
    });

    await test.step('the partner finished too', async () => {
      expect(await partnerDone).toBe(DONE_URL);
      expect(sessionRow(engine, me.sessionId!)?.outcome).toBe('completed');
    });
  } finally {
    const audio = audioAtReady ?? (await pageRecord(page).then(audioSummary, () => ['the page is gone']));
    report(testInfo, engine, me, partner, fields, audio);
    for (const person of [me, partner]) {
      expect.soft(person.pageErrors, `${person.name}: page errors`).toEqual([]);
      expect.soft(unexpectedConsole(person).map((l) => `${l.type}: ${l.text}`), `${person.name}: console errors and warnings`).toEqual([]);
      expect.soft(appViolations(person).map((v) => `${v.directive} blocked ${v.blocked} at ${v.source}:${v.line}:${v.column} on ${v.page}`), `${person.name}: CSP violations`).toEqual([]);
      expect.soft(person.failedRequests, `${person.name}: failed requests`).toEqual([]);
    }
    await me.context.close();
    await partner.context.close();
  }
});

async function checkFonts(page: Page, person: Participant): Promise<void> {
  // document.fonts.ready can resolve before the heading has asked for its face (seen in WebKit), so
  // wait until the faces the screen uses have loaded, or a few seconds have passed.
  await page
    .waitForFunction(() => document.fonts.check('600 16px Newsreader') && document.fonts.check('400 16px "IBM Plex Sans"'), null, { timeout: 5000 })
    .catch(() => undefined);
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return {
      heading: getComputedStyle(document.querySelector('h1')!).fontFamily,
      body: getComputedStyle(document.body).fontFamily,
      loaded: Array.from(document.fonts)
        .filter((f) => f.status === 'loaded')
        .map((f) => `${f.family.replace(/"/g, '')} ${f.weight}`),
    };
  });
  expect.soft(fonts.heading, 'headings use Newsreader').toMatch(/^"?Newsreader"?/);
  expect.soft(fonts.body, 'text uses IBM Plex Sans').toMatch(/^"?IBM Plex Sans"?/);
  expect.soft(fonts.loaded, 'the fonts are loaded').toEqual(expect.arrayContaining(['Newsreader 600', 'IBM Plex Sans 400']));
  expect.soft(person.fonts.filter((f) => f.status !== 200), 'every font request succeeds').toEqual([]);
  expect.soft(person.fonts.filter((f) => !f.url.startsWith(new URL(page.url()).origin)), 'fonts come from this site').toEqual([]);
}

async function storedToken(page: Page): Promise<string | null> {
  return page.evaluate(() => localStorage.getItem('river:token:local-test'));
}

async function tabId(page: Page): Promise<string | null> {
  return page.evaluate(() => sessionStorage.getItem('river:tab'));
}

function report(testInfo: import('@playwright/test').TestInfo, engine: BrowserName, me: Participant, partner: Participant, fields: Array<{ where: string } & FieldCheck>, audio: string[]): void {
  const lines = [
    `browser: ${engine} ${testInfo.project.use.userAgent ?? ''}`,
    ...fields.map((f) => `field ${f.where}: ${f.renderer}, distinct ${f.colours.distinct}, green ${f.colours.green.toFixed(2)}, blue ${f.colours.blue.toFixed(2)}, black ${f.colours.black.toFixed(2)}, moved ${f.moved.toFixed(4)}`),
    ...audio.map((line) => `participant audio since the last refresh: ${line}`),
    ...[me, partner].flatMap((p) => [
      ...unexpectedConsole(p).map((l) => `${p.name} console.${l.type} @${l.at}ms: ${l.text}`),
      `${p.name} console lines left out as benign or the test's own: ${p.console.length - unexpectedConsole(p).length}`,
      ...appViolations(p).map((v) => `${p.name} CSP ${v.directive} blocked ${v.blocked} at ${v.source}:${v.line}:${v.column} on ${v.page}`),
      `${p.name} screenshot styles refused by the CSP (test's own, left out): ${p.csp.length - appViolations(p).length}`,
      ...p.pageErrors.map((e) => `${p.name} pageerror: ${e}`),
    ]),
  ];
  void testInfo.attach('cross-browser-notes', { body: lines.join('\n'), contentType: 'text/plain' });
  console.log(`\n[${engine}] ${lines.join(`\n[${engine}] `)}`);
}
