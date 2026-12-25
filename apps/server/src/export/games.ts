// games.csv, rounds.csv, players.csv and player_rounds.csv: one row per game, per round, per
// player and per player in each round. The first columns of each are the river-commons
// games.csv and players.csv columns that apply, with the same meanings; ours follow.
import type { Outcome } from '@river/shared';
import { isoTime, seconds, decimal, type Cell } from './csv.js';
import { roundGameId } from './rows.js';
import type { GameRow, PlayerRow } from './source.js';
import { playSeconds, type GameTally, type PlayerRoundTally, type RoundTally } from './stats.js';

const RIVER_GAME_COLUMNS = [
  'game_id', 'cohort', 'date', 'n_players', 'duration_s', 'trash_appeared', 'trash_cleaned', 'oranges_appeared',
  'oranges_eaten', 'deaths', 'players_with_gaps', 'usable', 'note',
] as const;
const RIVER_PLAYER_COLUMNS = ['player_id', 'game_id', 'cohort', 'key_presses', 'oranges_eaten', 'trash_cleaned', 'death_s', 'last_action_s', 'log_complete'] as const;

export const GAME_COLUMNS = [
  ...RIVER_GAME_COLUMNS, 'study_id', 'condition_id', 'status', 'end_reason', 'rounds', 'rounds_played', 'humans', 'bots', 'seed',
  'settings_hash', 'code_version', 'room_id', 'created_at', 'ended_at', 'interrupt_reason',
] as const;
export const ROUND_COLUMNS = [...RIVER_GAME_COLUMNS, 'game', 'round', 'end_reason', 'condition_id'] as const;
export const PLAYER_COLUMNS = [
  ...RIVER_PLAYER_COLUMNS, 'seat', 'letter', 'is_bot', 'policy', 'session_id', 'condition_id', 'outcome', 'score', 'total', 'bonus',
  'alive_at_end', 'death_round', 'deaths', 'last_action_round', 'away_s',
] as const;
export const PLAYER_ROUND_COLUMNS = [...RIVER_PLAYER_COLUMNS, 'game', 'round', 'seat', 'is_bot', 'score', 'away_s'] as const;

/** One finished game with everything counted from its rows. */
export interface TalliedGame {
  game: GameRow;
  players: PlayerRow[];
  tally: GameTally;
}

export interface GameTableContext {
  studyId: string;
  /** The bonus per point of a session: that of the study version it saw. */
  rate: (sessionId: string) => number;
  /** Each session's outcome, by session id. */
  outcomes: ReadonlyMap<string, Outcome | null>;
}

export function gameCells({ game, players, tally }: TalliedGame, studyId: string): Cell[] {
  const rounds = tally.playedRounds();
  const sum = (count: (r: RoundTally) => number) => rounds.reduce((n, r) => n + count(r), 0);
  const humans = new Set(players.filter((p) => !p.isBot).map((p) => p.playerId));
  const away = new Set(rounds.flatMap((r) => [...r.players].filter(([id, p]) => humans.has(id) && p.awaySeconds > 0).map(([id]) => id)));
  const died = new Set(rounds.flatMap((r) => [...r.died]));
  const ended = game.status === 'ended';
  return [
    game.id,
    studyId,
    dateOf(game.createdAt),
    players.length,
    seconds(sum(playSeconds)),
    sum((r) => r.trashAppeared),
    sum((r) => r.trashCleaned),
    sum((r) => r.orangesAppeared),
    sum((r) => r.orangesEaten),
    game.settings.starvation.enabled ? died.size : null,
    away.size,
    ended,
    note(ended, away.size, 'game'),
    game.studyId,
    game.conditionId,
    game.status,
    game.endReason,
    game.settings.rounds.count,
    rounds.length,
    game.humans,
    game.bots,
    game.seed,
    game.settingsHash,
    game.codeVersion,
    game.roomId,
    isoTime(game.createdAt),
    isoTime(game.endedAt),
    game.interruptReason,
  ];
}

export function roundCells({ game, players, tally }: TalliedGame, studyId: string): Cell[][] {
  const humans = new Set(players.filter((p) => !p.isBot).map((p) => p.playerId));
  return tally.playedRounds().map((r) => {
    const away = [...r.players].filter(([id, p]) => humans.has(id) && p.awaySeconds > 0).length;
    const complete = r.end !== null;
    return [
      roundGameId(game.id, r.round, game.settings.rounds.count),
      studyId,
      dateOf(game.createdAt),
      players.length,
      seconds(playSeconds(r)),
      r.trashAppeared,
      r.trashCleaned,
      r.orangesAppeared,
      r.orangesEaten,
      game.settings.starvation.enabled ? r.died.size : null,
      away,
      complete,
      note(complete, away, 'round'),
      game.id,
      r.round,
      r.end?.reason ?? null,
      game.conditionId,
    ];
  });
}

export function playerCells({ game, players, tally }: TalliedGame, context: GameTableContext): Cell[][] {
  const rounds = tally.playedRounds();
  const summary = new Map(game.summary?.players.map((p) => [p.id, p]) ?? []);
  return players.map((p) => {
    const perRound = rounds.map((r) => ({ round: r.round, tally: r.players.get(p.playerId)! }));
    const sum = (count: (t: PlayerRoundTally) => number) => perRound.reduce((n, r) => n + count(r.tally), 0);
    const firstDeath = perRound.find((r) => r.tally.deathT !== null);
    const lastAction = perRound.findLast((r) => r.tally.lastActionT !== null);
    // A game stopped by the server keeps its summary on the game only.
    const result = summary.get(p.playerId);
    const total = result?.total ?? p.total;
    return [
      p.playerId,
      game.id,
      context.studyId,
      sum((t) => t.keyPresses),
      sum((t) => t.eaten),
      sum((t) => t.cleaned),
      seconds(firstDeath?.tally.deathT),
      seconds(lastAction?.tally.lastActionT),
      game.status === 'ended',
      p.seat,
      p.letter,
      p.isBot,
      p.policy,
      p.sessionId,
      game.conditionId,
      p.sessionId ? context.outcomes.get(p.sessionId) ?? null : null,
      result?.score ?? p.score,
      total,
      p.isBot || !p.sessionId ? null : money(bonus(total, context.rate(p.sessionId))),
      result?.alive ?? p.aliveAtEnd,
      firstDeath?.round ?? null,
      perRound.filter((r) => r.tally.deathT !== null).length,
      lastAction?.round ?? null,
      p.isBot ? null : decimal(sum((t) => t.awaySeconds), 1),
    ];
  });
}

export function playerRoundCells({ game, players, tally }: TalliedGame, studyId: string): Cell[][] {
  const summary = new Map(game.summary?.players.map((p) => [p.id, p]) ?? []);
  return tally.playedRounds().flatMap((r) =>
    players.map((p) => {
      const t = r.players.get(p.playerId)!;
      return [
        p.playerId,
        roundGameId(game.id, r.round, game.settings.rounds.count),
        studyId,
        t.keyPresses,
        t.eaten,
        t.cleaned,
        seconds(t.deathT),
        seconds(t.lastActionT),
        r.end !== null,
        game.id,
        r.round,
        p.seat,
        p.isBot,
        summary.get(p.playerId)?.rounds[r.round - 1]?.score ?? null,
        p.isBot ? null : decimal(t.awaySeconds, 1),
      ];
    }),
  );
}

/** The bonus in the study's currency, never below 0, rounded to a cent; null when the points are unknown. */
export function bonus(total: number | null, perPoint: number): number | null {
  if (total === null) return null;
  return Math.max(0, Math.round(total * perPoint * 100) / 100);
}

export function money(amount: number | null): string {
  return amount === null ? '' : amount.toFixed(2);
}

function dateOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function note(complete: boolean, away: number, what: 'game' | 'round'): string {
  const parts: string[] = [];
  if (!complete) parts.push(`the server stopped the ${what} before its end`);
  if (away > 0) parts.push(`${away} ${away === 1 ? 'person was' : 'people were'} away for part of the ${what}`);
  return parts.join('; ');
}
