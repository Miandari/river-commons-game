// The live game screen's connection messages: "Joining the game" while the first join is slow (also
// under StrictMode, which runs the screen's effect twice in dev), nothing at all when the server
// refuses the tab, which goes straight to the flow, and a gone room asked about first. Also its
// landmark, heading and live region, and a Continue that goes on once.
import { createGame, expandSettings, privateView, publicView, step } from '@river/engine';
import { loadMap } from '@river/engine/node';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomLike } from '../../src/game/room.js';

// Pixi cannot draw in jsdom: the field is a box that holds what is laid over it.
vi.mock('../../src/field/FieldCanvas.js', () => ({
  FieldCanvas: ({ children }: { children?: ReactNode }) => <div data-testid="field">{children}</div>,
}));
vi.mock('../../src/sound/index.js', () => import('../stubs/sound.js'));

const { GameView, END_WAIT_MS, SAVING_CHECK_MS } = await import('../../src/game/GameView.js');
const { CONTINUE_DELAY_MS } = await import('../../src/game/hud/Overlays.js');

const settings = expandSettings({});
const map = loadMap('open-field');

function view(join: () => Promise<RoomLike>, strict: boolean, more: { checkSession?: () => Promise<void> } = {}) {
  const handlers = { onEnd: vi.fn(), onNotice: vi.fn(), onRefused: vi.fn() };
  const game = <GameView settings={settings} map={map} audio={false} seat={1} join={join} {...handlers} {...more} />;
  render(strict ? <StrictMode>{game}</StrictMode> : game);
  return handlers;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the game screen', () => {
  for (const strict of [false, true]) {
    it(`says it is joining when the first join takes a while${strict ? ', also under StrictMode' : ''}`, async () => {
      view(() => new Promise<RoomLike>(() => {}), strict);
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(screen.queryByText('Joining the game')).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(400));
      expect(screen.getByText('Joining the game')).toBeTruthy();
    });
  }

  it('hands a refused join to the flow at once, without the card that the game could not be reached', async () => {
    const refused = Object.assign(new Error('The study is now open in another tab or window. Please go on there.'), { code: 525 });
    const handlers = view(() => Promise.reject(refused), true);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(handlers.onRefused).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('The game could not be reached')).toBeNull();
    expect(screen.queryByText('Joining the game')).toBeNull();
    expect(handlers.onEnd).not.toHaveBeenCalled();
  });

  it('says the game has ended when its room is gone, without blaming the participant', async () => {
    const gone = Object.assign(new Error('room not found'), { code: 524 });
    const handlers = view(() => Promise.reject(gone), true);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getByRole('heading', { name: 'The game has ended' })).toBeTruthy();
    expect(screen.queryByText(/while you were away/)).toBeNull();
    expect(handlers.onRefused).not.toHaveBeenCalled();
  });

  it('asks the session first when the room is gone, and says the game has ended only if the screen is still here', async () => {
    const gone = Object.assign(new Error('room not found'), { code: 522 });
    let answer: () => void = () => {};
    const checkSession = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    const handlers = view(() => Promise.reject(gone), true, { checkSession });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(checkSession).toHaveBeenCalledTimes(1);
    // While the flow asks where the session is (the done screen for a game the server had to stop), nothing is said.
    expect(screen.queryByRole('heading', { name: 'The game has ended' })).toBeNull();
    await act(async () => answer());
    // Still at the game: its results are being saved. No Continue that could only ask the same again.
    expect(screen.getByRole('heading', { name: 'The game has ended' })).toBeTruthy();
    expect(screen.getByText('Saving the results. This can take a moment.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(handlers.onEnd).not.toHaveBeenCalled();
    // ...and it keeps asking, every few seconds, so the screen moves on as soon as the session does.
    await act(() => vi.advanceTimersByTimeAsync(SAVING_CHECK_MS));
    expect(checkSession).toHaveBeenCalledTimes(2);
    await act(async () => answer());
    await act(() => vi.advanceTimersByTimeAsync(SAVING_CHECK_MS));
    expect(checkSession).toHaveBeenCalledTimes(3);
  });
});

/** A room the test speaks for: it joins at once and passes on what the test sends. */
class FakeRoom implements RoomLike {
  readonly roomId = 'room-1';
  readonly sent: Array<[string, unknown]> = [];
  private readonly handlers = new Map<string, (payload: never) => void>();
  onMessage(type: string, callback: (payload: never) => void) {
    this.handlers.set(type, callback);
    return () => this.handlers.delete(type);
  }
  send(type: string, payload?: unknown) {
    this.sent.push([type, payload]);
  }
  leave() {
    return Promise.resolve(4000);
  }
  onLeave() {}
  onDrop() {}
  onReconnect() {}
  removeAllListeners() {
    this.handlers.clear();
  }
  emit(type: string, payload: unknown) {
    act(() => (this.handlers.get(type) as ((p: unknown) => void) | undefined)?.(payload));
  }
}

const twoRounds = expandSettings({ rounds: { count: 2, countdownSeconds: 1, durationSeconds: 2, breakSeconds: 5 }, starvation: { enabled: false } });

/** The game on its server, stepped by the test; the room carries its views to the screen. */
async function liveGame(change: Partial<{ onEnd: () => void | Promise<void> }> = {}) {
  const state = createGame(twoRounds, map, [{ seat: 1, connected: true }, { seat: 2, connected: true }], 3);
  const room = new FakeRoom();
  const handlers = { onEnd: vi.fn(change.onEnd ?? (() => {})), onNotice: vi.fn(), onRefused: vi.fn() };
  render(<GameView settings={twoRounds} map={map} audio={false} seat={1} join={() => Promise.resolve(room)} {...handlers} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  const tell = () => {
    room.emit('state', { ...publicView(state), serverTime: state.tick * 33 });
    room.emit('self', privateView(state, 1));
  };
  const stepTo = (phase: string) => {
    while (state.phase !== phase) step(state);
    tell();
  };
  return { state, room, handlers, tell, stepTo };
}

describe('the game screen for screen readers and the keyboard', () => {
  it('is the main landmark with one heading, which takes focus, and names the tab', async () => {
    await liveGame();
    expect(screen.getAllByRole('main')).toHaveLength(1);
    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings.map((h) => h.textContent)).toEqual(['The game']);
    expect(document.activeElement).toBe(headings[0]);
    expect(document.title).toBe('The game: The orchard game');
  });

  it('says the break once, without the seconds that tick on the card', async () => {
    const { state, stepTo, tell } = await liveGame();
    stepTo('break');
    const live = screen.getByRole('status');
    expect(live.textContent).toBe('Round 1 is over. You have 0 points.');
    expect(screen.getByText(/Round 2 starts in 5 seconds/)).toBeTruthy();
    for (let i = 0; i < 30; i++) step(state);
    tell();
    expect(screen.getByText(/Round 2 starts in 4 seconds/)).toBeTruthy();
    expect(live.textContent).toBe('Round 1 is over. You have 0 points.');
    // The card itself is not a live region (it is put on the page together with its words).
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('reads the result with Continue, which takes focus', async () => {
    const { room } = await liveGame();
    room.emit('end', { reason: 'time', next: 'post' });
    await act(() => vi.advanceTimersByTimeAsync(CONTINUE_DELAY_MS));
    const button = screen.getByRole('button', { name: 'Continue' });
    expect(document.activeElement).toBe(button);
    const described = (button.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent);
    expect(described.join(' ')).toContain('The game is over');
    expect(described.join(' ')).toContain('The time is up.');
  });
});

describe('the game hidden from the participant', () => {
  it('tells the server why: the window lost focus, or the tab was hidden', async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      const { room } = await liveGame();
      const said = () => room.sent.filter(([type]) => type === 'visibility').map(([, payload]) => payload);
      focus.mockReturnValue(false);
      act(() => void window.dispatchEvent(new Event('blur')));
      expect(said()).toEqual([{ hidden: true, reason: 'blur' }]);
      focus.mockReturnValue(true);
      act(() => void window.dispatchEvent(new Event('focus')));
      hidden.mockReturnValue(true);
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      expect(said()).toEqual([{ hidden: true, reason: 'blur' }, { hidden: false }, { hidden: true, reason: 'hidden' }]);
    } finally {
      focus.mockRestore();
      hidden.mockRestore();
    }
  });
});

describe('Continue on the result', () => {
  it('goes on once: further presses wait while the next step is on its way', async () => {
    let settle: () => void = () => {};
    const { room, handlers } = await liveGame({ onEnd: () => new Promise<void>((resolve) => (settle = resolve)) });
    room.emit('end', { reason: 'time', next: 'post' });
    await act(() => vi.advanceTimersByTimeAsync(CONTINUE_DELAY_MS));
    const button = screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    for (let i = 0; i < 20; i++) fireEvent.click(button);
    expect(handlers.onEnd).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    // Still on this screen once it has settled (the session did not move on): it may be pressed again.
    await act(async () => settle());
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(handlers.onEnd).toHaveBeenCalledTimes(2);
  });

  it('cannot be pressed for its first moment, so a key pressed in play does not skip the result', async () => {
    const { room, handlers } = await liveGame();
    room.emit('end', { reason: 'time', next: 'post' });
    const button = screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    // Disabled and not focused: a Space pressed as play ended cannot reach it.
    expect(button.disabled).toBe(true);
    expect(document.activeElement).not.toBe(button);
    const space = new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true });
    act(() => void window.dispatchEvent(space));
    expect(space.defaultPrevented).toBe(true);
    fireEvent.keyUp(window, { code: 'Space', key: ' ' });
    fireEvent.click(button);
    await act(() => vi.advanceTimersByTimeAsync(CONTINUE_DELAY_MS - 100));
    expect(handlers.onEnd).not.toHaveBeenCalled();
    expect(button.disabled).toBe(true);
    // Then it can be pressed, and takes focus.
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(button.disabled).toBe(false);
    expect(document.activeElement).toBe(button);
    const later = new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true });
    act(() => void window.dispatchEvent(later));
    expect(later.defaultPrevented).toBe(false);
    fireEvent.click(button);
    expect(handlers.onEnd).toHaveBeenCalledTimes(1);
  });

  it('takes a second end message (after a reconnection) without harm', async () => {
    const { room, handlers } = await liveGame();
    room.emit('end', { reason: 'time', next: 'post' });
    room.emit('end', { reason: 'time', next: 'post' });
    await act(() => vi.advanceTimersByTimeAsync(CONTINUE_DELAY_MS));
    expect(screen.getAllByRole('button', { name: 'Continue' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(handlers.onEnd).toHaveBeenCalledTimes(1);
  });
});

describe('the end of the game while its results are being saved', () => {
  /** The game's room as the server closes it: with code 4000 after the end, the way rooms close. */
  class ClosingRoom extends FakeRoom {
    private left: ((code: number) => void) | null = null;
    override onLeave(callback?: (code: number) => void) {
      this.left = callback ?? null;
    }
    close(code: number) {
      act(() => this.left?.(code));
    }
  }

  async function endedGame(checkSession: () => Promise<void>) {
    const state = createGame(twoRounds, map, [{ seat: 1, connected: true }, { seat: 2, connected: true }], 3);
    const room = new ClosingRoom();
    const handlers = { onEnd: vi.fn(), onNotice: vi.fn(), onRefused: vi.fn() };
    render(<GameView settings={twoRounds} map={map} audio={false} seat={1} join={() => Promise.resolve(room)} checkSession={checkSession} {...handlers} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    while (state.phase !== 'ended') step(state);
    room.emit('state', { ...publicView(state), serverTime: state.tick * 33 });
    room.emit('self', privateView(state, 1));
    return { room, handlers };
  }

  it('asks the session every few seconds once the end is late, and says so calmly', async () => {
    const checkSession = vi.fn(async () => {});
    await endedGame(checkSession);
    expect(screen.getByText('Saving the results.')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(END_WAIT_MS - 100));
    expect(checkSession).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(checkSession).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Saving the results. This can take a moment.')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(SAVING_CHECK_MS));
    expect(checkSession).toHaveBeenCalledTimes(2);
  });

  it('keeps asking when the room closes (code 4000) without an end, and stops once the flow moves on', async () => {
    const checkSession = vi.fn(async () => {});
    const { room } = await endedGame(checkSession);
    room.close(4000);
    await act(() => vi.advanceTimersByTimeAsync(0));
    // Asked at once: the room is gone.
    expect(checkSession).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'The game has ended' })).toBeTruthy();
    expect(screen.getByText('Saving the results. This can take a moment.')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(SAVING_CHECK_MS * 3));
    expect(checkSession).toHaveBeenCalledTimes(4);
    // The flow moved on (it showed another screen): this one is gone and asks no more.
    cleanup();
    await act(() => vi.advanceTimersByTimeAsync(SAVING_CHECK_MS * 3));
    expect(checkSession).toHaveBeenCalledTimes(4);
  });

  it('shows the result as usual when the end comes after all', async () => {
    const checkSession = vi.fn(async () => {});
    const { room } = await endedGame(checkSession);
    await act(() => vi.advanceTimersByTimeAsync(END_WAIT_MS + SAVING_CHECK_MS));
    const asked = checkSession.mock.calls.length;
    room.emit('end', { reason: 'time', next: 'post' });
    expect(screen.getByRole('heading', { name: 'The game is over' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(SAVING_CHECK_MS * 3));
    expect(checkSession.mock.calls.length).toBe(asked);
  });
});
