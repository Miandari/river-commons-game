import { describe, expect, it } from 'vitest';
import { eventsVisibleTo, type ControlKind, type Input } from '../src/index.js';
import { named, place, player, press, put, run, testGame } from './helpers.js';

const control = (seat: number, kind: ControlKind, extra?: Record<string, unknown>): Input => ({ seat, kind: 'control', control: kind, extra });

describe('connection changes', () => {
  it('are logged through the event stream with tick stamps', () => {
    const g = testGame({ seats: [{ seat: 1 }, { seat: 2 }] });
    expect(player(g, 1).connected).toBe(false);
    const kinds: ControlKind[] = ['join', 'tab_hidden', 'tab_visible', 'disconnect', 'reconnect', 'leave'];
    const { events } = run(g, kinds.length, (i) => [control(1, kinds[i]!, i === 3 ? { code: 1006 } : undefined)]);
    const logged = events.filter((e) => kinds.includes(e.event as ControlKind));
    expect(logged.map((e) => [e.event, e.tick, e.player_id])).toEqual(kinds.map((k, i) => [k, i + 1, 'test-p1']));
    expect(logged[3]!.extra).toEqual({ code: 1006 });
    expect(player(g, 1)).toMatchObject({ connected: false, tabHidden: false });
  });

  it('show in the positions table', () => {
    const g = testGame();
    const { positions } = run(g, 3, [control(2, 'disconnect')]);
    expect(positions.map((p) => [p.seat, p.connected])).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  it('with avatarWhileAway stay, an absent player still blocks, moves on and starves', () => {
    const g = testGame({ settings: { starvation: { enabled: true } } });
    put(g, 1, -3, -5, 'right');
    put(g, 2, 3, -5, 'left');
    run(g, 1, [control(2, 'disconnect')]);
    run(g, 29);
    expect(player(g, 2).x - player(g, 1).x).toBeCloseTo(1.4, 12);
    expect(player(g, 2).health).toBe(29);
  });

  it('with avatarWhileAway hide, an absent player leaves the field until back, and does not starve', () => {
    const g = testGame({ settings: { starvation: { enabled: true }, disconnect: { avatarWhileAway: 'hide' } } });
    put(g, 1, -3, -5, 'right');
    put(g, 2, 3, -5);
    place(g, 'orange', 3, -5);
    run(g, 1, [control(2, 'disconnect')]);
    expect(player(g, 2).onField).toBe(false);
    run(g, 29);
    expect(player(g, 1).x).toBeGreaterThan(4);
    expect(player(g, 1).rounds[0]!.eaten).toBe(1);
    expect(player(g, 2)).toMatchObject({ health: 30, x: 3, y: -5 });
    run(g, 1, [control(2, 'reconnect')]);
    expect(player(g, 2).onField).toBe(true);
    run(g, 30);
    expect(player(g, 2).health).toBe(29);
  });

  it('with avatarWhileAway hide, a player comes back standing still and never on top of someone', () => {
    const g = testGame({ settings: { disconnect: { avatarWhileAway: 'hide' } } });
    put(g, 1, 0, -5, 'right');
    run(g, 1, [control(1, 'disconnect')]);
    put(g, 2, 0.2, -5);
    const { events } = run(g, 1, [control(1, 'reconnect')]);
    const [p1, p2] = [player(g, 1), player(g, 2)];
    expect(p1).toMatchObject({ onField: true, dir: null, queued: null });
    expect(Math.hypot(p1.x - p2.x, p1.y - p2.y)).toBeGreaterThanOrEqual(1.4);
    expect(Math.hypot(p1.x - 0, p1.y + 5)).toBeLessThan(2);
    expect(named(events, 'reconnect')).toMatchObject([{ x: p1.x, y: p1.y }]);
  });

  it('a late joiner whose start spot was taken meanwhile is put next to it', () => {
    const g = testGame({ settings: { disconnect: { avatarWhileAway: 'hide' } }, seats: [{ seat: 1 }, { seat: 2, connected: true }] });
    put(g, 2, -5, -5);
    run(g, 1, [control(1, 'join')]);
    expect(Math.hypot(player(g, 1).x - player(g, 2).x, player(g, 1).y - player(g, 2).y)).toBeGreaterThanOrEqual(1.4);
  });

  it('inputs no client can send never reach the state', () => {
    const g = testGame();
    put(g, 1, 0, -5);
    const bad = [
      { seat: 1, kind: 'dir', dir: 'north', seq: 1 },
      { seat: 1, kind: 'dir', dir: 'up', seq: Number.NaN },
      { seat: 1, kind: 'dir', dir: 'up', seq: 2.5 },
      { seat: 1, kind: 'control', control: 'teleport' },
    ] as unknown as Input[];
    const { events } = run(g, 1, bad);
    expect(events.filter((e) => e.seat === 1)).toEqual([]);
    expect(player(g, 1)).toMatchObject({ dir: null, lastSeq: 0, x: 0, y: -5 });
    run(g, 1, [{ seat: 1, kind: 'dir', dir: 'up', seq: 5 }]);
    expect(player(g, 1)).toMatchObject({ dir: 'up', lastSeq: 5 });
  });

  it('a person seat starts away until it joins, and bots are always connected', () => {
    const g = testGame({ settings: { disconnect: { avatarWhileAway: 'hide' } }, seats: [{ seat: 1 }, { seat: 2, bot: { policy: 'idle' } }] });
    expect([player(g, 1).onField, player(g, 2).onField]).toEqual([false, true]);
    run(g, 1, [control(1, 'join')]);
    expect(player(g, 1).onField).toBe(true);
  });

  it('presses from a player who cannot act are logged as ignored', () => {
    const g = testGame({ settings: { disconnect: { avatarWhileAway: 'hide' } } });
    const { events } = run(g, 1, [control(1, 'disconnect'), press(1, 'up')]);
    expect(named(events, 'move')).toMatchObject([{ seat: 1, value: 'up', extra: { queued: false, ignored: 'away' } }]);
  });

  it('others see connection changes only with showToOthers; tab changes stay private', () => {
    const g = testGame({ settings: { disconnect: { showToOthers: false } } });
    const { events } = run(g, 1, [control(1, 'disconnect'), control(1, 'tab_hidden')]);
    const conn = events.filter((e) => e.event === 'disconnect' || e.event === 'tab_hidden');
    expect(eventsVisibleTo(g, conn, 2)).toEqual([]);
    expect(eventsVisibleTo(g, conn, 1)).toHaveLength(2);
  });
});
