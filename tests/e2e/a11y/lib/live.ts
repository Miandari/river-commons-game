// What the page's live regions would announce. A recorder runs in the page from its first script
// and notes every live region (role status, alert or log, or aria-live other than off) that is
// added with words already in it, and every change of words in a region that was already there.
// Screen readers reliably read the second kind; a status region added together with its words is
// often not read at all (role alert is the exception).
import type { BrowserContext, Page } from '@playwright/test';

export interface LiveEvent {
  at: number;
  kind: 'inserted' | 'changed';
  role: string;
  live: string;
  text: string;
}

/** Installs the recorder in every page of the context opened after this call. */
export async function recordLiveRegions(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const log: LiveEvent[] = [];
    (window as unknown as { __a11yLive: LiveEvent[] }).__a11yLive = log;
    const SELECTOR = '[role="status"], [role="alert"], [role="log"], [aria-live]';
    const isLive = (el: Element) => el.matches(SELECTOR) && el.getAttribute('aria-live') !== 'off';
    const words = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    const known = new WeakMap<Element, string>();
    const note = (kind: LiveEvent['kind'], el: Element, text: string) =>
      log.push({ at: Date.now(), kind, role: el.getAttribute('role') ?? '', live: el.getAttribute('aria-live') ?? '', text });
    const start = () => {
      for (const el of document.querySelectorAll(SELECTOR)) if (isLive(el)) known.set(el, words(el));
      new MutationObserver((records) => {
        const touched = new Set<Element>();
        for (const r of records) {
          for (const n of r.addedNodes) {
            if (!(n instanceof Element)) continue;
            for (const el of [n, ...n.querySelectorAll(SELECTOR)]) {
              if (!isLive(el) || known.has(el)) continue;
              const text = words(el);
              known.set(el, text);
              if (text) note('inserted', el, text);
            }
          }
          const target = r.target instanceof Element ? r.target : r.target.parentElement;
          for (let el = target?.closest(SELECTOR) ?? null; el; el = el.parentElement?.closest(SELECTOR) ?? null) touched.add(el);
        }
        for (const el of touched) {
          if (!isLive(el) || !el.isConnected) continue;
          const before = known.get(el);
          const now = words(el);
          known.set(el, now);
          if (before !== undefined && now !== before && now) note('changed', el, now);
        }
      }).observe(document, { subtree: true, childList: true, characterData: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
  });
}

/** The events noted since the last call (and forgets them). */
export async function takeLiveEvents(page: Page): Promise<LiveEvent[]> {
  return page.evaluate(() => {
    const log = (window as unknown as { __a11yLive?: LiveEvent[] }).__a11yLive ?? [];
    return log.splice(0, log.length);
  });
}

/** The events noted so far, left in place for takeLiveEvents (the end of a test still sees them). */
export async function peekLiveEvents(page: Page): Promise<LiveEvent[]> {
  return page.evaluate(() => [...((window as unknown as { __a11yLive?: LiveEvent[] }).__a11yLive ?? [])]);
}
