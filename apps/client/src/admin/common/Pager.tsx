// "101 to 200 of 340" with the pages before and after, for the long lists.
import { Button } from '../../ui/Button.js';
import { count } from '../format.js';

export interface PagerProps {
  offset: number;
  limit: number;
  total: number;
  shown: number;
  noun: string;
  onOffset(offset: number): void;
}

export function Pager({ offset, limit, total, shown, noun, onOffset }: PagerProps) {
  const words =
    total === 0 ? `No ${noun}s match.` : shown === total ? `${count(total)} ${total === 1 ? noun : `${noun}s`}.` : `${count(offset + 1)} to ${count(offset + shown)} of ${count(total)} ${noun}s.`;
  const hasBefore = offset > 0;
  const hasAfter = offset + shown < total;
  return (
    <nav className="admin-pager" aria-label={`Pages of ${noun}s`}>
      <p>{words}</p>
      {(hasBefore || hasAfter) && (
        <div className="admin-pager-buttons">
          <Button small disabled={!hasBefore} onClick={() => onOffset(Math.max(0, offset - limit))}>
            Newer
          </Button>
          <Button small disabled={!hasAfter} onClick={() => onOffset(offset + limit)}>
            Older
          </Button>
        </div>
      )}
    </nav>
  );
}
