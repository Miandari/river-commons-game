// The module interface (SPEC 4.6). A module is a set of rules a setting switches on. It keeps
// its own plain-data state in GameState.modules[id] and joins the tick through these hooks.
// Hooks are written as methods so a module can type its own state.
import type { TickContext } from '../rules.js';
import type { Settings } from '../settings/index.js';
import type { GameState, Item, PlayerState, PressInput } from '../types.js';

export interface EngineModule<S = unknown> {
  readonly id: string;
  /** Whether this game uses the module. */
  enabled(settings: Settings): boolean;
  /** The module's state at createGame, before round 1 is set up. */
  init(state: GameState): S;

  /** Input kinds this module handles (step 2 of the tick). */
  readonly presses?: readonly PressInput['kind'][];

  /** Round setup: after the field is cleared and the players are placed, before the `initial` items. */
  onRoundStart?(ctx: TickContext, data: S): void;
  /** Step 2: one press of a kind listed in `presses`, in arrival order. */
  onPress?(ctx: TickContext, data: S, input: PressInput, player: PlayerState): void;
  /** Step 3, once before anyone moves. */
  beforeMove?(ctx: TickContext, data: S): void;
  /** True while the module keeps a player from moving (shown to everyone as frozen). */
  holds?(state: GameState, data: S, player: PlayerState): boolean;
  /** Step 4, after each item a player takes. */
  afterTouch?(ctx: TickContext, data: S, player: PlayerState, item: Item): void;
  /** Step 5, once per play tick after touches. */
  onTick?(ctx: TickContext, data: S): void;
  /** When a round ends, before the break or the end of the game. */
  onRoundEnd?(ctx: TickContext, data: S): void;

  /** Fields added to every player in the public view (keep the names distinct across modules). */
  publicFields?(state: GameState, data: S, player: PlayerState): Record<string, unknown>;
  /** Fields added to one seat's private view: only what that seat may see. */
  privateFields?(state: GameState, data: S, viewer: PlayerState): Record<string, unknown>;
}
