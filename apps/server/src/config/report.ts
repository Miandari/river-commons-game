// The config check in plain words, for the start-up log and `npm run validate`.
import type { FullReport } from '@river/shared/node';

export function describeReport(report: FullReport, configDir: string): string[] {
  const lines = [`Checked ${count(report.studies.length, 'study', 'studies')}, ${count(report.conditions.length, 'condition')} and ${count(report.maps.length, 'map')} in ${configDir}.`];
  if (report.warnings.length) {
    lines.push('', `${count(report.warnings.length, 'warning')} (the server can run, but please look at ${report.warnings.length === 1 ? 'it' : 'them'}):`);
    lines.push(...report.warnings.map((w) => `  - ${w}`));
  }
  if (report.problems.length) {
    lines.push('', `${count(report.problems.length, 'problem')} must be fixed before the server can start:`);
    lines.push(...report.problems.map((p) => `  - ${p}`));
  } else {
    lines.push('', 'No problems found.');
  }
  return lines;
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** A game's whole length in seconds: every round's countdown and play, and the breaks between them. */
export function gameSeconds(rounds: { count: number; durationSeconds: number; countdownSeconds: number; breakSeconds: number }): number {
  return rounds.count * (rounds.countdownSeconds + rounds.durationSeconds) + (rounds.count - 1) * rounds.breakSeconds;
}

/**
 * Conditions whose games last longer than a shutdown waits for them (DRAIN_SECONDS): a restart
 * while one runs would interrupt it. One line per condition a study lists.
 */
export function drainWarnings(conditions: ReadonlyArray<{ id: string; rounds: Parameters<typeof gameSeconds>[0] }>, drainSeconds: number): string[] {
  return conditions
    .filter((c) => gameSeconds(c.rounds) > drainSeconds)
    .map(
      (c) =>
        `conditions/${c.id}.yaml: a game lasts about ${Math.round(gameSeconds(c.rounds))} seconds, longer than the ${drainSeconds} seconds a shutdown waits for running games (DRAIN_SECONDS), ` +
        'so a restart during one would interrupt it. Raise DRAIN_SECONDS, or restart only when no game of it is running',
    );
}
