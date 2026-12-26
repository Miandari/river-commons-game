// @river/engine: the rules of River Commons. Plain TypeScript, browser-safe: no I/O, no timers,
// no Math.random, no Date. Node-only loading of config files is in './node.ts'.

export type {
  BotConfig,
  BotSeatState,
  ControlInput,
  ControlKind,
  DirInput,
  Direction,
  EndReason,
  EventName,
  GameEvent,
  GameState,
  Input,
  Item,
  MoveWorld,
  Phase,
  PlayerState,
  PositionRow,
  PressInput,
  PunishInput,
  RoundStats,
  SeatSpec,
  StepResult,
  Timing,
} from './types.js';
export { CONTROL_KINDS, DIRECTIONS } from './types.js';

export {
  BOT_WAIT_STYLES,
  BotParamsSchema,
  BotSeatSchema,
  checkSettings,
  DEFAULT_SETTINGS,
  expandSettings,
  settingsHash,
  SettingsSchema,
  withSetting,
  type BotSeatSettings,
  type BotWaitStyle,
  type Checked,
  type GrowthRule,
  type Settings,
  type SettingsInput,
} from './settings/index.js';
export { describeIssues, formatPath, ValidationError, type DescribeOptions } from './settings/problems.js';
export { closestMatch, describeValue, listOr } from './util/words.js';

export {
  buildLayout,
  cellIndex,
  cellX,
  cellY,
  checkMap,
  MapSchema,
  parseMap,
  regionAt,
  type ItemKind,
  type Layout,
  type MapDef,
  type MapInput,
  type Rect,
  type RegionLayout,
} from './map/index.js';

export { checkReferences } from './references.js';
export { createGame, seatsFor, type CreateOptions } from './game.js';
export { step } from './step.js';
export { playToEnd, summarize, type GameSummary, type PlayerSummary, type PlayOptions } from './run.js';
export { countedTrash } from './spawning.js';

export {
  eventsVisibleTo,
  observe,
  playerAt,
  privateView,
  publicView,
  type Observation,
  type OwnMover,
  type PrivateView,
  type PublicItem,
  type PublicPlayer,
  type PublicView,
  type SeatNumbers,
} from './views.js';

export { isFree, movementWorld, type Body, type MovementSettings, type Mover } from './movement.js';
export { predictTick, type PredictedTick } from './predict.js';

export { MODULES, type EngineModule, type PunishmentPrivateFields } from './modules/index.js';
export { revivesEachRound, type TickContext } from './rules.js';

export {
  botPolicyByLetter,
  getBotPolicy,
  listBotPolicies,
  registerBotPolicy,
  type BotDecision,
  type BotMove,
  type BotPolicy,
  type BotSetup,
  type BotTurn,
} from './bots/index.js';
export { botInputs, steer } from './bots/run.js';
export { chase, countItems, growthLimit, inRiver, nearestRegion, playersInRiver, regionCentre, waitPoint, type Point } from './bots/helpers.js';

export { rngHandle, seedStream, STREAMS, type Rng, type RngState } from './rng.js';
export { canonicalJson, type DeepReadonly } from './util/canonical.js';
export { sha256Hex } from './util/sha256.js';
