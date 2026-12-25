// Counts made while a game's events and positions stream past, for games.csv, rounds.csv,
// players.csv and player_rounds.csv. Each count follows the 2023 cleaning script
// (river-commons/analysis/build_clean_data.py) where the 2023 files have the column.
import type { GameEvent, PositionRow } from '@river/engine';
import { in2023File } from './rows.js';

/** Positions are sampled 10 times a second. */
export const SAMPLE_SECONDS = 0.1;

export interface PlayerRoundTally {
  /** Key presses in the 2023-format file: presses that set or queued a direction. */
  keyPresses: number;
  eaten: number;
  cleaned: number;
  /** When the player went out in this round (t), if they did. */
  deathT: number | null;
  /** The last move, eat or clean in this round (t). */
  lastActionT: number | null;
  /** Seconds of play this person was alive but not connected. */
  awaySeconds: number;
}

export interface RoundTally {
  round: number;
  /** round_start was logged: the countdown ended and play began. */
  played: boolean;
  /** round_end: why and when (t). null when the game stopped first. */
  end: { reason: string; t: number } | null;
  /** The latest t seen in play, for a round that never ended. */
  lastT: number;
  trashAppeared: number;
  trashCleaned: number;
  orangesAppeared: number;
  orangesEaten: number;
  /** Players who went out in this round. */
  died: Set<string>;
  players: Map<string, PlayerRoundTally>;
}

export class GameTally {
  readonly rounds = new Map<number, RoundTally>();

  constructor(
    private readonly playerIds: readonly string[],
    /** People: away time is counted for them only (computer players are never away). */
    private readonly humans: ReadonlySet<string>,
  ) {}

  addEvent(e: GameEvent): void {
    const round = this.round(e.round);
    if (e.t >= 0 && e.event !== 'round_end' && e.event !== 'game_end') round.lastT = Math.max(round.lastT, e.t);
    switch (e.event) {
      case 'round_start':
        round.played = true;
        return;
      case 'round_end':
        round.end = { reason: String(e.value), t: e.t };
        return;
      case 'trash_appears':
        round.trashAppeared += 1;
        return;
      case 'orange_appears':
        round.orangesAppeared += 1;
        return;
    }
    const player = round.players.get(e.player_id);
    if (!player) return;
    switch (e.event) {
      case 'eat':
        round.orangesEaten += 1;
        player.eaten += 1;
        break;
      case 'clean':
        round.trashCleaned += 1;
        player.cleaned += 1;
        break;
      case 'death':
        round.died.add(e.player_id);
        player.deathT ??= e.t;
        break;
      case 'move':
        if (in2023File(e)) player.keyPresses += 1;
        break;
    }
    if ((e.event === 'move' && in2023File(e)) || e.event === 'eat' || e.event === 'clean') player.lastActionT = e.t;
  }

  addPosition(p: PositionRow): void {
    const round = this.round(p.round);
    if (p.t >= 0) round.lastT = Math.max(round.lastT, p.t);
    if (p.t < 0 || p.connected || !p.alive || !this.humans.has(p.player_id)) return;
    const player = round.players.get(p.player_id);
    if (player) player.awaySeconds += SAMPLE_SECONDS;
  }

  /** Rounds in order, only those that began. */
  playedRounds(): RoundTally[] {
    return [...this.rounds.values()].filter((r) => r.played).sort((a, b) => a.round - b.round);
  }

  private round(n: number): RoundTally {
    let round = this.rounds.get(n);
    if (!round) {
      round = {
        round: n,
        played: false,
        end: null,
        lastT: 0,
        trashAppeared: 0,
        trashCleaned: 0,
        orangesAppeared: 0,
        orangesEaten: 0,
        died: new Set(),
        players: new Map(this.playerIds.map((id) => [id, emptyPlayer()])),
      };
      this.rounds.set(n, round);
    }
    return round;
  }
}

/** Seconds of play in a round: to its end, or to the last thing seen when the game stopped first. */
export function playSeconds(round: RoundTally): number {
  return round.end ? round.end.t : round.lastT;
}

function emptyPlayer(): PlayerRoundTally {
  return { keyPresses: 0, eaten: 0, cleaned: 0, deathT: null, lastActionT: null, awaySeconds: 0 };
}
