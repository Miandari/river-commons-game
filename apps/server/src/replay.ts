// Plays a stored game again with the rules engine and checks it against the database
// (docs/DATA.md, "Checking a game"): from what the database holds (the frozen settings and map,
// the seed, the seats and computer players, and every logged input: the people's key presses,
// punish presses and connection changes at their ticks) it checks that the replayed events,
// positions and results equal the stored ones exactly, and the settings hash, the code version,
// the 10-a-second position samples and the archive bundle. Used by the replay command
// (src/cli/replay.ts) and by start-up recovery, which saves the results of a game a crash cut
// short from its replay.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  botInputs,
  canonicalJson,
  CONTROL_KINDS,
  createGame,
  settingsHash,
  step,
  summarize,
  type BotConfig,
  type ControlKind,
  type Direction,
  type GameEvent,
  type GameState,
  type GameSummary,
  type Input,
  type MapDef,
  type PositionRow,
  type SeatSpec,
  type Settings,
} from '@river/engine';
import { hasTable, type Sqlite } from './db/index.js';
import { codeVersion } from './version.js';

/** The form of a saved code version: the engine's package version, a plus, a hash of its source. */
const CODE_VERSION = /^\d+\.\d+\.\d+\+[0-9a-f]{8,}$/;
/** Differences listed per kind of row; the rest are counted. */
const SHOWN_DIFFERENCES = 3;

export interface GameCounts {
  orangesAppeared: number;
  trashAppeared: number;
  eaten: number;
  cleaned: number;
  deaths: number;
  punishments: number;
}

export interface GameCheck {
  gameId: string;
  studyId: string;
  conditionId: string;
  status: string;
  /** Every check passed. */
  ok: boolean;
  /** What the database lacks to replay the game; a replay is not tried when anything is. */
  missing: string[];
  /** What the replay had to take for granted, because the database does not say. */
  assumed: string[];
  /** What a reader should know that is not a failure. */
  notes: string[];
  /** What is wrong: a stored row or result the replay does not give, a gap, a bad hash. */
  problems: string[];
  rows: { events: number; positions: number; replayedEvents: number; replayedPositions: number };
  /** The last round and tick the database holds rows for. */
  last: { round: number; tick: number } | null;
  /** Counts from the stored events, over all rounds. */
  counts: GameCounts;
}

interface GameRecord {
  id: string;
  study_id: string;
  condition_id: string;
  settings_json: string;
  settings_hash: string;
  map_json: string;
  seed: number;
  code_version: string;
  status: string;
  end_reason: string | null;
  summary_json: string | null;
}

interface PlayerRecord {
  seat: number;
  player_id: string;
  session_id: string | null;
  is_bot: number;
  policy: string | null;
  /** Absent in databases from before migration 3. */
  bot_json?: string | null;
  letter: string;
  score: number | null;
  total: number | null;
  eaten: number | null;
  cleaned: number | null;
  alive_at_end: number | null;
  out_round: number | null;
  out_t: number | null;
}

interface StoredEvent {
  game_id: string;
  round: number;
  tick: number;
  t: number;
  player_id: string;
  seat: number | null;
  event: string;
  x: number | null;
  y: number | null;
  value: string | number | null;
  extra: string | null;
}

interface StoredPosition {
  game_id: string;
  round: number;
  tick: number;
  t: number;
  player_id: string;
  seat: number;
  x: number;
  y: number;
  dir: string;
  alive: number;
  connected: number;
  health: number | null;
}

/** The events a person's inputs leave, by the input they come from. */
const DIR_EVENT = 'move';
const PRESS_EVENTS: ReadonlySet<string> = new Set(['punish', 'punish_miss']);
const CONTROL_EVENTS: ReadonlySet<string> = new Set(CONTROL_KINDS);

/** Checks every game in the database (or the one asked for), oldest first. */
export function checkGames(sqlite: Sqlite, gameId?: string, dataDir?: string): GameCheck[] {
  const ids = gameId
    ? sqlite.prepare<[string], string>('SELECT id FROM games WHERE id = ?').pluck().all(gameId)
    : sqlite.prepare<[], string>('SELECT id FROM games ORDER BY created_at, id').pluck().all();
  return ids.map((id) => checkGame(sqlite, id, dataDir));
}

/**
 * Plays one stored game again and compares everything it gives with what the database holds. A
 * play game whose full record was pruned (docs/PLAY.md section 6) has nothing to replay: it is
 * skipped with a note.
 */
export function checkGame(sqlite: Sqlite, gameId: string, dataDir?: string): GameCheck {
  const pruned = hasTable(sqlite, 'play_games') ? sqlite.prepare<[string], number | null>('SELECT pruned_at FROM play_games WHERE game_id = ?').pluck().get(gameId) : null;
  if (pruned) {
    const game = sqlite.prepare<[string], { study_id: string; condition_id: string; status: GameCheck['status'] }>('SELECT study_id, condition_id, status FROM games WHERE id = ?').get(gameId)!;
    return {
      gameId,
      studyId: game.study_id,
      conditionId: game.condition_id,
      status: game.status,
      ok: true,
      missing: [],
      assumed: [],
      notes: [`the full record of this play game was pruned on ${new Date(pruned).toISOString()}, so there is nothing to replay`],
      problems: [],
      rows: { events: 0, positions: 0, replayedEvents: 0, replayedPositions: 0 },
      last: null,
      counts: { orangesAppeared: 0, trashAppeared: 0, eaten: 0, cleaned: 0, deaths: 0, punishments: 0 },
    };
  }
  return replayStored(sqlite, gameId, dataDir).check;
}

/**
 * checkGame, with the replayed game as it stands after the last stored tick (null when no replay
 * could be made). For a game a crash cut short, summarize(state) gives the results its stored
 * rows add up to, when check.ok says the replay gave exactly those rows.
 */
export function replayStored(sqlite: Sqlite, gameId: string, dataDir?: string): { check: GameCheck; state: GameState | null } {
  const game = sqlite.prepare<[string], GameRecord>('SELECT * FROM games WHERE id = ?').get(gameId);
  if (!game) throw new Error(`There is no game ${gameId} in the database.`);
  const players = sqlite.prepare<[string], PlayerRecord>('SELECT * FROM players WHERE game_id = ? ORDER BY seat').all(gameId);
  const events = sqlite
    .prepare<[string], StoredEvent>('SELECT game_id, round, tick, t, player_id, seat, event, x, y, value, extra FROM events WHERE game_id = ? ORDER BY id')
    .all(gameId);
  const positions = sqlite
    .prepare<[string], StoredPosition>(
      'SELECT game_id, round, tick, t, player_id, seat, x, y, dir, alive, connected, health FROM positions WHERE game_id = ? ORDER BY id',
    )
    .all(gameId);

  const check: GameCheck = {
    gameId,
    studyId: game.study_id,
    conditionId: game.condition_id,
    status: game.status,
    ok: false,
    missing: [],
    assumed: [],
    notes: [],
    problems: [],
    rows: { events: events.length, positions: positions.length, replayedEvents: 0, replayedPositions: 0 },
    last: lastStored(events, positions),
    counts: countEvents(events),
  };

  const settings = parseJson<Settings>(game.settings_json, 'games.settings_json', check);
  const map = parseJson<MapDef>(game.map_json, 'games.map_json', check);
  if (settings) checkSavedVersion(game, settings, check);
  if (!Number.isSafeInteger(game.seed)) check.missing.push(`the seed (games.seed is ${String(game.seed)})`);
  if (players.length === 0) check.missing.push('the seats (no rows in players)');
  if (events.length === 0) check.missing.push('the events (no rows in events)');
  const seats = settings ? seatSpecsOf(players, settings, check) : null;

  let state: GameState | null = null;
  if (settings && map && seats && check.missing.length === 0) {
    checkGameStart(events, game, players, check);
    if (settings.tickRate % 10 === 0) checkSampling(positions, events, players, settings, check);
    const replay = replayGame(gameId, settings, map, seats, game.seed, events, check);
    if (replay) {
      check.rows.replayedEvents = replay.events.length;
      check.rows.replayedPositions = replay.positions.length;
      const replayed = replay;
      compareRows('event', events.map(storedEventKey), replay.events.map(eventKey), (i) => describeStoredEvent(events[i]!), (i) => describeEvent(replayed.events[i]!), check);
      compareRows('position', positions.map(storedPositionKey), replay.positions.map(positionKey), (i) => describePosition(positions[i]!), (i) => describePosition(replayed.positions[i]!), check);
      checkResults(game, players, replay.state, check);
      state = replay.state;
    }
  }
  checkCounts(game, check);
  if (dataDir) checkArchive(sqlite, dataDir, game, events.length, positions.length, check);
  check.ok = check.missing.length === 0 && check.problems.length === 0;
  return { check, state };
}

// ---------------------------------------------------------------- what the game row holds

function parseJson<T>(text: string | null, column: string, check: GameCheck): T | null {
  if (text === null || text === '') {
    check.missing.push(column);
    return null;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    check.problems.push(`${column} is not readable JSON`);
    return null;
  }
}

/** The settings hash must be the hash of the saved settings, and the code version must be there. */
function checkSavedVersion(game: GameRecord, settings: Settings, check: GameCheck): void {
  if (!game.settings_hash) check.missing.push('the settings hash (games.settings_hash is empty)');
  else if (settingsHash(settings) !== game.settings_hash) {
    check.problems.push(`games.settings_hash ${game.settings_hash.slice(0, 12)}... is not the hash of the saved settings (${settingsHash(settings).slice(0, 12)}...)`);
  }
  if (!game.code_version) check.missing.push('the code version (games.code_version is empty)');
  else if (!CODE_VERSION.test(game.code_version)) check.problems.push(`games.code_version "${game.code_version}" is not <version>+<source hash>`);
  else {
    const current = currentCodeVersion();
    if (current && current !== game.code_version) {
      check.notes.push(`played with engine ${game.code_version}, replayed with ${current}: a difference may come from the engine change`);
    }
  }
}

function currentCodeVersion(): string | null {
  try {
    return codeVersion();
  } catch {
    return null;
  }
}

/**
 * The engine's seats from the players table. A computer player is played with the settings saved
 * with it (`players.bot_json`), which must agree with the condition's bots.seats for a seat the
 * condition gives a computer player. A database from before those settings were saved has the
 * policy alone: a computer player on one of the condition's bots.seats is then played with that
 * seat's settings, and one the queue added (fill_bots, with the study's waiting.fillBot) with its
 * policy alone, without its hungerBelow or params (`assumed`).
 */
function seatSpecsOf(players: readonly PlayerRecord[], settings: Settings, check: GameCheck): SeatSpec[] | null {
  const specs: SeatSpec[] = [];
  for (const p of players) {
    if (p.is_bot !== 1) {
      specs.push({ seat: p.seat });
      continue;
    }
    if (!p.policy) {
      check.missing.push(`the policy of the computer player on seat ${p.seat} (players.policy is empty)`);
      continue;
    }
    const own = settings.bots.seats.find((b) => b.seat === p.seat);
    const condition = own ? (({ seat: _seat, ...config }) => config as BotConfig)(own) : null;
    const saved = p.bot_json ? parseJson<BotConfig>(p.bot_json, `players.bot_json of seat ${p.seat}`, check) : null;
    if (saved) {
      if (saved.policy !== p.policy) check.problems.push(`seat ${p.seat}: players.policy is ${p.policy}, but players.bot_json says ${saved.policy}`);
      if (condition && canonicalJson(condition) !== canonicalJson(saved)) {
        check.problems.push(`seat ${p.seat}: players.bot_json is not the condition's bots.seats entry: ${firstDifference(condition, saved)}`);
      }
      specs.push({ seat: p.seat, bot: structuredClone(saved) });
    } else if (condition) {
      if (condition.policy !== p.policy) check.problems.push(`seat ${p.seat}: players.policy is ${p.policy}, but the condition's bots.seats say ${condition.policy}`);
      specs.push({ seat: p.seat, bot: structuredClone(condition) });
    } else {
      check.assumed.push(
        `seat ${p.seat} is a computer player the queue added (policy ${p.policy}); this database keeps only its policy, so it was replayed without hungerBelow or params`,
      );
      specs.push({ seat: p.seat, bot: { policy: p.policy } });
    }
  }
  return check.missing.length ? null : specs;
}

function checkGameStart(events: readonly StoredEvent[], game: GameRecord, players: readonly PlayerRecord[], check: GameCheck): void {
  const first = events[0]!;
  if (first.event !== 'game_start') {
    check.problems.push(`the first stored event is ${first.event}, not game_start`);
    return;
  }
  const extra = first.extra ? (JSON.parse(first.extra) as Record<string, unknown>) : {};
  const bots = players.filter((p) => p.is_bot === 1).length;
  if (extra.seed !== game.seed) check.problems.push(`game_start says seed ${String(extra.seed)}, games.seed is ${game.seed}`);
  if (extra.seats !== players.length) check.problems.push(`game_start says ${String(extra.seats)} seats, players has ${players.length}`);
  if (extra.bots !== bots) check.problems.push(`game_start says ${String(extra.bots)} computer players, players has ${bots}`);
}

// ---------------------------------------------------------------- the replay

interface Replayed {
  events: GameEvent[];
  positions: PositionRow[];
  state: GameState;
}

/** The key of a tick: rounds in order, then ticks (a break's ticks belong to the round before it). */
function tickKey(round: number, tick: number): number {
  return round * 1e9 + tick;
}

/**
 * The people's inputs by tick, rebuilt from their events. A direction press is logged as `move`
 * (also when it did nothing), a punish press as `punish` or `punish_miss`, and every connection
 * change as its own event, each at the tick the engine applied it. Within a tick the engine
 * applies directions and connection changes in arrival order and then the punish presses in
 * theirs, so these two orders are all a replay needs. Computer players' events are left out:
 * botInputs makes their inputs again.
 */
function inputsByTick(events: readonly StoredEvent[], people: ReadonlySet<number>): Map<number, { now: Input[]; presses: Input[] }> {
  const byTick = new Map<number, { now: Input[]; presses: Input[] }>();
  const seq = new Map<number, number>();
  const next = (seat: number) => {
    const n = (seq.get(seat) ?? 0) + 1;
    seq.set(seat, n);
    return n;
  };
  for (const e of events) {
    if (e.seat === null || !people.has(e.seat)) continue;
    const key = tickKey(e.round, e.tick);
    const list = () => {
      let entry = byTick.get(key);
      if (!entry) byTick.set(key, (entry = { now: [], presses: [] }));
      return entry;
    };
    if (e.event === DIR_EVENT) list().now.push({ seat: e.seat, kind: 'dir', dir: e.value as Direction, seq: next(e.seat) });
    else if (CONTROL_EVENTS.has(e.event)) {
      const extra = e.extra === null ? null : (JSON.parse(e.extra) as Record<string, unknown>);
      list().now.push({ seat: e.seat, kind: 'control', control: e.event as ControlKind, ...(extra ? { extra } : {}) });
    } else if (PRESS_EVENTS.has(e.event)) list().presses.push({ seat: e.seat, kind: 'punish', seq: next(e.seat) });
  }
  return byTick;
}

function replayGame(
  gameId: string,
  settings: Settings,
  map: MapDef,
  seats: SeatSpec[],
  seed: number,
  events: readonly StoredEvent[],
  check: GameCheck,
): Replayed | null {
  let state: GameState;
  try {
    state = createGame(settings, map, seats, seed, { gameId });
  } catch (error) {
    check.problems.push(`the engine cannot set up the stored game: ${(error as Error).message}`);
    return null;
  }
  const people = new Set(seats.filter((s) => !s.bot).map((s) => s.seat));
  const inputs = inputsByTick(events, people);
  const ended = check.status === 'ended';
  // A game that did not end is replayed up to the last tick the database holds rows for.
  const until = check.last ? tickKey(check.last.round, check.last.tick) : 0;
  const { countdown, play, break: pause } = state.timing;
  const limit = (countdown + play + pause + 1) * settings.rounds.count + 10;
  const out: Replayed = { events: [], positions: [], state };
  const used = new Set<number>();
  for (let i = 0; i < limit && state.phase !== 'ended'; i++) {
    const key = tickKey(state.round, state.tick + 1);
    if (!ended && key > until) break;
    const due = inputs.get(key);
    if (due) used.add(key);
    const result = step(state, [...(due?.now ?? []), ...(due?.presses ?? []), ...botInputs(state)]);
    out.events.push(...result.events);
    out.positions.push(...result.positions);
  }
  if (ended && state.phase !== 'ended') check.problems.push(`the replay did not end within ${limit} ticks, but the stored game ended`);
  if (!ended) {
    // Rows of the tick after the last one stepped (a round set up at the end of a break) stay out.
    out.events = out.events.filter((e) => tickKey(e.round, e.tick) <= until);
    out.positions = out.positions.filter((p) => tickKey(p.round, p.tick) <= until);
  }
  const unused = [...inputs.keys()].filter((key) => !used.has(key));
  if (unused.length) check.problems.push(`${unused.length} tick(s) of stored inputs come after the replayed game ended`);
  return out;
}

// ---------------------------------------------------------------- comparing rows

function json(value: unknown): string {
  return JSON.stringify(value);
}

/** One event as text, field by field, in the form the writer stored it (extra as its JSON). */
function eventKey(e: GameEvent): string {
  return json([e.game_id, e.round, e.tick, e.t, e.player_id, e.seat, e.event, e.x, e.y, e.value, e.extra === null ? null : json(e.extra)]);
}

function storedEventKey(e: StoredEvent): string {
  return json([e.game_id, e.round, e.tick, e.t, e.player_id, e.seat, e.event, e.x, e.y, e.value, e.extra]);
}

function positionKey(p: PositionRow): string {
  return json([p.game_id, p.round, p.tick, p.t, p.player_id, p.seat, p.x, p.y, p.dir, p.alive ? 1 : 0, p.connected ? 1 : 0, p.health]);
}

function storedPositionKey(p: StoredPosition): string {
  return json([p.game_id, p.round, p.tick, p.t, p.player_id, p.seat, p.x, p.y, p.dir, p.alive, p.connected, p.health]);
}

function describeEvent(e: GameEvent): string {
  return `round ${e.round} tick ${e.tick} ${e.event} seat ${e.seat ?? '-'} at (${e.x ?? '-'}, ${e.y ?? '-'}) value ${json(e.value)} extra ${json(e.extra)}`;
}

function describeStoredEvent(e: StoredEvent): string {
  return `round ${e.round} tick ${e.tick} ${e.event} seat ${e.seat ?? '-'} at (${e.x ?? '-'}, ${e.y ?? '-'}) value ${json(e.value)} extra ${e.extra ?? 'null'}`;
}

function describePosition(p: StoredPosition | PositionRow): string {
  return `round ${p.round} tick ${p.tick} seat ${p.seat} at (${p.x}, ${p.y}) dir "${p.dir}" alive ${Number(p.alive)} connected ${Number(p.connected)} health ${p.health ?? '-'}`;
}

/** Stored and replayed rows must be the same rows in the same order. */
function compareRows(
  kind: string,
  stored: readonly string[],
  replayed: readonly string[],
  storedText: (i: number) => string,
  replayedText: (i: number) => string,
  check: GameCheck,
): void {
  const differ: number[] = [];
  const shared = Math.min(stored.length, replayed.length);
  for (let i = 0; i < shared; i++) if (stored[i] !== replayed[i]) differ.push(i);
  for (const i of differ.slice(0, SHOWN_DIFFERENCES)) {
    check.problems.push(`${kind} ${i + 1}: stored ${storedText(i)}; replayed ${replayedText(i)}`);
  }
  if (differ.length > SHOWN_DIFFERENCES) check.problems.push(`${differ.length - SHOWN_DIFFERENCES} more ${kind} rows differ`);
  if (stored.length > replayed.length) {
    check.problems.push(`${stored.length - replayed.length} stored ${kind} rows are not in the replay; the first: ${storedText(replayed.length)}`);
  } else if (replayed.length > stored.length) {
    check.problems.push(`${replayed.length - stored.length} replayed ${kind} rows are not stored; the first: ${replayedText(stored.length)}`);
  }
}

// ---------------------------------------------------------------- results

/** The engine's summary of the replay must be the stored summary, and the players table must agree with it. */
function checkResults(game: GameRecord, players: readonly PlayerRecord[], state: GameState, check: GameCheck): void {
  const stored = game.summary_json === null ? null : (JSON.parse(game.summary_json) as GameSummary);
  if (game.status === 'ended' && !stored) check.missing.push('the results (games.summary_json is empty for an ended game)');
  if (!stored) {
    if (game.status === 'interrupted') check.notes.push('no results were saved (the server stopped without saving them, as after a crash)');
    return;
  }
  const replayed = summarize(state);
  if (game.status === 'ended') {
    if (canonicalJson(replayed) !== canonicalJson(stored)) check.problems.push(`the stored summary is not the replay's: ${firstDifference(stored, replayed)}`);
  } else {
    // An interrupted game was summarised at the tick it stopped, which may come after its last row.
    const numbers = (s: GameSummary) => s.players.map((p) => [p.seat, p.total, p.eaten, p.cleaned]);
    if (canonicalJson(numbers(replayed)) !== canonicalJson(numbers(stored))) {
      check.problems.push(`the stored results of the interrupted game are not the replay's up to its last row: ${firstDifference(stored, replayed)}`);
    }
  }
  // An interrupted game with a summary has its results in the players table too; one stopped by an
  // older version keeps them in its summary alone (the export reads them from there).
  if (game.status === 'interrupted' && players.every((r) => r.total === null)) {
    check.notes.push('the results of the interrupted game are in games.summary_json only; the players table has none (saved by an older version)');
    return;
  }
  for (const p of stored.players) {
    const row = players.find((r) => r.seat === p.seat);
    if (!row) {
      check.problems.push(`the summary has seat ${p.seat}, the players table does not`);
      continue;
    }
    const out = p.rounds.findIndex((r) => r.out !== null);
    const expected: Record<string, unknown> = {
      score: p.score,
      total: p.total,
      eaten: p.eaten,
      cleaned: p.cleaned,
      alive_at_end: p.alive ? 1 : 0,
      out_round: out < 0 ? null : out + 1,
      out_t: out < 0 ? null : p.rounds[out]!.out!.t,
    };
    for (const [column, value] of Object.entries(expected)) {
      if (row[column as keyof PlayerRecord] !== value) {
        check.problems.push(`players seat ${p.seat}: ${column} is ${json(row[column as keyof PlayerRecord])}, the summary says ${json(value)}`);
      }
    }
  }
}

function firstDifference(a: unknown, b: unknown, path = ''): string {
  if (canonicalJson(a) === canonicalJson(b)) return '';
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = firstDifference((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${path}.${key}`);
      if (found) return found;
    }
  }
  return `${path || 'the value'}: stored ${json(a)}, replayed ${json(b)}`;
}

/** The engine's eaten and cleaned counts must be the stored eat and clean events. */
function checkCounts(game: GameRecord, check: GameCheck): void {
  if (game.status !== 'ended' || !game.summary_json) return;
  const summary = JSON.parse(game.summary_json) as GameSummary;
  const eaten = summary.players.reduce((n, p) => n + p.eaten, 0);
  const cleaned = summary.players.reduce((n, p) => n + p.cleaned, 0);
  if (eaten !== check.counts.eaten) check.problems.push(`the summary has ${eaten} oranges eaten, the events ${check.counts.eaten}`);
  if (cleaned !== check.counts.cleaned) check.problems.push(`the summary has ${cleaned} pieces of trash cleaned, the events ${check.counts.cleaned}`);
}

function countEvents(events: readonly StoredEvent[]): GameCounts {
  const count = (name: string) => events.filter((e) => e.event === name).length;
  return {
    orangesAppeared: count('orange_appears'),
    trashAppeared: count('trash_appears'),
    eaten: count('eat'),
    cleaned: count('clean'),
    deaths: count('death'),
    punishments: count('punish'),
  };
}

// ---------------------------------------------------------------- position samples

/**
 * Every player has one position row on every sample tick (10 a second) of the countdown and the
 * play of each round, from the first sample to the round's end (or the last stored row), with no
 * gap. Checked from the stored rows alone, so that a gap is named even when the replay fails.
 */
function checkSampling(positions: readonly StoredPosition[], events: readonly StoredEvent[], players: readonly PlayerRecord[], settings: Settings, check: GameCheck): void {
  const sample = settings.tickRate / 10;
  const countdown = Math.round(settings.rounds.countdownSeconds * settings.tickRate);
  const play = Math.max(1, Math.round(settings.rounds.durationSeconds * settings.tickRate));
  const first = ((countdown % sample) + sample) % sample || sample;
  const seats = players.map((p) => p.seat);
  const rounds = [...new Set(positions.map((p) => p.round))].sort((a, b) => a - b);
  for (const round of rounds) {
    const rows = positions.filter((p) => p.round === round);
    const ended = events.find((e) => e.round === round && e.event === 'round_end');
    const lastTick = ended ? ended.tick - (((ended.tick - countdown) % sample) + sample) % sample : Math.max(...rows.map((p) => p.tick));
    const expected = Math.floor((Math.min(lastTick, countdown + play) - first) / sample) + 1;
    for (const seat of seats) {
      const ticks = rows.filter((p) => p.seat === seat).map((p) => p.tick);
      if (ticks.length === 0) {
        check.problems.push(`round ${round}: no position rows for seat ${seat}`);
        continue;
      }
      if (ticks[0] !== first) check.problems.push(`round ${round} seat ${seat}: positions start at tick ${ticks[0]}, not ${first}`);
      const jump = ticks.findIndex((t, i) => i > 0 && t - ticks[i - 1]! !== sample);
      if (jump > 0) check.problems.push(`round ${round} seat ${seat}: positions jump from tick ${ticks[jump - 1]} to ${ticks[jump]}`);
      if (ticks.length !== expected) check.problems.push(`round ${round} seat ${seat}: ${ticks.length} position rows, ${expected} expected up to tick ${lastTick}`);
    }
  }
}

function lastStored(events: readonly StoredEvent[], positions: readonly StoredPosition[]): { round: number; tick: number } | null {
  let best: { round: number; tick: number } | null = null;
  for (const row of [...events, ...positions]) {
    if (!best || tickKey(row.round, row.tick) > tickKey(best.round, best.tick)) best = { round: row.round, tick: row.tick };
  }
  return best;
}

// ---------------------------------------------------------------- the archive bundle

/** A game that is over has a bundle in DATA_DIR/archive/<game_id>/ with every row and the same game. */
function checkArchive(sqlite: Sqlite, dataDir: string, game: GameRecord, events: number, positions: number, check: GameCheck): void {
  if (game.status === 'running') return;
  const hasTable = sqlite.prepare("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'archives'").pluck().get() === 1;
  const record = hasTable
    ? sqlite.prepare<[string], { dir: string; events: number; positions: number }>('SELECT dir, events, positions FROM archives WHERE game_id = ?').get(game.id)
    : undefined;
  if (!record) {
    check.problems.push('the game is over but has no archive bundle (no row in archives)');
    return;
  }
  if (record.events !== events || record.positions !== positions) {
    check.problems.push(`the archives row counts ${record.events} events and ${record.positions} positions, the database holds ${events} and ${positions}`);
  }
  // A copy of the database (an unzipped backup) comes without the archive folder.
  if (!existsSync(join(dataDir, 'archive'))) {
    check.notes.push(`there is no archive folder in ${dataDir}, so the bundle files were not checked`);
    return;
  }
  const dir = join(dataDir, record.dir);
  const file = (name: string) => join(dir, name);
  for (const name of ['events.csv.gz', 'positions.csv.gz', 'game.json']) {
    if (!existsSync(file(name))) check.problems.push(`the archive bundle has no ${name} (${dir})`);
  }
  if (check.problems.some((p) => p.startsWith('the archive bundle has no'))) return;
  const bundle = JSON.parse(readFileSync(file('game.json'), 'utf8')) as {
    status: string;
    seed: number;
    settingsHash: string;
    codeVersion: string;
    rows: { events: number; positions: number };
  };
  if (bundle.status !== game.status) check.problems.push(`game.json says status ${bundle.status}, the database ${game.status}`);
  if (bundle.seed !== game.seed || bundle.settingsHash !== game.settings_hash || bundle.codeVersion !== game.code_version) {
    check.problems.push('game.json has another seed, settings hash or code version than the database');
  }
  const lines = (name: string) => gunzipSync(readFileSync(file(name))).toString('utf8').split('\n').filter((line) => line !== '').length - 1;
  const inFiles = { events: lines('events.csv.gz'), positions: lines('positions.csv.gz') };
  if (inFiles.events !== events || inFiles.positions !== positions || bundle.rows.events !== events || bundle.rows.positions !== positions) {
    check.problems.push(
      `the archive bundle holds ${inFiles.events} events and ${inFiles.positions} positions (game.json says ${bundle.rows.events} and ${bundle.rows.positions}), the database ${events} and ${positions}`,
    );
  }
}

