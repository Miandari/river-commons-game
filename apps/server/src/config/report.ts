// The config check in plain words, for the start-up log and `npm run validate`.
import type { FullReport } from '@river/shared/node';

export function describeReport(report: FullReport, configDir: string): string[] {
  const lines: string[] = [];
  if (report.site !== 'play') {
    lines.push(`Checked ${count(report.studies.length, 'study', 'studies')}, ${count(report.conditions.length, 'condition')} and ${count(report.maps.length, 'map')} in ${configDir}.`);
  }
  if (report.site !== 'research') lines.push(playLine(report));
  if (report.warnings.length) {
    lines.push('', `${count(report.warnings.length, 'warning')} (the server can run, but please look at ${report.warnings.length === 1 ? 'it' : 'them'}):`);
    lines.push(...report.warnings.map((w) => `  - ${w}`));
  }
  // With both sites' files checked, a problem in config/play/ stops only the play site.
  const play = report.site === 'both' ? report.problems.filter(isPlayProblem) : [];
  const server = report.problems.filter((p) => !play.includes(p));
  if (server.length) {
    lines.push('', `${count(server.length, 'problem')} must be fixed before the server can start:`);
    lines.push(...server.map((p) => `  - ${p}`));
  }
  if (play.length) {
    const these = play.length === 1 ? 'it is' : 'they are';
    lines.push('', `${count(play.length, 'problem')} in config/play/. The play site cannot start until ${these} fixed.${server.length ? '' : ' The research server can.'}`);
    lines.push(...play.map((p) => `  - ${p}`));
  }
  if (!report.problems.length) lines.push('', 'No problems found.');
  return lines;
}

/** A problem in the play site's own files (config/play/), which the research server never reads. */
function isPlayProblem(problem: string): boolean {
  return problem.startsWith('play/');
}

/** "Play site: 2 rules, 6 groups." or "Play site: no config/play/play.yaml." */
export function playLine(report: Pick<FullReport, 'play' | 'problems'>): string {
  if (report.play) return `Play site: ${count(report.play.rules, 'rule')}, ${count(report.play.groups, 'group')}.`;
  return report.problems.some(isPlayProblem) ? 'Play site: config/play/play.yaml has problems.' : 'Play site: no config/play/play.yaml.';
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
export function drainWarnings(conditions: ReadonlyArray<{ id: string; rounds: Parameters<typeof gameSeconds>[0] }>, drainSeconds: number, folder = 'conditions'): string[] {
  return conditions
    .filter((c) => gameSeconds(c.rounds) > drainSeconds)
    .map(
      (c) =>
        `${folder}/${c.id}.yaml: a game lasts about ${Math.round(gameSeconds(c.rounds))} seconds, longer than the ${drainSeconds} seconds a shutdown waits for running games (DRAIN_SECONDS), ` +
        'so a restart during one would interrupt it. Raise DRAIN_SECONDS, or restart only when no game of it is running',
    );
}
