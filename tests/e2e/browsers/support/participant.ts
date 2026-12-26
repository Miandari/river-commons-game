// One participant: a fresh browser context (its own storage, like a separate browser), a page that
// opens the study link, and everything the page says that a test may want to check: console
// errors, page errors, Content-Security-Policy violations, requests that left this machine, audio
// contexts and the keys whose default the page prevented.
import type { Browser, BrowserContext, Page, Request } from '@playwright/test';

export type ClipboardMode =
  /** navigator.clipboard.writeText resolves and records the text, without touching the system clipboard. */
  | 'record'
  /** writeText rejects, as when the browser refuses clipboard access. */
  | 'reject'
  /** navigator.clipboard is not there at all. */
  | 'missing'
  /** The browser's own clipboard (writes to this machine's clipboard). */
  | 'real';

export type AudioMode =
  /** The browser as it is. */
  | 'native'
  /** Only the prefixed webkitAudioContext, as in older Safari. */
  | 'webkit-only'
  /** No WebAudio at all. */
  | 'none';

export interface ParticipantOptions {
  name: string;
  baseURL: string;
  study: string;
  clipboard?: ClipboardMode;
  audio?: AudioMode;
  /** Refuse WebGL contexts, so Pixi must draw with its canvas renderer. */
  noWebgl?: boolean;
  /** Make localStorage and sessionStorage throw, as some privacy settings do. */
  blockStorage?: boolean;
  /** Ids for the link; new random ones when left out. */
  ids?: ProlificIds;
  /** Device pixels per CSS pixel (2 for a Mac's Retina screen). Default 1. */
  scale?: number;
}

export interface ProlificIds {
  pid: string;
  studyId: string;
  sessionId: string;
}

export interface ConsoleLine {
  type: string;
  text: string;
  at: number;
}

export interface Participant {
  name: string;
  context: BrowserContext;
  page: Page;
  link: string;
  ids: ProlificIds;
  /** Our session id, from the first POST /api/session. */
  sessionId: string | null;
  console: ConsoleLine[];
  pageErrors: string[];
  /** Requests to anywhere but this machine (each answered here with a stand-in page). */
  external: string[];
  failedRequests: string[];
  /** Fonts the page loaded, with their HTTP status. */
  fonts: Array<{ url: string; status: number }>;
  /** Bodies of POST /api/session/step, in order. */
  steps: unknown[];
  /** Console lines a test expects (for example, failed WebSocket connections while it is offline). */
  allow: RegExp[];
  /** Every Content-Security-Policy violation the pages reported, across reloads and tabs. */
  csp: CspViolation[];
}

export interface CspViolation {
  directive: string;
  blocked: string;
  source: string;
  line: number;
  column: number;
  sample: string;
  page: string;
  /** Reported while the test was taking a screenshot (see `screenshotStyle`). */
  duringScreenshot: boolean;
}

/**
 * WebKit only: every Playwright screenshot adds an inline style to the page, which this site's CSP
 * refuses and reports (checked: none without a screenshot, one more with each). These reports are
 * the test's own doing and are left out.
 */
export function screenshotStyle(v: CspViolation): boolean {
  return v.duringScreenshot && v.directive === 'style-src-elem' && v.blocked === 'inline' && v.source === '';
}

/** CSP violations the app caused (the test's screenshot styles left out). */
export function appViolations(person: Participant): CspViolation[] {
  return person.csp.filter((v) => !screenshotStyle(v));
}

const ALPHANUM = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const randomId = (n = 24) => Array.from({ length: n }, () => ALPHANUM[Math.floor(Math.random() * ALPHANUM.length)]).join('');

export function prolificLink(baseURL: string, study: string, ids: ProlificIds): string {
  const query = new URLSearchParams({ PROLIFIC_PID: ids.pid, STUDY_ID: ids.studyId, SESSION_ID: ids.sessionId });
  return `${baseURL}/s/${study}?${query}`;
}

/**
 * Console lines that are the browser talking about itself, not the app going wrong. Each is
 * listed with why it is harmless; everything else a page logs as an error or warning is reported.
 */
export const BENIGN_CONSOLE: readonly RegExp[] = [
  // Chromium's software GPU (SwiftShader) notes slow paths; real GPUs do not print these.
  /GL Driver Message/,
  // Firefox says so whenever Pixi releases a context it made (its WebGL check, a stage that is destroyed).
  /WebGL context was lost/,
  // Firefox's performance note about textures it clears lazily.
  /incurring lazy initialization/,
  // WebKit's note on a page sent with Cross-Origin-Opener-Policy but no Cross-Origin-Embedder-Policy
  // (the server's choice; the app does not use SharedArrayBuffer). Seen after a reload.
  /not cross-origin isolated because the Cross-Origin-Embedder-Policy header is missing/,
];

/**
 * The entry bundle's zod probes for eval with Function('') at load; the CSP refuses it and every
 * engine reports it (Firefox also logs it). The flow test reports it; the other tests leave it out
 * so they check only their own subject.
 */
export const EVAL_PROBE = { console: /blocked a JavaScript eval/, violation: (v: CspViolation) => v.directive === 'script-src' && v.blocked === 'eval' };

/** The page script every participant gets before the app loads. */
function instrument(options: ParticipantOptions): string {
  const clipboard = options.clipboard ?? 'record';
  const audio = options.audio ?? 'native';
  return `(() => {
  const xb = (window.__xb = { csp: [], audio: [], oscillators: 0, keys: [], copied: [] });
  document.addEventListener('securitypolicyviolation', (e) => {
    const violation = { directive: e.effectiveDirective || e.violatedDirective, blocked: e.blockedURI, source: e.sourceFile, line: e.lineNumber, column: e.columnNumber, sample: e.sample, page: location.pathname, duringScreenshot: Boolean(window.__xbShooting) };
    xb.csp.push(violation);
    if (typeof window.__xbCsp === 'function') window.__xbCsp(violation);
  });
  // Whether the page prevented each key's default: read after the event has been through every listener.
  window.addEventListener('keydown', (e) => {
    setTimeout(() => xb.keys.push({ code: e.code, prevented: e.defaultPrevented, target: e.target && e.target.tagName, at: Math.round(performance.now()) }), 0);
  });
  const audioMode = ${JSON.stringify(audio)};
  if (audioMode === 'webkit-only') {
    const Original = window.AudioContext;
    delete window.AudioContext;
    window.webkitAudioContext = Original;
  } else if (audioMode === 'none') {
    delete window.AudioContext;
    delete window.webkitAudioContext;
  }
  // Each audio context with what happened to it, so a sound that did not play can be explained.
  const now = () => Math.round(performance.now());
  const activated = () => (navigator.userActivation ? navigator.userActivation.hasBeenActive : null);
  xb.audioErrors = [];
  for (const name of ['AudioContext', 'webkitAudioContext']) {
    const Original = window[name];
    if (typeof Original !== 'function') continue;
    window[name] = class extends Original {
      constructor(...args) {
        try {
          super(...args);
        } catch (error) {
          xb.audioErrors.push({ at: now(), error: String(error) });
          throw error;
        }
        const entry = { via: name, context: this, at: now(), activated: activated(), states: [{ state: this.state, at: now() }], resumes: [], oscillators: 0, firstPlayed: null, lastPlayed: null };
        xb.audio.push(entry);
        this.addEventListener('statechange', () => entry.states.push({ state: this.state, at: now() }));
        this.__xbEntry = entry;
      }
      resume() {
        const call = { at: now(), activated: activated(), outcome: 'pending' };
        this.__xbEntry.resumes.push(call);
        const settled = super.resume();
        settled.then(() => (call.outcome = 'resolved @' + now()), (error) => (call.outcome = 'rejected: ' + error));
        return settled;
      }
      createOscillator() {
        xb.oscillators++;
        const entry = this.__xbEntry;
        entry.oscillators++;
        entry.firstPlayed ??= now();
        entry.lastPlayed = now();
        return super.createOscillator();
      }
    };
  }
  const clipboardMode = ${JSON.stringify(clipboard)};
  if (clipboardMode === 'missing') {
    Object.defineProperty(Navigator.prototype, 'clipboard', { configurable: true, get: () => undefined });
  } else if (clipboardMode === 'record' || clipboardMode === 'reject') {
    const fake = {
      writeText: (text) => {
        xb.copied.push(text);
        return clipboardMode === 'record' ? Promise.resolve() : Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'));
      },
      readText: () => Promise.resolve(xb.copied[xb.copied.length - 1] || ''),
    };
    Object.defineProperty(Navigator.prototype, 'clipboard', { configurable: true, get: () => fake });
  }
  if (${JSON.stringify(Boolean(options.noWebgl))}) {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') return null;
      return getContext.call(this, type, ...rest);
    };
  }
  if (${JSON.stringify(Boolean(options.blockStorage))}) {
    const refuse = () => { throw new DOMException('The operation is insecure.', 'SecurityError'); };
    Object.defineProperty(window, 'localStorage', { configurable: true, get: refuse });
    Object.defineProperty(window, 'sessionStorage', { configurable: true, get: refuse });
  }
})();`;
}

/** Answers anything that would leave this machine with a stand-in page (the completion redirect included). */
async function keepLocal(context: BrowserContext, external: string[]): Promise<void> {
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return route.continue();
    external.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Stand-in</title><p>Stand-in for an outside page.</p>' });
  });
}

export async function newParticipant(browser: Browser, options: ParticipantOptions): Promise<Participant> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: options.scale ?? 1, colorScheme: 'light' });
  const ids = options.ids ?? { pid: randomId(), studyId: randomId(), sessionId: randomId() };
  const person: Participant = {
    name: options.name,
    context,
    page: null as unknown as Page,
    link: prolificLink(options.baseURL, options.study, ids),
    ids,
    sessionId: null,
    console: [],
    pageErrors: [],
    external: [],
    failedRequests: [],
    fonts: [],
    steps: [],
    allow: [],
    csp: [],
  };
  await keepLocal(context, person.external);
  await context.exposeFunction('__xbCsp', (violation: CspViolation) => void person.csp.push(violation));
  await context.addInitScript(instrument(options));
  person.page = await context.newPage();
  watch(person, person.page);
  return person;
}

/** Listens to a page of this participant (also a second tab). */
export function watch(person: Participant, page: Page): void {
  const started = Date.now();
  page.on('console', (message) => {
    const type = message.type();
    if (type === 'error' || type === 'warning') person.console.push({ type, text: message.text(), at: Date.now() - started });
  });
  page.on('pageerror', (error) => person.pageErrors.push(`${error.name}: ${error.message}`));
  page.on('requestfailed', (request: Request) => {
    // A page that navigates away cancels what it was loading; that is not a failure of the app.
    const reason = request.failure()?.errorText ?? '';
    if (/ERR_ABORTED|NS_BINDING_ABORTED|cancelled/i.test(reason)) return;
    person.failedRequests.push(`${request.method()} ${request.url()} ${reason}`);
  });
  page.on('response', async (response) => {
    const url = response.url();
    if (/\.woff2?$/.test(url)) person.fonts.push({ url, status: response.status() });
    if (response.request().method() === 'POST' && url.endsWith('/api/session') && person.sessionId === null) {
      const body = (await response.json().catch(() => null)) as { session?: { sessionId?: string } } | null;
      person.sessionId = body?.session?.sessionId ?? null;
    }
  });
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/session/step')) {
      person.steps.push(request.postDataJSON());
    }
  });
}

const SCREENSHOT_STYLE_CONSOLE = /^Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' does not appear in the style-src directive/;

/**
 * Console lines that are neither benign nor expected by the test. WebKit logs each screenshot's
 * refused style too; as many of those lines as there were screenshot reports are left out.
 */
export function unexpectedConsole(person: Participant): ConsoleLine[] {
  let screenshotLines = person.csp.filter(screenshotStyle).length;
  return person.console.filter((line) => {
    if (screenshotLines > 0 && SCREENSHOT_STYLE_CONSOLE.test(line.text)) {
      screenshotLines--;
      return false;
    }
    return ![...BENIGN_CONSOLE, ...person.allow].some((pattern) => pattern.test(line.text));
  });
}

/** An audio context the page made, and what happened to it (times in ms of the page's clock). */
export interface AudioRecord {
  via: string;
  state: string;
  at: number;
  /** Whether the page had had a user gesture when the context was made (null: the browser cannot say). */
  activated: boolean | null;
  states: Array<{ state: string; at: number }>;
  resumes: Array<{ at: number; activated: boolean | null; outcome: string }>;
  oscillators: number;
  firstPlayed: number | null;
  lastPlayed: number | null;
}

export interface PageRecord {
  csp: CspViolation[];
  audio: AudioRecord[];
  /** Audio contexts the browser refused to make. */
  audioErrors: Array<{ at: number; error: string }>;
  /** The page's clock (performance.now) when the record was read. */
  clock: number;
  oscillators: number;
  keys: Array<{ code: string; prevented: boolean; target: string; at: number }>;
  copied: string[];
}

/** The audio contexts of a page in one line each, for a report or a failure message. */
export function audioSummary(record: Pick<PageRecord, 'audio' | 'audioErrors' | 'clock'>): string[] {
  const lines = record.audio.map((a) => {
    const states = a.states.map((s) => `${s.state}@${s.at}`).join(' ');
    const resumes = a.resumes.map((r) => `@${r.at}${r.activated === null ? '' : r.activated ? ' after a gesture' : ' before any gesture'} ${r.outcome}`).join('; ');
    const played = a.oscillators ? `${a.oscillators} oscillators, ${a.firstPlayed} to ${a.lastPlayed}` : 'no oscillators';
    return `${a.via} made @${a.at}${a.activated === null ? '' : a.activated ? ' after a gesture' : ' before any gesture'}, now ${a.state}; states ${states}; resume() ${resumes || 'never'}; ${played}`;
  });
  return [...lines, ...record.audioErrors.map((e) => `refused @${e.at}: ${e.error}`), `page clock now ${record.clock}`];
}

/** What the page script has recorded so far in this page (a reload starts afresh). */
export async function pageRecord(page: Page): Promise<PageRecord> {
  return page.evaluate(() => {
    type Kept = Omit<AudioRecord, 'state'> & { context: AudioContext };
    const xb = (window as unknown as { __xb: { csp: PageRecord['csp']; audio: Kept[]; audioErrors: PageRecord['audioErrors']; oscillators: number; keys: PageRecord['keys']; copied: string[] } }).__xb;
    return {
      csp: xb.csp,
      audio: xb.audio.map(({ context, ...kept }) => ({ ...kept, state: context.state as string, states: [...kept.states], resumes: kept.resumes.map((r) => ({ ...r })) })),
      audioErrors: xb.audioErrors,
      clock: Math.round(performance.now()),
      oscillators: xb.oscillators,
      keys: xb.keys,
      copied: xb.copied,
    };
  });
}
