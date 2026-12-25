// The game state and everything step() reads and writes. All plain data: it can be cloned
// with structuredClone, sent as JSON and snapshotted.
import type { ItemKind, Layout, MapDef, Rect } from './map/index.js';
import type { RngState } from './rng.js';
import type { Settings } from './settings/index.js';

export type Direction = 'up' | 'down' | 'left' | 'right';
export const DIRECTIONS: readonly Direction[] = ['up', 'down', 'left', 'right'];

export type Phase = 'countdown' | 'playing' | 'break' | 'ended';
export type EndReason = 'time' | 'all_out';

// ---------------------------------------------------------------- inputs

/** A direction key press. */
export interface DirInput {
  seat: number;
  kind: 'dir';
  dir: Direction;
  seq: number;
}

/** A key press handled by a module (step 2 of the tick). */
export interface PunishInput {
  seat: number;
  kind: 'punish';
  seq: number;
}
export type PressInput = PunishInput;

export type ControlKind = 'join' | 'leave' | 'disconnect' | 'reconnect' | 'tab_hidden' | 'tab_visible';
export const CONTROL_KINDS: readonly ControlKind[] = ['join', 'leave', 'disconnect', 'reconnect', 'tab_hidden', 'tab_visible'];

/** A connection change reported by the server, logged through the same event stream. */
export interface ControlInput {
  seat: number;
  kind: 'control';
  control: ControlKind;
  /** Anything the server wants logged with it (close code, reason). */
  extra?: Record<string, unknown>;
}

export type Input = DirInput | PressInput | ControlInput;

// ---------------------------------------------------------------- seats

export interface BotConfig {
  policy: string;
  /** With starvation on: go and eat whenever own health is under this. */
  hungerBelow?: number;
  params?: Record<string, number | string | boolean>;
}

export interface SeatSpec {
  /** 1-based seat number. */
  seat: number;
  /** Present for computer players. */
  bot?: BotConfig;
  /** Whether a connection is open at the start. Default: true for bots, false for people (send 'join'). */
  connected?: boolean;
}

// ---------------------------------------------------------------- state

export interface Item {
  id: number;
  kind: ItemKind;
  /** Whole-number cell coordinates (the item's centre). */
  x: number;
  y: number;
  cell: number;
}

export interface RoundStats {
  score: number;
  eaten: number;
  cleaned: number;
  /** When the player went out in this round, if they did. */
  out: { tick: number; t: number } | null;
}

export interface PlayerState {
  seat: number;
  /** `<game_id>-p<seat>` */
  id: string;
  /** A, B, C... in seat order: the letter on the character and in the score list. */
  letter: string;
  isBot: boolean;
  x: number;
  y: number;
  dir: Direction | null;
  queued: Direction | null;
  alive: boolean;
  /** Alive and not hidden while away: takes items, blocks others, starves, can be punished. */
  onField: boolean;
  /** null when starvation is off. */
  health: number | null;
  /** The score shown: this round's, or the running total when rounds.carryScores. */
  score: number;
  /** One entry per round played so far. */
  rounds: RoundStats[];
  connected: boolean;
  tabHidden: boolean;
  /** The highest input seq applied for this seat, for the browser's prediction. */
  lastSeq: number;
}

export interface BotSeatState {
  policy: string;
  config: BotConfig;
  /** The policy's own memory. Plain data only. */
  memory: unknown;
  seq: number;
  /** Where the bot was at its last decision, to notice when it is stuck against someone. */
  lastSeen: { x: number; y: number } | null;
}

/** Tick counts derived from the settings once, at createGame. */
export interface Timing {
  countdown: number;
  play: number;
  break: number;
  /** Ticks per second. */
  second: number;
  /** Ticks between position samples (10 a second). */
  sample: number;
  /** Ticks between bot decisions (5 a second). */
  decide: number;
}

/** The fixed geometry movement works with. */
export interface MoveWorld {
  /** Distance moved in one tick. */
  step: number;
  radius: number;
  /** Half the width of the box the turn test sweeps: 0.375 as in Movement.cs, or less for a smaller player. */
  probeHalf: number;
  bounds: Rect;
  /** Inner walls: circles may not overlap them. */
  walls: Rect[];
  /** Inner walls plus the outer walls just outside bounds, for the 'is the way free' test. */
  solid: Rect[];
  playersBlock: boolean;
}

export interface CellTracker {
  /** Items on each cell, by kind. */
  counts: Record<ItemKind, number[]>;
  /** Per region: the cells that hold no item of the region's kind (a sparse set). */
  free: number[][];
  /** Per cell: its position in its region's free list, -1 when not free. */
  slot: number[];
  /** Per region: the number of items of the region's kind on it. */
  held: number[];
}

export interface GameState {
  gameId: string;
  seed: number;
  settings: Settings;
  map: MapDef;
  layout: Layout;
  world: MoveWorld;
  timing: Timing;
  phase: Phase;
  /** 1-based. */
  round: number;
  /** Ticks since this round was set up. The countdown ends at timing.countdown. */
  tick: number;
  /** The tick at which the current phase ends. */
  phaseEnd: number;
  /** How the last finished round ended. */
  endReason: EndReason | null;
  players: PlayerState[];
  items: Item[];
  nextItemId: number;
  cells: CellTracker;
  /** The tick of the next spawn of each kind in this round. */
  spawnAt: { trash: number; oranges: number };
  rng: Record<string, RngState>;
  /** Each enabled module's own state, by module id. */
  modules: Record<string, unknown>;
  bots: Record<number, BotSeatState>;
  /** Events made by createGame, returned by the first step. */
  pending: GameEvent[];
}

// ---------------------------------------------------------------- output

export type EventName =
  | 'move'
  | 'eat'
  | 'clean'
  | 'orange_appears'
  | 'trash_appears'
  | 'health'
  | 'death'
  | 'game_start'
  | 'round_start'
  | 'round_end'
  | 'game_end'
  | ControlKind
  | 'punish'
  | 'punish_miss'
  | 'freeze_end'
  | 'spawn_skipped';

/** One row of the events table (SPEC 5), plus the seat for convenience. */
export interface GameEvent {
  game_id: string;
  round: number;
  tick: number;
  /** Seconds since the round's play started (negative during the countdown). */
  t: number;
  /** '' for item and game events. */
  player_id: string;
  seat: number | null;
  event: EventName;
  x: number | null;
  y: number | null;
  value: string | number | null;
  extra: Record<string, unknown> | null;
}

/** One row of the positions table (SPEC 5). */
export interface PositionRow {
  game_id: string;
  round: number;
  tick: number;
  t: number;
  player_id: string;
  seat: number;
  x: number;
  y: number;
  dir: Direction | '';
  alive: boolean;
  connected: boolean;
  health: number | null;
}

export interface StepResult {
  events: GameEvent[];
  positions: PositionRow[];
}
