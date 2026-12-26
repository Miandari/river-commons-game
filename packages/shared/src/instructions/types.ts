// Instruction pages and their demo scenes: plain data, made on the server and sent to the browser.
import type { Direction, MapDef, MapInput, SeatSpec, Settings, SettingsInput } from '@river/engine';
import type { QuizQuestion } from '../quiz.js';

/** Every instruction page there can be, in the order they are shown. A page appears only when its rule is on. */
export const PAGE_IDS = ['field', 'moving', 'oranges', 'trash', 'growth', 'others', 'health', 'out', 'punishment', 'game', 'screen', 'pay'] as const;
export type PageId = (typeof PAGE_IDS)[number];

export interface InstructionPage {
  id: PageId;
  title: string;
  /** Paragraphs of short, plain sentences. */
  body: readonly string[];
  /** A small scene that shows the rule, played by the engine in the browser. */
  demo?: DemoScene;
}

export const DEMO_IDS = ['moving', 'eating', 'cleaning', 'growth', 'blocking', 'health', 'out', 'punishment'] as const;
export type DemoId = (typeof DEMO_IDS)[number];

/** What a scene exists to show. Tests check that each scene shows it within one loop. */
export type DemoShows =
  /** The character moves in all four directions. */
  | 'turns'
  | 'eat'
  | 'clean'
  /** Oranges grow, then stop because of the trash in the river. */
  | 'growth_stops'
  /** A player is stopped by another and moves on once the way is clear. */
  | 'blocked'
  /** A player walks through another (movement.playersBlock off). */
  | 'passes'
  /** Health falls, then an orange raises it. */
  | 'refill'
  /** A player's health reaches 0 and they are out while another plays on. */
  | 'out'
  /** A punishment press reaches its target. */
  | 'punish';

/** One scripted key press: applied in the step taken when the demo game's tick is `tick`. */
export interface DemoPress {
  tick: number;
  seat: number;
  key: Direction | 'punish';
}

export interface DemoScene {
  id: DemoId;
  shows: DemoShows;
  /** A small map of its own. */
  map: MapInput;
  /** Deep-merged over the condition's settings (see demoSettings). Lists replace whole. */
  settings: SettingsInput;
  seats: SeatSpec[];
  /** The seat drawn as "You", or null when the scene shows two other players. */
  you: number | null;
  seed: number;
  timeline: DemoPress[];
  /** Ticks to play before starting again from the beginning. */
  loopTicks: number;
}

/** A condition as the generator needs it: expanded settings and the map. */
export interface ConditionRules {
  settings: Settings;
  map: MapDef;
}

/** Study facts the text depends on. */
export interface InstructionOptions {
  /** The smallest and largest group a game can start with (default: group.size both). */
  players?: { min: number; max: number };
  /** Computer players may take empty seats (waiting.onShortfall: fill_bots). */
  botsMayFill?: boolean;
  /**
   * How many of the other players are computer players, when the game's seats say nothing of it
   * (the play site chooses them; research conditions name theirs in bots.seats and leave this out).
   */
  computers?: number;
  pay?: PayText;
  /** Replaces a page's title or body, by page id. */
  overrides?: Partial<Record<PageId, PageOverride>>;
  /** Leave out the demo scenes (faster; for checks that only need the text). */
  demos?: boolean;
}

export interface PayText {
  /** "£3.00", or '' for none. */
  base: string;
  bonusPerPoint: number;
  /** ISO code (GBP, CAD) for the bonus amount. */
  currency: string | null;
}

export interface PageOverride {
  title?: string;
  body?: readonly string[];
}

export interface Instructions {
  pages: InstructionPage[];
  /** The quiz made from the rules, with answers. */
  quiz: QuizQuestion[];
  /** Demos that could not be made for this condition; their pages are shown without one. */
  warnings: string[];
}
