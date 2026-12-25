// Helpers for the data-integrity tests: a config with the fixtures (conditions and a map) and a
// quick study per condition, groups seated through the real queue, and players that press keys
// through the real game room with the Colyseus SDK.
import { cpSync, readdirSync } from 'node:fs';
import { dirname, join as joinPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Direction } from '@river/engine';
import type { GameSnapshot, GameTicket, StudyInput } from '@river/shared';
import { makeConfigDir, tempDir } from '../helpers/config.js';
import { DESKTOP, linkQuery, newTab } from '../helpers/participants.js';
import { makeClientDir, type TestDirs } from '../helpers/server.js';
import { ApiClient, httpParticipant, type Participant } from '../helpers/sessions.js';
import { joinGame, joinQueue, type Joined, type RoomServer } from '../rooms/helpers.js';

export const FIXTURES = joinPath(dirname(fileURLToPath(import.meta.url)), 'fixtures');

/**
 * The ports of the three integrity test files (replay, crash, export): INTEGRITY_PORT_BASE
 * (default 2641) and the two after it, so a run can be kept to a range of ports.
 */
export function integrityPort(file: 'replay' | 'crash' | 'export'): number {
  return Number(process.env.INTEGRITY_PORT_BASE ?? 2641) + ['replay', 'crash', 'export'].indexOf(file);
}

const COMPLETION = {
  completed: { code: 'IDONE' },
  no_group: { code: 'INOGRP' },
  dropped: { code: 'IDROP' },
  failed_quiz: { code: 'IQUIZ' },
  declined: { code: 'IDECL' },
};

/** A Prolific study with every optional step off, so a new session starts at the waiting step. */
export function quickStudy(condition: string, extra: Partial<Omit<StudyInput, 'id'>> = {}): Omit<StudyInput, 'id'> {
  return {
    title: 'River commons (integrity test)',
    platform: { kind: 'prolific', completion: COMPLETION },
    conditions: { assign: 'fixed', list: [condition] },
    consent: 'content/consent-test.md',
    pay: { base: '£1.00', bonusPerPoint: 0.01, currency: 'GBP', waitingNote: 'You are paid for the time you wait.' },
    steps: { consent: false, pre: false, instructions: false, quiz: false, practice: false, post: false },
    questions: { pre: [], post: [] },
    waiting: { maxWaitSeconds: 60, readySeconds: 5, onShortfall: 'release' },
    ...extra,
  };
}

/** A config folder: the repository's config, the test studies, the fixtures, and `studies`. */
export function integrityDirs(studies: Record<string, Omit<StudyInput, 'id'>>): TestDirs {
  const config = makeConfigDir(studies);
  for (const folder of ['conditions', 'maps']) {
    for (const file of readdirSync(joinPath(FIXTURES, folder))) cpSync(joinPath(FIXTURES, folder, file), joinPath(config, folder, file));
  }
  return { config, data: tempDir('data'), client: makeClientDir() };
}

/** One person in a running game: presses go out with increasing seq numbers, as the browser sends them. */
export class Player {
  private seq = 0;
  constructor(
    readonly ticket: GameTicket,
    readonly joined: Joined,
    readonly sessionId: string,
  ) {}

  get seat(): number {
    return this.ticket.seat;
  }

  press(dir: Direction): void {
    this.joined.room.send('dir', { seq: ++this.seq, dir });
  }

  punish(): void {
    this.joined.room.send('punish', { seq: ++this.seq });
  }

  /** Starts the next seq above what the server has taken, as a fresh tab must. */
  resumeAbove(lastSeq: number): void {
    this.seq = Math.max(this.seq, lastSeq);
  }

  last(): GameSnapshot | undefined {
    return this.joined.inbox.last<GameSnapshot>('state');
  }
}

export interface Seated {
  participant: Participant;
  ticket: GameTicket;
  /** The study link's query, to open it again. */
  query: string;
}

/**
 * `size` fresh participants of `study` wait, confirm the ready check and get their tickets. The
 * study's group must need exactly `size` people, and only one test may seat a group of it at a time.
 */
export async function seat(server: RoomServer, study: string, size: number): Promise<Seated[]> {
  const queries = Array.from({ length: size }, () => linkQuery(server.deps.catalog.requireStudy(study).study));
  const people = await Promise.all(queries.map((query) => httpParticipant(server, study, 'waiting', { query })));
  const queues = await Promise.all(people.map((p) => joinQueue(server, p)));
  await Promise.all(queues.map((q) => q.inbox.first('ready_check')));
  for (const q of queues) q.room.send('ready', {});
  const tickets = await Promise.all(queues.map((q) => q.inbox.first<GameTicket>('seated')));
  await Promise.all(queues.map((q) => q.room.leave()));
  if (new Set(tickets.map((t) => t.roomId)).size !== 1) throw new Error(`The ${study} group was not seated in one game.`);
  return people.map((participant, i) => ({ participant, ticket: tickets[i]!, query: queries[i]! }));
}

/** The seated person joins the game room. */
export async function join(server: RoomServer, seated: Seated): Promise<Player> {
  const joined = await joinGame(server, seated.participant, seated.ticket);
  return new Player(seated.ticket, joined, seated.participant.sessionId);
}

/** Seats a group and joins every one of them. */
export async function seatAndJoin(server: RoomServer, study: string, size: number): Promise<Player[]> {
  const group = await seat(server, study, size);
  return Promise.all(group.map((s) => join(server, s)));
}

export const DIRECTIONS: readonly Direction[] = ['up', 'left', 'down', 'right'];

/** Presses a direction for each player every `everyMs` while `until` is false. */
export async function pressWhile(players: readonly Player[], until: () => boolean, everyMs = 120): Promise<number> {
  let presses = 0;
  while (!until()) {
    for (const [i, p] of players.entries()) {
      p.press(DIRECTIONS[(presses + i) % DIRECTIONS.length]!);
      presses += 1;
    }
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
  return presses;
}

/** Opens the study link again in a new tab of the same browser, which takes the session over. */
export async function openInNewTab(server: RoomServer, study: string, seated: Seated): Promise<Seated> {
  const tab = newTab();
  const reply = await new ApiClient(server.url).open({ study, query: seated.query, device: DESKTOP, tab }, seated.participant.token);
  if (reply.status !== 200) throw new Error(`Opening the link again failed: ${JSON.stringify(reply.body)}`);
  return { ...seated, participant: { ...seated.participant, tab, token: reply.body.token } };
}
