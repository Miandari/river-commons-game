// What the audits read from a page, measured in the page itself from the DOM and computed styles.
// Everything here runs inside the browser (passed to page.evaluate), so it uses no imports.

export type RGBA = [number, number, number, number];

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextItem {
  text: string;
  /** Line boxes in document coordinates (CSS px). */
  rects: Box[];
  color: RGBA;
  /** The product of the opacity of the element and its ancestors. */
  opacity: number;
  fontSize: number;
  fontWeight: number;
  letterSpacing: number;
  textTransform: string;
  /** Hidden to the eye but read by screen readers (a 1 px clip). */
  visuallyHidden: boolean;
  ariaHidden: boolean;
  disabled: boolean;
  where: string;
  /**
   * The opaque background under the text from computed styles, or null when it cannot be told from
   * styles (a canvas, a translucent layer or an image beneath): then it is measured on the screenshot.
   */
  styleBg: RGBA | null;
}

export interface ControlItem {
  kind: string;
  name: string;
  /** The box whose edge shows the control (for a hidden radio over a circle, the circle). */
  rect: Box;
  where: string;
  disabled: boolean;
  /** Text links and link-styled buttons are recognised by their underlined text, not an outline. */
  textLike: boolean;
  /** The best 3:1 candidate from computed styles (its border, fill or drawn line against what is around it), or null. */
  styleRatio: number | null;
  styleDetail: string;
  /** Drawn by the browser (a native radio or checkbox): only the screenshot can tell. */
  native: boolean;
}

export interface LayoutProblem {
  kind: 'page-scrolls-sideways' | 'past-right-edge' | 'past-left-edge' | 'clipped' | 'cut-off-in-fixed-frame' | 'overlap';
  detail: string;
  where: string;
}

export interface Probe {
  url: string;
  title: string;
  lang: string;
  viewport: { width: number; height: number; dpr: number };
  doc: { width: number; height: number };
  texts: TextItem[];
  controls: ControlItem[];
  layout: LayoutProblem[];
  /** Every string a participant may see or hear: text, accessible names, values, titles. */
  strings: Array<{ text: string; where: string; hidden: boolean }>;
  structure: StructureFacts;
}

export interface StructureFacts {
  h1: string[];
  headings: Array<{ level: number; text: string }>;
  landmarks: Array<{ role: string; name: string }>;
  outsideLandmarks: string[];
  liveRegions: Array<{ role: string; live: string; text: string }>;
  duplicateIds: string[];
  brokenRefs: string[];
  ungroupedChoices: string[];
  unnamedControls: string[];
  dots: { label: string | null; current: number; count: number; names: string[] } | null;
  smallText: Array<{ text: string; px: number; where: string }>;
}

/** Collects everything the audits need. */
export function probePage(): Probe {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const rgba = (css: string): RGBA => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
  };
  const lum = (c: RGBA) => {
    const ch = (v: number) => {
      const x = v / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
  };
  const ratio = (a: RGBA, b: RGBA) => {
    const la = lum(a);
    const lb = lum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  const hexOf = (c: RGBA) => `#${[c[0], c[1], c[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  /** The first opaque background from `from` upwards; null if a translucent layer, an image or a canvas comes first. */
  const opaqueBg = (from: Element | null, point?: { x: number; y: number }): RGBA | null => {
    if (point && document.elementsFromPoint(point.x, point.y).some((e) => e.tagName === 'CANVAS' && !e.contains(from))) return null;
    for (let node = from; node; node = node.parentElement) {
      const cs = getComputedStyle(node);
      if (cs.backgroundImage !== 'none') return null;
      const bg = rgba(cs.backgroundColor);
      if (bg[3] === 0) continue;
      return bg[3] < 1 ? null : bg;
    }
    return rgba(getComputedStyle(document.documentElement).backgroundColor);
  };
  const sx = window.scrollX;
  const sy = window.scrollY;
  const docBox = (r: DOMRect): Box => ({ x: r.left + sx, y: r.top + sy, width: r.width, height: r.height });
  const short = (el: Element | null): string => {
    if (!el) return '';
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node !== document.body && parts.length < 4) {
      const cls = [...node.classList].slice(0, 2).join('.');
      parts.unshift(`${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ''}${cls ? `.${cls}` : ''}`);
      node = node.parentElement;
    }
    return parts.join(' > ');
  };
  const isVisuallyHidden = (el: Element): boolean => {
    for (let node: Element | null = el; node; node = node.parentElement) {
      const s = getComputedStyle(node);
      if (s.clipPath === 'inset(50%)' || s.clip === 'rect(0px, 0px, 0px, 0px)') return true;
      const r = node.getBoundingClientRect();
      if (s.position === 'absolute' && r.width <= 1 && r.height <= 1 && s.overflow === 'hidden') return true;
    }
    return false;
  };
  const opacityOf = (el: Element): number => {
    let o = 1;
    for (let node: Element | null = el; node; node = node.parentElement) o *= Number(getComputedStyle(node).opacity);
    return o;
  };
  const ariaHidden = (el: Element) => Boolean(el.closest('[aria-hidden="true"]'));
  const shown = (el: Element) => (el as HTMLElement).checkVisibility?.({ checkOpacity: false, checkVisibilityCSS: true }) ?? true;
  const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const idText = (ids: string | null) =>
    (ids ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => text(document.getElementById(id)))
      .join(' ')
      .trim();
  const nameOf = (el: Element): string => {
    const labelled = idText(el.getAttribute('aria-labelledby'));
    if (labelled) return labelled;
    const aria = el.getAttribute('aria-label');
    if (aria) return aria.trim();
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      const labels = el.labels ? [...el.labels].map((l) => text(l)).join(' ') : '';
      if (labels) return labels;
      return (el.getAttribute('title') ?? '').trim();
    }
    return text(el) || (el.getAttribute('title') ?? '').trim();
  };

  // ------------------------------------------------------------------ text
  const texts: TextItem[] = [];
  const textEls: Element[] = [];
  const strings: Probe['strings'] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = (node.nodeValue ?? '').replace(/\s+/g, ' ').trim();
    if (!value) continue;
    const parent = node.parentElement;
    if (!parent || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(parent.tagName)) continue;
    if (!shown(parent)) continue;
    const s = getComputedStyle(parent);
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5).map(docBox);
    if (!rects.length) continue;
    const hidden = isVisuallyHidden(parent);
    strings.push({ text: value, where: short(parent), hidden });
    textEls.push(parent);
    texts.push({
      text: value,
      rects,
      color: rgba(s.color),
      opacity: opacityOf(parent),
      fontSize: parseFloat(s.fontSize),
      fontWeight: Number(s.fontWeight) || 400,
      letterSpacing: s.letterSpacing === 'normal' ? 0 : parseFloat(s.letterSpacing),
      textTransform: s.textTransform,
      visuallyHidden: hidden,
      ariaHidden: ariaHidden(parent),
      disabled: Boolean(parent.closest('button:disabled, [aria-disabled="true"], fieldset:disabled')),
      where: short(parent),
      styleBg: opaqueBg(parent, { x: rects[0]!.x - sx + rects[0]!.width / 2, y: rects[0]!.y - sy + rects[0]!.height / 2 }),
    });
  }
  for (const el of document.querySelectorAll('[aria-label], [aria-valuetext], [title], img[alt]')) {
    for (const attr of ['aria-label', 'aria-valuetext', 'title', 'alt']) {
      const v = el.getAttribute(attr);
      if (v && v.trim()) strings.push({ text: v.trim(), where: `${short(el)} [${attr}]`, hidden: true });
    }
  }
  strings.push({ text: document.title, where: 'document.title', hidden: true });

  // ------------------------------------------------------------------ controls
  const controls: ControlItem[] = [];
  const controlEls: Element[] = [];
  const focusable = 'button, a[href], input:not([type="hidden"]), textarea, select, [role="slider"], [tabindex]:not([tabindex="-1"])';
  for (const el of document.querySelectorAll(focusable)) {
    if (!shown(el)) continue;
    let target: Element = el;
    const s = getComputedStyle(el);
    if (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox') && Number(s.opacity) === 0) {
      const mark = el.nextElementSibling;
      if (!mark) continue;
      target = mark;
    }
    const r = target.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || isVisuallyHidden(el)) continue;
    const isLink = el.tagName === 'A' && !el.classList.contains('button');
    const ts = getComputedStyle(target);
    const native = target === el && el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox') && ts.appearance !== 'none';
    const outside = opaqueBg(target.parentElement, { x: r.left - 4, y: r.top + r.height / 2 });
    const candidates: Array<[string, number]> = [];
    if (outside && !native) {
      const border = rgba(ts.borderTopColor);
      if (parseFloat(ts.borderTopWidth) >= 1 && ts.borderTopStyle !== 'none' && border[3] === 1) candidates.push([`border ${hexOf(border)}`, ratio(border, outside)]);
      const fill = rgba(ts.backgroundColor);
      if (fill[3] === 1) candidates.push([`fill ${hexOf(fill)}`, ratio(fill, outside)]);
      const before = getComputedStyle(target, '::before');
      const line = rgba(before.backgroundColor);
      if (before.content !== 'none' && line[3] === 1 && parseFloat(before.height) >= 1) candidates.push([`line ${hexOf(line)}`, ratio(line, outside)]);
    }
    const best = candidates.sort((x, y) => y[1] - x[1])[0];
    controlEls.push(el);
    controls.push({
      kind: el instanceof HTMLInputElement ? `input[${el.type}]` : el.getAttribute('role') ?? el.tagName.toLowerCase(),
      name: nameOf(el),
      rect: docBox(r),
      where: short(target),
      disabled: (el as HTMLButtonElement).disabled === true,
      // A scrolling region that takes focus so it can be scrolled with the keys is not a control to outline.
      textLike:
        isLink ||
        el.classList.contains('link-button') ||
        // A button drawn as underlined text, with no border or fill (the game bar's "Leave the game").
        (el.tagName === 'BUTTON' && ts.textDecorationLine.includes('underline') && candidates.length === 0) ||
        (!el.matches('button, a[href], input, textarea, select') && !['slider', 'button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'textbox', 'combobox'].includes(el.getAttribute('role') ?? '')),
      styleRatio: best ? best[1] : null,
      styleDetail: best ? `${best[0]} on ${outside ? hexOf(outside) : '?'}` : 'no border, fill or line from styles',
      native,
    });
  }

  // ------------------------------------------------------------------ layout
  const layout: LayoutProblem[] = [];
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const de = document.documentElement;
  if (de.scrollWidth > vw + 1) layout.push({ kind: 'page-scrolls-sideways', detail: `the page is ${de.scrollWidth} px wide in a ${vw} px window`, where: 'html' });
  const inFixed = (el: Element) => {
    for (let node: Element | null = el; node; node = node.parentElement) if (getComputedStyle(node).position === 'fixed') return node;
    return null;
  };
  const clippedBy = (el: Element): Element | null => {
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      const s = getComputedStyle(node);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') return node;
    }
    return null;
  };
  const seen = new Set<Element>();
  const leafish = [...document.body.querySelectorAll('*')].filter((el) => {
    if (!shown(el) || isVisuallyHidden(el)) return false;
    if (el.matches('canvas, svg *')) return false;
    const hasText = [...el.childNodes].some((c) => c.nodeType === 3 && (c.nodeValue ?? '').trim());
    return hasText || el.matches(focusable);
  });
  for (const el of leafish) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const s = getComputedStyle(el);
    if (Number(s.opacity) === 0) continue;
    const clipper = clippedBy(el);
    const what = `"${text(el).slice(0, 60)}"`;
    if (!clipper) {
      if (r.right > vw + 1) layout.push({ kind: 'past-right-edge', detail: `${what} ends at ${Math.round(r.right)} px, the window is ${vw} px wide`, where: short(el) });
      if (r.left < -1) layout.push({ kind: 'past-left-edge', detail: `${what} starts at ${Math.round(r.left)} px`, where: short(el) });
    } else {
      const c = clipper.getBoundingClientRect();
      const out = r.right > c.right + 1 || r.left < c.left - 1 || r.bottom > c.bottom + 1 || r.top < c.top - 1;
      const cs = getComputedStyle(clipper);
      const scrolls = ['auto', 'scroll'].includes(cs.overflowY) || ['auto', 'scroll'].includes(cs.overflowX);
      if (out && !scrolls && !seen.has(el)) {
        seen.add(el);
        layout.push({ kind: 'clipped', detail: `${what} (${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}) is cut by ${short(clipper)} (${Math.round(c.left)},${Math.round(c.top)} ${Math.round(c.width)}x${Math.round(c.height)})`, where: short(el) });
      }
    }
    const frame = inFixed(el);
    if (frame && (r.bottom > vh + 1 || r.right > vw + 1)) {
      layout.push({ kind: 'cut-off-in-fixed-frame', detail: `${what} reaches ${Math.round(r.right)}x${Math.round(r.bottom)} in a ${vw}x${vh} window, inside a fixed frame that cannot scroll`, where: short(el) });
    }
    // Text that does not fit its own box and is not allowed to wrap.
    if (s.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1 && hasOwnText(el)) {
      layout.push({ kind: 'clipped', detail: `${what} needs ${el.scrollWidth} px but has ${el.clientWidth} px`, where: short(el) });
    }
  }
  function hasOwnText(el: Element) {
    return [...el.childNodes].some((c) => c.nodeType === 3 && (c.nodeValue ?? '').trim());
  }
  // Overlap: line boxes of different text, and controls over text that is not theirs.
  const boxes: Array<{ el: Element; r: Box; label: string }> = [];
  const textWalker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = textWalker.nextNode(); node; node = textWalker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || !(node.nodeValue ?? '').trim() || !shown(parent) || isVisuallyHidden(parent) || ariaHidden(parent) && parent.closest('.likert-ends')) continue;
    if (Number(getComputedStyle(parent).opacity) === 0) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) if (r.width > 1 && r.height > 1) boxes.push({ el: parent, r: docBox(r), label: (node.nodeValue ?? '').trim().slice(0, 40) });
  }
  const layerOf = (el: Element): Element | null => {
    for (let node: Element | null = el; node; node = node.parentElement) {
      const pos = getComputedStyle(node).position;
      if (pos === 'sticky' || pos === 'fixed') return node;
    }
    return null;
  };
  const overlapping = (a: Box, b: Box) => {
    const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
    return w > 2 && h > 3;
  };
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      if (a.el === b.el) continue;
      // Something held on screen while the page scrolls (the connection banner) passes over the page.
      if (layerOf(a.el) !== layerOf(b.el)) continue;
      if (overlapping(a.r, b.r)) layout.push({ kind: 'overlap', detail: `"${a.label}" and "${b.label}" overlap`, where: `${short(a.el)} | ${short(b.el)}` });
    }
  }
  controls.forEach((c, i) => {
    const el = controlEls[i]!;
    const label = el.closest('label');
    const labels = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? [...(el.labels ?? [])] : [];
    for (const b of boxes) {
      if (!overlapping(c.rect, b.r) || layerOf(el) !== layerOf(b.el)) continue;
      const own = el.contains(b.el) || b.el.contains(el) || label?.contains(b.el) || labels.some((l) => l.contains(b.el));
      if (!own) layout.push({ kind: 'overlap', detail: `the control "${c.name}" overlaps the text "${b.label}"`, where: `${c.where} | ${short(b.el)}` });
    }
  });

  // ------------------------------------------------------------------ structure
  const headings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')]
    .filter((h) => shown(h))
    .map((h) => ({ level: Number(h.getAttribute('aria-level') ?? h.tagName.slice(1)), text: text(h) }));
  const landmarkSel = 'main, header, footer, nav, aside, section[aria-label], section[aria-labelledby], form[aria-label], [role="main"], [role="banner"], [role="contentinfo"], [role="navigation"], [role="complementary"], [role="region"]';
  const landmarks = [...document.querySelectorAll(landmarkSel)]
    .filter((el) => shown(el))
    .filter((el) => !(el.tagName === 'HEADER' || el.tagName === 'FOOTER') || !el.parentElement?.closest('main, article, aside, nav, section'))
    .map((el) => ({ role: el.getAttribute('role') ?? { MAIN: 'main', HEADER: 'banner', FOOTER: 'contentinfo', NAV: 'navigation', ASIDE: 'complementary' }[el.tagName] ?? 'region', name: nameOfLandmark(el) }));
  function nameOfLandmark(el: Element) {
    return el.getAttribute('aria-label') ?? idText(el.getAttribute('aria-labelledby'));
  }
  const outsideLandmarks = texts
    .filter((t, i) => !t.visuallyHidden && !t.ariaHidden && !textEls[i]!.closest(landmarkSel))
    .map((t) => `${t.text.slice(0, 60)} (${t.where})`);
  const liveRegions = [...document.querySelectorAll('[role="status"], [role="alert"], [role="log"], [aria-live]')].map((el) => ({
    role: el.getAttribute('role') ?? '',
    live: el.getAttribute('aria-live') ?? '',
    text: text(el).slice(0, 120),
  }));
  const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
  const duplicateIds = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  const brokenRefs: string[] = [];
  for (const el of document.querySelectorAll('[aria-labelledby], [aria-describedby], [aria-controls], label[for]')) {
    for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'for']) {
      for (const id of (el.getAttribute(attr) ?? '').split(/\s+/).filter(Boolean)) {
        if (!document.getElementById(id)) brokenRefs.push(`${short(el)} ${attr}="${id}"`);
      }
    }
  }
  const ungroupedChoices: string[] = [];
  for (const input of document.querySelectorAll<HTMLInputElement>('input[type="radio"], input[type="checkbox"]')) {
    const fieldset = input.closest('fieldset');
    const legend = fieldset?.querySelector(':scope > legend');
    const group = input.closest('[role="group"], [role="radiogroup"]');
    const groupName = group ? nameOf(group) : '';
    if (!(legend && text(legend)) && !groupName && input.type === 'radio') ungroupedChoices.push(`${nameOf(input)} (${short(input)})`);
  }
  const unnamedControls = controls.filter((c) => !c.name).map((c) => `${c.kind} at ${c.where}`);
  // The progress dots (StepDots): a group, not a navigation landmark, so found by its class.
  const dotsEl = document.querySelector('.dots');
  const dots = dotsEl
    ? {
        label: text(dotsEl.querySelector('p')) || null,
        current: [...dotsEl.querySelectorAll('li')].findIndex((li) => li.getAttribute('aria-current') === 'step'),
        count: dotsEl.querySelectorAll('li').length,
        names: [...dotsEl.querySelectorAll('li')].map((li) => text(li)),
      }
    : null;
  const smallText = texts
    .filter((t) => !t.visuallyHidden && t.fontSize < 16 && !t.ariaHidden)
    .map((t) => ({ text: t.text.slice(0, 50), px: t.fontSize, where: t.where }));

  return {
    url: location.href,
    title: document.title,
    lang: document.documentElement.lang,
    viewport: { width: vw, height: vh, dpr: window.devicePixelRatio },
    doc: { width: Math.max(de.scrollWidth, vw), height: Math.max(de.scrollHeight, document.body.scrollHeight, vh) },
    texts,
    controls,
    layout,
    strings,
    structure: {
      h1: headings.filter((h) => h.level === 1).map((h) => h.text),
      headings,
      landmarks,
      outsideLandmarks,
      liveRegions,
      duplicateIds,
      brokenRefs,
      ungroupedChoices,
      unnamedControls,
      dots,
      smallText,
    },
  };
}

/** Where each piece of visible text is now, as "text|x|y" keys (to see what moved between two shots). */
export function textPositions(): string[] {
  const keys: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = (node.nodeValue ?? '').replace(/\s+/g, ' ').trim();
    if (!value || !node.parentElement) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const r = [...range.getClientRects()].find((b) => b.width > 0.5 && b.height > 0.5);
    if (r) keys.push(`${value}|${Math.round(r.left + window.scrollX)}|${Math.round(r.top + window.scrollY)}`);
  }
  return keys;
}
