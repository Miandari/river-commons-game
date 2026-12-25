// The practice round's result, like the game's: Continue cannot be pressed in its first moment, so
// a key pressed as the round ended does not skip it.
import { expandSettings } from '@river/engine';
import { loadMap } from '@river/engine/node';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Pixi cannot draw in jsdom: the field is a box that holds what is laid over it.
vi.mock('../../src/field/FieldCanvas.js', () => ({
  FieldCanvas: ({ children }: { children?: ReactNode }) => <div data-testid="field">{children}</div>,
}));
vi.mock('../../src/sound/index.js', () => import('../stubs/sound.js'));

const { LocalPlayView } = await import('../../src/game/LocalPlayView.js');
const { CONTINUE_DELAY_MS } = await import('../../src/game/hud/Overlays.js');

const settings = expandSettings({ punishment: { enabled: true } });
const map = loadMap('open-field');

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the practice result', () => {
  it('waits a moment before Continue can be pressed, holding the game keys meanwhile', async () => {
    const onDone = vi.fn();
    render(<LocalPlayView settings={settings} map={map} seats={[{ seat: 1, connected: true }]} audio={false} title="Practice round" resultTitle="The practice round is over" endLabel="End practice" seed={1} onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'End practice' }));
    const button = screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const space = new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true });
    act(() => void window.dispatchEvent(space));
    expect(space.defaultPrevented).toBe(true);
    fireEvent.click(button);
    expect(onDone).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(CONTINUE_DELAY_MS));
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
