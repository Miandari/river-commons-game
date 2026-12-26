// After the browser projects: every screen of the flow side by side (Chromium, Firefox, WebKit) in
// light and dark, and the layouts compared with Chromium's. Writes `<out>/compare/<screen>-<scheme>.png`
// (the three pictures in a row), `<out>/compare/index.html` and `<out>/compare/report.json`.
// Fields animate, so their pixels are not compared; their place and size are.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { decodePng, differingShare } from './support/png.js';
import { SCHEMES, type Box, type Layout, type Scheme, type Snapshot } from './support/screens.js';
import { BROWSERS, outDir, type BrowserName } from './support/servers.js';
import { comparableWords, digits } from './support/words.js';

/** How far a box may move or grow between engines before it counts as a difference (CSS px). */
const PLACE_TOLERANCE = 12;
const HEIGHT_TOLERANCE = 6;
/** Share of pixels that may differ on a screen without a field (text antialiasing differs by engine). */
const PIXEL_TOLERANCE = 0.06;
const NOTIFY = 'Notify me when the group is ready';
/**
 * Screens a browser can miss by timing alone: the game's countdown is 2 seconds and starts without
 * waiting for anyone, so a browser that joins late on a busy machine finds it over (flow.spec.ts
 * takes the picture only while it is still on). One missing is noted in the report, not counted as
 * a difference; when both have it, it is compared as usual.
 */
const CAUGHT_IF_IN_TIME = new Set(['11-game-countdown']);

interface Difference {
  screen: string;
  scheme: Scheme;
  browser: BrowserName;
  what: string;
}

function readSnapshots(browser: BrowserName): Map<string, Snapshot> {
  const dir = join(outDir(), 'layouts', browser);
  const found = new Map<string, Snapshot>();
  if (!existsSync(dir)) return found;
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const snapshot = JSON.parse(readFileSync(join(dir, file), 'utf8')) as Snapshot;
    found.set(snapshot.key, snapshot);
  }
  return found;
}

const far = (a: Box, b: Box) => Math.abs(a.x - b.x) > PLACE_TOLERANCE || Math.abs(a.y - b.y) > PLACE_TOLERANCE || Math.abs(a.width - b.width) > PLACE_TOLERANCE || Math.abs(a.height - b.height) > HEIGHT_TOLERANCE;
const showBox = (b: Box) => `${b.x},${b.y} ${b.width}x${b.height}`;

/** Chromium quotes font names with spaces in computed styles, the others do not. */
const family = (value: string) => value.replace(/["']/g, '');

/**
 * What differs in `other`'s layout from Chromium's on the screen `key`. A screen whose words vary
 * between runs (a game's result) is compared by its layout only. Words are compared with their
 * digits left out (support/words.ts).
 */
function compareLayouts(key: string, base: Layout, other: Layout, animated: boolean, varies = false): string[] {
  const out: string[] = [];
  if (!varies && (base.h1?.text ?? '') !== (other.h1?.text ?? '')) out.push(`heading "${other.h1?.text}" instead of "${base.h1?.text}"`);
  if (base.h1 && other.h1) {
    if (base.h1.lines !== other.h1.lines) out.push(`heading on ${other.h1.lines} lines instead of ${base.h1.lines}`);
    if (far(base.h1.box, other.h1.box)) out.push(`heading at ${showBox(other.h1.box)} instead of ${showBox(base.h1.box)}`);
    if (family(base.h1.family) !== family(other.h1.family)) out.push(`heading font ${other.h1.family} instead of ${base.h1.family}`);
  }
  if (family(base.bodyFamily) !== family(other.bodyFamily)) out.push(`text font ${other.bodyFamily} instead of ${base.bodyFamily}`);
  // Headless Chromium starts with notifications denied (Firefox and WebKit with "default"), so only
  // they offer the notification button in the waiting room; that is the test browser, not the app.
  const buttonsOf = (layout: Layout) => layout.buttons.filter((b) => b.text !== NOTIFY);
  const baseButtons = digits(buttonsOf(base).map((b) => b.text).join(' | '));
  const otherButtons = digits(buttonsOf(other).map((b) => b.text).join(' | '));
  // With the notification button in one and not the other, what comes below it moves by its height.
  const notifyDiffers = base.buttons.some((b) => b.text === NOTIFY) !== other.buttons.some((b) => b.text === NOTIFY);
  if (baseButtons !== otherButtons) out.push(`buttons [${otherButtons}] instead of [${baseButtons}]`);
  else if (!notifyDiffers) buttonsOf(base).forEach((b, i) => {
    const o = buttonsOf(other)[i]!;
    if (far(b.box, o.box)) out.push(`button "${b.text}" at ${showBox(o.box)} instead of ${showBox(b.box)}`);
  });
  const baseLinks = base.links.map((l) => `${l.text} -> ${l.href}`).join(' | ');
  const otherLinks = other.links.map((l) => `${l.text} -> ${l.href}`).join(' | ');
  if (baseLinks !== otherLinks) out.push(`links [${otherLinks}] instead of [${baseLinks}]`);
  if (base.background !== other.background) out.push(`background ${other.background} instead of ${base.background}`);
  if (base.color !== other.color) out.push(`text colour ${other.color} instead of ${base.color}`);
  if (!notifyDiffers && Math.abs(base.doc.scrollHeight - other.doc.scrollHeight) > 24) out.push(`page ${other.doc.scrollHeight} px tall instead of ${base.doc.scrollHeight}`);
  if (other.doc.scrollWidth > other.doc.clientWidth) out.push(`scrolls sideways (${other.doc.scrollWidth} > ${other.doc.clientWidth})`);
  if (base.canvases.length !== other.canvases.length) out.push(`${other.canvases.length} fields instead of ${base.canvases.length}`);
  else base.canvases.forEach((c, i) => {
    const o = other.canvases[i]!;
    if (far(c.box, o.box)) out.push(`field at ${showBox(o.box)} instead of ${showBox(c.box)}`);
  });
  for (const c of other.covered) out.push(`"${c.text}" covered by ${c.by}`);
  for (const o of other.overflowing) out.push(`field ${showBox(o.canvas)} outside its box ${showBox(o.container)}`);
  if (!animated && !varies && comparableWords(key, base.text) !== comparableWords(key, other.text)) out.push('the words on the page differ');
  return out;
}

test('every screen side by side, and layouts as in Chromium', async ({ page }) => {
  const snapshots = new Map(BROWSERS.map((b) => [b, readSnapshots(b)] as const));
  const base = snapshots.get('chromium')!;
  test.skip(base.size === 0, 'no Chromium screenshots in this run to compare with');
  const compareDir = join(outDir(), 'compare');
  mkdirSync(compareDir, { recursive: true });
  const differences: Difference[] = [];
  const missedInTime: Difference[] = [];
  const pixels: Record<string, Record<string, number>> = {};
  const keys = [...new Set([...snapshots.values()].flatMap((m) => [...m.keys()]))].sort();
  const rows: string[] = [];

  for (const key of keys) {
    const chromium = base.get(key);
    for (const browser of BROWSERS.filter((b) => b !== 'chromium' && snapshots.get(b)!.size > 0)) {
      const other = snapshots.get(browser)!.get(key);
      if (!chromium || !other) {
        const missing = { screen: key, scheme: 'light' as const, browser, what: chromium ? 'screen not reached' : 'screen Chromium did not reach' };
        (CAUGHT_IF_IN_TIME.has(key) ? missedInTime : differences).push(missing);
        continue;
      }
      for (const scheme of SCHEMES) {
        for (const what of compareLayouts(key, chromium.layouts[scheme], other.layouts[scheme], chromium.animated, chromium.varies)) differences.push({ screen: key, scheme, browser, what });
        const a = join(outDir(), 'shots', 'chromium', `${key}-${scheme}.png`);
        const b = join(outDir(), 'shots', browser, `${key}-${scheme}.png`);
        if (existsSync(a) && existsSync(b)) {
          const share = differingShare(decodePng(readFileSync(a)), decodePng(readFileSync(b)));
          (pixels[`${key}-${scheme}`] ??= {})[browser] = Math.round(share * 10_000) / 10_000;
          if (!chromium.animated && !chromium.varies && share > PIXEL_TOLERANCE) differences.push({ screen: key, scheme, browser, what: `${(share * 100).toFixed(1)}% of pixels differ` });
        }
      }
    }

    // The three pictures in a row, for a person to look at.
    for (const scheme of SCHEMES) {
      const cells = BROWSERS.map((browser) => {
        const file = join(outDir(), 'shots', browser, `${key}-${scheme}.png`);
        const img = existsSync(file) ? `<img src="data:image/png;base64,${readFileSync(file).toString('base64')}">` : '<div class="missing">not reached</div>';
        const share = pixels[`${key}-${scheme}`]?.[browser];
        return `<figure>${img}<figcaption>${browser}${share !== undefined ? ` (${(share * 100).toFixed(1)}% differ)` : ''}</figcaption></figure>`;
      }).join('');
      await page.setViewportSize({ width: 1950, height: 460 });
      await page.setContent(`<!doctype html><style>body{margin:0;background:#888;font:14px sans-serif}main{display:flex;gap:6px;padding:6px}figure{margin:0;width:640px}img{width:640px;display:block}figcaption{color:#fff;padding:2px 0}.missing{width:640px;height:400px;background:#444;color:#fff;display:grid;place-items:center}</style><main>${cells}</main>`);
      await page.screenshot({ path: join(compareDir, `${key}-${scheme}.png`), fullPage: true });
      rows.push(`<h2>${key} (${scheme})</h2><img src="${key}-${scheme}.png" width="1950">`);
    }
  }

  writeFileSync(join(compareDir, 'index.html'), `<!doctype html><meta charset="utf-8"><title>Cross-browser screens</title><body style="font-family:sans-serif">${rows.join('\n')}</body>`);
  writeFileSync(join(compareDir, 'report.json'), JSON.stringify({ differences, missedInTime, pixels }, null, 2));
  for (const d of differences) console.log(`[compare] ${d.browser} ${d.screen} (${d.scheme}): ${d.what}`);
  for (const d of missedInTime) console.log(`[compare] ${d.browser} ${d.screen}: ${d.what} (missed in time, not compared)`);
  expect.soft(differences.map((d) => `${d.browser} ${d.screen} (${d.scheme}): ${d.what}`), 'screens that differ from Chromium').toEqual([]);
});
