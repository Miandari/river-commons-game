// A game run by the engine in the browser: the practice round, instruction demos and the dev
// harness. It steps at the game's tick rate as frames are drawn, with the bots, and draws
// everyone between the last two ticks so motion is smooth at any display rate.
import {
  botInputs,
  privateView,
  publicView,
  step,
  type GameEvent,
  type GameState,
  type Input,
  type PrivateView,
  type PublicView,
} from '@river/engine';
import { copyPlayer, playerSlot, type FieldEffect, type FieldFrame, type FieldSource } from '../field/frame.js';
import type { KeyAction } from './input.js';

export interface LocalGameOptions {
  /** Makes the game; called again when it loops. */
  create(): GameState;
  /** The seat drawn as You, whose key presses `press` sends, or null. */
  you: number | null;
  /** Scripted inputs for the step taken at the game's current tick (demo timelines). */
  scripted?(state: GameState): Input[];
  /** Start again from a fresh game after this many ticks (demos loop). */
  loopTicks?: number;
  /** After every step, with its events. */
  onStep?(state: GameState, events: readonly GameEvent[]): void;
  /** Draw how far the punish key reaches around this seat (the instruction demo). */
  reach?: { seat: number; radius: number };
}

/** A frame may catch up at most this much time; a longer pause is not played back. */
const MAX_CATCH_UP_MS = 100;

export class LocalGame implements FieldSource {
  state: GameState;
  /** What everyone may see, as of the last step. */
  view: PublicView;
  private readonly tickMs: number;
  private readonly prevX: number[] = [];
  private readonly prevY: number[] = [];
  private readonly queued: Input[] = [];
  private readonly effects: FieldEffect[] = [];
  private accumulator = 0;
  private last: number | null = null;
  private seq = 0;
  private stopped = false;
  private listeners = new Set<() => void>();

  constructor(private readonly options: LocalGameOptions) {
    this.state = options.create();
    this.view = publicView(this.state);
    this.tickMs = 1000 / this.state.settings.tickRate;
    this.rememberPositions(true);
  }

  /** The own seat's private view, as of the last step. */
  get own(): PrivateView | null {
    return this.options.you === null ? null : privateView(this.state, this.options.you);
  }

  /** How many key presses the own seat has made. */
  get presses(): number {
    return this.seq;
  }

  /** A key press by the own seat, applied at the next tick. */
  press(action: KeyAction): void {
    const seat = this.options.you;
    if (seat === null || this.stopped) return;
    this.seq += 1;
    this.queued.push(action.kind === 'dir' ? { seat, kind: 'dir', dir: action.dir, seq: this.seq } : { seat, kind: 'punish', seq: this.seq });
  }

  /** Stops stepping (the game was ended early); the field stays as it is. */
  stop(): void {
    this.stopped = true;
  }

  /** Called after every step. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  fill(now: number, frame: FieldFrame): void {
    const elapsed = this.last === null ? 0 : Math.min(MAX_CATCH_UP_MS, now - this.last);
    this.last = now;
    if (!this.stopped && this.state.phase !== 'ended') {
      this.accumulator += elapsed;
      while (this.accumulator >= this.tickMs) {
        this.accumulator -= this.tickMs;
        this.advance();
      }
    }
    const alpha = this.stopped || this.state.phase === 'ended' ? 1 : this.accumulator / this.tickMs;
    const players = this.view.players;
    const jump = this.state.world.step * 2;
    frame.playerCount = players.length;
    frame.you = this.options.you;
    frame.reach = this.options.reach ?? null;
    for (let i = 0; i < players.length; i++) {
      const p = players[i]!;
      const slot = playerSlot(frame, i);
      copyPlayer(slot, p);
      const px = this.prevX[i]!;
      const py = this.prevY[i]!;
      if (Math.abs(p.x - px) + Math.abs(p.y - py) <= jump) {
        slot.x = px + (p.x - px) * alpha;
        slot.y = py + (p.y - py) * alpha;
      }
    }
    frame.items = this.view.items;
  }

  takeEffects(out: FieldEffect[]): void {
    for (const e of this.effects) out.push(e);
    this.effects.length = 0;
  }

  // ---------------------------------------------------------------- inside

  private advance(): void {
    const { options } = this;
    if (options.loopTicks !== undefined && this.state.tick >= options.loopTicks) {
      this.state = options.create();
      this.view = publicView(this.state);
      this.rememberPositions(true);
    }
    this.rememberPositions(false);
    const inputs = this.queued.splice(0);
    if (options.scripted) inputs.push(...options.scripted(this.state));
    inputs.push(...botInputs(this.state));
    const { events } = step(this.state, inputs);
    this.view = publicView(this.state);
    for (const e of events) this.noteEffect(e);
    options.onStep?.(this.state, events);
    for (const listener of this.listeners) listener();
  }

  private noteEffect(e: GameEvent): void {
    if ((e.event === 'eat' || e.event === 'clean') && e.extra) {
      const { item, x, y } = e.extra as { item: number; x: number; y: number };
      this.effects.push({ kind: e.event, item, x, y });
    } else if (e.event === 'punish' && e.extra) {
      this.effects.push({ kind: 'punish', target: Number(e.extra['target']), by: e.seat });
    }
  }

  /** Keeps where everyone is now, to draw the next tick's movement from. */
  private rememberPositions(reset: boolean): void {
    const players = this.view.players;
    this.prevX.length = players.length;
    this.prevY.length = players.length;
    for (let i = 0; i < players.length; i++) {
      this.prevX[i] = players[i]!.x;
      this.prevY[i] = players[i]!.y;
    }
    if (reset) this.accumulator = 0;
  }
}
