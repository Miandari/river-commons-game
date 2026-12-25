// The field's chunk is fetched early, while the participant reads, but only once the first screen's
// fonts are in: on a slow link the two shared it and headings showed late in the fallback font.
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as field from '../stubs/field.js';
import { afterFonts, FONT_WAIT_MS } from '../../src/ui/fonts.js';

vi.mock('../../src/field/index.js', () => import('../stubs/field.js'));
vi.mock('../../src/sound/index.js', () => import('../stubs/sound.js'));

const { Flow } = await import('../../src/app/Flow.js');
const { MockQueue } = await import('../../dev/screens-mock-server.js');
const { controllerFor, mockServer } = await import('../helpers.js');

function fontsThatLoad() {
  let loaded: () => void = () => {};
  const ready = new Promise<void>((resolve) => (loaded = resolve));
  return { page: { fonts: { ready } }, loaded: () => loaded() };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'fonts');
});

describe('waiting for the fonts', () => {
  it('waits until the page’s fonts have loaded', async () => {
    const { page, loaded } = fontsThatLoad();
    const done = vi.fn();
    void afterFonts(page).then(done);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done).not.toHaveBeenCalled();
    loaded();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('goes on after a while if they never load', async () => {
    const done = vi.fn();
    void afterFonts({ fonts: { ready: new Promise(() => {}) } }).then(done);
    await vi.advanceTimersByTimeAsync(FONT_WAIT_MS - 10);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('goes on at once where the browser cannot say', async () => {
    const done = vi.fn();
    void afterFonts({}).then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('holds the field’s prefetch on the first screen until then', async () => {
    const { page, loaded } = fontsThatLoad();
    Object.defineProperty(document, 'fonts', { value: page.fonts, configurable: true });
    const prefetch = vi.spyOn(field, 'prefetchField');
    const controller = controllerFor(mockServer());
    render(<Flow controller={controller} connectQueue={new MockQueue().connect} />);
    await act(() => controller.start());
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(prefetch).not.toHaveBeenCalled();
    loaded();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(prefetch).toHaveBeenCalled();
  });
});
