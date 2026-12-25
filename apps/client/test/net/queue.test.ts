// The queue connection against a stand-in Colyseus client: the server's taken_over notice stops it
// for good, and a join the server refuses (525) is passed on at once without saying that the
// waiting room cannot be reached.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LostHow, QueueConnectionState, QueueHandlers } from '../../src/net/queue.js';

class FakeQueueRoom {
  readonly handlers = new Map<string, (payload: unknown) => void>();
  /** The SDK's defaults (Reconnection.mjs in @colyseus/sdk 0.18). */
  readonly reconnection = { minUptime: 5000, maxRetries: 15, maxDelay: 5000 };
  private leaveHandler: ((code: number) => void) | null = null;
  private dropHandler: (() => void) | null = null;
  private reconnectHandler: (() => void) | null = null;
  left = false;
  /** The SDK's socket: closing it with MAY_TRY_RECONNECT reports the drop at once, as the SDK does. */
  readonly connection = {
    closed: [] as number[],
    close: (code?: number) => {
      this.connection.closed.push(code ?? 0);
      if (code === 4010) this.dropHandler?.();
    },
  };

  onMessage(type: string, callback: (payload: unknown) => void) {
    this.handlers.set(type, callback);
    return () => this.handlers.delete(type);
  }
  onDrop(callback: () => void) {
    this.dropHandler = callback;
  }
  onReconnect(callback: () => void) {
    this.reconnectHandler = callback;
  }
  reconnect() {
    this.reconnectHandler?.();
  }
  removeAllListeners() {
    this.handlers.clear();
    this.leaveHandler = null;
    this.dropHandler = null;
    this.reconnectHandler = null;
  }
  onLeave(callback: (code: number) => void) {
    this.leaveHandler = callback;
  }
  send() {}
  leave() {
    this.left = true;
    return Promise.resolve(4000);
  }

  emit(type: string, payload: unknown = {}) {
    this.handlers.get(type)?.(payload);
  }
  /** The server closed the connection. */
  close(code: number) {
    this.leaveHandler?.(code);
  }
}

const joins: Array<() => Promise<FakeQueueRoom>> = [];
let joined = 0;

vi.mock('../../src/net/client.js', () => ({
  colyseus: () => ({
    joinOrCreate: () => {
      joined += 1;
      const next = joins.shift();
      return next ? next() : new Promise(() => {});
    },
  }),
}));

const { joinQueue, QUEUE_SILENCE_MS } = await import('../../src/net/queue.js');

function handlers() {
  const states: Array<QueueConnectionState | `${QueueConnectionState}:${LostHow}`> = [];
  const calls = {
    states,
    refused: 0,
    failed: 0,
    takenOver: 0,
  };
  const given: QueueHandlers = {
    onStatus: () => {},
    onReadyCheck: () => {},
    onMissed: () => {},
    onSeated: () => {},
    onReleased: () => {},
    onConnection: (state, how) => states.push(how ? `${state}:${how}` : state),
    onJoinFailed: () => (calls.failed += 1),
    onRefused: () => (calls.refused += 1),
    onTakenOver: () => (calls.takenOver += 1),
  };
  return { calls, given };
}

const options = { token: 't', tab: 'tab-1' };
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  joins.length = 0;
  joined = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the queue connection', () => {
  it('lets the SDK reconnect a drop in the first seconds too, as the game room does', async () => {
    const room = new FakeQueueRoom();
    joins.push(() => Promise.resolve(room));
    const connection = joinQueue(options, handlers().given);
    await settle();
    expect(room.reconnection).toEqual({ minUptime: 0, maxRetries: 58, maxDelay: 1000 });
    connection.close();
  });

  it('stops for good on the server’s taken_over notice and does not join again', async () => {
    const room = new FakeQueueRoom();
    joins.push(() => Promise.resolve(room));
    const { calls, given } = handlers();
    const connection = joinQueue(options, given);
    await settle();
    expect(calls.states).toEqual(['connecting', 'open']);

    room.emit('notice', { kind: 'taken_over' });
    room.close(4000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls.takenOver).toBe(1);
    expect(joined).toBe(1);
    expect(calls.states).toEqual(['connecting', 'open']);
    connection.close();
  });

  it('passes a refused join on at once, without saying the waiting room cannot be reached', async () => {
    const refused = Object.assign(new Error('The study is now open in another tab or window. Please go on there.'), { code: 525 });
    joins.push(() => Promise.reject(refused));
    const { calls, given } = handlers();
    const connection = joinQueue(options, given);
    await settle();
    expect(calls.refused).toBe(1);
    expect(calls.failed).toBe(0);
    expect(calls.states).toEqual(['connecting']);
    connection.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(joined).toBe(1);
  });

  it('says at once that the waiting room cannot be reached when it goes silent, and reconnects', async () => {
    const room = new FakeQueueRoom();
    joins.push(() => Promise.resolve(room));
    const { calls, given } = handlers();
    const connection = joinQueue(options, given);
    await settle();
    // A status every second: alive.
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(1_000);
      room.emit('status', {});
    }
    expect(calls.states).toEqual(['connecting', 'open']);
    // Then nothing, without the socket closing: found within about 4 s.
    await vi.advanceTimersByTimeAsync(QUEUE_SILENCE_MS + 500);
    expect(calls.states).toEqual(['connecting', 'open', 'lost:silent', 'lost']);
    expect(room.connection.closed).toEqual([4010]);
    // The SDK gets it back: open again, and counting starts afresh.
    room.reconnect();
    await vi.advanceTimersByTimeAsync(QUEUE_SILENCE_MS - 500);
    expect(calls.states.at(-1)).toBe('open');
    expect(room.connection.closed).toEqual([4010]);
    connection.close();
  });

  it('gives up a reconnection stuck on one attempt and joins again', async () => {
    const room = new FakeQueueRoom();
    const again = new FakeQueueRoom();
    joins.push(() => Promise.resolve(room), () => Promise.resolve(again));
    const { calls, given } = handlers();
    const connection = joinQueue(options, given);
    await settle();
    Object.assign(room.reconnection, { retryCount: 1 });
    room.connection.close(4010);
    expect(calls.states.at(-1)).toBe('lost');
    // The SDK's one attempt never ends (its count does not move): given up, and a fresh join.
    await vi.advanceTimersByTimeAsync(8_000);
    expect(room.left).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(joined).toBe(2);
    expect(calls.states.at(-1)).toBe('open');
    connection.close();
  });

  it('gives up a join that has no answer and tries again', async () => {
    joins.push(() => new Promise(() => {}), () => Promise.resolve(new FakeQueueRoom()));
    const { calls, given } = handlers();
    const connection = joinQueue(options, given);
    await settle();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.failed).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(joined).toBe(2);
    expect(calls.states.at(-1)).toBe('open');
    connection.close();
  });

  it('finds nothing silent once the session has been seated', async () => {
    const room = new FakeQueueRoom();
    joins.push(() => Promise.resolve(room));
    const { calls, given } = handlers();
    const connection = joinQueue(options, given);
    await settle();
    room.emit('seated', { roomId: 'r', gameId: 'g', seat: 1 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls.states).toEqual(['connecting', 'open']);
    expect(room.connection.closed).toEqual([]);
    connection.close();
  });

  it('says the waiting room cannot be reached when a join fails, and tries again', async () => {
    joins.push(() => Promise.reject(new Error('offline')));
    const { calls, given } = handlers();
    const connection = joinQueue(options, given);
    await settle();
    expect(calls.failed).toBe(1);
    expect(calls.states).toEqual(['connecting', 'lost']);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(joined).toBe(2);
    connection.close();
  });
});
