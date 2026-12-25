// The player dot carries the seat's body and shade colours, so the near-white seat is drawn as a
// shaded ball (styles/base.css) and not as an empty circle.
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PLAYER_COLOURS } from '../../src/field/palette.js';
import { PlayerDot } from '../../src/ui/PlayerDot.js';

describe('the player dot', () => {
  it('fills with the seat’s body colour and its darker side, for every seat', () => {
    PLAYER_COLOURS.forEach((colour, i) => {
      const { container, unmount } = render(<PlayerDot seat={i + 1} />);
      const dot = container.querySelector<HTMLElement>('.player-dot')!;
      expect(dot.style.getPropertyValue('--dot-body')).toBe(colour.body);
      expect(dot.style.getPropertyValue('--dot-shade')).toBe(colour.shade);
      expect(dot.getAttribute('aria-hidden')).toBe('true');
      unmount();
    });
  });
});
