// Times, sizes and words on the admin pages.
import { describe, expect, it } from 'vitest';
import { ago, bytes, clockFace, shortDuration, timeOf } from '../../src/admin/format.js';

describe('admin words for numbers', () => {
  it('write how long ago', () => {
    const now = 1_000_000_000;
    expect(ago(now - 500, now)).toBe('just now');
    expect(ago(now - 12_000, now)).toBe('12 s ago');
    expect(ago(now - 3 * 60_000, now)).toBe('3 min ago');
    expect(ago(now - 5 * 3_600_000, now)).toBe('5 h ago');
    expect(ago(now - 4 * 86_400_000, now)).toBe('4 days ago');
  });

  it('write clock times, with the day when it is not today', () => {
    const now = new Date(2026, 11, 23, 15, 0).getTime();
    expect(timeOf(new Date(2026, 11, 23, 14, 2, 31).getTime(), now)).toBe('14:02:31');
    expect(timeOf(new Date(2026, 11, 21, 9, 5, 0).getTime(), now)).toBe('21 Dec 09:05:00');
    expect(timeOf(new Date(2025, 2, 3, 9, 5, 0).getTime(), now)).toBe('3 Mar 2025 09:05:00');
  });

  it('write time left and waits', () => {
    expect(clockFace(192)).toBe('3:12');
    expect(clockFace(3725)).toBe('1:02:05');
    expect(clockFace(-4)).toBe('0:00');
    expect(shortDuration(41)).toBe('41 s');
    expect(shortDuration(192)).toBe('3 min 12 s');
    expect(shortDuration(3780)).toBe('1 h 3 min');
  });

  it('write sizes', () => {
    expect(bytes(532)).toBe('532 bytes');
    expect(bytes(2_400)).toBe('2.4 kB');
    expect(bytes(318_400)).toBe('318 kB');
    expect(bytes(2_412_000)).toBe('2.4 MB');
  });
});
