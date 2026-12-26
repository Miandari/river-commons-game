// The play site's card on its admin overview (docs/PLAY.md section 6): running games against the
// limits, open lobbies, the guard that refuses new games now, games that are over by day, mode,
// rules and group (by the day each started), visitors today, and the data kept. Never a name, an
// address or an open lobby's code.
import { PLAY_STUDY_ID, type AdminPlayCounts, type AdminPlaySite } from '@river/shared';
import { databaseBytes } from '../../archive/disk.js';
import type { ServerDeps } from '../../deps.js';
import type { PlayService } from '../../play/service.js';
import { utcDay } from '../../play/tables.js';

const DAY_MS = 86_400_000;

export class AdminPlayData {
  private readonly stmts;

  constructor(
    private readonly deps: ServerDeps,
    private readonly service: () => PlayService | null,
  ) {
    const { sqlite } = deps.db;
    this.stmts = {
      daily: sqlite.prepare<[string], { games: number; solo: number; friends: number; abandoned: number; left: number }>(`
        SELECT COALESCE(SUM(games), 0) AS games, COALESCE(SUM(solo), 0) AS solo, COALESCE(SUM(friends), 0) AS friends,
          COALESCE(SUM(abandoned), 0) AS abandoned, COALESCE(SUM("left"), 0) AS "left"
        FROM play_daily WHERE day >= ?`),
      byRules: sqlite.prepare<[number], { key: string; n: number }>(`
        SELECT p.rules AS key, COUNT(*) AS n FROM play_games p JOIN games g ON g.id = p.game_id WHERE g.created_at >= ? AND g.status != 'running' GROUP BY p.rules`),
      byGroup: sqlite.prepare<[number], { key: string; n: number }>(`
        SELECT COALESCE(p.preset, p.fill, 'none') AS key, COUNT(*) AS n FROM play_games p JOIN games g ON g.id = p.game_id WHERE g.created_at >= ? AND g.status != 'running' GROUP BY key`),
      visitors: sqlite.prepare<[number], number>(`
        SELECT COUNT(DISTINCT s.visitor_id) FROM play_seats s JOIN games g ON g.id = s.game_id WHERE g.created_at >= ? AND s.visitor_id IS NOT NULL`).pluck(),
      kept: sqlite.prepare<[string], { full: number; pruned: number; oldest: number | null }>(`
        SELECT COALESCE(SUM(p.pruned_at IS NULL), 0) AS full, COALESCE(SUM(p.pruned_at IS NOT NULL), 0) AS pruned,
          MIN(CASE WHEN p.pruned_at IS NULL THEN g.created_at END) AS oldest
        FROM games g LEFT JOIN play_games p ON p.game_id = g.id WHERE g.study_id = ?`),
      bundles: sqlite.prepare<[], number>('SELECT COALESCE(SUM(bytes), 0) FROM archives').pluck(),
    };
  }

  /** The card, or null on a server that is not the play site. */
  async card(): Promise<AdminPlaySite | null> {
    const service = this.service();
    if (!service) return null;
    const play = service.file;
    const { deps } = this;
    const now = deps.now();
    const facts = service.facts(now);
    const paused = deps.sessions.isPaused(PLAY_STUDY_ID);
    const today = Date.parse(`${utcDay(now)}T00:00:00Z`);
    const kept = this.stmts.kept.get(PLAY_STUDY_ID)!;
    const limits = play.limits;
    return {
      accepting: facts.accepting,
      paused,
      running: { withPeople: facts.running.withPeople, all: facts.running.all, limitWithPeople: limits.games, limitAll: limits.allGames },
      lobbies: { open: facts.lobbies, limit: limits.lobbies },
      refusing: !facts.accepting ? 'restarting' : paused ? 'paused' : facts.refusing,
      loopDelay: { p99Ms: facts.loopDelayMs, limitMs: limits.loopDelayMs },
      disk: { freeMegabytes: facts.freeMegabytes, minFreeMegabytes: limits.minFreeMegabytes },
      busyToday: facts.busyToday,
      games: { today: this.counts(today), last7Days: this.counts(today - 6 * DAY_MS), last30Days: this.counts(today - 29 * DAY_MS) },
      visitorsToday: this.stmts.visitors.get(today)!,
      data: {
        keepDays: play.data.keepDays,
        keepGames: play.data.keepGames,
        fullRecord: kept.full,
        rowsOnly: kept.pruned,
        databaseBytes: await databaseBytes(deps.db.sqlite.name),
        bundleBytes: this.stmts.bundles.get()!,
        oldestGameAt: kept.oldest,
      },
    };
  }

  private counts(from: number): AdminPlayCounts {
    const daily = this.stmts.daily.get(utcDay(from))!;
    const group = (rows: { key: string; n: number }[]) => Object.fromEntries(rows.map((r) => [r.key, r.n]));
    return { ...daily, byRules: group(this.stmts.byRules.all(from)), byGroup: group(this.stmts.byGroup.all(from)) };
  }
}
