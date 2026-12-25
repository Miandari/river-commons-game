// Waiting for the page's own fonts. On a slow link the field's chunk (fetched early, while the
// participant reads) shared the link with the first screen's fonts, and headings showed in the
// fallback font for most of a second; the field's prefetch now waits for the fonts.

/** The longest the fonts are waited for; after that whatever waits goes on anyway. */
export const FONT_WAIT_MS = 4000;

export interface FontPage {
  fonts?: { ready: Promise<unknown> };
}

/**
 * Resolves once the fonts the page has asked for have loaded, or after `capMs`. It first lets one
 * frame be drawn: the browser asks for a font only when text that uses it is laid out, and before
 * that `fonts.ready` may already be resolved.
 */
export function afterFonts(page: FontPage | undefined = typeof document === 'undefined' ? undefined : document, capMs = FONT_WAIT_MS): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(cap);
      resolve();
    };
    const cap = setTimeout(finish, capMs);
    const fonts = page?.fonts;
    if (!fonts) return finish();
    const afterFrame = typeof requestAnimationFrame === 'function' ? (fn: () => void) => requestAnimationFrame(() => setTimeout(fn, 0)) : (fn: () => void) => setTimeout(fn, 0);
    afterFrame(() => void fonts.ready.then(finish, finish));
  });
}
