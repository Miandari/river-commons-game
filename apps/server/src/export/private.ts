// The private files: the only export files with the platforms' ids. private/id_map.csv links each
// platform id to our session and player ids; private/prolific_bonus.csv is ready to paste into
// Prolific's bulk bonus payment (one "submission id,amount" line each, no header).
import type { PROLIFIC_PARAMS } from '@river/shared';
import type { Cell } from './csv.js';
import { bonus, money, type TalliedGame } from './games.js';
import type { SessionRow } from './source.js';

/** Prolific's submission id is the SESSION_ID in the study link. */
const SUBMISSION_PARAM: (typeof PROLIFIC_PARAMS)[number] = 'SESSION_ID';

export function idMapColumns(sessions: readonly SessionRow[]): string[] {
  // In the order the platform names them (Prolific: STUDY_ID, then SESSION_ID).
  const extra = [...new Set(sessions.flatMap((s) => Object.keys(s.platformIds)))];
  return ['session_id', 'player_id', 'game_id', 'platform', 'participant_id', ...extra];
}

export function idMapCells(s: SessionRow, columns: readonly string[]): Cell[] {
  const extra = columns.slice(5).map((key) => s.platformIds[key] ?? null);
  return [s.id, s.playerId, s.gameId, s.platform, s.participantId, ...extra];
}

/** The columns of private/bonus_detail.csv: each bonus line with the game it is for, so batches can be told apart. */
export const BONUS_DETAIL_COLUMNS = ['session_id', 'player_id', 'game_id', 'game_ended_at', 'submission_id', 'amount'] as const;

export interface BonusRow {
  sessionId: string;
  playerId: string;
  gameId: string;
  /** ms since 1970; null for a game without an end time. */
  gameEndedAt: number | null;
  /** Prolific's submission id; null on other platforms. */
  submissionId: string | null;
  amount: number;
}

export interface BonusOptions {
  /** The bonus per point for a session: the rate of the study version it saw. */
  rate: (sessionId: string) => number;
  /** Only games that ended after this time (ms since 1970), for paying in batches. */
  endedAfter?: number;
}

/**
 * One row per person with points to pay: everyone seated in a game whose result is known (ended,
 * or stopped by the server with a summary), whatever their outcome. Amounts of 0 are left out, as
 * Prolific refuses them. Every export lists every such game: a batch paid before is left out with
 * `endedAfter`.
 */
export function bonusRows(games: readonly TalliedGame[], sessions: ReadonlyMap<string, SessionRow>, options: BonusOptions): BonusRow[] {
  const rows: BonusRow[] = [];
  for (const { game, players } of games) {
    if (options.endedAfter !== undefined && !(game.endedAt !== null && game.endedAt > options.endedAfter)) continue;
    const totals = new Map(game.summary?.players.map((p) => [p.id, p.total]) ?? []);
    for (const p of players) {
      if (!p.sessionId) continue;
      const session = sessions.get(p.sessionId);
      const amount = bonus(totals.get(p.playerId) ?? p.total, options.rate(p.sessionId));
      if (amount === null || amount <= 0) continue;
      const submission = session?.platform === 'prolific' ? (session.platformIds[SUBMISSION_PARAM] ?? null) : null;
      rows.push({ sessionId: p.sessionId, playerId: p.playerId, gameId: game.id, gameEndedAt: game.endedAt, submissionId: submission, amount });
    }
  }
  return rows;
}

/** private/prolific_bonus.csv: "submission id,amount" lines, ready to paste into Prolific's bulk bonus payment. */
export function prolificBonusLines(rows: readonly BonusRow[]): string[] {
  return rows.filter((r) => r.submissionId).map((r) => `${r.submissionId},${money(r.amount)}\n`);
}

export function bonusDetailCells(r: BonusRow): Cell[] {
  return [r.sessionId, r.playerId, r.gameId, r.gameEndedAt === null ? null : new Date(r.gameEndedAt).toISOString(), r.submissionId, money(r.amount)];
}
