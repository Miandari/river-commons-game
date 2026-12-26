// What the play site gives the game screen: people's names beside their letters (in <bdi>), the
// result card's own words on its button, "Leave the game" in the bar, which closes the room's
// connection before the page goes on, "See the results now" on the out line, the growth note and
// the seat note on the countdown. Studies pass none of them and see the screen as before.
import { createGame, expandSettings, privateView, publicView, step, type PublicItem, type Settings } from '@river/engine';
import { loadMap } from '@river/engine/node';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameViewProps } from '../../src/game/GameView.js';
import { HudBar } from '../../src/game/hud/HudBar.js';
import { hudModel } from '../../src/game/hud/model.js';
import { GROWTH_NOTE_HOLD_SECONDS } from '../../src/game/hud/store.js';
import type { RoomLike } from '../../src/game/room.js';

vi.mock('../../src/field/FieldCanvas.js', () => ({
  FieldCanvas: ({ children }: { children?: ReactNode }) => <div data-testid="field">{children}</div>,
}));
vi.mock('../../src/sound/index.js', () => import('../stubs/sound.js'));

const { GameView } = await import('../../src/game/GameView.js');
const { CONTINUE_DELAY_MS, Result } = await import('../../src/game/hud/Overlays.js');

const map = loadMap('open-field');
const settings = expandSettings({ rounds: { countdownSeconds: 1, durationSeconds: 2 }, starvation: { enabled: false }, hud: { scores: 'all' } });

function model() {
  const state = createGame(settings, map, [1, 2, 3].map((seat) => ({ seat, connected: true })), 1);
  for (let i = 0; i < 40; i++) step(state);
  return hudModel(settings, publicView(state), privateView(state, 1));
}

describe('names in the game', () => {
  it('show beside the letters in the list of others, and in each chip’s name', () => {
    render(<HudBar model={model()} settings={settings} seat={1} names={{ 2: 'Kim' }} />);
    const kim = screen.getByText('Kim');
    expect(kim.tagName).toBe('BDI');
    expect(screen.getByLabelText('Player B, Kim: 0 points')).toBeTruthy();
    expect(screen.getByLabelText('Player C: 0 points')).toBeTruthy();
  });

  it('show in the result card’s rows, whose button has the words it is given', () => {
    vi.useFakeTimers();
    const onContinue = vi.fn();
    render(<Result model={{ ...model(), phase: 'ended' }} settings={settings} reason="time" seat={1} names={{ 2: 'Sam' }} continueLabel="See the results" onContinue={onContinue} />);
    expect(screen.getByText('Sam').tagName).toBe('BDI');
    act(() => vi.advanceTimersByTime(CONTINUE_DELAY_MS));
    fireEvent.click(screen.getByRole('button', { name: 'See the results' }));
    expect(onContinue).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe('Leave the game', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const room = (): RoomLike & { left: number } => ({
    roomId: 'room-1',
    left: 0,
    onMessage: () => () => {},
    send: () => {},
    leave() {
      this.left += 1;
      return Promise.resolve(4000);
    },
    onLeave: () => {},
    onDrop: () => {},
    onReconnect: () => {},
    removeAllListeners: () => {},
  });

  it('closes the connection to the room first, then lets the page go on, once', async () => {
    const joined = room();
    const leave = vi.fn(() => expect(joined.left).toBe(1));
    render(<GameView settings={settings} map={map} audio={false} seat={1} join={() => Promise.resolve(joined)} onEnd={vi.fn()} onNotice={vi.fn()} onRefused={vi.fn()} leave={leave} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const button = screen.getByRole('button', { name: 'Leave the game' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it('is not there in a study game', async () => {
    render(<GameView settings={settings} map={map} audio={false} seat={1} join={() => Promise.resolve(room())} onEnd={vi.fn()} onNotice={vi.fn()} onRefused={vi.fn()} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.queryByRole('button', { name: 'Leave the game' })).toBeNull();
  });
});

describe('the play site’s lines over the field', () => {
  // The window has focus (else the field is veiled with "Click here to keep playing").
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const withHealth = expandSettings({ rounds: { countdownSeconds: 1, durationSeconds: 60 }, hud: { scores: 'all' } });

  /** A game whose room the test speaks for, and a way to send it views (some fields changed). */
  async function live(props: Partial<GameViewProps>, rules: Settings = withHealth) {
    const state = createGame(rules, map, [1, 2, 3].map((seat) => ({ seat, connected: true })), 1);
    const handlers = new Map<string, (payload: unknown) => void>();
    const joined: RoomLike = {
      roomId: 'room-1',
      onMessage: (type, callback) => {
        handlers.set(type, callback as (payload: unknown) => void);
        return () => handlers.delete(type);
      },
      send: () => {},
      leave: () => Promise.resolve(4000),
      onLeave: () => {},
      onDrop: () => {},
      onReconnect: () => {},
      removeAllListeners: () => handlers.clear(),
    };
    render(<GameView settings={rules} map={map} audio={false} seat={1} join={() => Promise.resolve(joined)} onEnd={vi.fn()} onNotice={vi.fn()} onRefused={vi.fn()} {...props} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    // Each view is a tick later (the screen drops a snapshot that is not newer than the last).
    const tell = (change: { items?: PublicItem[]; out?: boolean } = {}) =>
      act(() => {
        step(state);
        handlers.get('state')?.({ ...publicView(state), ...(change.items ? { items: change.items } : {}), serverTime: state.tick * 33 });
        handlers.get('self')?.({ ...privateView(state, 1), ...(change.out ? { alive: false, health: 0 } : {}) });
      });
    const play = () => {
      while (state.phase !== 'playing') step(state);
      step(state);
    };
    return { state, tell, play };
  }

  const trash = (n: number): PublicItem[] => Array.from({ length: n }, (_, i) => ({ id: 900 + i, kind: 'trash', x: -20 + 3 * i, y: 10 }));
  const growthWords = 'The oranges have stopped growing. The river holds more than 5 pieces of trash.';

  /** Views for this many seconds of game time. */
  const during = (tell: (change: { items?: PublicItem[] }) => void, seconds: number, items: PublicItem[]) => {
    for (let i = 0; i < Math.round(seconds * 30); i++) tell({ items });
  };

  it('say while the river holds more trash than the oranges can grow with, once it has for a second, and only with the growth note', async () => {
    const { tell, play } = await live({ growthNote: true });
    play();
    tell({ items: trash(5) });
    expect(screen.queryByText(growthWords)).toBeNull();
    tell({ items: trash(6) });
    expect(document.querySelector('.rc-banner')).toBeNull();
    during(tell, GROWTH_NOTE_HOLD_SECONDS, trash(6));
    expect(document.querySelector('.rc-banner')?.textContent).toBe(growthWords);
    expect(screen.getByRole('status').textContent).toBe(growthWords);
    // Gone as soon as the oranges can grow again.
    tell({ items: trash(4) });
    expect(document.querySelector('.rc-banner')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('read the growth note out once while it lasts, not at every view, and never for a moment of trash at the limit', async () => {
    const { tell, play } = await live({ growthNote: true });
    play();
    const status = screen.getByRole('status');
    // What the live region said, after each view: a change is a new reading.
    const said: string[] = [];
    const look = () => {
      const now = status.textContent ?? '';
      if (said.at(-1) !== now) said.push(now);
    };
    const watch = new MutationObserver(() => undefined);
    watch.observe(status, { childList: true, characterData: true, subtree: true });
    // Trash at the limit for half a second, then taken out: nothing shows, nothing is read.
    for (let i = 0; i < 15; i++) {
      tell({ items: trash(6) });
      look();
    }
    tell({ items: trash(5) });
    look();
    expect(document.querySelector('.rc-banner')).toBeNull();
    expect(said.filter((words) => words === growthWords)).toHaveLength(0);
    // Stopped for five seconds: shown and read once; while it lasts, the live region is not touched.
    let shown = false;
    for (let i = 0; i < 150; i++) {
      tell({ items: trash(7 + (i % 2)) });
      look();
      // The reading itself is the one change; from there on nothing may touch the region.
      if (!shown && said.at(-1) === growthWords) {
        shown = true;
        watch.takeRecords();
      }
    }
    expect(shown).toBe(true);
    expect(document.querySelector('.rc-banner')?.textContent).toBe(growthWords);
    expect(watch.takeRecords()).toEqual([]);
    tell({ items: trash(2) });
    look();
    watch.disconnect();
    expect(said.filter((words) => words === growthWords)).toHaveLength(1);
    expect(said.at(-1)).toBe('');
  });

  it('say nothing of growth in a study game', async () => {
    const { tell, play } = await live({});
    play();
    tell({ items: trash(9) });
    expect(screen.queryByText(growthWords)).toBeNull();
  });

  it('offer See the results now on the out line, which leaves as Leave the game does', async () => {
    const leave = vi.fn();
    const { tell, play } = await live({ leave, outLeave: 'See the results now' });
    play();
    tell({ out: true });
    const line = document.querySelector<HTMLElement>('.rc-banner')!;
    expect(line.textContent).toBe('You ran out of health. You can watch until the game ends. See the results now');
    const button = within(line).getByRole('button', { name: 'See the results now' });
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'Leave the game' }));
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it('keep the out line as it was without outLeave', async () => {
    const { tell, play } = await live({ leave: vi.fn() });
    play();
    tell({ out: true });
    expect(document.querySelector('.rc-banner')?.textContent).toBe('You ran out of health. You can watch until the game ends.');
    expect(screen.queryByRole('button', { name: 'See the results now' })).toBeNull();
  });

  it('show the seat note with the countdown, and read it once', async () => {
    const { tell } = await live({ startNote: 'You play as B this game.' });
    tell();
    expect(screen.getByText('Starting in')).toBeTruthy();
    expect(document.querySelector('.rc-countdown-note')?.textContent).toBe('You play as B this game.');
    expect(screen.getByRole('status').textContent).toBe('You play as B this game.');
  });
});

describe('the list of others when they are all computer players', () => {
  it('says so once in its heading, not on every chip, and still in each chip’s name', () => {
    const base = model();
    const allComputers = { ...base, others: base.others.map((o) => ({ ...o, computer: true })) };
    const { unmount } = render(<HudBar model={allComputers} settings={settings} seat={1} />);
    expect(screen.getByText("Computer players' points")).toBeTruthy();
    expect(document.querySelectorAll('.rc-chip-note')).toHaveLength(0);
    expect(screen.getByLabelText('Player B (computer): 0 points')).toBeTruthy();
    unmount();
    // One computer player among people keeps its own mark.
    const one = { ...base, others: base.others.map((o) => ({ ...o, computer: o.seat === 2 })) };
    render(<HudBar model={one} settings={settings} seat={1} />);
    expect(screen.getByText("Others' points")).toBeTruthy();
    expect([...document.querySelectorAll('.rc-chip-note')].map((n) => n.textContent)).toEqual(['(computer)']);
  });
});
