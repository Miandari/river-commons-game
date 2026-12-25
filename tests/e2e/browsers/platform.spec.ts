// What differs between browsers beyond the flow itself: the prefixed webkitAudioContext of older
// Safari and no WebAudio at all, the sound button and a refresh in a longer game, Pixi's canvas
// renderer where WebGL is refused, a renderer module that fails to load once, the copy button when
// the clipboard refuses or is missing, storage across tabs and browsers (and when it throws), a
// hidden tab, a Retina screen, the instruction demo at three laptop and desktop sizes, and a narrow
// window made wider.
import { expect, test, type Page } from '@playwright/test';
import { drawingDensity } from '../../../apps/client/src/field/density.js';
import { seatEvents, sessionRow } from './support/db.js';
import { enterSoloGame, hideTab, showTab } from './support/flow.js';
import { appViolations, EVAL_PROBE, newParticipant, pageRecord, unexpectedConsole, watch, type Participant } from './support/participant.js';
import { checkField, layoutOf, looksDrawn } from './support/screens.js';
import { browserOf } from './support/servers.js';

test.describe.configure({ retries: 0 });

function finalChecks(person: Participant): void {
  // The entry bundle's eval probe is reported by the flow test; here only other problems count.
  person.allow.push(EVAL_PROBE.console);
  expect.soft(person.pageErrors, `${person.name}: page errors`).toEqual([]);
  expect.soft(unexpectedConsole(person).map((l) => `${l.type}: ${l.text}`), `${person.name}: console errors and warnings`).toEqual([]);
  expect.soft(appViolations(person).filter((v) => !EVAL_PROBE.violation(v)).map((v) => `${v.directive} ${v.blocked} ${v.source}:${v.line}`), `${person.name}: CSP violations`).toEqual([]);
}

async function closeAll(...people: Participant[]): Promise<void> {
  for (const person of people) {
    finalChecks(person);
    await person.context.close();
  }
}

test('sound works through the prefixed webkitAudioContext, and a hidden tab shows the veil', async ({ browser, baseURL }, testInfo) => {
  const engine = browserOf(testInfo.project.name);
  const person = await newParticipant(browser, { name: 'webkit-audio', baseURL: baseURL!, study: 'xb-solo', audio: 'webkit-only' });
  const { page } = person;
  try {
    expect(await page.evaluate(() => typeof window.AudioContext)).toBe('undefined');
    await enterSoloGame(person);
    const record = await pageRecord(page);
    expect(record.audio.map((a) => a.via), 'the context came from webkitAudioContext').toEqual(['webkitAudioContext']);
    expect(record.audio[0]?.state).toBe('running');
    expect(record.oscillators, 'the countdown and the start played sounds').toBeGreaterThan(0);

    const { game_id: gameId, seat } = sessionRow(engine, person.sessionId!)!;
    await hideTab(page);
    await expect(page.getByRole('button', { name: 'Click here to keep playing' }), 'the veil shows while the tab is hidden').toBeVisible();
    await showTab(page);
    await expect(page.getByRole('button', { name: 'Click here to keep playing' })).toHaveCount(0);
    await expect
      .poll(() => seatEvents(engine, gameId!, seat!, ['tab_hidden', 'tab_visible']).map((e) => e.event), { message: 'the server logs the hidden tab', timeout: 10_000 })
      .toEqual(['tab_hidden', 'tab_visible']);
  } finally {
    await closeAll(person);
  }
});

test('in the game: the sound button, Space on it, and a refresh that keeps the seat', async ({ browser, baseURL }, testInfo) => {
  const engine = browserOf(testInfo.project.name);
  const person = await newParticipant(browser, { name: 'in-game', baseURL: baseURL!, study: 'xb-solo' });
  const { page } = person;
  try {
    await enterSoloGame(person);
    const { game_id: gameId, seat } = sessionRow(engine, person.sessionId!)!;

    const toggle = page.getByRole('button', { name: /^Turn sound (off|on)$/ });
    await expect(toggle).toHaveText('Turn sound off');
    await toggle.click();
    await expect(toggle).toHaveText('Turn sound on');
    expect(await localValue(page, 'river.sound.muted'), 'the mute choice is stored').toBe('1');
    // Space scrolls a page and presses a focused button; during play the game holds it.
    await page.keyboard.press('Space');
    await page.waitForTimeout(200);
    await expect.soft(toggle, 'Space during play does not press the focused sound button').toHaveText('Turn sound on');
    if ((await toggle.textContent()) === 'Turn sound on') await toggle.click();
    await expect(toggle).toHaveText('Turn sound off');
    expect(await localValue(page, 'river.sound.muted')).toBe('0');

    const letter = await page.locator('.rc-hud .rc-letter').first().textContent();
    const token = await localValue(page, 'river:token:xb-solo');
    const tab = await sessionValue(page, 'river:tab');
    await page.reload();
    await expect(page.locator('.rc-hud .rc-letter').first(), 'the same seat after a refresh').toHaveText(letter ?? '', { timeout: 20_000 });
    expect.soft(await sessionValue(page, 'river:tab'), 'the same tab id after a refresh').toBe(tab);
    expect.soft(await localValue(page, 'river:token:xb-solo'), 'the same token after a refresh').toBe(token);
    await expect(page.getByText('You are back where you left off.'), 'no notice after a quick refresh').toHaveCount(0);
    await page.locator('.rc-count').waitFor({ state: 'detached', timeout: 10_000 });
    await page.keyboard.press('ArrowDown');
    await expect
      .poll(() => seatEvents(engine, gameId!, seat!, ['move']).at(-1)?.value, { message: 'a press after the refresh reaches the engine', timeout: 10_000 })
      .toBe('down');
  } finally {
    await closeAll(person);
  }
});

test('without WebAudio the study runs and nothing fails', async ({ browser, baseURL }) => {
  const person = await newParticipant(browser, { name: 'no-audio', baseURL: baseURL!, study: 'xb-solo', audio: 'none' });
  const { page } = person;
  try {
    await enterSoloGame(person);
    expect((await pageRecord(page)).audio).toEqual([]);
    await page.keyboard.press('ArrowUp');
    await page.getByRole('button', { name: /^Turn sound (off|on)$/ }).click();
    await expect(page.locator('.rc-hud .rc-letter').first()).toBeVisible();
  } finally {
    await closeAll(person);
  }
});

test('without WebGL the demos, the waiting picture and the game draw with the canvas renderer', async ({ browser, baseURL }) => {
  const reader = await newParticipant(browser, { name: 'no-webgl-instructions', baseURL: baseURL!, study: 'local-test', noWebgl: true });
  const player = await newParticipant(browser, { name: 'no-webgl-game', baseURL: baseURL!, study: 'xb-solo', noWebgl: true });
  try {
    const page = reader.page;
    await page.goto(reader.link);
    await page.getByRole('button', { name: 'I agree' }).click();
    await page.getByLabel('Yes', { exact: true }).check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.locator('h1')).toHaveText('The field');
    const picture = await checkField(page.locator('.rc-picture'));
    expect.soft(picture.renderer).toBe('canvas');
    expect.soft(looksDrawn(picture.colours), `the field picture is drawn (${JSON.stringify(picture.colours)})`).toBe(true);
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.locator('h1')).toHaveText('Moving');
    const demo = await checkField(page.locator('.rc-demo-field'));
    expect.soft(demo.renderer).toBe('canvas');
    expect.soft(looksDrawn(demo.colours), `the demo is drawn (${JSON.stringify(demo.colours)})`).toBe(true);
    expect.soft(demo.moved, 'the demo moves').toBeGreaterThan(0.0005);

    await enterSoloGame(player);
    const game = await checkField(player.page.locator('.rc-game .rc-field'));
    expect.soft(game.renderer).toBe('canvas');
    expect.soft(looksDrawn(game.colours), `the game field is drawn (${JSON.stringify(game.colours)})`).toBe(true);
  } finally {
    await closeAll(reader, player);
  }
});

for (const clipboard of ['reject', 'missing'] as const) {
  test(`the copy button selects the code when the clipboard is ${clipboard === 'reject' ? 'refused' : 'missing'}`, async ({ browser, baseURL }) => {
    const person = await newParticipant(browser, { name: `clipboard-${clipboard}`, baseURL: baseURL!, study: 'local-test', clipboard });
    const { page } = person;
    try {
      await page.goto(person.link);
      await page.getByRole('button', { name: 'I do not agree' }).click();
      await expect(page.locator('.code')).toHaveText('TESTDECLINED');
      await page.getByRole('button', { name: 'Copy code' }).click();
      await expect(page.getByText('The code could not be copied. It is selected, so you can copy it yourself.')).toBeVisible();
      expect(await page.evaluate(() => window.getSelection()?.toString().trim()), 'the code is selected').toBe('TESTDECLINED');
      await expect(page.getByRole('button', { name: 'Copy code' }), 'the button keeps its words').toBeVisible();
      const link = page.getByRole('link', { name: 'Back to Prolific' });
      await expect(link).toHaveAttribute('href', 'https://app.prolific.com/submissions/complete?cc=TESTDECLINED');
    } finally {
      await closeAll(person);
    }
  });
}

test('storage: a refresh keeps the tab, a second tab takes over, another browser goes on with a notice', async ({ browser, baseURL }) => {
  const first = await newParticipant(browser, { name: 'first-browser', baseURL: baseURL!, study: 'local-test' });
  const other = await newParticipant(browser, { name: 'other-browser', baseURL: baseURL!, study: 'local-test', ids: first.ids });
  // The taken-over tab's request is answered 409 taken_over; Chromium and WebKit log every such answer.
  first.allow.push(/status of 409/);
  try {
    const page = first.page;
    await page.goto(first.link);
    await page.getByRole('button', { name: 'I agree' }).click();
    await expect(page.locator('h1')).toHaveText('Before the game');
    const tab = await sessionValue(page, 'river:tab');
    expect(await localValue(page, 'river:token:local-test'), 'a token in localStorage').toBeTruthy();

    // The same link in a second tab of the same browser: it takes over. The browser tells the first
    // tab through local storage, so it says so at once, without waiting for its next press.
    const second = await first.context.newPage();
    watch(first, second);
    await second.goto(first.link);
    await expect(second.locator('h1')).toHaveText('Before the game');
    await expect(page.locator('h1'), 'the first tab says at once that the study is open elsewhere').toHaveText('This study is open in another tab');
    const secondTab = await sessionValue(second, 'river:tab');
    expect(secondTab, 'each tab has its own id').not.toBe(tab);
    expect(await localValue(second, 'river:token:local-test'), 'the token is shared by the tabs').toBe(await localValue(page, 'river:token:local-test'));
    await expect(second.getByText('You are back where you left off.'), 'a new tab past the first step says it goes on').toBeVisible();

    // The same link in another browser (no storage shared): the session goes on where it was. The
    // second tab is not told by its storage, so a reading screen learns of it at its next request.
    await other.page.goto(other.link);
    await expect(other.page.locator('h1')).toHaveText('Before the game');
    await expect(other.page.getByText('You are back where you left off.')).toBeVisible();
    await second.getByLabel('Yes', { exact: true }).check();
    await second.getByRole('button', { name: 'Continue' }).click();
    await expect(second.locator('h1'), 'the second tab is taken over by the other browser').toHaveText('This study is open in another tab');
    expect(sessionRow(browserOf(test.info().project.name), first.sessionId!)?.step).toBe('pre');
  } finally {
    await closeAll(first, other);
  }
});

test('storage that throws: the study still works and a refresh goes on from the same step', async ({ browser, baseURL }) => {
  const person = await newParticipant(browser, { name: 'blocked-storage', baseURL: baseURL!, study: 'local-test', blockStorage: true });
  const { page } = person;
  try {
    await page.goto(person.link);
    expect(await page.evaluate(() => {
      try {
        return typeof window.localStorage;
      } catch {
        return 'throws';
      }
    })).toBe('throws');
    await page.getByRole('button', { name: 'I agree' }).click();
    await expect(page.locator('h1')).toHaveText('Before the game');
    await page.reload();
    await expect(page.locator('h1'), 'the server resumes the session by the participant id').toHaveText('Before the game');
    await page.getByLabel('Yes', { exact: true }).check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.locator('h1')).toHaveText('The field');
  } finally {
    await closeAll(person);
  }
});

test('a network blip while the first field loads its renderer: the game field still draws, with no error', async ({ browser, baseURL }) => {
  const person = await newParticipant(browser, { name: 'renderer-blip', baseURL: baseURL!, study: 'xb-solo' });
  const { page } = person;
  // Pixi fetches two tiny renderer modules when the first field of the page starts (FIELD.md,
  // Loading); in xb-solo that is the game. The first request for each fails here, as it would if
  // the connection dropped at that moment; later requests go through.
  const failedOnce = new Set<string>();
  await person.context.route(/\/assets\/(WebGLRenderer|CanvasRenderer|browserAll)-[\w-]+\.js$/, (route) => {
    const url = route.request().url();
    if (failedOnce.has(url)) return route.continue();
    failedOnce.add(url);
    return route.abort('internetdisconnected');
  });
  person.allow.push(/Failed to load resource|Loading failed for the module/);
  try {
    await enterSoloGame(person);
    expect.soft([...failedOnce].map((u) => u.split('/').pop()), 'a renderer module was refused once').not.toEqual([]);
    const field = await checkField(page.locator('.rc-game .rc-field')).catch(() => null);
    expect.soft(field && looksDrawn(field.colours), `the game field is drawn (${JSON.stringify(field)})`).toBe(true);
  } finally {
    await closeAll(person);
  }
});

/**
 * The page's WebGL renderer, as the field sees it. Chromium masks the plain name, so there it is
 * read through WEBGL_debug_renderer_info; Firefox warns about that extension and gives the real
 * name plainly, as WebKit does.
 */
function glRenderer(page: Page, unmask: boolean): Promise<string | null> {
  return page.evaluate((unmask) => {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return null;
    const debug = unmask ? (gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL: number } | null) : null;
    const name: unknown = gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return typeof name === 'string' ? name : null;
  }, unmask);
}

// Without a GPU (WebGL in software, as headless Chromium's SwiftShader) the field draws at density
// 1 on purpose (apps/client/src/field/density.ts): density 2 there was too slow to play.
test('on a Retina screen (2 device pixels a CSS pixel) the fields are drawn at full sharpness where there is a GPU', async ({ browser, browserName, baseURL }) => {
  const reader = await newParticipant(browser, { name: 'retina-instructions', baseURL: baseURL!, study: 'local-test', scale: 2 });
  const player = await newParticipant(browser, { name: 'retina-game', baseURL: baseURL!, study: 'xb-solo', scale: 2 });
  const sharpness = (page: Page, host: string) =>
    page.locator(`${host} canvas`).first().evaluate((c: HTMLCanvasElement) => {
      const box = c.getBoundingClientRect();
      return { css: [box.width, box.height], pixels: [c.width, c.height], dpr: window.devicePixelRatio };
    });
  try {
    await reader.page.goto(reader.link);
    const renderer = await glRenderer(reader.page, browserName === 'chromium');
    // No WebGL at all means Pixi's canvas renderer, which is software too.
    const density = drawingDensity({ kind: renderer === null ? 'canvas' : 'webgl', name: renderer }, 2);
    test.info().annotations.push({ type: 'renderer', description: `${renderer ?? 'none'}: drawn at ${density} pixels a CSS pixel` });
    const sharp = (s: { css: number[]; pixels: number[] }) => s.pixels.every((p, i) => Math.abs(p - s.css[i]! * density) <= 2);
    await reader.page.getByRole('button', { name: 'I agree' }).click();
    await reader.page.getByLabel('Yes', { exact: true }).check();
    await reader.page.getByRole('button', { name: 'Continue' }).click();
    await expect(reader.page.locator('h1')).toHaveText('The field');
    await reader.page.locator('.rc-picture canvas').waitFor();
    const picture = await sharpness(reader.page, '.rc-picture');
    expect.soft(picture.dpr).toBe(2);
    expect.soft(sharp(picture), `the field picture has ${density} pixels a CSS pixel (${JSON.stringify(picture)})`).toBe(true);

    await enterSoloGame(player);
    const game = await sharpness(player.page, '.rc-game .rc-field');
    expect.soft(sharp(game), `the game field has ${density} pixels a CSS pixel (${JSON.stringify(game)})`).toBe(true);
    const drawn = await checkField(player.page.locator('.rc-game .rc-field'));
    expect.soft(looksDrawn(drawn.colours), `the game field is drawn (${JSON.stringify(drawn.colours)})`).toBe(true);
  } finally {
    await closeAll(reader, player);
  }
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
  test(`at ${viewport.width} x ${viewport.height} an instruction demo stays in its box and covers no button`, async ({ browser, baseURL }) => {
    const person = await newParticipant(browser, { name: `demo-${viewport.width}`, baseURL: baseURL!, study: 'local-test' });
    const { page } = person;
    try {
      await page.setViewportSize(viewport);
      await page.goto(person.link);
      await page.getByRole('button', { name: 'I agree' }).click();
      await page.getByLabel('Yes', { exact: true }).check();
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('button', { name: 'Next' }).click();
      await expect(page.locator('h1')).toHaveText('Moving');
      await page.locator('.rc-demo-field canvas').waitFor();
      // The canvas is sized after the box is measured; give it a moment to settle.
      await page.waitForTimeout(800);
      const layout = await layoutOf(page);
      expect.soft(layout.overflowing, 'the demo field stays inside its box').toEqual([]);
      expect.soft(layout.covered, 'nothing covers the buttons').toEqual([]);
    } finally {
      await closeAll(person);
    }
  });
}

test('a narrow window asks to be wider and goes on by itself when it is', async ({ browser, baseURL }) => {
  const person = await newParticipant(browser, { name: 'narrow', baseURL: baseURL!, study: 'local-test' });
  const { page } = person;
  try {
    await page.setViewportSize({ width: 800, height: 800 });
    await page.goto(person.link);
    await expect(page.locator('h1')).toHaveText('Please make the window wider');
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator('h1'), 'goes on once the window is wide enough').toHaveText('Consent to take part', { timeout: 10_000 });
  } finally {
    await closeAll(person);
  }
});

async function sessionValue(page: Page, key: string): Promise<string | null> {
  return page.evaluate((k) => sessionStorage.getItem(k), key);
}

async function localValue(page: Page, key: string): Promise<string | null> {
  return page.evaluate((k) => localStorage.getItem(k), key);
}
