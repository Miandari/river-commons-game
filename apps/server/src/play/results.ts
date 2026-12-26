// A play game's result (PlayResult), from the database: the games and players rows, what the play
// tables say about it (its mode, rules and each computer player's kind), how long the oranges
// could not grow (from its events, while it keeps its full record), and, while the server still
// holds them, the names typed in its lobby. After a restart the names are gone.
import type { PlayFile, PlayEndReason, PlayResult } from '@river/shared';
import type { Db } from '../db/index.js';
import type { PlayTables } from './tables.js';

export interface ResultInput {
  db: Db;
  tables: PlayTables;
  play: PlayFile;
  gameId: string;
  /** Names by seat, as they were at Start; null after a restart. */
  names?: ReadonlyMap<number, string | null> | null;
  /** The seat of the browser it is for. */
  you?: number | null;
}

/** The result of a play game that is over, or null when the game is still running or unknown. */
export function playResult({ db, tables, play, gameId, names = null, you = null }: ResultInput): PlayResult | null {
  const game = db.games.get(gameId);
  const meta = tables.game(gameId);
  if (!game || !meta || game.status === 'running') return null;
  const kinds = new Map(tables.seats(gameId).map((s) => [s.seat, s.kind]));
  const players = db.games.players(gameId).map((p) => {
    const summary = game.summary?.players.find((s) => s.seat === p.seat);
    const out = summary?.rounds.find((r) => r.out !== null)?.out ?? null;
    const kind = p.isBot ? kinds.get(p.seat) : null;
    const known = kind ? play.kinds[kind] : undefined;
    return {
      seat: p.seat,
      letter: p.letter,
      name: p.isBot ? null : (names?.get(p.seat) ?? null),
      computer: p.isBot ? { label: known?.label ?? kind ?? 'Computer player', about: known?.about ?? '' } : null,
      eaten: summary?.eaten ?? p.eaten ?? 0,
      cleaned: summary?.cleaned ?? p.cleaned ?? 0,
      score: summary?.score ?? p.score ?? 0,
      outAt: out ? Math.round(out.t) : null,
    };
  });
  const endReason: PlayEndReason = game.status === 'ended' ? (game.endReason === 'all_out' ? 'all_out' : 'time') : (meta.endedEarly ?? 'interrupted');
  const { durationSeconds, countdownSeconds } = game.settings.rounds;
  let secondsPlayed = durationSeconds;
  if (endReason === 'all_out') secondsPlayed = Math.max(0, ...players.map((p) => p.outAt ?? 0));
  else if (endReason !== 'time') secondsPlayed = Math.round(Math.min(durationSeconds, Math.max(0, ((game.endedAt ?? game.createdAt) - game.createdAt) / 1000 - countdownSeconds)));
  // Each skipped spawn stands for one wait between spawns, on average the middle of the interval.
  const { min, max } = game.settings.oranges.interval;
  const growthStoppedSeconds = meta.prunedAt !== null ? null : Math.min(secondsPlayed, Math.round((tables.growthSkips(gameId) * (min + max)) / 2));
  return {
    gameId,
    mode: meta.mode,
    rules: meta.rules,
    endReason,
    secondsPlayed,
    you,
    players,
    totals: { eaten: players.reduce((n, p) => n + p.eaten, 0), cleaned: players.reduce((n, p) => n + p.cleaned, 0) },
    growthStoppedSeconds,
  };
}
