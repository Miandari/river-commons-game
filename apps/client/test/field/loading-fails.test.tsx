// When the field's chunk cannot be loaded at all, the place says so plainly with a way to reload
// (the session is on the server, so nothing is lost).
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fixtureConfig } from '../../dev/screens-fixtures.js';

vi.mock('../../src/field/live.js', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

describe('a field chunk that does not load', () => {
  it('tries again, then offers a reload', async () => {
    vi.useFakeTimers();
    const { GameScreen } = await import('../../src/field/index.js');
    const config = fixtureConfig('pilot-prolific');
    render(<GameScreen config={config} ticket={{ roomId: 'r', gameId: 'g', seat: 1 }} auth={{ token: 't', tab: 'x' }} onEnd={() => {}} onNotice={() => {}} onRefused={() => {}} />);
    expect(screen.getByText('Opening the game.')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.queryByRole('button', { name: 'Reload the page' })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(screen.getByText('This part of the page could not be loaded. Nothing you have done is lost.')).toBeTruthy();
    // The game is the whole screen, so Reload is its one filled button.
    expect(screen.getByRole('button', { name: 'Reload the page' }).className).toContain('button--primary');
    vi.useRealTimers();
  });

  it('offers an outlined Reload inside a page that has its own main button (an instruction demo)', async () => {
    vi.useFakeTimers();
    const { Demo } = await import('../../src/field/index.js');
    const config = fixtureConfig('pilot-prolific');
    const scene = config.instructions.flatMap((page) => (page.demo ? [page.demo] : []))[0]!;
    render(<Demo scene={scene} settings={config.condition.settings} />);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    const reload = screen.getByRole('button', { name: 'Reload the page' });
    expect(reload.className).not.toContain('button--primary');
    vi.useRealTimers();
  });
});
