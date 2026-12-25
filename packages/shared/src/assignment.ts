// Condition assignment (SPEC 9): chosen once, when a session starts, and never changed.

export type AssignRule = 'balanced' | 'random' | 'fixed';

/**
 * Picks a condition for a new session.
 * - balanced: the condition with the fewest counted sessions (see UNCOUNTED_FOR_BALANCE); ties are drawn at random.
 * - random: any condition, each as likely.
 * - fixed: the first in the list.
 * `counts` holds the counted sessions per condition (missing means 0); `random` returns [0, 1).
 */
export function chooseCondition(
  rule: AssignRule,
  list: readonly string[],
  counts: Readonly<Record<string, number>>,
  random: () => number,
): string {
  if (list.length === 0) throw new Error('A study needs at least one condition to assign.');
  const pick = (from: readonly string[]) => from[Math.min(from.length - 1, Math.floor(random() * from.length))]!;
  switch (rule) {
    case 'fixed':
      return list[0]!;
    case 'random':
      return pick(list);
    case 'balanced': {
      const fewest = Math.min(...list.map((id) => counts[id] ?? 0));
      return pick(list.filter((id) => (counts[id] ?? 0) === fewest));
    }
  }
}
