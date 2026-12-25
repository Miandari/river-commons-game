// FieldCanvas around a stage that cannot always be made: Pixi fetches its renderer's module at the
// first init, which fails when the network is away for a moment. It is tried again (after 1 and
// 3 s), then the place says so with a way to reload; nothing is thrown. Also: the label font that
// does not load, and onStage(null) when the stage goes.
import { expandSettings } from '@river/engine';
import { loadMap } from '@river/engine/node';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const made: FakeStage[] = [];
let failures = 0;

class FakeStage {
  destroyed = false;
  refreshLabels = vi.fn();
  static viewOf() {
    return { xMin: 0, xMax: 20, yMin: 0, yMax: 10 };
  }
  static create = vi.fn(async (): Promise<FakeStage | null> => {
    if (failures > 0) {
      failures -= 1;
      throw new TypeError('Failed to fetch dynamically imported module: /assets/WebGLRenderer-x.js');
    }
    const stage = new FakeStage();
    made.push(stage);
    return stage;
  });
  resize() {}
  setSource() {}
  renderOnce() {}
  start() {}
  stop() {}
  setReducedMotion() {}
  destroy() {
    this.destroyed = true;
  }
}

vi.mock('../../src/field/pixi/stage.js', () => ({ FieldStage: FakeStage }));

const { FieldCanvas } = await import('../../src/field/FieldCanvas.js');

const settings = expandSettings({});
const map = loadMap('open-field');

beforeEach(() => {
  vi.useFakeTimers();
  made.length = 0;
  failures = 0;
  FakeStage.create.mockClear();
  // jsdom lays nothing out: give every box a size and say so to the observer at once.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: () => void) {}
      observe() {
        this.callback();
      }
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'fonts');
});

describe('a field whose renderer does not load the first time', () => {
  it('tries again after a second and draws, with nothing thrown and nothing said', async () => {
    failures = 1;
    const onStage = vi.fn();
    render(<FieldCanvas map={map} settings={settings} source={null} onStage={onStage} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(FakeStage.create).toHaveBeenCalledTimes(1);
    expect(onStage).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(FakeStage.create).toHaveBeenCalledTimes(2);
    expect(onStage).toHaveBeenCalledWith(made[0]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says so with a way to reload once the tries are used up', async () => {
    failures = 10;
    render(<FieldCanvas map={map} settings={settings} source={null} />);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(screen.queryByRole('alert')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(FakeStage.create).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('alert').textContent).toContain('This part of the page could not be loaded. Nothing you have done is lost.');
    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeTruthy();
  });

  it('stops trying once the field is gone', async () => {
    failures = 10;
    const { unmount } = render(<FieldCanvas map={map} settings={settings} source={null} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(FakeStage.create).toHaveBeenCalledTimes(1);
  });
});

describe('the stage and who asked for it', () => {
  it('hears null when the stage goes', async () => {
    const onStage = vi.fn();
    const { unmount } = render(<FieldCanvas map={map} settings={settings} source={null} onStage={onStage} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(onStage.mock.calls).toEqual([[made[0]]]);
    unmount();
    expect(onStage.mock.calls).toEqual([[made[0]], [null]]);
    expect(made[0]!.destroyed).toBe(true);
  });
});

describe('the label font', () => {
  it('keeps the fallback font, and throws nothing, when the font cannot be fetched', async () => {
    const load = vi.fn(() => Promise.reject(new DOMException('A network error occurred.', 'NetworkError')));
    Object.defineProperty(document, 'fonts', { configurable: true, value: { check: () => false, load } });
    render(<FieldCanvas map={map} settings={settings} source={null} />);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(load).toHaveBeenCalledTimes(1);
    expect(made[0]!.refreshLabels).not.toHaveBeenCalled();
  });

  it('draws the labels again once the font has come', async () => {
    Object.defineProperty(document, 'fonts', { configurable: true, value: { check: () => false, load: () => Promise.resolve([]) } });
    render(<FieldCanvas map={map} settings={settings} source={null} />);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(made[0]!.refreshLabels).toHaveBeenCalledTimes(1);
  });
});
