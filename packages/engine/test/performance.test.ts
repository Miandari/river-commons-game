import { describe, expect, it } from 'vitest';
import { createGame, playToEnd, type SeatSpec } from '../src/index.js';
import { loadCondition } from '../src/node.js';

/** CPU time the process has used, ms. */
const cpuMs = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

describe('performance', () => {
  it('a 300-second game with 4 random bots steps headlessly in well under 200 ms', () => {
    const { settings, map } = loadCondition('points-2023');
    const seats: SeatSpec[] = [1, 2, 3, 4].map((seat) => ({ seat, bot: { policy: 'random' } }));
    playToEnd(createGame(settings, map, seats, 1)); // warm up the JIT
    let events = 0;
    const started = { wall: performance.now(), cpu: cpuMs() };
    const summary = playToEnd(createGame(settings, map, seats, 2), { onStep: (r) => (events += r.events.length) });
    // The time the game took to step on a quiet machine: no more than the wall-clock time, and no
    // more than the CPU the process used meanwhile. The clock alone also holds what the system did
    // meanwhile: with the whole suite running at once on a busy machine, it once gave 204 ms.
    const took = Math.min(performance.now() - started.wall, cpuMs() - started.cpu);
    expect(summary.endReason).toBe('time');
    expect(events).toBeGreaterThan(300);
    expect(took).toBeLessThan(200);
  });
});
