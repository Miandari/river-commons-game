// NetGame's lead: where a key press made now lands on the server must not move when the browser's
// estimate of the server's clock gets better. At the start of a game the page is busy (the field
// is being drawn for the first time), messages are handled late, and the estimate is too early;
// a second or two later it is right. A lead worked out against the early estimate and kept put
// presses several ticks off as play began, and the own character jumped (1.9 to 2.7 units).
import { createGame, expandSettings, publicView } from '@river/engine';
import { loadMap } from '@river/engine/node';
import { describe, expect, it } from 'vitest';
import { NetGame } from '../../src/game/net-game.js';

const settings = expandSettings({ rounds: { countdownSeconds: 5, durationSeconds: 60 }, starvation: { enabled: false } });
const map = loadMap('open-field');
const TICK_MS = 1000 / settings.tickRate;
/** The server's clock is this far ahead of the browser's. */
const SERVER_AHEAD = 10_000;
/** A message from the browser takes this long to reach the server. */
const UP_MS = 150;

const view = publicView(createGame(settings, map, [{ seat: 1, connected: true }], 1));

/** The tick at which a press sent at local time `now` is applied. */
const landsAt = (now: number) => (now + SERVER_AHEAD + UP_MS) / TICK_MS;

/** Where the prediction puts a press made at local time `now` (the tick it steers toward). */
function target(game: NetGame, now: number): number {
  const stats = game.stats(now);
  return stats.serverTick + stats.leadTicks;
}

/** Snapshots for every tick from `from` up to `to` ms of local time, each arriving `delayMs` after it was sent. */
function snapshots(game: NetGame, from: number, to: number, delayMs: number): void {
  for (let tick = Math.ceil((from + SERVER_AHEAD) / TICK_MS); tick * TICK_MS - SERVER_AHEAD + delayMs <= to; tick++) {
    const serverTime = tick * TICK_MS;
    game.onState({ ...view, tick, serverTime }, serverTime - SERVER_AHEAD + delayMs);
  }
}

describe('the lead of the own prediction', () => {
  it('keeps presses where the server applies them while the clock estimate gets better', () => {
    const game = new NetGame({ settings, map, seat: 1 });
    // A busy first second: every snapshot is handled 300 ms after it was sent; one ping.
    snapshots(game, 0, 1000, 300);
    game.onPong(900, 900 + SERVER_AHEAD + UP_MS, 1200);
    expect(Math.abs(target(game, 1000) - landsAt(1000))).toBeLessThan(1);
    // The participant presses during the countdown, so the pongs no longer set the lead.
    game.onPress('up', 1, 1000);
    // Then the page settles: 100 ms, and the old, late arrivals leave the clock's window.
    snapshots(game, 1000, 5000, 100);
    expect(game.stats(5000).serverTick).toBeGreaterThan((5000 + SERVER_AHEAD - 150) / TICK_MS);
    expect(Math.abs(target(game, 5000) - landsAt(5000))).toBeLessThan(1);
  });
});
