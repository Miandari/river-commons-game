// Window sizes, colour schemes and screenshots through the Chrome DevTools Protocol, so 200% zoom
// can be emulated (a 640 x 400 CSS-pixel window at 2 device pixels per pixel is what a 1280 x 800
// window shows at 200%), and decoded images to measure colours from.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import type { CDPSession, Page } from '@playwright/test';

const require = createRequire(import.meta.url);
// pngjs, as Playwright bundles it (no other PNG decoder is installed).
const { PNG } = require('playwright-core/lib/utilsBundle') as { PNG: { sync: { read(buffer: Buffer): Image } } };

export interface Image {
  width: number;
  height: number;
  data: Buffer;
}

export interface Variant {
  id: string;
  width: number;
  height: number;
  dpr: number;
  scheme: 'light' | 'dark';
  /** A phone: the page is laid out as a mobile browser would (touch, viewport meta). */
  mobile?: boolean;
}

const size = (id: string, width: number, height: number, dpr = 1) =>
  (['light', 'dark'] as const).map((scheme): Variant => ({ id: `${id}-${scheme}`, width, height, dpr, scheme }));

/** The flow screens: a phone-sized window, a laptop, a large screen, and the laptop at 200%. */
export const FLOW_VARIANTS: Variant[] = [...size('w360', 360, 740), ...size('w1280', 1280, 800), ...size('w1920', 1920, 1080), ...size('zoom200', 640, 400, 2)];
/** The game asks for a desktop, so it is not checked at 360 px. */
export const GAME_VARIANTS: Variant[] = FLOW_VARIANTS.filter((v) => !v.id.startsWith('w360'));
export const BASE_VARIANT: Variant = { id: 'w1280-light', width: 1280, height: 800, dpr: 1, scheme: 'light' };

/** A decoded screenshot and where it lies on the document (CSS px), with device pixels per CSS px. */
export interface Shot {
  image: Image;
  origin: { x: number; y: number };
  scale: number;
}

export class Capture {
  private constructor(
    readonly page: Page,
    private readonly cdp: CDPSession,
  ) {}

  static async open(page: Page): Promise<Capture> {
    return new Capture(page, await page.context().newCDPSession(page));
  }

  variant: Variant = BASE_VARIANT;

  async setVariant(v: Variant): Promise<void> {
    this.variant = v;
    await this.cdp.send('Emulation.setDeviceMetricsOverride', { width: v.width, height: v.height, deviceScaleFactor: v.dpr, mobile: v.mobile ?? false, screenWidth: v.width, screenHeight: v.height });
    await this.page.emulateMedia({ colorScheme: v.scheme, reducedMotion: 'reduce' });
  }

  /** Lets the page lay itself out again after a change of size or scheme. */
  async settle(ms = 350): Promise<void> {
    await this.page.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))));
    await this.page.waitForTimeout(ms);
  }

  /** The window, or the whole page when it is taller than the window. Saved to `file` if given. */
  async shoot(file?: string, wholePage = true): Promise<Shot> {
    const m = await this.page.evaluate(() => ({
      sx: window.scrollX,
      sy: window.scrollY,
      w: document.documentElement.clientWidth,
      h: window.innerHeight,
      dw: Math.max(document.documentElement.scrollWidth, document.documentElement.clientWidth),
      dh: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, window.innerHeight),
    }));
    const beyond = wholePage && m.dh > m.h + 1;
    const { data } = beyond
      ? await this.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: m.dw, height: m.dh, scale: 1 } })
      : await this.cdp.send('Page.captureScreenshot', { format: 'png' });
    const buffer = Buffer.from(data, 'base64');
    if (file) writeFileSync(file, buffer);
    const image = PNG.sync.read(buffer);
    return { image, origin: beyond ? { x: 0, y: 0 } : { x: m.sx, y: m.sy }, scale: image.width / (beyond ? m.dw : m.w) };
  }

  /**
   * A screenshot with every glyph made transparent, so what lies under text can be measured. The
   * page's Content-Security-Policy refuses inline <style>, so the rule goes in a constructed sheet.
   */
  async shootWithoutText(wholePage = true): Promise<Shot> {
    await this.page.evaluate(() => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(
        '*, *::before, *::after { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; caret-color: transparent !important; text-decoration-color: transparent !important; }',
      );
      (window as unknown as { __a11yHide: CSSStyleSheet }).__a11yHide = sheet;
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    });
    try {
      await this.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      return await this.shoot(undefined, wholePage);
    } finally {
      await this.page.evaluate(() => {
        const sheet = (window as unknown as { __a11yHide?: CSSStyleSheet }).__a11yHide;
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
      });
    }
  }

  async detach(): Promise<void> {
    await this.cdp.detach().catch(() => undefined);
  }
}

/** The colour of one pixel at a document position, or null outside the shot. */
export function pixel(shot: Shot, x: number, y: number): [number, number, number] | null {
  const px = Math.floor((x - shot.origin.x) * shot.scale);
  const py = Math.floor((y - shot.origin.y) * shot.scale);
  const { width, height, data } = shot.image;
  if (px < 0 || py < 0 || px >= width || py >= height) return null;
  const i = (py * width + px) * 4;
  return [data[i]!, data[i + 1]!, data[i + 2]!];
}
