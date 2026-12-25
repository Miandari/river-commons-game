// The game connection's answers to the room's last words: going on after running out of health,
// and a join the server refuses.
import { describe, expect, it } from 'vitest';
import { GAME_SILENCE_MS, GameConnection, type ConnectionStatus } from '../../src/game/connection.js';
import type { NetGame } from '../../src/game/net-game.js';
import type { RoomLike } from '../../src/game/room.js';
import { ManualClock } from './helpers.js';

class FakeRoom implements RoomLike {
  readonly roomId = 'room-1';
  /** The SDK's defaults (Reconnection.mjs in @colyseus/sdk 0.18), and its count of attempts. */
  readonly reconnection: { minUptime: number; maxRetries: number; maxDelay: number; retryCount?: number } = { minUptime: 5000, maxRetries: 15, maxDelay: 5000 };
  private readonly handlers = new Map<string, (payload: never) => void>();
  private dropped: ((code: number) => void) | null = null;
  private reconnected: (() => void) | null = null;
  readonly sent: Array<[string, unknown]> = [];
  /** How many times the page closed the socket as a drop (a silent link). */
  drops = 0;

  onMessage(type: string, callback: (payload: never) => void): () => void {
    this.handlers.set(type, callback);
    return () => this.handlers.delete(type);
  }
  send(type: string, payload?: unknown): void {
    this.sent.push([type, payload]);
  }
  leave(): Promise<number> {
    return Promise.resolve(4000);
  }
  onLeave(): void {}
  onDrop(callback: (code: number) => void): void {
    this.dropped = callback;
  }
  onReconnect(callback: () => void): void {
    this.reconnected = callback;
  }
  removeAllListeners(): void {
    this.handlers.clear();
  }
  /** As the SDK does when its socket is closed with MAY_TRY_RECONNECT: the drop, at once. */
  dropConnection(): void {
    this.drops += 1;
    this.drop();
  }

  emit(type: string, payload: unknown): void {
    this.handlers.get(type)?.(payload as never);
  }
  drop(): void {
    this.dropped?.(1006);
  }
  reconnect(): void {
    this.reconnected?.();
  }
  visibility(): unknown[] {
    return this.sent.filter(([type]) => type === 'visibility').map(([, payload]) => payload);
  }
}

/** Only what the connection calls; the drawing side is not under test here. */
const quietGame = { onState() {}, onSelf() {}, onFx() {}, onPong() {}, onPress() {}, onConnectionLost() {} } as unknown as NetGame;

/** A game whose field is in this phase (the connection looks at the latest snapshot's phase). */
const gameIn = (phase: string) => ({ ...quietGame, latest: { phase } }) as unknown as NetGame;

function connect(join: () => Promise<RoomLike>, game: NetGame = quietGame) {
  const clock = new ManualClock();
  const statuses: ConnectionStatus[] = [];
  const outs: unknown[] = [];
  const connection = new GameConnection(join, game, { onStatus: (s) => statuses.push(s), onEnd: () => {}, onOut: (out) => outs.push(out), onNotice: () => {} }, clock);
  connection.start();
  return { clock, statuses, outs, connection };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the game connection', () => {
  it('lets the SDK reconnect a drop at once, also soon after joining, and soon after the network is back', async () => {
    const room = new FakeRoom();
    connect(() => Promise.resolve(room));
    await settle();
    expect(room.reconnection.minUptime).toBe(0);
    // Waits of at most a second, and about as long a window as the SDK's own (about a minute).
    expect(room.reconnection.maxDelay).toBe(1000);
    const waits = Array.from({ length: room.reconnection.maxRetries }, (_, i) => Math.min(room.reconnection.maxDelay, Math.max(100, 2 ** (i + 1) * 100)));
    expect(waits.reduce((a, b) => a + b, 0)).toBeGreaterThan(50_000);
  });

  it('passes on out and does not try to reconnect after it', async () => {
    const room = new FakeRoom();
    const run = connect(() => Promise.resolve(room));
    await settle();
    expect(run.statuses).toEqual(['live']);

    room.emit('out', { next: 'post' });
    expect(run.outs).toEqual([{ next: 'post' }]);
    room.drop();
    expect(run.statuses).toEqual(['live']);
  });

  it('stops trying when the server refuses the join', async () => {
    let joins = 0;
    const run = connect(() => {
      joins += 1;
      return Promise.reject(Object.assign(new Error('The study is now open in another tab or window. Please go on there.'), { code: 525 }));
    });
    await settle();
    run.clock.runTo(60_000);
    await settle();
    expect(run.statuses).toEqual(['refused']);
    expect(joins).toBe(1);
  });

  it('says the room is gone when the game ended while away', async () => {
    let joins = 0;
    const run = connect(() => {
      joins += 1;
      return Promise.reject(Object.assign(new Error('room not found'), { code: 524 }));
    });
    await settle();
    run.clock.runTo(60_000);
    await settle();
    expect(run.statuses).toEqual(['gone']);
    expect(joins).toBe(1);
  });

  it('says why the game is hidden: a hidden tab, or a window that lost focus', async () => {
    const room = new FakeRoom();
    const { connection } = connect(() => Promise.resolve(room));
    await settle();
    connection.setHidden(true, 'blur');
    connection.setHidden(false);
    connection.setHidden(true, 'hidden');
    // Only changes go out: the tab hidden after the window lost focus is no new message.
    connection.setHidden(true, 'hidden');
    expect(room.visibility()).toEqual([{ hidden: true, reason: 'blur' }, { hidden: false }, { hidden: true, reason: 'hidden' }]);
    // Said again, with why, after a reconnection.
    room.drop();
    room.reconnect();
    expect(room.visibility().at(-1)).toEqual({ hidden: true, reason: 'hidden' });
  });

  it('says it again with why when it joins while hidden', async () => {
    const room = new FakeRoom();
    let open: (room: RoomLike) => void = () => {};
    const { connection } = connect(() => new Promise<RoomLike>((resolve) => (open = resolve)));
    connection.setHidden(true, 'blur');
    open(room);
    await settle();
    expect(room.visibility()).toEqual([{ hidden: true, reason: 'blur' }]);
  });

  it('says it is reconnecting when the room goes silent without closing, and drops the socket so the SDK reconnects', async () => {
    const room = new FakeRoom();
    const run = connect(() => Promise.resolve(room), gameIn('playing'));
    await settle();
    // States every tick: alive.
    for (let t = 0; t < 5_000; t += 33) {
      run.clock.runTo(t);
      room.emit('state', {});
    }
    expect(run.statuses).toEqual(['live']);
    // Then nothing (a laptop asleep, Wi-Fi that passes nothing): found within the limit and a check.
    run.clock.runTo(5_000 + GAME_SILENCE_MS + 500);
    expect(run.statuses).toEqual(['live', 'reconnecting']);
    expect(room.drops).toBe(1);
    // The SDK gets it back.
    room.reconnect();
    expect(run.statuses.at(-1)).toBe('live');
    run.clock.runTo(6_000 + GAME_SILENCE_MS);
    room.emit('state', {});
    expect(room.drops).toBe(1);
  });

  it('does not take the quiet after the game is over for a lost link', async () => {
    const room = new FakeRoom();
    const run = connect(() => Promise.resolve(room), gameIn('ended'));
    await settle();
    run.clock.runTo(60_000);
    expect(run.statuses).toEqual(['live']);
    expect(room.drops).toBe(0);
  });

  it('counts a silence in the countdown and the break too, when states keep coming in play', async () => {
    for (const phase of ['countdown', 'break']) {
      const room = new FakeRoom();
      const run = connect(() => Promise.resolve(room), gameIn(phase));
      await settle();
      run.clock.runTo(GAME_SILENCE_MS + 600);
      expect(room.drops).toBe(1);
    }
  });

  it('goes back to live if the room speaks again before the SDK reports anything', async () => {
    const room = new FakeRoom();
    // A room that cannot drop its socket (the dev harness before it could): the next message says it is back.
    Object.assign(room, { dropConnection: undefined });
    const run = connect(() => Promise.resolve(room), gameIn('playing'));
    await settle();
    run.clock.runTo(GAME_SILENCE_MS + 600);
    expect(run.statuses).toEqual(['live', 'reconnecting']);
    room.emit('state', {});
    expect(run.statuses).toEqual(['live', 'reconnecting', 'live']);
  });

  it('gives up a reconnection stuck on one attempt and joins again for the same seat', async () => {
    const first = new FakeRoom();
    const second = new FakeRoom();
    const rooms = [first, second];
    let joins = 0;
    const run = connect(() => {
      joins += 1;
      return Promise.resolve(rooms.shift()!);
    }, gameIn('playing'));
    await settle();
    // The SDK reconnects by itself; its attempts are counted in reconnection.retryCount.
    first.reconnection.retryCount = 0;
    first.drop();
    expect(run.statuses).toEqual(['live', 'reconnecting']);
    // One attempt that opened and then heard nothing: the count does not move.
    first.reconnection.retryCount = 1;
    run.clock.runTo(8_000);
    await settle();
    run.clock.runTo(9_000);
    await settle();
    expect(joins).toBe(2);
    expect(run.statuses.at(-1)).toBe('live');
  });

  it('gives up a join that has no answer and tries again', async () => {
    let joins = 0;
    const room = new FakeRoom();
    const run = connect(() => {
      joins += 1;
      return joins === 1 ? new Promise<RoomLike>(() => {}) : Promise.resolve(room);
    });
    await settle();
    run.clock.runTo(10_000);
    await settle();
    run.clock.runTo(11_000);
    await settle();
    expect(joins).toBe(2);
    expect(run.statuses.at(-1)).toBe('live');
  });

  it('keeps trying when the server cannot be reached', async () => {
    let joins = 0;
    const run = connect(() => {
      joins += 1;
      return Promise.reject(new Error('offline'));
    });
    await settle();
    run.clock.runTo(1_000);
    await settle();
    expect(joins).toBe(2);
    expect(run.statuses).not.toContain('gone');
  });
});
