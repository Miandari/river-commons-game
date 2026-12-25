// One player of a game as a small label: their colour on the field, their letter, and a word when
// they are away or a computer player.
import { PlayerDot } from '../../ui/PlayerDot.js';

export interface SeatChipProps {
  seat: number;
  letter: string;
  isBot: boolean;
  connected: boolean;
  /** Ran out of health (known while watching or after the game). */
  out?: boolean;
}

export function SeatChip({ seat, letter, isBot, connected, out }: SeatChipProps) {
  const notes = [isBot ? 'computer' : null, !isBot && !connected ? 'away' : null, out ? 'out' : null].filter(Boolean);
  return (
    <span className={`admin-seat${!isBot && !connected ? ' admin-seat--away' : ''}`}>
      <PlayerDot seat={seat} />
      <span className="admin-seat-letter">{letter}</span>
      {notes.length > 0 && <span className="admin-seat-note">{notes.join(', ')}</span>}
    </span>
  );
}
