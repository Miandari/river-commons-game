// The checks run on each screen in each window size and scheme: layout (nothing scrolling sideways,
// cut off or overlapping), contrast of text and control outlines measured on the rendered page,
// structure (landmarks, headings, labels, groups, live regions, the progress dots, the title) and
// the word rules. Every problem becomes a Finding; tests fail on the ones that break a rule.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { BASE_VARIANT, Capture, pixel, type Shot, type Variant } from './capture.js';
import { contrast, hex, medianColor, over, quantile, type RGB } from './color.js';
import { probePage, textPositions, type Box, type Probe } from './page-probe.js';

export type Check =
  | 'layout'
  | 'text-contrast'
  | 'control-contrast'
  | 'focus'
  | 'keyboard'
  | 'structure'
  | 'live'
  | 'words'
  | 'title'
  | 'look';

export interface Finding {
  screen: string;
  variant: string;
  check: Check;
  /** fail: breaks a rule (WCAG 2.2 AA, SPEC 11 or the word rules). advice: worth a look, does not fail. */
  level: 'fail' | 'advice';
  detail: string;
  where?: string;
  shot?: string;
}

export class Findings {
  readonly all: Finding[] = [];
  readonly titles: Array<{ screen: string; title: string; h1: string }> = [];
  /** Every string each screen shows or says, for reading against the word rules by eye. */
  readonly strings = new Map<string, Set<string>>();
  constructor(
    readonly name: string,
    readonly dir: string,
  ) {}

  add(f: Finding): void {
    const key = (x: Finding) => `${x.screen}|${x.check}|${x.detail}|${x.where ?? ''}|${x.variant}`;
    if (!this.all.some((x) => key(x) === key(f))) this.all.push(f);
  }

  /** Writes the findings next to the screenshots and fails softly on each screen's failing checks. */
  finish(testInfo: TestInfo): void {
    const file = join(this.dir, 'findings.json');
    writeFileSync(file, JSON.stringify({ test: this.name, titles: this.titles, findings: this.all }, null, 2));
    const strings = Object.fromEntries([...this.strings].map(([screen, set]) => [screen, [...set]]));
    writeFileSync(join(this.dir, 'strings.json'), JSON.stringify(strings, null, 2));
    void testInfo.attach('findings', { path: file, contentType: 'application/json' });
    const failing = this.all.filter((f) => f.level === 'fail');
    const groups = new Map<string, string[]>();
    for (const f of failing) {
      const key = `${f.screen}: ${f.check}`;
      const list = groups.get(key) ?? [];
      list.push(`[${f.variant}] ${f.detail}${f.where ? ` (${f.where})` : ''}${f.shot ? ` shot: ${f.shot}` : ''}`);
      groups.set(key, list);
    }
    for (const [key, list] of groups) expect.soft(list, key).toEqual([]);
  }
}

// ------------------------------------------------------------------ words

const WORD_RULES: Array<{ rule: string; re: RegExp }> = [
  { rule: 'em dash', re: /\u2014/ },
  { rule: 'dash between words', re: /\s[\u2013-]\s|--/ },
  { rule: 'exclamation mark', re: /!/ },
  { rule: 'emoji', re: /\p{Extended_Pictographic}|\uFE0F/u },
  {
    rule: 'loaded word',
    re: /\b(co-?operat\w*|fair|fairly|fairness|unfair\w*|punish\w*|commons|sanction\w*|penal\w*|selfish\w*|greed\w*|altruis\w*|defect\w*|free[- ]?rid\w*|tragedy|moral\w*|cheat\w*|betray\w*)\b/i,
  },
];

/** Sentences longer than this many words are listed as advice. */
const LONG_SENTENCE = 25;

export function checkWords(probe: Probe, screen: string, variant: string, findings: Findings): void {
  const seen = new Set<string>();
  for (const s of probe.strings) {
    if (seen.has(s.text)) continue;
    seen.add(s.text);
    for (const { rule, re } of WORD_RULES) {
      const m = re.exec(s.text);
      if (m) findings.add({ screen, variant, check: 'words', level: 'fail', detail: `${rule} "${m[0]}" in "${s.text.slice(0, 140)}"`, where: s.where });
    }
    for (const sentence of s.text.split(/(?<=[.?:])\s+/)) {
      const words = sentence.split(/\s+/).filter((w) => /[a-z]/i.test(w)).length;
      if (words > LONG_SENTENCE) findings.add({ screen, variant, check: 'words', level: 'advice', detail: `a sentence of ${words} words: "${sentence.slice(0, 200)}"`, where: s.where });
    }
  }
  for (const t of probe.texts) {
    const tracked = t.letterSpacing > 0.02 * t.fontSize;
    const capitals = t.textTransform === 'uppercase' || (/[A-Z]{3,}/.test(t.text) && !/[a-z]/.test(t.text));
    if (tracked && capitals) findings.add({ screen, variant, check: 'words', level: 'fail', detail: `tracked capitals: "${t.text.slice(0, 60)}" (letter-spacing ${t.letterSpacing}px)`, where: t.where });
    else if (t.textTransform === 'uppercase') findings.add({ screen, variant, check: 'words', level: 'advice', detail: `capitals made by CSS: "${t.text.slice(0, 60)}"`, where: t.where });
  }
}

// ------------------------------------------------------------------ layout

export function checkLayout(probe: Probe, screen: string, variant: string, shot: string, findings: Findings): void {
  for (const p of probe.layout) findings.add({ screen, variant, check: 'layout', level: 'fail', detail: `${p.kind}: ${p.detail}`, where: p.where, shot });
}

// ------------------------------------------------------------------ contrast

function samplesIn(shot: Shot, box: Box, inset = 0, step?: number): RGB[] {
  const out: RGB[] = [];
  const x0 = box.x + inset;
  const y0 = box.y + inset;
  const x1 = box.x + box.width - inset;
  const y1 = box.y + box.height - inset;
  const s = step ?? Math.max(1 / shot.scale, Math.min(box.width, box.height) / 24, 0.5);
  for (let y = y0; y < y1; y += s) for (let x = x0; x < x1; x += s) {
    const p = pixel(shot, x, y);
    if (p) out.push(p);
  }
  return out;
}

/** Pixels in a band `from` to `to` CSS px outside the box. */
function ringOutside(shot: Shot, box: Box, from: number, to: number): RGB[] {
  const out: RGB[] = [];
  const step = 1 / shot.scale;
  for (let d = from; d <= to; d += step) {
    for (let x = box.x - d; x <= box.x + box.width + d; x += 2 * step) {
      for (const y of [box.y - d, box.y + box.height + d]) {
        const p = pixel(shot, x, y);
        if (p) out.push(p);
      }
    }
    for (let y = box.y - d; y <= box.y + box.height + d; y += 2 * step) {
      for (const x of [box.x - d, box.x + box.width + d]) {
        const p = pixel(shot, x, y);
        if (p) out.push(p);
      }
    }
  }
  return out;
}

export interface ContrastRow {
  text: string;
  ratio: number;
  needs: number;
  fg: string;
  bg: string;
  px: number;
  weight: number;
  where: string;
}

/**
 * Text contrast. Where computed styles give an opaque background under the text, that pair is
 * measured (as WCAG asks). Over a canvas, a translucent card or an image, the background is read
 * from a screenshot taken with every glyph hidden: the contrast 90% of the area under the line
 * reaches. Text that moved between the two shots (an animation) is left out of the pixel check.
 */
export function checkTextContrast(probe: Probe, bare: Shot, stillThere: Set<string>, screen: string, variant: string, shot: string, findings: Findings): ContrastRow[] {
  const rows: ContrastRow[] = [];
  for (const t of probe.texts) {
    if (t.visuallyHidden || t.disabled || t.opacity * t.color[3] === 0) continue;
    const fg: RGB = [t.color[0], t.color[1], t.color[2]];
    const alpha = t.color[3] * t.opacity;
    let ratio: number;
    let bgColor: RGB;
    let how: string;
    if (t.styleBg) {
      bgColor = [t.styleBg[0], t.styleBg[1], t.styleBg[2]];
      ratio = contrast(over(fg, alpha, bgColor), bgColor);
      how = 'styles';
    } else {
      const first = t.rects[0]!;
      if (!stillThere.has(`${t.text}|${Math.round(first.x)}|${Math.round(first.y)}`)) continue;
      const ratios: number[] = [];
      const bgs: RGB[] = [];
      for (const r of t.rects) {
        for (const bg of samplesIn(bare, r, 0)) {
          bgs.push(bg);
          ratios.push(contrast(over(fg, alpha, bg), bg));
        }
      }
      if (!ratios.length) continue;
      ratios.sort((a, b) => a - b);
      ratio = quantile(ratios, 0.1);
      bgColor = medianColor(bgs);
      how = 'screenshot';
    }
    const large = t.fontSize >= 24 || (t.fontSize >= 18.66 && t.fontWeight >= 700);
    const needs = large ? 3 : 4.5;
    const row = { text: t.text.slice(0, 60), ratio: Math.round(ratio * 100) / 100, needs, fg: hex(over(fg, alpha, bgColor)), bg: hex(bgColor), px: t.fontSize, weight: t.fontWeight, where: t.where };
    rows.push(row);
    if (ratio < needs) {
      findings.add({
        screen,
        variant,
        check: 'text-contrast',
        level: 'fail',
        detail: `"${row.text}" is ${row.ratio}:1 (needs ${needs}:1), ${row.fg} on ${row.bg}, ${t.fontSize}px/${t.fontWeight} (from ${how})`,
        where: t.where,
        shot,
      });
    }
  }
  return rows;
}

/**
 * The edge of each control against what is around it: 3:1 (WCAG 1.4.11). It passes when computed
 * styles give a border, fill or drawn line at 3:1, or when the screenshot (text hidden) shows one:
 * the 99th percentile of the control's pixels against the colour just outside it.
 */
export function checkControlContrast(probe: Probe, bare: Shot, screen: string, variant: string, shot: string, findings: Findings): void {
  for (const c of probe.controls) {
    if (c.disabled || c.textLike) continue;
    if (c.styleRatio !== null && c.styleRatio >= 3) continue;
    const around = ringOutside(bare, c.rect, 3, 6);
    if (!around.length) continue;
    const bg = medianColor(around);
    const inside = samplesIn(bare, c.rect, 0, 1 / bare.scale).map((p) => contrast(p, bg)).sort((a, b) => a - b);
    if (!inside.length) continue;
    const ratio = quantile(inside, 0.99);
    if (ratio < 3) {
      const styles = c.styleRatio !== null ? `; from styles ${Math.round(c.styleRatio * 100) / 100}:1 (${c.styleDetail})` : `; ${c.styleDetail}`;
      findings.add({
        screen,
        variant,
        check: 'control-contrast',
        level: 'fail',
        detail: `the ${c.kind} "${c.name.slice(0, 50)}" shows its edge at ${Math.round(ratio * 100) / 100}:1 against ${hex(bg)} on screen (needs 3:1)${styles}`,
        where: c.where,
        shot,
      });
    }
  }
}

// ------------------------------------------------------------------ structure

export interface StructureOptions {
  /** The game and practice field: no h1 or main is asked of them by the flow's frame, but they are checked. */
  field?: boolean;
  /** The step whose dot should be the current one, if the screen shows the dots. */
  step?: { index: number; count: number; label: string } | null;
}

export function checkStructure(probe: Probe, screen: string, variant: string, findings: Findings, options: StructureOptions = {}): void {
  const s = probe.structure;
  const add = (detail: string, level: Finding['level'] = 'fail', where?: string) => findings.add({ screen, variant, check: 'structure', level, detail, ...(where ? { where } : {}) });
  if (probe.lang !== 'en') add(`html lang is "${probe.lang}"`);
  if (s.h1.length !== 1) add(`${s.h1.length} h1 headings${s.h1.length ? `: ${s.h1.join(' | ')}` : ''} (one expected)`);
  let last = 0;
  for (const h of s.headings) {
    if (last && h.level > last + 1) add(`heading levels skip from h${last} to h${h.level} at "${h.text}"`);
    last = h.level;
  }
  if (!s.landmarks.some((l) => l.role === 'main')) add('no main landmark');
  for (const t of s.outsideLandmarks) add(`text outside every landmark: ${t}`, 'advice');
  for (const id of s.duplicateIds) add(`duplicate id "${id}"`);
  for (const ref of s.brokenRefs) add(`a reference to a missing element: ${ref}`);
  for (const r of s.ungroupedChoices) add(`a radio button outside a named group (fieldset with legend): ${r}`);
  for (const c of s.unnamedControls) add(`a control without an accessible name: ${c}`);
  for (const t of s.smallText) findings.add({ screen, variant, check: 'look', level: options.field ? 'advice' : 'fail', detail: `text at ${t.px}px (the design asks for 16px or more): "${t.text}"`, where: t.where });
  if (options.step) {
    const d = s.dots;
    if (!d) add('no progress dots');
    else {
      const want = `Step ${options.step.index + 1} of ${options.step.count}: ${options.step.label}`;
      if (d.label !== want) add(`the dots say "${d.label}" to screen readers, expected "${want}"`);
      if (d.current !== options.step.index) add(`dot ${d.current + 1} is marked current, expected dot ${options.step.index + 1}`);
      if (d.count !== options.step.count) add(`${d.count} dots for ${options.step.count} steps`);
    }
  }
}

/** Named interactive nodes as Chrome's accessibility tree has them (the browser's own name computation). */
export async function checkAccessibilityTree(page: Page, screen: string, variant: string, findings: Findings): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = (await cdp.send('Accessibility.getFullAXTree')) as { nodes: Array<{ ignored: boolean; role?: { value: string }; name?: { value: string } }> };
    const interactive = new Set(['button', 'link', 'textbox', 'checkbox', 'radio', 'slider', 'spinbutton', 'combobox', 'listbox', 'switch', 'tab', 'menuitem', 'searchbox']);
    for (const n of nodes) {
      if (n.ignored) continue;
      const role = n.role?.value ?? '';
      if (interactive.has(role) && !(n.name?.value ?? '').trim()) findings.add({ screen, variant, check: 'structure', level: 'fail', detail: `a ${role} with no accessible name in the accessibility tree` });
    }
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

// ------------------------------------------------------------------ one screen in every variant

export interface ScreenOptions {
  variants: readonly Variant[];
  /** The game fills a fixed frame: shoot the window, not the page. */
  field?: boolean;
  step?: StructureOptions['step'];
  /** Called after each change of size, before the shots (to wait for something to redraw). */
  ready?: () => Promise<void>;
  /** Give back the window size it had (the base size) afterwards. Default true. */
  restore?: boolean;
}

/**
 * Checks one screen as it is now, in every variant: saves a screenshot of each and records what is
 * wrong. Words and structure are read once per variant too, since text can change with the width.
 */
export async function auditScreen(cap: Capture, findings: Findings, screen: string, options: ScreenOptions): Promise<Probe | null> {
  const page = cap.page;
  let first: Probe | null = null;
  for (const v of options.variants) {
    await cap.setVariant(v);
    await cap.settle();
    if (options.ready) await options.ready();
    const file = join(findings.dir, `${screen}--${v.id}.png`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await cap.shoot(file, !options.field);
    const probe = await page.evaluate(probePage);
    first ??= probe;
    const said = findings.strings.get(screen) ?? new Set<string>();
    for (const s of probe.strings) said.add(s.text);
    findings.strings.set(screen, said);
    const bare = await cap.shootWithoutText(!options.field);
    const stillThere = new Set(await page.evaluate(textPositions));
    checkLayout(probe, screen, v.id, file, findings);
    checkTextContrast(probe, bare, stillThere, screen, v.id, file, findings);
    checkControlContrast(probe, bare, screen, v.id, file, findings);
    checkWords(probe, screen, v.id, findings);
    checkStructure(probe, screen, v.id, findings, { field: options.field ?? false, step: options.step ?? null });
  }
  if (first) {
    findings.titles.push({ screen, title: first.title, h1: first.structure.h1.join(' | ') });
    await checkAccessibilityTree(page, screen, options.variants[0]?.id ?? '', findings);
  }
  if (options.restore !== false) {
    await cap.setVariant(BASE_VARIANT);
    await cap.settle(150);
  }
  return first;
}

/** Live regions on the page now, with their text. */
export async function liveRegions(page: Page): Promise<Array<{ role: string; live: string; text: string }>> {
  return page.evaluate(() =>
    [...document.querySelectorAll('[role="status"], [role="alert"], [role="log"], [aria-live]')]
      .filter((el) => el.getAttribute('aria-live') !== 'off')
      .map((el) => ({ role: el.getAttribute('role') ?? '', live: el.getAttribute('aria-live') ?? '', text: (el.textContent ?? '').replace(/\s+/g, ' ').trim() })),
  );
}

export { BASE_VARIANT };
