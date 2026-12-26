// The play site's card on its own admin overview (docs/PLAY.md section 6): whether new games are
// taken and why not, the games and lobbies against their limits, the games played by mode, rules
// and group, and the data kept. Never a name, an address or an open lobby's code. The research
// server has no such card (AdminOverview.play is null there).
import type { AdminPlayCounts, AdminPlayRefusal, AdminPlaySite } from '@river/shared';
import { Facts, type Fact } from '../common/Facts.js';
import { ago, bytes, count, timeOf } from '../format.js';

const REFUSAL_WORDS: Record<AdminPlayRefusal, string> = {
  paused: 'play is paused',
  restarting: 'the site is shutting down',
  games: 'the games with a person in them are at their limit',
  allGames: 'all play games are at their limit',
  loopDelay: 'the server is slow',
  disk: 'free disk space is low',
};

function counts(c: AdminPlayCounts): string {
  const early = [c.abandoned ? `${count(c.abandoned)} nobody played to the end` : null, c.left ? `${count(c.left)} left early` : null].filter(Boolean);
  return `${count(c.games)}: ${count(c.solo)} with computer players, ${count(c.friends)} with friends${early.length ? `; ${early.join(', ')}` : ''}.`;
}

function tally(by: Record<string, number>): string {
  const entries = Object.entries(by).sort((a, b) => b[1] - a[1]);
  return entries.length ? `${entries.map(([key, n]) => `${key} ${count(n)}`).join(', ')}.` : 'None yet.';
}

export function PlaySiteCard({ play, serverTime }: { play: AdminPlaySite; serverTime: number }) {
  const { running, lobbies, loopDelay, disk, busyToday, games, data } = play;
  const state = !play.accepting ? 'Shutting down: new games, lobbies and joins are turned away.' : play.paused ? 'Paused: new games, lobbies and joins are turned away; running games finish.' : 'Open.';
  const facts: Fact[] = [
    ['Play', state],
    ['New games', play.refusing ? `Turned away now: ${REFUSAL_WORDS[play.refusing]}.` : 'Taken.'],
    ['Games running', `${count(running.withPeople)} of ${count(running.limitWithPeople)} with a person in them, ${count(running.all)} of ${count(running.limitAll)} in all.`],
    ['Games with friends open', `${count(lobbies.open)} of ${count(lobbies.limit)}.`],
    ['Loop delay', `${loopDelay.p99Ms === null ? 'Not measured yet' : `${Math.round(loopDelay.p99Ms)} ms`} (the slowest 1% over 10 s). New games wait above ${loopDelay.limitMs} ms.`],
    ['Free disk', `${disk.freeMegabytes === null ? 'Not known' : `${count(Math.round(disk.freeMegabytes))} MB`}. New games wait below ${count(disk.minFreeMegabytes)} MB.`],
    ['Turned away today', `${count(busyToday.site)} for a busy site, ${count(busyToday.address)} for a busy network, ${count(busyToday.lobbies)} for too many games with friends.`],
    ['Games today', counts(games.today)],
    ['Last 7 days', counts(games.last7Days)],
    ['Last 30 days', counts(games.last30Days)],
    ['By rules, 30 days', tally(games.last30Days.byRules)],
    ['By group, 30 days', tally(games.last30Days.byGroup)],
    ['Visitors today', `${count(play.visitorsToday)} played a game.`],
    [
      'Data kept',
      `Games keep their full record for ${count(data.keepDays)} days, at most ${count(data.keepGames)} of them: ${count(data.fullRecord)} have it, ${count(data.rowsOnly)} are kept as rows only. Database ${bytes(data.databaseBytes)}, bundles ${bytes(data.bundleBytes)}.${
        data.oldestGameAt === null ? '' : ` The oldest full record is from ${timeOf(data.oldestGameAt, serverTime)} (${ago(data.oldestGameAt, serverTime)}).`
      }`,
    ],
  ];
  return (
    <section className="admin-section" aria-labelledby="admin-play-title">
      <h2 id="admin-play-title">Play site</h2>
      <Facts facts={facts} />
    </section>
  );
}
