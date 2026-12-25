// Drives a real browser page through a study as a participant would (adapted from the stitch run
// that took four pages through the whole Prolific flow): it presses what each screen offers, plays
// with random key presses, keeps the debug log of the game (?debug=1, see
// apps/client/src/game/debug.ts), and follows the completion button, which is answered here so
// nothing leaves this machine.
import type { Browser, BrowserContext, Page } from '@playwright/test';
import type { DebugLog } from './metrics.js';

export interface Person {
  name: string;
  pid: string;
  link: string;
  context: BrowserContext;
  page: Page;
  /** What the page showed, in order, with the time (ms since 1970). */
  screens: Array<{ at: number; what: string }>;
  /** Connection messages over the field during play, with when they showed and went. */
  overlays: Array<{ title: string; from: number; to: number | null }>;
  errors: string[];
  /** Requests by method and path (query left out), and every answer with a status of 400 or more. */
  requests: Record<string, number>;
  failed: Array<{ at: number; status: number; url: string }>;
  external: string[];
  redirect: string | null;
  debug: DebugLog | null;
  /** When the field first showed (ms since 1970). */
  gameShownAt: number | null;
  playedTo: number | null;
}

/**
 * The browser's own console lines about connections that failed: network weather, not the page's
 * errors. Chrome says it as an error when a socket fails, and as a warning when the page closes one
 * that never opened (an attempt given up on a silent link).
 */
export const NETWORK_NOISE = /^console\.(error|warning): WebSocket connection to '.*' failed|net::ERR_CONNECTION_(RESET|REFUSED|CLOSED)/;

const alnum = (n: number) => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const KEYS = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'w', 'a', 's', 'd'];
/** How long a person waits for an answer before pressing the same button again. */
const CLICK_AGAIN_MS = 4000;

export async function openPerson(browser: Browser, name: string, base: string, study: string, options: { cpuThrottle?: number } = {}): Promise<Person> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'no-preference' });
  const page = await context.newPage();
  const pid = alnum(24);
  const query = new URLSearchParams({ PROLIFIC_PID: pid, STUDY_ID: alnum(24), SESSION_ID: alnum(24), debug: '1' });
  const person: Person = {
    name,
    pid,
    link: `${base}/s/${study}?${query}`,
    context,
    page,
    screens: [],
    overlays: [],
    errors: [],
    requests: {},
    failed: [],
    external: [],
    redirect: null,
    debug: null,
    gameShownAt: null,
    playedTo: null,
  };
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return route.continue();
    person.external.push(route.request().url());
    if (url.hostname === 'app.prolific.com') person.redirect = route.request().url();
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Prolific stand-in</title><p>stand-in</p>' });
  });
  page.on('console', (m) => {
    if ((m.type() === 'error' || m.type() === 'warning') && !m.text().includes('GL Driver')) person.errors.push(`console.${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => person.errors.push(`pageerror: ${e.message}`));
  page.on('request', (r) => {
    const url = new URL(r.url());
    const key = `${r.method()} ${url.pathname.startsWith('/assets/') ? '/assets/*' : url.pathname}`;
    person.requests[key] = (person.requests[key] ?? 0) + 1;
  });
  page.on('response', (r) => {
    if (r.status() >= 400) person.failed.push({ at: Date.now(), status: r.status(), url: r.url() });
  });
  if (options.cpuThrottle && options.cpuThrottle > 1) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: options.cpuThrottle });
  }
  return person;
}

interface Probe {
  h1: string;
  card: string;
  buttons: string[];
  links: Array<{ text: string; href: string }>;
  game: boolean;
}

// A string, so that no transpiler helpers end up in the page.
const PROBE = `(() => {
  const t = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const visible = (el) => el.offsetParent !== null || getComputedStyle(el).position === 'fixed';
  return {
    h1: t(document.querySelector('h1')),
    card: t(document.querySelector('.rc-card h2')),
    buttons: [...document.querySelectorAll('button')].filter(visible).map((b) => t(b)),
    links: [...document.querySelectorAll('a[href]')].filter(visible).map((a) => ({ text: t(a), href: a.href })),
    game: Boolean(document.querySelector('.rc-game')),
  };
})()`;

export interface DrivePlan {
  /** A key press every so often during play, ms. */
  pressEvery: { min: number; max: number };
  /** Stop before pressing Start in the waiting room, and let the test do it. */
  onReadyCheck?: (person: Person) => Promise<void>;
  /** Stop here instead of at the done screen (for waiting-room tests). */
  stopWhen?: (probe: Probe, person: Person) => boolean;
  deadlineMs?: number;
}

const RESULT_CARDS = ['The game is over', 'You ran out of health', 'The game could not be reached'];
const CONNECTION_CARDS = ['Reconnecting', 'Joining the game', 'The connection was lost', 'The game could not be reached'];

/** Goes through the study to the done screen and follows its button. */
export async function drive(person: Person, plan: DrivePlan): Promise<void> {
  const page = person.page;
  await page.goto(person.link);
  let last = '';
  let nextKey = 0;
  let readyHandled = false;
  const clicked = new Map<string, number>();
  const deadline = Date.now() + (plan.deadlineMs ?? 240_000);
  while (Date.now() < deadline) {
    const s = (await page.evaluate(PROBE).catch(() => null)) as Probe | null;
    if (!s) {
      await sleep(100);
      continue;
    }
    const key = s.game ? `game|${s.card}` : `${s.h1}|${s.buttons.join(',')}`;
    if (key !== last) {
      person.screens.push({ at: Date.now(), what: s.game ? `field: ${s.card || 'playing'}` : `${s.h1} [${s.buttons.join(', ')}]` });
      last = key;
    }
    if (plan.stopWhen?.(s, person)) return;
    trackOverlay(person, s);
    // Like a person: one click, then a few seconds for the page to answer before clicking the same
    // button on the same screen again (the network is slow). A busy or gone button is looked at again.
    const click = async (name: string) => {
      const id = `${key}|${name}`;
      if (clicked.get(id)! > Date.now() - CLICK_AGAIN_MS) return;
      clicked.set(id, Date.now());
      await page
        .getByRole('button', { name, exact: true })
        .first()
        .click({ timeout: 3000 })
        .catch((error: Error) => void person.screens.push({ at: Date.now(), what: `click ${name} failed: ${error.message.split('\n')[0]}` }));
    };

    const done = s.links.find((l) => /prolific/i.test(l.href));
    if (done) {
      await page.getByRole('link', { name: done.text }).click();
      await page.waitForURL(/app\.prolific\.com/, { timeout: 15_000 });
      return;
    }

    if (s.game) {
      person.gameShownAt ??= Date.now();
      if (RESULT_CARDS.includes(s.card)) {
        person.playedTo ??= Date.now();
        person.debug ??= (await page.evaluate(() => (window as unknown as { __rcDebug?: { log: DebugLog } }).__rcDebug?.log ?? null)) as DebugLog | null;
        await click('Continue');
      } else if (s.buttons.includes('Click here to keep playing')) {
        await click('Click here to keep playing');
      } else if (!s.card && Date.now() >= nextKey) {
        await page.keyboard.press(KEYS[Math.floor(Math.random() * KEYS.length)]!);
        nextKey = Date.now() + plan.pressEvery.min + Math.random() * (plan.pressEvery.max - plan.pressEvery.min);
      }
      await sleep(40);
      continue;
    }

    if (s.h1 === 'Your group is ready' && s.buttons.includes('Start')) {
      if (plan.onReadyCheck && !readyHandled) {
        readyHandled = true;
        await plan.onReadyCheck(person);
      } else await click('Start');
    } else if (s.h1 === 'Are you still there?') {
      await click('I am still here');
    } else if (s.buttons.includes('I agree')) await click('I agree');
    else if (s.h1 === 'After the game') {
      if (!clicked.has(`${key}|notes`)) {
        clicked.set(`${key}|notes`, Date.now());
        const notes = page.locator('textarea, input[type=text]').first();
        if (await notes.count()) await notes.fill(`Notes from ${person.name}.`, { timeout: 3000 }).catch(() => undefined);
      }
      await click('Continue');
    } else if (s.buttons.includes('Next')) await click('Next');
    else if (s.h1 && s.buttons.includes('Continue') && !['Waiting for other players', 'You are ready'].includes(s.h1)) await click('Continue');
    await sleep(150);
  }
  throw new Error(`${person.name} did not reach the done screen in time; last: ${last}`);
}

function trackOverlay(person: Person, s: Probe): void {
  const open = person.overlays.find((o) => o.to === null);
  const title = s.game && CONNECTION_CARDS.includes(s.card) ? s.card : null;
  if (open && open.title !== title) open.to = Date.now();
  if (title && (!open || open.title !== title)) person.overlays.push({ title, from: Date.now(), to: null });
}
