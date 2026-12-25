// One participant: a browser context of their own (so their own localStorage and token), with
// every request to another host answered here. Nothing leaves this machine: the completion
// redirects to Prolific, SONA or a panel are caught and recorded instead.
import type { Browser, BrowserContext, BrowserContextOptions, Page } from '@playwright/test';
import type { E2EServer } from './server.js';

const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** A made-up id of `length` letters and digits (Prolific ids are 24). */
export function randomId(length = 24, alphabet = ALNUM): string {
  return Array.from({ length }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
}

/** The Prolific link parameters, each a fresh 24-character id. */
export function prolificIds(): Record<string, string> {
  return { PROLIFIC_PID: randomId(), STUDY_ID: randomId(), SESSION_ID: randomId() };
}

export interface PersonOptions {
  /** The link's query parameters; Prolific ids by default. */
  ids?: Record<string, string>;
  /** Viewport, device emulation and the like. */
  context?: BrowserContextOptions;
}

export class Person {
  /** The link this person opens. */
  link = '';
  /** Every address on another host the browser tried to open (each was answered here). */
  readonly external: string[] = [];
  /** Uncaught errors in the pages (each one is a bug). */
  readonly pageErrors: string[] = [];
  /** console.error and console.warn lines, for the report. */
  readonly console: string[] = [];
  readonly ids: Record<string, string>;

  private constructor(
    readonly name: string,
    readonly context: BrowserContext,
    public page: Page,
    ids: Record<string, string>,
  ) {
    this.ids = ids;
  }

  static async create(browser: Browser, name: string, options: PersonOptions = {}): Promise<Person> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', ...options.context });
    const page = await context.newPage();
    const person = new Person(name, context, page, options.ids ?? prolificIds());
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return route.continue();
      person.external.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Stand-in</title><p>Stand-in for an outside page.</p>' });
    });
    person.listen(page);
    return person;
  }

  /** The Prolific participant id (or the platform's id parameter given first). */
  get participantId(): string {
    return this.ids.PROLIFIC_PID ?? Object.values(this.ids)[0]!;
  }

  linkFor(server: E2EServer, studyId: string): string {
    const query = new URLSearchParams(this.ids).toString();
    this.link = `${server.url}/s/${studyId}${query ? `?${query}` : ''}`;
    return this.link;
  }

  /** Opens the study link (in the current tab). */
  async open(server: E2EServer, studyId: string): Promise<void> {
    await this.page.goto(this.linkFor(server, studyId));
  }

  /** Opens the same link in a new tab of the same browser; the old tab stays open. Returns the old tab. */
  async openSecondTab(): Promise<Page> {
    const old = this.page;
    const fresh = await this.context.newPage();
    this.listen(fresh);
    this.page = fresh;
    await fresh.goto(this.link);
    return old;
  }

  /** Closes the current tab (no beforeunload), as a participant closing it would. */
  async closeTab(): Promise<void> {
    await this.page.close({ runBeforeUnload: false });
  }

  /** Opens the link again in a new tab of the same browser (after closeTab). */
  async reopen(): Promise<void> {
    const fresh = await this.context.newPage();
    this.listen(fresh);
    this.page = fresh;
    await fresh.goto(this.link);
  }

  /** External addresses opened so far whose host is `host`. */
  externalTo(host: string): string[] {
    return this.external.filter((url) => new URL(url).hostname === host);
  }

  async close(): Promise<void> {
    await this.context.close().catch(() => undefined);
  }

  private listen(page: Page): void {
    page.on('pageerror', (error) => {
      this.pageErrors.push(`${this.name}: ${error.message}`);
      if (error.stack) this.console.push(`${this.name} pageerror stack: ${error.stack}`);
    });
    page.on('console', (message) => {
      // Headless Chromium's software WebGL warns about its own speed; that says nothing about the game.
      if (message.text().includes('GL Driver Message')) return;
      if (message.type() === 'error' || message.type() === 'warning') this.console.push(`${this.name} console.${message.type()}: ${message.text()}`);
    });
  }
}
