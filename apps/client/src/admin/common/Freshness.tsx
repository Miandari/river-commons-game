// How fresh the numbers on a page are: "Updated 3 s ago", or what went wrong with the last refresh
// and how old the numbers still shown are.
import { TextButton } from '../../ui/Button.js';
import { useNow } from '../../ui/hooks.js';
import { ago } from '../format.js';

export interface FreshnessProps {
  at: number | null;
  problem: string | null;
  onRefresh(): void;
}

export function Freshness({ at, problem, onRefresh }: FreshnessProps) {
  const now = useNow(1000);
  if (problem) {
    return (
      <p className="admin-fresh admin-fresh--problem" role="status">
        <span>{`Could not refresh. ${problem}`}</span>
        {at !== null && <span>{` Showing what came ${ago(at, now)}.`}</span>}{' '}
        <TextButton onClick={onRefresh}>Try now</TextButton>
      </p>
    );
  }
  return (
    <p className="admin-fresh">
      <span>{at === null ? 'Loading.' : `Updated ${ago(at, now)}.`}</span>
    </p>
  );
}
