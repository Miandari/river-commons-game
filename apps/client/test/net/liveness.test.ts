// A link that goes silent without closing is found within the limit, never while the room has
// nothing to send, and not by mistake when the page wakes with messages still to be handled.
import { describe, expect, it, vi } from 'vitest';
import { CHECK_MS, joinWithin, Liveness, STUCK_ATTEMPT_MS, WAKE_GRACE_MS, watchReconnection } from '../../src/net/liveness.js';
import { ManualClock } from '../field/helpers.js';

function watch(limitMs = 2000) {
  const clock = new ManualClock();
  const onSilent = vi.fn();
  let expecting = true;
  let wake: () => void = () => {};
  const liveness = new Liveness({ limitMs, expecting: () => expecting, onSilent, timers: clock, wakeups: { listen: (w) => ((wake = w), () => {}) } });
  liveness.start();
  return { clock, onSilent, liveness, wake: () => wake(), setExpecting: (on: boolean) => (expecting = on) };
}

describe('the liveness check', () => {
  it('says once that a link is silent, within the limit and a check', () => {
    const { clock, onSilent } = watch(2000);
    clock.runTo(2000);
    expect(onSilent).not.toHaveBeenCalled();
    clock.runTo(2000 + CHECK_MS);
    expect(onSilent).toHaveBeenCalledTimes(1);
    clock.runTo(10_000);
    expect(onSilent).toHaveBeenCalledTimes(1);
  });

  it('stays quiet while messages come', () => {
    const { clock, onSilent, liveness } = watch(2000);
    for (let t = 0; t < 20_000; t += 33) {
      clock.runTo(t);
      liveness.heard();
    }
    expect(onSilent).not.toHaveBeenCalled();
  });

  it('does not count a silence while the room has nothing to send', () => {
    const { clock, onSilent, setExpecting } = watch(2000);
    setExpecting(false);
    clock.runTo(30_000);
    setExpecting(true);
    clock.runTo(31_000);
    expect(onSilent).not.toHaveBeenCalled();
    clock.runTo(32_600);
    expect(onSilent).toHaveBeenCalledTimes(1);
  });

  it('can say it again after the link came back and went silent again', () => {
    const { clock, onSilent, liveness } = watch(2000);
    clock.runTo(3000);
    liveness.heard();
    clock.runTo(6000);
    expect(onSilent).toHaveBeenCalledTimes(2);
  });

  it('gives messages that waited a moment after the page wakes, before judging', () => {
    const { clock, onSilent, liveness, wake } = watch(4000);
    clock.runTo(3500);
    liveness.heard();
    // The page is shown again: the check waits a moment for messages the browser held.
    clock.runTo(7000);
    wake();
    clock.runTo(7000 + WAKE_GRACE_MS - 100);
    liveness.heard();
    clock.runTo(7000 + WAKE_GRACE_MS + 100);
    expect(onSilent).not.toHaveBeenCalled();
  });

  it('judges soon after a wake when nothing came', () => {
    const { clock, onSilent, liveness, wake } = watch(4000);
    clock.runTo(1000);
    liveness.heard();
    clock.runTo(5200);
    wake();
    // The interval check right after the wake would have said so; it waits for the grace.
    expect(onSilent).not.toHaveBeenCalled();
    clock.runTo(5200 + WAKE_GRACE_MS);
    expect(onSilent).toHaveBeenCalledTimes(1);
  });

  it('takes checks that ran late (the computer slept, or the tab was frozen) as a wake', () => {
    // Timers the test fires by hand, so the page can be made to not run for a while.
    let now = 0;
    let check: () => void = () => {};
    const later: Array<{ at: number; fn: () => void }> = [];
    const timers = {
      now: () => now,
      setInterval: (fn: () => void) => ((check = fn), 1),
      clearInterval: () => {},
      setTimeout: (fn: () => void, ms: number) => later.push({ at: now + ms, fn }),
      clearTimeout: () => {},
    };
    const runLater = () => later.splice(0).forEach((job) => (job.at <= now ? job.fn() : later.push(job)));
    const onSilent = vi.fn();
    const liveness = new Liveness({ limitMs: 2000, expecting: () => true, onSilent, timers, wakeups: { listen: () => () => {} } });
    liveness.start();
    now = 500;
    check();
    // The page did not run for 10 s; its next check comes late.
    now = 10_500;
    check();
    expect(onSilent).not.toHaveBeenCalled();
    // The messages the browser held come in first: alive.
    liveness.heard();
    now = 10_500 + WAKE_GRACE_MS;
    runLater();
    expect(onSilent).not.toHaveBeenCalled();
    // Another such wake with nothing to come: silent once the grace is over.
    now = 30_000;
    check();
    now = 30_000 + WAKE_GRACE_MS;
    runLater();
    expect(onSilent).toHaveBeenCalledTimes(1);
  });

  it('stops checking when stopped', () => {
    const { clock, onSilent, liveness } = watch(2000);
    liveness.stop();
    clock.runTo(30_000);
    expect(onSilent).not.toHaveBeenCalled();
  });
});

describe('the SDK’s reconnection', () => {
  it('is called stuck when one attempt goes on for long, not while attempts keep failing and trying again', () => {
    const clock = new ManualClock();
    const reconnection = { retryCount: 1 };
    const onStuck = vi.fn();
    watchReconnection(reconnection, clock, onStuck);
    // Attempts that fail at once, one a second: going on as it should.
    for (let t = 1000; t <= 20_000; t += 1000) {
      clock.runTo(t);
      reconnection.retryCount += 1;
    }
    expect(onStuck).not.toHaveBeenCalled();
    // Then one attempt that never ends.
    clock.runTo(20_000 + STUCK_ATTEMPT_MS + 1000);
    expect(onStuck).toHaveBeenCalledTimes(1);
    clock.runTo(60_000);
    expect(onStuck).toHaveBeenCalledTimes(1);
  });

  it('stops watching when told', () => {
    const clock = new ManualClock();
    const onStuck = vi.fn();
    const stop = watchReconnection({ retryCount: 0 }, clock, onStuck);
    stop();
    clock.runTo(60_000);
    expect(onStuck).not.toHaveBeenCalled();
  });
});

describe('a join with a time limit', () => {
  it('gives up a join that has no answer, and leaves its room if it comes later', async () => {
    const clock = new ManualClock();
    const room = { leave: vi.fn(() => Promise.resolve(4000)) };
    let answer: (value: typeof room) => void = () => {};
    const joined = joinWithin(new Promise<typeof room>((resolve) => (answer = resolve)), 10_000, clock);
    const failed = vi.fn();
    joined.catch(failed);
    clock.runTo(10_000);
    await Promise.resolve();
    expect(failed).toHaveBeenCalledTimes(1);
    answer(room);
    await Promise.resolve();
    expect(room.leave).toHaveBeenCalledWith(true);
  });

  it('passes on a join that answers in time', async () => {
    const clock = new ManualClock();
    const room = { leave: vi.fn(() => Promise.resolve(4000)) };
    await expect(joinWithin(Promise.resolve(room), 10_000, clock)).resolves.toBe(room);
    clock.runTo(20_000);
    expect(room.leave).not.toHaveBeenCalled();
  });
});
