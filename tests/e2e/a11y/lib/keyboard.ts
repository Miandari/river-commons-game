// Keyboard checks: walking the Tab order of a screen (every control reached, no trap, Shift+Tab the
// same way back), whether focus can be seen at each stop (the pixels around the control change, and
// by how much), whether a sticky part of the page covers it, and moving to a control by its name.
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Capture } from './capture.js';
import { contrast, quantile, type RGB } from './color.js';
import type { Findings } from './audit.js';
import { pixel } from './capture.js';

export interface Stop {
  key: string;
  tag: string;
  role: string;
  name: string;
  rect: { x: number; y: number; width: number; height: number };
  /** Where a focus ring may be drawn: the label around an input, or the control itself. */
  host: { x: number; y: number; width: number; height: number };
  focusVisible: boolean;
  inViewport: boolean;
  /** What is at the control's centre on screen, when it is not the control (something covers it). */
  coveredBy: string | null;
}

/** Describes document.activeElement (null when focus is on the page itself). */
export async function active(page: Page): Promise<Stop | null> {
  // Styles that follow focus (a skip link that moves into view) settle within two frames: with
  // reduced motion the client's base.css gives every property a 0.01 ms transition.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body || el === document.documentElement) return null;
    const path = (node: Element): string => {
      const parts: string[] = [];
      for (let n: Element | null = node; n && n !== document.body; n = n.parentElement) {
        const parent: Element | null = n.parentElement;
        const index = parent ? [...parent.children].indexOf(n) : 0;
        parts.unshift(`${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ''}:${index}`);
      }
      return parts.join('/');
    };
    const text = (e: Element | null) => (e?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const ids = (v: string | null) => (v ?? '').split(/\s+/).filter(Boolean).map((id) => text(document.getElementById(id))).join(' ').trim();
    let name = ids(el.getAttribute('aria-labelledby')) || el.getAttribute('aria-label') || '';
    if (!name && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) name = [...(el.labels ?? [])].map((l) => text(l)).join(' ');
    if (!name) name = text(el);
    const r = el.getBoundingClientRect();
    const label = el instanceof HTMLInputElement ? el.closest('label') : null;
    const h = (label ?? el).getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const hit = cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight ? document.elementFromPoint(cx, cy) : null;
    const ownHit = !hit || hit === el || el.contains(hit) || hit.contains(el) || Boolean(hit.closest('label')?.contains(el)) || (el instanceof HTMLInputElement && [...(el.labels ?? [])].some((l) => l.contains(hit)));
    return {
      key: path(el),
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') ?? (el instanceof HTMLInputElement ? el.type : el.tagName.toLowerCase()),
      name: name.trim(),
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
      host: { x: Math.min(h.left, r.left), y: Math.min(h.top, r.top), width: Math.max(h.right, r.right) - Math.min(h.left, r.left), height: Math.max(h.bottom, r.bottom) - Math.min(h.top, r.top) },
      focusVisible: el.matches(':focus-visible'),
      inViewport: r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth,
      coveredBy: ownHit ? null : `${hit!.tagName.toLowerCase()}.${[...hit!.classList].join('.')}`,
    };
  });
}

/** The controls Tab should reach: visible, enabled, not taken out of the order; one per radio group. */
export async function expectedStops(page: Page): Promise<Array<{ key: string; name: string; group: string | null }>> {
  return page.evaluate(() => {
    const path = (node: Element): string => {
      const parts: string[] = [];
      for (let n: Element | null = node; n && n !== document.body; n = n.parentElement) {
        const parent: Element | null = n.parentElement;
        const index = parent ? [...parent.children].indexOf(n) : 0;
        parts.unshift(`${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ''}:${index}`);
      }
      return parts.join('/');
    };
    const sel = 'button, a[href], input:not([type="hidden"]), textarea, select, [role="slider"], [tabindex]';
    const out: Array<{ key: string; name: string; group: string | null }> = [];
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      if (el.tabIndex < 0 || (el as HTMLButtonElement).disabled || el.closest('[inert]')) continue;
      if (!el.checkVisibility({ visibilityProperty: true })) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const group = el instanceof HTMLInputElement && el.type === 'radio' ? `radio:${el.name}` : null;
      out.push({ key: path(el), name: (el.getAttribute('aria-label') ?? el.textContent ?? (el as HTMLInputElement).value ?? '').replace(/\s+/g, ' ').trim(), group });
    }
    return out;
  });
}

export interface FocusLook {
  /** Pixels (device) that change when the control gets focus. */
  changed: number;
  /** Changed pixels whose focused and unfocused colours differ by 3:1 or more. */
  strong: number;
  /** The 90th-percentile contrast between a changed pixel's focused and unfocused colour. */
  ratio: number;
  /** The control could not take focus back (the page replaced it meanwhile). */
  lost: boolean;
}

/** Shoots the window with the control focused and with it blurred, and compares the area around it. */
export async function focusLook(page: Page, cap: Capture, stop: Stop, keepAs?: string): Promise<FocusLook> {
  const margin = 8;
  // A new focus ring can miss the next frame; let the page paint first.
  const painted = async () => {
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.waitForTimeout(120);
  };
  await painted();
  const focused = await cap.shoot(keepAs, false);
  const ok = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return false;
    (window as unknown as { __a11yFocus: HTMLElement }).__a11yFocus = el;
    el.blur();
    return true;
  });
  if (!ok) return { changed: 0, strong: 0, ratio: 0, lost: true };
  await painted();
  const blurred = await cap.shoot(undefined, false);
  const lost = await page.evaluate(() => {
    const el = (window as unknown as { __a11yFocus: HTMLElement }).__a11yFocus;
    el.focus({ preventScroll: true });
    return document.activeElement !== el;
  });
  const sx = focused.origin.x;
  const sy = focused.origin.y;
  let changed = 0;
  let strong = 0;
  const ratios: number[] = [];
  const step = 1 / focused.scale;
  const box = stop.host;
  for (let y = box.y - margin; y < box.y + box.height + margin; y += step) {
    for (let x = box.x - margin; x < box.x + box.width + margin; x += step) {
      const a = pixel(focused, x + sx, y + sy);
      const b = pixel(blurred, x + sx, y + sy);
      if (!a || !b) continue;
      if (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) <= 24) continue;
      changed++;
      const r = contrast(a as RGB, b as RGB);
      ratios.push(r);
      if (r >= 3) strong++;
    }
  }
  ratios.sort((p, q) => p - q);
  return { changed, strong, ratio: ratios.length ? quantile(ratios, 0.9) : 0, lost };
}

export interface TabWalk {
  forward: Stop[];
  backward: Stop[];
  unreached: string[];
  trapped: string | null;
}

/**
 * Presses Tab until focus comes back to where it started (or a limit), then Shift+Tab the same way
 * back, and checks focus at each stop. Records failures under `screen` and returns the walk.
 */
export async function walkTabs(page: Page, cap: Capture, findings: Findings, screen: string, options: { limit?: number; look?: boolean } = {}): Promise<TabWalk> {
  const limit = options.limit ?? 40;
  const variant = cap.variant.id;
  const add = (detail: string, check: 'keyboard' | 'focus' = 'keyboard', level: 'fail' | 'advice' = 'fail', shot?: string) =>
    findings.add({ screen, variant, check, level, detail, ...(shot ? { shot } : {}) });
  const expected = await expectedStops(page);
  const forward: Stop[] = [];
  let trapped: string | null = null;
  let replaced = false;
  let onPage = 0;
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press('Tab');
    const stop = await active(page);
    if (!stop) {
      // Past the last control focus goes to the page itself, then to the first control again.
      if (++onPage > 2) break;
      continue;
    }
    if (forward.length && stop.key === forward[0]!.key) break;
    const again = forward.findIndex((s) => s.key === stop.key);
    if (again >= 0) {
      trapped = `Tab goes back to "${stop.name}" after "${forward.at(-1)!.name}" instead of moving on`;
      break;
    }
    forward.push(stop);
    if (!stop.focusVisible) add(`"${stop.name}" (${stop.tag}) has focus without :focus-visible`, 'focus');
    if (!stop.inViewport) add(`"${stop.name}" has focus but is outside the window`, 'focus');
    if (stop.coveredBy) add(`"${stop.name}" has focus but ${stop.coveredBy} covers it`, 'focus');
    if (options.look !== false) {
      const kept = join(findings.dir, '.focus-latest.png');
      const look = await focusLook(page, cap, stop, kept);
      if (look.lost) {
        // A live page drew the control anew while the check had it blurred; the walk cannot go on from it.
        add(`"${stop.name}" was replaced while the check had moved focus off it, so the rest of the Tab order was not walked`, 'keyboard', 'advice');
        replaced = true;
        break;
      }
      const shotName = join(findings.dir, `${screen}--focus-${String(forward.length).padStart(2, '0')}.png`);
      if (look.changed < 8) {
        renameSync(kept, shotName);
        add(`focus on "${stop.name}" (${stop.tag}) cannot be seen: nothing around it changes`, 'focus', 'fail', shotName);
      } else if (look.strong < Math.min(stop.rect.width, stop.rect.height)) {
        renameSync(kept, shotName);
        add(`focus on "${stop.name}" changes ${look.changed} pixels but only ${look.strong} by 3:1 or more (90th percentile ${look.ratio.toFixed(2)}:1)`, 'focus', 'fail', shotName);
      }
    }
  }
  if (forward.length >= limit) trapped = `Tab never came back to the first control in ${limit} presses`;
  if (trapped) add(`keyboard trap: ${trapped}`);
  const reached = new Set(forward.map((s) => s.key));
  const reachedGroups = new Set(expected.filter((e) => reached.has(e.key) && e.group).map((e) => e.group));
  const unreached = expected.filter((e) => !reached.has(e.key) && !(e.group && reachedGroups.has(e.group))).map((e) => `${e.name || e.key}`);
  for (const u of unreached) add(`Tab never reaches "${u}"`, 'keyboard', replaced ? 'advice' : 'fail');

  // Back the same way.
  const backward: Stop[] = [];
  if (forward.length > 1 && !replaced) {
    for (let i = 0; i < forward.length + 3; i++) {
      await page.keyboard.press('Shift+Tab');
      const stop = await active(page);
      if (!stop) continue;
      if (backward.length && stop.key === backward[0]!.key) break;
      backward.push(stop);
      if (backward.length >= forward.length) break;
    }
    const want = [...forward].reverse().map((s) => s.key);
    // The walk back starts from the first stop, so it begins with the last one.
    const got = backward.map((s) => s.key);
    const rotate = (list: string[]) => {
      const at = list.indexOf(want[0]!);
      return at < 0 ? list : [...list.slice(at), ...list.slice(0, at)];
    };
    if (rotate(got).join('|') !== want.join('|')) {
      add(`Shift+Tab does not go back the same way: forward ${forward.map((s) => `"${s.name}"`).join(', ')}; back ${backward.map((s) => `"${s.name}"`).join(', ')}`);
    }
  }
  return { forward, backward, unreached, trapped };
}

/** Presses Tab (or Shift+Tab) until the focused control has this name; fails if it never does. */
export async function tabTo(page: Page, name: string | RegExp, options: { back?: boolean; limit?: number; role?: string } = {}): Promise<Stop> {
  const limit = options.limit ?? 40;
  const matches = (s: Stop | null) => s && (typeof name === 'string' ? s.name === name : name.test(s.name)) && (!options.role || s.role === options.role);
  const now = await active(page);
  if (matches(now)) return now!;
  const seen: string[] = [];
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press(options.back ? 'Shift+Tab' : 'Tab');
    const s = await active(page);
    if (matches(s)) return s!;
    seen.push(s ? `${s.role} "${s.name}"` : 'the page');
  }
  throw new Error(`Tab never reached "${String(name)}" in ${limit} presses; it went to: ${[...new Set(seen)].join(', ')}`);
}

/** Waits until something other than the page itself has focus, and returns it (null if it never does). */
export async function focusAfter(page: Page, ms = 3000): Promise<Stop | null> {
  const until = Date.now() + ms;
  for (;;) {
    const s = await active(page);
    if (s || Date.now() > until) return s;
    await page.waitForTimeout(100);
  }
}
