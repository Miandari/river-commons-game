// The network going away and coming back, in each engine: the game after context.setOffline, the
// game after a real cut (a proxy drops every connection), and the waiting room after going
// offline. The seat is kept, presses reach the server again, and the server logs the drop.
import { expect, test } from '@playwright/test';
import { connections, seatEvents, sessionRow } from './support/db.js';
import { enterSoloGame, fieldCard, sleep, timeLeft } from './support/flow.js';
import { appViolations, EVAL_PROBE, newParticipant, unexpectedConsole, type Participant } from './support/participant.js';
import { CuttableProxy } from './support/proxy.js';
import { browserOf, PROXY_PORT, SERVER_PORT, type BrowserName } from './support/servers.js';

/** What a browser logs while its connection is down: failed WebSocket and HTTP attempts. */
const OUTAGE_LINES = [
  /WebSocket connection to .* failed/,
  /establish a connection to the server at ws:/,
  /Network offline/,
  /Failed to load resource/,
  /Could not connect to the server/,
];

test.describe.configure({ retries: 0 });

function finalChecks(person: Participant): void {
  // The entry bundle's eval probe is reported by the flow test; here only other problems count.
  person.allow.push(EVAL_PROBE.console);
  expect.soft(person.pageErrors, 'page errors').toEqual([]);
  expect.soft(unexpectedConsole(person).map((l) => `${l.type}: ${l.text}`), 'console errors and warnings').toEqual([]);
  expect.soft(appViolations(person).filter((v) => !EVAL_PROBE.violation(v)).map((v) => `${v.directive} ${v.blocked} ${v.source}:${v.line}`), 'CSP violations').toEqual([]);
}

function note(testInfo: import('@playwright/test').TestInfo, type: string, description: string): void {
  testInfo.annotations.push({ type, description });
  console.log(`[${testInfo.project.name}] ${testInfo.title.slice(0, 40)}: ${type}: ${description}`);
}

/** Watches the card over the field for `ms` and returns every title it showed. */
async function cardsDuring(person: Participant, ms: number): Promise<string[]> {
  const seen: string[] = [];
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const card = await fieldCard(person.page);
    if (card && !seen.includes(card)) seen.push(card);
    await sleep(150);
  }
  return seen;
}

/** Waits for the game to be back after the network returned; resolves with how long that took (ms). */
async function backInGame(person: Participant, engine: BrowserName, gameId: string, seat: number, letter: string | null): Promise<number> {
  const { page } = person;
  const since = Date.now();
  await expect(page.locator('.rc-card h2'), 'the connection card goes once the network is back').toHaveCount(0, { timeout: 30_000 });
  const back = Date.now() - since;
  await expect(page.locator('.rc-hud .rc-letter').first(), 'the same seat').toHaveText(letter ?? '');
  const before = await timeLeft(page);
  await expect.poll(() => timeLeft(page), { message: 'the clock runs again', timeout: 5000 }).toBeLessThan(before ?? Infinity);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowUp');
  await expect
    .poll(() => seatEvents(engine, gameId, seat, ['move']).slice(-2).map((e) => e.value), { message: 'presses after the drop reach the engine', timeout: 10_000 })
    .toEqual(['left', 'up']);
  return back;
}

test('the game comes back after the browser goes offline and online', async ({ browser, baseURL }, testInfo) => {
  const engine = browserOf(testInfo.project.name);
  const person = await newParticipant(browser, { name: 'offline', baseURL: baseURL!, study: 'xb-solo' });
  person.allow.push(...OUTAGE_LINES);
  try {
    await enterSoloGame(person);
    const { game_id: gameId, seat } = sessionRow(engine, person.sessionId!)!;
    const letter = await person.page.locator('.rc-hud .rc-letter').first().textContent();
    const dropsBefore = seatEvents(engine, gameId!, seat!, ['disconnect']).length;

    await person.context.setOffline(true);
    const cards = await cardsDuring(person, 6000);
    await person.context.setOffline(false);
    note(testInfo, 'cards while offline', cards.join(', ') || '(none)');
    if (engine === 'webkit') {
      // Playwright's WebKit lets WebSockets through while "offline": the SDK closes the socket on the
      // offline event and gets it back at once, so the drop is too short for the card (600 ms).
      note(testInfo, 'note', 'WebKit offline emulation does not block WebSockets; the proxy test covers a real cut');
    } else {
      expect.soft(cards, 'the field says it is reconnecting while offline').toContain('Reconnecting');
    }
    note(testInfo, 'back in the game after going online (ms)', String(await backInGame(person, engine, gameId!, seat!, letter)));
    await expect
      .poll(() => seatEvents(engine, gameId!, seat!, ['disconnect']).length, { message: 'the server saw the drop', timeout: 10_000 })
      .toBeGreaterThan(dropsBefore);
    const rows = connections(engine, person.sessionId!).filter((c) => c.place === 'game').map((c) => c.kind);
    note(testInfo, 'game connection log', rows.join(', '));
    expect.soft(rows, 'the connection log has the drop and the return').toEqual(expect.arrayContaining(['disconnect', 'reconnect']));
  } finally {
    finalChecks(person);
    await person.context.close();
  }
});

test('the game comes back after the connection is cut for 7 seconds', async ({ browser }, testInfo) => {
  const engine = browserOf(testInfo.project.name);
  const proxy = new CuttableProxy(PROXY_PORT[engine], SERVER_PORT[engine]);
  await proxy.start();
  const person = await newParticipant(browser, { name: 'cut', baseURL: proxy.url, study: 'xb-solo' });
  person.allow.push(...OUTAGE_LINES);
  try {
    await enterSoloGame(person);
    const { game_id: gameId, seat } = sessionRow(engine, person.sessionId!)!;
    const letter = await person.page.locator('.rc-hud .rc-letter').first().textContent();
    const dropsBefore = seatEvents(engine, gameId!, seat!, ['disconnect']).length;

    proxy.cut(7000);
    const cards = await cardsDuring(person, 6500);
    note(testInfo, 'cards during the cut', cards.join(', ') || '(none)');
    expect.soft(cards, 'the field says it is reconnecting during the cut').toContain('Reconnecting');
    await sleep(500);
    note(testInfo, 'back in the game after the cut ended (ms)', String(await backInGame(person, engine, gameId!, seat!, letter)));
    expect.soft(seatEvents(engine, gameId!, seat!, ['disconnect']).length, 'the server saw the drop').toBeGreaterThan(dropsBefore);
    const rows = connections(engine, person.sessionId!).filter((c) => c.place === 'game').map((c) => c.kind);
    note(testInfo, 'game connection log', rows.join(', '));
    expect.soft(rows, 'the connection log has the drop').toEqual(expect.arrayContaining(['disconnect']));
    expect.soft(rows.some((k) => k === 'reconnect' || k === 'connect'), `the connection log has the return (${rows.join(', ')})`).toBe(true);
  } finally {
    finalChecks(person);
    await person.context.close();
    await proxy.stop();
  }
});

test('the waiting room comes back after going offline, and leaving ends with the no-group code', async ({ browser, baseURL }, testInfo) => {
  const engine = browserOf(testInfo.project.name);
  const person = await newParticipant(browser, { name: 'waiting', baseURL: baseURL!, study: 'xb-wait' });
  person.allow.push(...OUTAGE_LINES);
  const { page } = person;
  try {
    await page.goto(person.link);
    await page.getByRole('button', { name: 'I agree' }).click();
    await expect(page.locator('h1')).toHaveText('Waiting for other players');
    await expect(page.locator('.waiting-count')).toContainText('1');
    // Going offline while the picture's renderer is still loading is its own test (platform.spec.ts).
    await page.locator('.rc-picture canvas').waitFor({ state: 'visible', timeout: 20_000 });
    // Firefox and WebKit start with notifications at "default" and offer the button; asking must not break anything.
    const notify = page.getByRole('button', { name: 'Notify me when the group is ready' });
    if (await notify.isVisible()) {
      await notify.click();
      await sleep(1000);
      note(testInfo, 'after asking for notifications', (await page.locator('.waiting-tools').innerText().catch(() => '')).trim() || '(nothing)');
    }

    await person.context.setOffline(true);
    await sleep(6000);
    const offlineText = await page.locator('body').innerText();
    note(testInfo, 'waiting room while offline', offlineText.replace(/\s+/g, ' ').slice(0, 300));
    await person.context.setOffline(false);
    await expect(page.locator('h1')).toHaveText('Waiting for other players');
    await expect(page.getByText('The waiting room cannot be reached right now. Trying again.'), 'the banner goes once the network is back').toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator('.waiting-count')).toContainText('1', { timeout: 15_000 });
    const queueRows = connections(engine, person.sessionId!).filter((c) => c.place === 'queue').map((c) => c.kind);
    note(testInfo, 'queue connection log', queueRows.join(', '));

    await page.getByRole('button', { name: 'Leave the study' }).click();
    await page.getByRole('button', { name: 'Leave now' }).click();
    await expect(page.locator('h1')).toHaveText('You left the waiting room', { timeout: 20_000 });
    await expect(page.getByText('You are paid for the time you waited.')).toBeVisible();
    await expect(page.locator('.code')).toHaveText('XBWNOGROUP');
    await expect(page.getByRole('link', { name: 'Back to Prolific' })).toHaveAttribute('href', 'https://app.prolific.com/submissions/complete?cc=XBWNOGROUP');
    expect(sessionRow(engine, person.sessionId!)).toMatchObject({ outcome: 'no_group', outcome_reason: 'left' });
  } finally {
    finalChecks(person);
    await person.context.close();
  }
});
