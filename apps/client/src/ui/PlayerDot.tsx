// A player's colour as a small filled ball, for the HUD lists, the result and the admin pages. It is
// drawn like the characters on the field (styles/base.css), so the near-white seat reads as a colour
// and not as an empty circle.
import type { CSSProperties } from 'react';
import { playerColour } from '../field/palette.js';

export function PlayerDot({ seat }: { seat: number }) {
  const { body, shade } = playerColour(seat);
  return <span className="player-dot" style={{ '--dot-body': body, '--dot-shade': shade } as CSSProperties} aria-hidden="true" />;
}
