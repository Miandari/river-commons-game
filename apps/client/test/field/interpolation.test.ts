import type { PublicPlayer } from '@river/engine';
import { describe, expect, it } from 'vitest';
import { playerSlot, emptyFrame } from '../../src/field/frame.js';
import { interpolatePlayer, MAX_EXTRAPOLATION, SnapshotBuffer, walkLimit } from '../../src/field/interpolation.js';
import { interpolationDelay, ServerClock } from '../../src/game/clock.js';

const at = (serverTime: number, x = 0) => ({ serverTime, x });

function player(x: number, y: number, extra: Partial<PublicPlayer> = {}): PublicPlayer {
  return { seat: 1, letter: 'A', x, y, dir: 'right', alive: true, onField: true, away: false, isBot: false, frozen: false, ...extra };
}

describe('SnapshotBuffer', () => {
  it('finds the two snapshots around a time and how far between them', () => {
    const buffer = new SnapshotBuffer<{ serverTime: number; x: number }>();
    buffer.push(at(1000, 0));
    buffer.push(at(1033, 1));
    buffer.push(at(1066, 2));
    const b = buffer.bracket(1049.5)!;
    expect(b.before.x).toBe(1);
    expect(b.after.x).toBe(2);
    expect(b.alpha).toBeCloseTo(0.5, 10);
  });

  it('holds the oldest before the start and runs past the newest with alpha over 1', () => {
    const buffer = new SnapshotBuffer<{ serverTime: number; x: number }>();
    buffer.push(at(1000, 0));
    expect(buffer.bracket(900)).toMatchObject({ alpha: 0 });
    buffer.push(at(1100, 1));
    expect(buffer.bracket(900)!.before.x).toBe(0);
    expect(buffer.bracket(900)!.alpha).toBe(0);
    const late = buffer.bracket(1150)!;
    expect(late.before.x).toBe(0);
    expect(late.after.x).toBe(1);
    expect(late.alpha).toBeCloseTo(1.5, 10);
  });

  it('drops snapshots that are not newer, and keeps at most its capacity', () => {
    const buffer = new SnapshotBuffer<{ serverTime: number; x: number }>(3);
    expect(buffer.push(at(10))).toBe(true);
    expect(buffer.push(at(10))).toBe(false);
    expect(buffer.push(at(5))).toBe(false);
    for (let t = 20; t <= 60; t += 10) buffer.push(at(t));
    expect(buffer.size).toBe(3);
    expect(buffer.bracket(0)!.before.serverTime).toBe(40);
    expect(buffer.latest()!.serverTime).toBe(60);
    expect(new SnapshotBuffer().bracket(5)).toBeNull();
  });
});

describe('interpolatePlayer', () => {
  const slot = () => playerSlot(emptyFrame(), 0);

  it('walks in a straight line between two snapshots', () => {
    const out = slot();
    interpolatePlayer(player(0, 0), player(1, 0), 0.25, 2, out);
    expect(out.x).toBeCloseTo(0.25, 10);
    expect(out.y).toBe(0);
  });

  it('carries on a little past the newest, but no further than the limit', () => {
    const out = slot();
    interpolatePlayer(player(0, 0), player(1, 0), 4, 2, out);
    expect(out.x).toBeCloseTo(MAX_EXTRAPOLATION, 10);
  });

  it('does not smooth a jump (a new round), it shows the old place then the new', () => {
    const out = slot();
    interpolatePlayer(player(0, 0), player(20, 5), 0.3, 2, out);
    expect([out.x, out.y]).toEqual([0, 0]);
    interpolatePlayer(player(0, 0), player(20, 5), 0.7, 2, out);
    expect([out.x, out.y]).toEqual([20, 5]);
  });

  it('does not walk a player who left or came back to the field', () => {
    const out = slot();
    interpolatePlayer(player(0, 0), player(0.5, 0, { onField: false, alive: false }), 0.6, 2, out);
    expect(out.onField).toBe(false);
    expect(out.x).toBe(0.5);
  });

  it('allows a walk of what the speed covers in the gap, with room for a late tick', () => {
    expect(walkLimit(8, 1000 / 30)).toBeGreaterThan(8 / 30);
    expect(walkLimit(8, 1000 / 30)).toBeLessThan(1);
  });
});

describe('ServerClock', () => {
  it('follows the least delayed messages and measures how late the others are', () => {
    const clock = new ServerClock();
    // The server clock is 5 s ahead; messages take 100 to 200 ms.
    const delays = [100, 150, 200, 120, 180, 110, 190, 140, 160, 130];
    delays.forEach((d, i) => clock.observe(5000 + i * 33, i * 33 + d));
    expect(clock.serverNow(1000)).toBeCloseTo(1000 + 5000 - 100, 6);
    expect(clock.jitter()).toBeGreaterThanOrEqual(80);
    expect(clock.jitter()).toBeLessThanOrEqual(100);
  });

  it('gives a render time that only moves forward and takes up a change gently', () => {
    const clock = new ServerClock();
    clock.observe(1000, 0);
    let last = clock.renderTime(0, 100);
    expect(last).toBe(900);
    // The network suddenly gets 60 ms faster.
    clock.observe(1100, 40);
    for (let t = 16; t < 2000; t += 16) {
      const now = clock.renderTime(t, 100);
      expect(now).toBeGreaterThan(last);
      const step = now - last;
      expect(step).toBeGreaterThanOrEqual(16 * 0.9 - 1e-9);
      expect(step).toBeLessThanOrEqual(16 * 1.1 + 1e-9);
      last = now;
    }
  });

  it('jumps when far off, after a long gap', () => {
    const clock = new ServerClock();
    clock.observe(1000, 0);
    clock.renderTime(0, 100);
    clock.observe(10_000, 100);
    expect(clock.renderTime(100, 100)).toBeCloseTo(10_000 - 100, 6);
  });

  it('draws about 100 ms behind on a steady network and further on a jittery one', () => {
    expect(interpolationDelay(5, 33)).toBe(100);
    expect(interpolationDelay(95, 33)).toBe(138);
    expect(interpolationDelay(2000, 33)).toBe(300);
  });
});
