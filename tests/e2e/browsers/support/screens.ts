// What is on the screen, pictures of it in light and dark, and whether the field is really drawn.
// Every snapshot writes `<out>/shots/<browser>/<key>-<scheme>.png` and `<out>/layouts/<browser>/<key>.json`;
// the compare project reads them to put the browsers side by side.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { decodePng, differingShare, fieldColours, type FieldColours } from './png.js';
import { outDir, type BrowserName } from './servers.js';

export type Scheme = 'light' | 'dark';
export const SCHEMES: readonly Scheme[] = ['light', 'dark'];

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Layout {
  h1: { text: string; box: Box; family: string; size: number; lines: number } | null;
  buttons: Array<{ text: string; box: Box }>;
  links: Array<{ text: string; href: string; box: Box }>;
  card: string;
  /** Visible text, spaces collapsed. */
  text: string;
  bodyFamily: string;
  background: string;
  color: string;
  doc: { scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number };
  canvases: Array<{ box: Box; renderer: string; width: number; height: number }>;
  /**
   * document.fonts.check for each face. Informational only: WebKit answers false for a face it has
   * drawn with after the colour scheme changes (it remakes the CSS font faces), so it is not compared.
   */
  fonts: Record<string, boolean>;
  /** Buttons and links whose middle is covered by something else (a click there would miss them). */
  covered: Array<{ text: string; by: string }>;
  /** Field canvases drawn larger than the box the page gives them. */
  overflowing: Array<{ box: string; canvas: Box; container: Box }>;
}

export interface Snapshot {
  key: string;
  browser: BrowserName;
  /** The screen has an animated field, so pictures differ between browsers by nature. */
  animated: boolean;
  /** The screen shows what happened in one game (a result), so its words differ between runs; only its layout is compared. */
  varies?: boolean;
  layouts: Record<Scheme, Layout>;
}

/** Runs in the page: what the screen shows and where. Kept free of helpers the test transform might add. */
function readLayout(): Layout {
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const boxOf = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  const h1 = document.querySelector('h1');
  const h1Style = h1 ? getComputedStyle(h1) : null;
  const lineHeight = h1Style ? parseFloat(h1Style.lineHeight) || parseFloat(h1Style.fontSize) * 1.2 : 0;
  const rendererOf = (c: HTMLCanvasElement) => (c.getContext('webgl2') ? 'webgl2' : c.getContext('webgl') ? 'webgl' : c.getContext('2d') ? 'canvas' : 'none');
  const body = getComputedStyle(document.body);
  const root = document.documentElement;
  return {
    h1: h1 && h1Style
      ? { text: clean(h1.textContent), box: boxOf(h1), family: h1Style.fontFamily, size: parseFloat(h1Style.fontSize), lines: Math.round(h1.getBoundingClientRect().height / lineHeight) }
      : null,
    buttons: Array.from(document.querySelectorAll('button')).filter(visible).map((b) => ({ text: clean(b.textContent), box: boxOf(b) })),
    links: Array.from(document.querySelectorAll('a[href]')).filter(visible).map((a) => ({ text: clean(a.textContent), href: (a as HTMLAnchorElement).href, box: boxOf(a) })),
    card: clean(document.querySelector('.rc-card h2')?.textContent),
    text: clean(document.body.innerText).slice(0, 2000),
    bodyFamily: body.fontFamily,
    background: getComputedStyle(root).backgroundColor === 'rgba(0, 0, 0, 0)' ? body.backgroundColor : getComputedStyle(root).backgroundColor,
    color: body.color,
    doc: { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, scrollHeight: root.scrollHeight, clientHeight: root.clientHeight },
    canvases: Array.from(document.querySelectorAll('canvas')).filter(visible).map((c) => ({ box: boxOf(c), renderer: rendererOf(c), width: c.width, height: c.height })),
    covered: Array.from(document.querySelectorAll('button, a[href]'))
      .filter(visible)
      .map((el) => {
        const r = el.getBoundingClientRect();
        const x = r.x + r.width / 2;
        const y = r.y + r.height / 2;
        if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return null;
        const hit = document.elementFromPoint(x, y);
        return hit && !el.contains(hit) ? { text: clean(el.textContent), by: `${hit.tagName.toLowerCase()}${hit.className && typeof hit.className === 'string' ? `.${hit.className.split(' ').join('.')}` : ''}` } : null;
      })
      .filter((c): c is { text: string; by: string } => c !== null),
    overflowing: Array.from(document.querySelectorAll('.rc-demo-field, .rc-picture'))
      .map((container) => {
        const canvas = container.querySelector('canvas');
        if (!canvas) return null;
        const c = canvas.getBoundingClientRect();
        const b = container.getBoundingClientRect();
        const outside = c.left < b.left - 1 || c.top < b.top - 1 || c.right > b.right + 1 || c.bottom > b.bottom + 1;
        return outside ? { box: container.className, canvas: boxOf(canvas), container: boxOf(container) } : null;
      })
      .filter((o): o is { box: string; canvas: Box; container: Box } => o !== null),
    fonts: {
      'Newsreader 600': document.fonts.check('600 16px Newsreader'),
      'IBM Plex Sans 400': document.fonts.check('400 16px "IBM Plex Sans"'),
      'IBM Plex Sans 500': document.fonts.check('500 16px "IBM Plex Sans"'),
      'IBM Plex Sans 600': document.fonts.check('600 16px "IBM Plex Sans"'),
    },
  };
}

/** Takes a screenshot with the page told so, so the CSP reports it causes in WebKit can be told apart. */
export async function shoot<T>(page: Page, take: () => Promise<T>): Promise<T> {
  await page.evaluate(() => void ((window as unknown as { __xbShooting: boolean }).__xbShooting = true));
  try {
    return await take();
  } finally {
    // Reports arrive as tasks after the style is refused: let them come before lowering the flag.
    await page.evaluate(() => new Promise<void>((resolve) => setTimeout(() => {
      (window as unknown as { __xbShooting: boolean }).__xbShooting = false;
      resolve();
    }, 50))).catch(() => undefined);
  }
}

export async function layoutOf(page: Page): Promise<Layout> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page.evaluate(readLayout);
}

/**
 * Pictures of the whole page in light and dark, and the layout in each. `caret: 'initial'` keeps
 * Playwright from adding a style to hide the caret, which this site's CSP would refuse (and report).
 */
export async function snap(page: Page, browser: BrowserName, key: string, options: { animated?: boolean; varies?: boolean } = {}): Promise<Snapshot> {
  const shots = join(outDir(), 'shots', browser);
  const layouts = join(outDir(), 'layouts', browser);
  mkdirSync(shots, { recursive: true });
  mkdirSync(layouts, { recursive: true });
  const result: Partial<Record<Scheme, Layout>> = {};
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    // Two frames, so the page has restyled and the field has drawn with the new setting.
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    result[scheme] = await layoutOf(page);
    await shoot(page, () => page.screenshot({ path: join(shots, `${key}-${scheme}.png`), caret: 'initial' }));
  }
  await page.emulateMedia({ colorScheme: 'light' });
  const snapshot: Snapshot = { key, browser, animated: Boolean(options.animated), ...(options.varies ? { varies: true } : {}), layouts: result as Record<Scheme, Layout> };
  writeFileSync(join(layouts, `${key}.json`), JSON.stringify(snapshot, null, 2));
  return snapshot;
}

export interface FieldCheck {
  renderer: string;
  colours: FieldColours;
  /** Share of pixels that changed between two pictures taken `gapMs` apart. */
  moved: number;
}

/** Looks at a drawn field (a canvas inside `host`): what renders it, what it is made of, and whether it moves. */
export async function checkField(host: Locator, gapMs = 800): Promise<FieldCheck> {
  const canvas = host.locator('canvas').first();
  await canvas.waitFor({ state: 'visible', timeout: 20_000 });
  // Give the stage a moment to bake its textures and draw.
  await host.page().waitForTimeout(400);
  const renderer = await canvas.evaluate((c: HTMLCanvasElement) => (c.getContext('webgl2') ? 'webgl2' : c.getContext('webgl') ? 'webgl' : c.getContext('2d') ? 'canvas' : 'none'));
  const page = host.page();
  const first = decodePng(await shoot(page, () => canvas.screenshot({ caret: 'initial' })));
  await page.waitForTimeout(gapMs);
  const second = decodePng(await shoot(page, () => canvas.screenshot({ caret: 'initial' })));
  return { renderer, colours: fieldColours(first), moved: differingShare(first, second, 24) };
}

/** A drawn field has many colours, a good share of grass or water, and is not mostly black. */
export function looksDrawn(colours: FieldColours): boolean {
  return colours.distinct >= 40 && colours.green + colours.blue >= 0.25 && colours.black < 0.3;
}

export async function h1Text(page: Page): Promise<string> {
  return page.evaluate(() => (document.querySelector('h1')?.textContent ?? '').replace(/\s+/g, ' ').trim());
}

/** Waits until the page's h1 differs from `before` (and is not empty), and returns it. */
export async function nextH1(page: Page, before: string, timeout = 20_000): Promise<string> {
  await page.waitForFunction((b) => {
    const t = (document.querySelector('h1')?.textContent ?? '').replace(/\s+/g, ' ').trim();
    return t !== '' && t !== b;
  }, before, { timeout });
  return h1Text(page);
}

export const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
