// The queue's rules on a clock the test moves: ready checks, misses, the wait limit with each
// shortfall policy, absent browsers, and the order of arrival.
import { expandSettings, type SettingsInput } from '@river/engine';
import type { GameTicket, NoGroupReason, QueueNotice, QueueServerMessage, QueueStatus, ReadyCheck, Study } from '@river/shared';
import { describe, expect, it } from 'vitest';
import { memoryLogger } from '../../src/log.js';
import type { GamePlan } from '../../src/rooms/plan.js';
import { ABSENT_GRACE_MS, Queue, queueRules, type QueueLink } from '../../src/rooms/queue/queue.js';

const T0 = 1_750_000_000_000;

interface TestLink extends QueueLink {
  sent: Array<{ type: QueueServerMessage; payload: any }>;
  closed: boolean;
  /** The notice the connection was closed with, if any. */
  notice: QueueNotice | null;
  last<T = any>(type: QueueServerMessage): T | undefined;
  count(type: QueueServerMessage): number;
}

function link(tab = 'tab'): TestLink {
  const sent: TestLink['sent'] = [];
  const l: TestLink = {
    tab,
    sent,
    closed: false,
    notice: null,
    send: (type, payload) => sent.push({ type, payload }),
    close: (notice) => {
      l.closed = true;
      l.notice = notice ?? null;
    },
    last: (type) => sent.filter((m) => m.type === type).at(-1)?.payload,
    count: (type) => sent.filter((m) => m.type === type).length,
  };
  return l;
}

const WAITING: Study['waiting'] = { maxWaitSeconds: 60, readySeconds: 10, onShortfall: 'release', fillBot: { policy: 'human_like' } };

function setup(settings: SettingsInput = {}, waiting: Partial<Study['waiting']> = {}, options: { failRecord?: string } = {}) {
  const study = { waiting: { ...WAITING, ...waiting } } as Study;
  const log = memoryLogger();
  const rules = queueRules('s', 'c', study, expandSettings({ group: { size: 2, min: 1 }, ...settings }));
  const released: string[] = [];
  const reasons = new Map<string, NoGroupReason>();
  const plans: GamePlan[] = [];
  const records: Array<[string, string]> = [];
  let failLaunch = false;
  const queue = new Queue(rules, {
    release: (id, reason) => {
      released.push(id);
      reasons.set(id, reason);
    },
    launch: async (plan) => {
      plans.push(plan);
      if (failLaunch) throw new Error('no room');
      return new Map<string, GameTicket>(plan.people.map((p) => [p.sessionId, { roomId: 'room', gameId: 's-0001', seat: p.seat }]));
    },
    record: (id, kind) => {
      if (kind === options.failRecord) throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' });
      records.push([id, kind]);
    },
    log,
    pick: () => 0,
  });
  let now = T0;
  return {
    queue,
    log,
    released,
    reasons,
    plans,
    records,
    failNextLaunches: () => (failLaunch = true),
    now: () => now,
    /** Moves the clock and updates the queue. */
    at(ms: number) {
      now = T0 + ms;
      queue.update(now);
    },
    join(id: string, arrivedMs: number, l = link()) {
      queue.connect(id, T0 + arrivedMs, l, now);
      return l;
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('a queue with enough people', () => {
  it('runs a ready check, and seats everyone once all confirm', async () => {
    const q = setup();
    const a = q.join('a', 0);
    const b = q.join('b', 0);
    expect(a.last<QueueStatus>('status')).toMatchObject({ here: 1, needed: 2, smallest: 2, waitedSeconds: 0, maxWaitSeconds: 60, state: 'waiting' });
    q.at(100);
    expect(a.last<ReadyCheck>('ready_check')).toEqual({ secondsLeft: 10, players: 2, confirmed: 0, youConfirmed: false });
    expect(b.last<QueueStatus>('status')?.state).toBe('checking');

    q.queue.message('a', a, 'ready', q.now());
    expect(a.last<ReadyCheck>('ready_check')).toEqual({ secondsLeft: 10, players: 2, confirmed: 1, youConfirmed: true });
    expect(b.last<ReadyCheck>('ready_check')).toEqual({ secondsLeft: 10, players: 2, confirmed: 1, youConfirmed: false });
    q.queue.message('b', b, 'ready', q.now());
    await settle();

    expect(q.plans).toHaveLength(1);
    expect(q.plans[0]!.people.map((p) => p.sessionId).sort()).toEqual(['a', 'b']);
    expect(q.plans[0]!.bots).toEqual([]);
    expect(a.last<GameTicket>('seated')).toMatchObject({ roomId: 'room', gameId: 's-0001' });
    expect(b.count('seated')).toBe(1);
    expect(q.queue.size).toBe(0);
    expect(q.records.filter(([, kind]) => kind === 'ready_check')).toHaveLength(2);
  });

  it('seats every member even when their seated rows cannot be written', async () => {
    const q = setup({}, {}, { failRecord: 'seated' });
    const a = q.join('a', 0);
    const b = q.join('b', 0);
    q.at(100);
    q.queue.message('a', a, 'ready', q.now());
    q.queue.message('b', b, 'ready', q.now());
    await settle();
    expect(a.count('seated')).toBe(1);
    expect(b.count('seated')).toBe(1);
    // Nobody is left behind as launching (shown as checking) for good.
    expect(q.queue.size).toBe(0);
    expect(q.queue.snapshot(q.now()).members).toEqual([]);
    expect(q.log.lines.filter((l) => l.level === 'error').map((l) => l.message.split(':')[0])).toEqual([
      'Logging the seat of session a failed',
      'Logging the seat of session b failed',
    ]);
  });

  it('counts the seconds of a ready check down once a second', () => {
    const q = setup();
    const a = q.join('a', 0);
    q.join('b', 0);
    q.at(0);
    q.at(1500);
    q.at(1750);
    expect(a.sent.filter((m) => m.type === 'ready_check').map((m) => m.payload.secondsLeft)).toEqual([10, 9]);
  });

  it('picks the longest-waiting people first, and a refresh keeps the place', () => {
    const q = setup();
    const a1 = q.join('a', 0);
    q.join('b', 1000);
    // a refreshes: its connection closes and a new one opens.
    q.queue.disconnect('a', a1, T0 + 2000);
    const a2 = q.join('a', 0);
    q.join('c', 3000);
    q.at(3000);
    expect(a2.last<ReadyCheck>('ready_check')?.players).toBe(2);
    expect(a2.last<QueueStatus>('status')?.waitedSeconds).toBe(3);
    expect(q.queue.snapshot(q.now()).members.map((m) => [m.sessionId, m.state])).toEqual([
      ['a', 'checking'],
      ['b', 'checking'],
      ['c', 'waiting'],
    ]);
  });

  it('starts as many groups as there are full groups', () => {
    const q = setup();
    for (const id of ['a', 'b', 'c', 'd', 'e']) q.join(id, 0);
    q.at(0);
    expect(q.queue.snapshot(q.now()).members.filter((m) => m.state === 'checking')).toHaveLength(4);
  });
});

describe('a missed ready check', () => {
  it('sends the one who missed to "away" and the others back to the queue; back puts them in again', () => {
    const q = setup();
    const a = q.join('a', 0);
    const b = q.join('b', 1);
    q.at(0);
    q.queue.message('a', a, 'ready', q.now());
    q.at(10_000);
    expect(b.count('missed')).toBe(1);
    expect(b.last<QueueStatus>('status')?.state).toBe('away');
    expect(a.last<QueueStatus>('status')).toMatchObject({ state: 'waiting', here: 1 });
    expect(q.records).toContainEqual(['b', 'missed']);

    q.queue.message('b', b, 'back', q.now());
    expect(b.last<QueueStatus>('status')?.state).toBe('waiting');
    q.at(10_250);
    expect(a.count('ready_check')).toBeGreaterThan(2);
    expect(b.last<ReadyCheck>('ready_check')).toMatchObject({ confirmed: 0, youConfirmed: false, secondsLeft: 10 });
  });

  it('lets the one who missed leave, with outcome no_group', () => {
    const q = setup();
    const a = q.join('a', 0);
    const b = q.join('b', 1);
    q.at(0);
    q.queue.message('a', a, 'ready', q.now());
    q.at(10_000);
    q.queue.message('b', b, 'leave', q.now());
    expect(q.released).toEqual(['b']);
    // Leaving after a missed check is the participant's choice.
    expect(q.reasons.get('b')).toBe('left');
    expect(b.last('released')).toEqual({ outcome: 'no_group' });
    expect(q.records).toContainEqual(['b', 'leave']);
    expect(q.queue.has('b')).toBe(false);
  });

  it('ends early when someone leaves, and the others wait on', () => {
    const q = setup();
    const a = q.join('a', 0);
    const b = q.join('b', 1);
    q.at(0);
    q.queue.message('a', a, 'ready', q.now());
    q.queue.message('b', b, 'leave', q.now());
    q.at(250);
    expect(a.last<QueueStatus>('status')).toMatchObject({ state: 'waiting', here: 1 });
    expect(q.plans).toHaveLength(0);
  });

  it('lets go of someone who misses after the wait limit, instead of asking again', () => {
    const q = setup({}, { maxWaitSeconds: 5 });
    const a = q.join('a', 0);
    const b = q.join('b', 0);
    q.at(0);
    q.queue.message('a', a, 'ready', q.now());
    q.at(10_000);
    expect(b.count('missed')).toBe(0);
    expect(b.last('released')).toEqual({ outcome: 'no_group' });
    expect(q.released).toContain('b');
    expect(q.reasons.get('b')).toBe('timed_out');
  });
});

describe('the wait limit', () => {
  it('with release, ends the session with outcome no_group', () => {
    const q = setup({}, { maxWaitSeconds: 5 });
    const a = q.join('a', 0);
    q.at(4_999);
    expect(q.released).toEqual([]);
    q.at(5_000);
    expect(q.released).toEqual(['a']);
    expect(q.reasons.get('a')).toBe('timed_out');
    expect(a.last('released')).toEqual({ outcome: 'no_group' });
  });

  it('lets a waiting member leave at any time, as their own choice', () => {
    const q = setup();
    const a = q.join('a', 0);
    q.queue.message('a', a, 'leave', q.now());
    expect(q.reasons.get('a')).toBe('left');
    expect(a.last('released')).toEqual({ outcome: 'no_group' });
  });

  it('with start_smaller, runs a ready check for whoever is there if at least group.min', async () => {
    const q = setup({ group: { size: 3, min: 2 } }, { maxWaitSeconds: 5, onShortfall: 'start_smaller' });
    const a = q.join('a', 0);
    const b = q.join('b', 1000);
    expect(a.last<QueueStatus>('status')).toMatchObject({ needed: 3, smallest: 2 });
    q.at(4_999);
    expect(a.count('ready_check')).toBe(0);
    q.at(5_000);
    expect(a.last<ReadyCheck>('ready_check')?.players).toBe(2);
    q.queue.message('a', a, 'ready', q.now());
    q.queue.message('b', b, 'ready', q.now());
    await settle();
    expect(q.plans[0]!.people.map((p) => p.seat).sort()).toEqual([1, 2]);
    expect(q.plans[0]!.bots).toEqual([]);
  });

  it('with start_smaller, starts with those who confirmed if they are enough', async () => {
    const q = setup({ group: { size: 4, min: 2 } }, { maxWaitSeconds: 5, readySeconds: 2, onShortfall: 'start_smaller' });
    const a = q.join('a', 0);
    const b = q.join('b', 0);
    const c = q.join('c', 0);
    q.at(5_000);
    q.queue.message('a', a, 'ready', q.now());
    q.queue.message('b', b, 'ready', q.now());
    q.at(7_000);
    await settle();
    expect(q.plans[0]!.people.map((p) => p.sessionId).sort()).toEqual(['a', 'b']);
    // c missed after the wait limit, so it is let go.
    expect(c.last('released')).toEqual({ outcome: 'no_group' });
  });

  it('with start_smaller and too few people, lets them go', () => {
    const q = setup({ group: { size: 3, min: 2 } }, { maxWaitSeconds: 5, onShortfall: 'start_smaller' });
    const a = q.join('a', 0);
    q.at(5_000);
    expect(a.count('ready_check')).toBe(0);
    expect(q.released).toEqual(['a']);
  });

  it('with start_smaller, counts the condition bots in group.min', () => {
    const q = setup({ group: { size: 4, min: 3 }, bots: { seats: [{ seat: 4, policy: 'cleaner' }] } }, { onShortfall: 'start_smaller' });
    expect(q.queue.rules).toMatchObject({ needed: 3, fewest: 2 });
  });

  it('with fill_bots, fills the empty seats with the study fillBot', async () => {
    const q = setup({ group: { size: 3, min: 3 } }, { maxWaitSeconds: 5, onShortfall: 'fill_bots', fillBot: { policy: 'cleaner' } });
    const a = q.join('a', 0);
    q.at(5_000);
    expect(a.last<ReadyCheck>('ready_check')?.players).toBe(1);
    q.queue.message('a', a, 'ready', q.now());
    await settle();
    expect(q.plans[0]).toEqual({
      studyId: 's',
      conditionId: 'c',
      people: [{ sessionId: 'a', seat: 1 }],
      bots: [
        { seat: 2, bot: { policy: 'cleaner' } },
        { seat: 3, bot: { policy: 'cleaner' } },
      ],
    });
    expect(a.count('seated')).toBe(1);
  });

  it('seats a person on the punishment leader seat first when a smaller group starts', async () => {
    const leader = { enabled: true, who: 'leader', leaderSeat: 3 } as const;
    // start_smaller with a computer player on seat 4: two people take seats 3 and 1.
    const smaller = setup({ group: { size: 4, min: 3 }, punishment: leader, bots: { seats: [{ seat: 4, policy: 'cleaner' }] } }, { maxWaitSeconds: 5, onShortfall: 'start_smaller' });
    const a = smaller.join('a', 0);
    const b = smaller.join('b', 0);
    smaller.at(5_000);
    smaller.queue.message('a', a, 'ready', smaller.now());
    smaller.queue.message('b', b, 'ready', smaller.now());
    await settle();
    expect(smaller.plans[0]!.people.map((p) => p.seat).sort()).toEqual([1, 3]);
    expect(smaller.plans[0]!.bots.map((x) => x.seat)).toEqual([4]);

    // fill_bots: one person takes the leader seat, and computer players the others.
    const filled = setup({ group: { size: 3, min: 3 }, punishment: leader }, { maxWaitSeconds: 5, onShortfall: 'fill_bots', fillBot: { policy: 'cleaner' } });
    const c = filled.join('c', 0);
    filled.at(5_000);
    filled.queue.message('c', c, 'ready', filled.now());
    await settle();
    expect(filled.plans[0]!.people).toEqual([{ sessionId: 'c', seat: 3 }]);
    expect(filled.plans[0]!.bots.map((x) => x.seat).sort()).toEqual([1, 2]);
  });

  it('keeps the condition bots on their seats', async () => {
    const q = setup({ group: { size: 3, min: 1 }, bots: { seats: [{ seat: 2, policy: 'greedy' }] } });
    const a = q.join('a', 0);
    const b = q.join('b', 0);
    q.at(0);
    q.queue.message('a', a, 'ready', q.now());
    q.queue.message('b', b, 'ready', q.now());
    await settle();
    expect(q.plans[0]!.people.map((p) => p.seat).sort()).toEqual([1, 3]);
    expect(q.plans[0]!.bots).toEqual([{ seat: 2, bot: { policy: 'greedy' } }]);
  });

  it('runs on while a browser is closed: an absent member is let go once closed for a while', () => {
    const q = setup({}, { maxWaitSeconds: 5 });
    q.queue.track('a', T0, T0);
    const b = q.join('b', 0);
    q.queue.disconnect('b', b, T0 + 4_000);
    q.at(5_000);
    expect(q.released).toEqual([]);
    // a was found without a browser at T0, b's closed at 4 s.
    q.at(ABSENT_GRACE_MS);
    expect(q.released).toEqual(['a']);
    q.at(4_000 + ABSENT_GRACE_MS - 1);
    expect(q.released).toEqual(['a']);
    q.at(4_000 + ABSENT_GRACE_MS);
    expect(q.released).toEqual(['a', 'b']);
    expect([...q.reasons.values()]).toEqual(['timed_out', 'timed_out']);
  });

  it('lets go of someone who is away when the limit comes', () => {
    const q = setup({}, { maxWaitSeconds: 20, readySeconds: 5 });
    const a = q.join('a', 0);
    q.join('b', 0);
    q.at(0);
    q.queue.message('a', a, 'ready', q.now());
    q.at(5_000);
    expect(q.released).toEqual([]);
    q.at(20_000);
    // a waits on (free, past the limit: released by the policy); b was away.
    expect(q.released.sort()).toEqual(['a', 'b']);
  });
});

describe('a condition nobody can join', () => {
  const allBots = { group: { size: 2, min: 2 }, bots: { seats: [{ seat: 1, policy: 'greedy' }, { seat: 2, policy: 'cleaner' }] } };

  it('gets no queue, so a group that needs nobody is never formed', () => {
    const rules = queueRules('s', 'c', { waiting: WAITING } as Study, expandSettings(allBots));
    expect(rules.needed).toBe(0);
    expect(() => new Queue(rules, { release: () => {}, launch: async () => new Map(), record: () => {}, log: memoryLogger() })).toThrow(
      'Every seat of s / c is a computer player, so nobody can join it.',
    );
  });

  it('returns at once and forms no checks if a queue ever needs nobody', () => {
    const q = setup();
    const a = q.join('a', 0);
    q.queue.rules.needed = 0;
    q.at(1000);
    expect(a.count('ready_check')).toBe(0);
    expect(q.queue.snapshot(q.now()).readyCheck).toBeNull();
  });
});

describe('the queue', () => {
  it('does not pick people whose browser is closed', () => {
    const q = setup();
    q.queue.track('a', T0, T0);
    const b = q.join('b', 0);
    q.at(0);
    expect(b.count('ready_check')).toBe(0);
    expect(b.last<QueueStatus>('status')?.here).toBe(1);
  });

  it('sends a ready check again to a browser that reconnects during it', () => {
    const q = setup();
    const a = q.join('a', 0);
    q.join('b', 0);
    q.at(0);
    q.queue.disconnect('a', a, T0 + 100);
    const again = q.join('a', 0);
    expect(again.last<ReadyCheck>('ready_check')).toMatchObject({ players: 2, youConfirmed: false });
  });

  it('closes the connection of a tab another tab took over', () => {
    const q = setup();
    const old = q.join('a', 0, link('old'));
    q.queue.takeOver('a', 'other', q.now());
    expect(old.closed).toBe(false);
    q.queue.takeOver('a', 'old', q.now());
    expect(old.closed).toBe(true);
    // Told before the close, so the old tab does not join again.
    expect(old.notice).toEqual({ kind: 'taken_over' });
    expect(q.records).toContainEqual(['a', 'takeover']);
  });

  it('puts people back in the queue when their game could not start', async () => {
    const q = setup();
    q.failNextLaunches();
    const a = q.join('a', 0);
    const b = q.join('b', 0);
    q.at(0);
    q.queue.message('a', a, 'ready', q.now());
    q.queue.message('b', b, 'ready', q.now());
    await settle();
    q.at(1000);
    expect(a.last<QueueStatus>('status')?.state).toBe('checking');
    expect(q.queue.size).toBe(2);
  });

  it('forms no groups once stopped, and ends the checks under way', () => {
    const q = setup();
    const a = q.join('a', 0);
    q.join('b', 0);
    q.at(0);
    q.queue.stopForming(q.now());
    q.at(250);
    expect(a.last<QueueStatus>('status')?.state).toBe('waiting');
    q.queue.message('a', a, 'ready', q.now());
    q.at(20_000);
    expect(q.plans).toHaveLength(0);
    expect(q.queue.size).toBe(2);
  });

  it('ignores messages from a connection that no longer holds the session', () => {
    const q = setup();
    const old = q.join('a', 0);
    q.join('a', 0);
    expect(old.closed).toBe(true);
    expect(old.notice).toEqual({ kind: 'taken_over' });
    q.queue.message('a', old, 'leave', q.now());
    expect(q.released).toEqual([]);
  });
});
