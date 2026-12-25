// A silent sound module that records what was played.
import { vi } from 'vitest';
import type { Sound } from '../../src/sound/index.js';

export const sound = {
  enabled: true,
  muted: false,
  configure: vi.fn(),
  unlock: vi.fn(),
  play: vi.fn(),
  setMuted: vi.fn(),
  subscribe: () => () => {},
} satisfies Sound;

export function MuteToggle() {
  return null;
}
