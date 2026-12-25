// Helpers for the room tests: a config with short conditions and studies for every queue path, a
// test server on one of the rooms' ports, browsers joined with the real Colyseus SDK, and an inbox
// that waits for messages.
//
// Real-time tests wait for what they expect to happen (a message, a row, a state), never for a
// fixed time, and with generous limits: on a busy machine a message can take seconds.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ColyseusTestServer } from '@colyseus/testing';
import { createGame, expandSettings, playToEnd, type SettingsInput } from '@river/engine';
import { loadMap } from '@river/engine/node';
import { ColyseusSDK, type Room as SdkRoom } from '@colyseus/sdk';
import { ROOMS, type GameTicket, type StudyInput } from '@river/shared';
import { expect } from 'vitest';
import { stringify, parse } from 'yaml';
import { REPO_CONFIG, makeConfigDir, tempDir } from '../helpers/config.js';
import { DESKTOP, linkQuery, newTab } from '../helpers/participants.js';
import { makeClientDir, startTestServer, type TestDirs, type TestServer, type TestServerOptions } from '../helpers/server.js';
import { ApiClient, httpParticipant, type Participant } from '../helpers/sessions.js';

/** Conditions added to the test config, by id (only what differs from the defaults). */
const CONDITIONS: Record<string, Record<string, unknown>> = {
  /** Two seats, a 4-second game after a 1-second countdown. */
  'room-tiny': { group: { size: 2, min: 1 }, rounds: { durationSeconds: 4, countdownSeconds: 1 } },
  /** Two seats, an 8-second game: time for a few things to happen while it is on. */
  'room-eight': { group: { size: 2, min: 1 }, rounds: { durationSeconds: 8, countdownSeconds: 1 } },
  /** Two seats, 20 seconds: long enough to be away for more than 15 seconds. */
  'room-mid': { group: { size: 2, min: 1 }, rounds: { durationSeconds: 20, countdownSeconds: 1 }, trash: { interval: { min: 0.5, max: 0.5 } } },
  /** Two seats, two minutes: a game a short drain cannot wait for. */
  'room-long': { group: { size: 2, min: 1 }, rounds: { durationSeconds: 120, countdownSeconds: 1 } },
  /** Three seats, at least two people for a smaller group. */
  'room-three': { group: { size: 3, min: 2 }, rounds: { durationSeconds: 3, countdownSeconds: 1 } },
  /**
   * One person (seat 1) and a computer player that eats (seat 2), with only own scores, own
   * health and no cleaning counts on screen: what seat 1 may never learn about seat 2.
   */
  'room-hidden': {
    group: { size: 2, min: 2 },
    rounds: { durationSeconds: 6, countdownSeconds: 1 },
    oranges: { initial: 60 },
    hud: { scores: 'own', othersHealth: false, cleaned: 'none' },
    bots: { disclose: false, seats: [{ seat: 2, policy: 'greedy' }] },
  },
};

/**
 * One person (seat 1, who never presses a key) and a computer player that eats (seat 2). With
 * starvation.whenOut: leave, the person runs out of health and goes on while the game goes on.
 */
const OUT_CONDITION = {
  group: { size: 2, min: 2 },
  rounds: { durationSeconds: 7, countdownSeconds: 1 },
  starvation: { startHealth: 3, whenOut: 'leave' },
  oranges: { initial: 40, interval: { min: 0.2, max: 0.2 } },
  bots: { seats: [{ seat: 2, policy: 'greedy' }] },
} satisfies SettingsInput;

/**
 * OUT_CONDITION over two rounds (reviveEachRound is on by default): the person who ran out in
 * round 1 has gone on, so the seat must stay out in round 2.
 */
const OUT_TWO_ROUNDS = {
  ...OUT_CONDITION,
  rounds: { count: 2, durationSeconds: 5, countdownSeconds: 1, breakSeconds: 1 },
} satisfies SettingsInput;

/**
 * A seed with which the person runs out of health in round 1 and the computer player plays on
 * to the end.
 */
function outSeed(condition: SettingsInput, id: string): number {
  const settings = expandSettings({ ...condition, id });
  const map = loadMap('open-field', REPO_CONFIG);
  for (let seed = 1; seed <= 1000; seed++) {
    const state = createGame(settings, map, [{ seat: 1 }, { seat: 2, bot: { policy: 'greedy' } }], seed, { gameId: 'probe' });
    let personOut = false;
    playToEnd(state, { onStep: (r) => (personOut ||= r.events.some((e) => e.event === 'death' && e.seat === 1 && e.round === 1)) });
    if (personOut && state.endReason === 'time' && state.players[1]!.alive) return seed;
  }
  throw new Error('No seed in 1 to 1000 lets the person run out of health while the computer player plays on.');
}

const COMPLETION = {
  completed: { code: 'RDONE' },
  no_group: { code: 'RNOGRP' },
  dropped: { code: 'RDROP' },
  failed_quiz: { code: 'RQUIZ' },
  declined: { code: 'RDECL' },
};

/** A Prolific study with every optional step off: a new session starts at the waiting step. */
function quick(condition: string, waiting: StudyInput['waiting']): Omit<StudyInput, 'id'> {
  return {
    title: 'River commons (room test)',
    platform: { kind: 'prolific', completion: COMPLETION },
    conditions: { assign: 'fixed', list: [condition] },
    consent: 'content/consent-test.md',
    pay: { base: '£1.00', bonusPerPoint: 0.01, currency: 'GBP', waitingNote: 'You are paid for the time you wait.' },
    steps: { consent: false, pre: false, instructions: false, quiz: false, practice: false, post: false },
    questions: { pre: [], post: [] },
    waiting,
  };
}

/** The studies added to the test config: the repository's local-test, and one per queue path. */
function studies(): Record<string, Omit<StudyInput, 'id'>> {
  const { id: _id, ...localTest } = parse(readFileSync(join(REPO_CONFIG, 'studies', 'local-test.yaml'), 'utf8')) as StudyInput;
  return {
    'local-test': localTest,
    'r-tiny': quick('room-tiny', { maxWaitSeconds: 60, readySeconds: 3, onShortfall: 'release' }),
    'r-eight': quick('room-eight', { maxWaitSeconds: 60, readySeconds: 3, onShortfall: 'release' }),
    'r-mid': quick('room-mid', { maxWaitSeconds: 60, readySeconds: 3, onShortfall: 'release' }),
    'r-long': quick('room-long', { maxWaitSeconds: 60, readySeconds: 3, onShortfall: 'release' }),
    'r-hidden': quick('room-hidden', { maxWaitSeconds: 60, readySeconds: 3, onShortfall: 'release' }),
    'r-out': quick('room-out', { maxWaitSeconds: 60, readySeconds: 3, onShortfall: 'release' }),
    'r-out2': quick('room-out2', { maxWaitSeconds: 60, readySeconds: 3, onShortfall: 'release' }),
    'r-miss': quick('room-tiny', { maxWaitSeconds: 60, readySeconds: 1.5, onShortfall: 'release' }),
    'r-smaller': quick('room-three', { maxWaitSeconds: 2, readySeconds: 2, onShortfall: 'start_smaller' }),
    'r-bots': quick('room-three', { maxWaitSeconds: 2, readySeconds: 2, onShortfall: 'fill_bots', fillBot: { policy: 'cleaner' } }),
    'r-release': quick('room-tiny', { maxWaitSeconds: 2, readySeconds: 2, onShortfall: 'release' }),
    // With questions after the game, so that the end of a game sends people on to 'post'.
    'r-post': {
      ...quick('room-eight', { maxWaitSeconds: 60, readySeconds: 3, onShortfall: 'release' }),
      steps: { consent: false, pre: false, instructions: false, quiz: false, practice: false, post: true },
      questions: { pre: [], post: [{ id: 'easy', type: 'likert', text: 'The game was easy to play.', scale: 5, labels: ['Not at all', 'Very'] }] },
    },
  };
}

export type RoomStudy =
  | 'local-test'
  | 'r-tiny'
  | 'r-eight'
  | 'r-mid'
  | 'r-long'
  | 'r-hidden'
  | 'r-out'
  | 'r-out2'
  | 'r-miss'
  | 'r-smaller'
  | 'r-bots'
  | 'r-release'
  | 'r-post';

export function roomTestDirs(): TestDirs {
  const config = makeConfigDir(studies());
  const conditions = {
    ...CONDITIONS,
    'room-out': { ...OUT_CONDITION, seed: outSeed(OUT_CONDITION, 'room-out') },
    'room-out2': { ...OUT_TWO_ROUNDS, seed: outSeed(OUT_TWO_ROUNDS, 'room-out2') },
  };
  for (const [id, condition] of Object.entries(conditions)) writeFileSync(join(config, 'conditions', `${id}.yaml`), stringify({ id, label: id, ...condition }));
  return { config, data: tempDir('data'), client: makeClientDir() };
}

export interface RoomServer extends TestServer {
  colyseus: ColyseusTestServer;
}

/** The whole server on a free port with the room test config (new folders unless `dirs` are given). */
export async function startRoomServer(options: TestServerOptions = {}): Promise<RoomServer> {
  const server = await startTestServer({ ...options, dirs: options.dirs ?? roomTestDirs() });
  const colyseus = new ColyseusTestServer(server.server.gameServer);
  // The test server's SDK takes the port given to listen(), which is 0 here: point it at the real one.
  colyseus.sdk = new ColyseusSDK(server.url);
  return { ...server, colyseus };
}

/** Stops the server, then checks that nothing in the rooms logged an error. */
export async function stopRoomServer(server: RoomServer | undefined): Promise<void> {
  if (!server) return;
  await server.stop();
  expect(server.log.filter((line) => line.level === 'error')).toEqual([]);
}

// ---------------------------------------------------------------- browsers

/** How long a test waits for something it expects, unless it says otherwise. */
export const WAIT_MS = 30_000;

export interface Message {
  type: string | number;
  payload: any;
}

/** Every message a room got, and promises for the ones still to come. */
export class Inbox {
  readonly messages: Message[] = [];
  private waiting: Array<{ test: (m: Message) => boolean; resolve: (m: Message) => void }> = [];

  constructor(room: SdkRoom) {
    room.onMessage('*', (type: string | number, payload: unknown) => this.push({ type, payload }));
  }

  all<T = any>(type: string): T[] {
    return this.messages.filter((m) => m.type === type).map((m) => m.payload as T);
  }

  last<T = any>(type: string): T | undefined {
    return this.all<T>(type).at(-1);
  }

  /** The first message of `type` (already here or still to come) that passes `test`. */
  first<T = any>(type: string, test: (payload: T) => boolean = () => true, timeoutMs = WAIT_MS): Promise<T> {
    const match = (m: Message) => m.type === type && test(m.payload as T);
    const found = this.messages.find(match);
    return found ? Promise.resolve(found.payload as T) : this.wait(match, `${type}`, timeoutMs);
  }

  /** The next message of `type` from now on that passes `test`. */
  next<T = any>(type: string, test: (payload: T) => boolean = () => true, timeoutMs = WAIT_MS): Promise<T> {
    return this.wait((m) => m.type === type && test(m.payload as T), type, timeoutMs);
  }

  private wait<T>(test: (m: Message) => boolean, what: string, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = this.waiting.filter((w) => w !== waiter);
        reject(new Error(`No "${what}" message came within ${timeoutMs} ms.`));
      }, timeoutMs);
      const waiter = {
        test,
        resolve: (m: Message) => {
          clearTimeout(timer);
          resolve(m.payload as T);
        },
      };
      this.waiting.push(waiter);
    });
  }

  private push(message: Message): void {
    this.messages.push(message);
    for (const w of this.waiting.filter((w) => w.test(message))) {
      this.waiting = this.waiting.filter((x) => x !== w);
      w.resolve(message);
    }
  }
}

export interface Joined {
  room: SdkRoom;
  inbox: Inbox;
}

export function watch(room: SdkRoom): Joined {
  // Reconnect even right after joining, as the browser does.
  room.reconnection.minUptime = 0;
  return { room, inbox: new Inbox(room) };
}

export type LinkedParticipant = Participant & { query: string };

/** A fresh participant at the waiting step of `study`, with the link's query to open it again. */
export async function newParticipant(server: RoomServer, study: RoomStudy): Promise<LinkedParticipant> {
  const query = linkQuery(server.deps.catalog.requireStudy(study).study);
  return { ...(await httpParticipant(server, study, 'waiting', { query })), query };
}

/** Opens the study link again in a new tab of the same browser (it keeps the token). Returns the new tab's participant. */
export async function openInNewTab(server: RoomServer, study: RoomStudy, p: LinkedParticipant): Promise<LinkedParticipant> {
  const tab = newTab();
  const reply = await new ApiClient(server.url).open({ study, query: p.query, device: DESKTOP, tab }, p.token);
  if (reply.status !== 200) throw new Error(`Opening the link again failed: ${JSON.stringify(reply.body)}`);
  return { ...p, tab, token: reply.body.token };
}

export async function joinQueue(server: RoomServer, p: Pick<Participant, 'token' | 'tab'>): Promise<Joined> {
  return watch(await server.colyseus.sdk.joinOrCreate(ROOMS.queue, { token: p.token, tab: p.tab }));
}

export async function joinGame(server: RoomServer, p: Pick<Participant, 'token' | 'tab'>, ticket: Pick<GameTicket, 'roomId'>): Promise<Joined> {
  return watch(await server.colyseus.sdk.joinById(ticket.roomId, { token: p.token, tab: p.tab }));
}

export type SeatedPerson = { p: LinkedParticipant; queue: Joined; ticket: GameTicket };

/** The seatGroup under way for each server and study, so that the next one waits for it. */
const seating = new Map<string, Promise<unknown>>();

/**
 * Participants of one study who wait, all confirm the ready check, and get their tickets: a group
 * of their own. Tests that run side by side and seat groups of the same study share its queue,
 * which forms groups in arrival order; on a busy machine their joins interleave and the queue
 * would pair people from different tests. So groups of one study are seated one after another.
 */
export function seatGroup(server: RoomServer, study: RoomStudy, size: number): Promise<SeatedPerson[]> {
  const key = `${server.url} ${study}`;
  const seated = (seating.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => seatOwnGroup(server, study, size));
  seating.set(key, seated);
  return seated;
}

async function seatOwnGroup(server: RoomServer, study: RoomStudy, size: number): Promise<SeatedPerson[]> {
  const people = await Promise.all(Array.from({ length: size }, () => newParticipant(server, study)));
  const queues = await Promise.all(people.map((p) => joinQueue(server, p)));
  await Promise.all(queues.map((q) => q.inbox.first('ready_check')));
  for (const q of queues) q.room.send('ready', {});
  const tickets = await Promise.all(queues.map((q) => q.inbox.first<GameTicket>('seated')));
  await Promise.all(queues.map((q) => q.room.leave()));
  if (new Set(tickets.map((t) => t.roomId)).size !== 1) throw new Error(`The ${study} group was not seated in one game.`);
  return people.map((p, i) => ({ p, queue: queues[i]!, ticket: tickets[i]! }));
}

/** Waits for `promise`, or fails saying what did not happen within `timeoutMs`. */
export async function within<T>(promise: Promise<T>, what: string, timeoutMs = WAIT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} did not happen within ${timeoutMs} ms.`)), timeoutMs)));
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Polls until `check` returns something other than undefined or false. */
export async function eventually<T>(check: () => T | undefined | false, timeoutMs = WAIT_MS, everyMs = 50): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > until) throw new Error(`The condition was not met within ${timeoutMs} ms.`);
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}

