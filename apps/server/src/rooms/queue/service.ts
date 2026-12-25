// Every waiting queue in the process, one per study and condition. The queue rooms hand it their
// connections; it keeps the queues in step with the sessions at the waiting step (so a wait limit
// runs out even while a browser is closed, and after a restart), moves them on four times a
// second, and keeps the live registry up to date for the admin pages.
import type { GameTicket, QueueClientMessage } from '@river/shared';
import type { SessionRecord } from '../../db/index.js';
import type { ServerDeps } from '../../deps.js';
import type { QueueEntry } from '../../sessions/service.js';
import type { GameLauncher } from '../game/launcher.js';
import { Queue, queueRules, type QueueEffects, type QueueLink } from './queue.js';

const UPDATE_EVERY_MS = 250;
/** How often the queues are checked against the sessions at the waiting step. */
const SWEEP_EVERY_MS = 1000;
const LIVE_EVERY_MS = 1000;

export class QueueService {
  private readonly queues = new Map<string, Queue>();
  private readonly effects: QueueEffects;
  /** Queues that could not be made (a study or condition no longer in the config), logged once. */
  private readonly unknown = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private lastSweep = -Infinity;
  private lastLive = -Infinity;
  private forming = true;
  private readonly stopListening: () => void;
  /** Connections rows that could not be written since the last one that could (a full disk, a held lock). */
  private recordFailures = 0;

  constructor(
    private readonly deps: ServerDeps,
    launcher: GameLauncher,
  ) {
    this.effects = {
      release: (sessionId, reason) => deps.sessions.endInQueue(sessionId, reason),
      launch: (plan) => launcher.launch(plan),
      record: (sessionId, kind, detail) => this.record(sessionId, kind, detail),
      log: deps.log,
    };
    this.stopListening = deps.sessions.events.on('takeover', ({ sessionId, previousTab }) => this.takeOver(sessionId, previousTab));
  }

  start(): void {
    if (this.timer) return;
    this.update();
    this.timer = setInterval(() => this.update(), UPDATE_EVERY_MS).unref();
  }

  /** At shutdown, after the games: the queues stop. People waiting stay at the waiting step. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stopListening();
  }

  /** At shutdown: no new groups form. Wait limits still end sessions. */
  stopForming(): void {
    this.forming = false;
    const now = this.deps.now();
    for (const queue of this.queues.values()) queue.stopForming(now);
  }

  // ---------------------------------------------------------------- from the queue rooms

  /** A browser joined the queue room (its session is at the waiting step in this tab). */
  join(entry: QueueEntry, link: QueueLink): void {
    this.record(entry.sessionId, 'connect', { tab: link.tab });
    this.attach(entry, link);
  }

  /** A dropped connection came back. Its session may have moved on meanwhile. */
  rejoin(entry: QueueEntry, link: QueueLink): void {
    this.record(entry.sessionId, 'reconnect', { tab: link.tab });
    const session = this.deps.sessions.get(entry.sessionId);
    if (session?.step === 'waiting') this.attach(entry, link);
    else tellMovedOn(session, link);
  }

  /** The connection dropped; it may still reconnect. */
  drop(entry: QueueEntry, link: QueueLink, code: number | undefined): void {
    this.record(entry.sessionId, 'disconnect', { code: code ?? null });
    this.find(entry)?.disconnect(entry.sessionId, link, this.deps.now());
  }

  /** The connection closed for good. */
  close(entry: QueueEntry, link: QueueLink, code: number | undefined): void {
    this.record(entry.sessionId, 'close', { code: code ?? null });
    this.find(entry)?.disconnect(entry.sessionId, link, this.deps.now());
  }

  message(entry: QueueEntry, link: QueueLink, type: QueueClientMessage): void {
    this.find(entry)?.message(entry.sessionId, link, type, this.deps.now());
  }

  // ---------------------------------------------------------------- inside

  private attach(entry: QueueEntry, link: QueueLink): void {
    const queue = this.queueFor(entry.studyId, entry.conditionId);
    if (queue) queue.connect(entry.sessionId, entry.arrivedAt, link, this.deps.now());
    else link.close();
  }

  private update(): void {
    const now = this.deps.now();
    if (now - this.lastSweep >= SWEEP_EVERY_MS) {
      this.lastSweep = now;
      this.guard('Checking the queues against the waiting sessions', () => this.sweep(now));
    }
    for (const queue of this.queues.values()) this.guard(`Updating the queue of ${queue.rules.studyId} / ${queue.rules.conditionId}`, () => queue.update(now));
    if (now - this.lastLive >= LIVE_EVERY_MS) {
      this.lastLive = now;
      this.publish(now);
    }
  }

  /** The database is the record of who waits: new sessions at the waiting step join their queue, sessions gone from it leave. */
  private sweep(now: number): void {
    const waiting = this.deps.db.sessions.atStep('waiting');
    const present = new Set<string>();
    for (const session of waiting) {
      present.add(session.id);
      this.queueFor(session.studyId, session.conditionId)?.track(session.id, session.queueArrivedAt ?? session.stepAt, now);
    }
    for (const queue of this.queues.values()) {
      for (const id of queue.settled()) {
        if (!present.has(id)) queue.forget(id, (link) => tellMovedOn(this.deps.sessions.get(id), link));
      }
    }
  }

  private publish(now: number): void {
    for (const [key, queue] of this.queues) {
      if (queue.idle) {
        this.queues.delete(key);
        this.deps.live.removeQueue(queue.rules.studyId, queue.rules.conditionId);
      } else {
        this.deps.live.setQueue(queue.snapshot(now));
      }
    }
  }

  private takeOver(sessionId: string, previousTab: string): void {
    const now = this.deps.now();
    for (const queue of this.queues.values()) if (queue.has(sessionId)) queue.takeOver(sessionId, previousTab, now);
  }

  private find(entry: QueueEntry): Queue | undefined {
    return this.queues.get(keyOf(entry.studyId, entry.conditionId));
  }

  private queueFor(studyId: string, conditionId: string): Queue | null {
    const key = keyOf(studyId, conditionId);
    const known = this.queues.get(key);
    if (known) return known;
    const study = this.deps.catalog.study(studyId)?.study;
    let queue: Queue;
    try {
      if (!study) throw new Error(`There is no study "${studyId}" in the config.`);
      queue = new Queue(queueRules(studyId, conditionId, study, this.deps.catalog.rules(studyId, conditionId).settings), this.effects);
    } catch (error) {
      if (!this.unknown.has(key)) this.deps.log.error(`Sessions are waiting for ${studyId} / ${conditionId}, which cannot be played`, error);
      this.unknown.add(key);
      return null;
    }
    if (!this.forming) queue.stopForming(this.deps.now());
    this.queues.set(key, queue);
    return queue;
  }

  /**
   * A connections row (place queue). It never throws: the row is a record of what happened, and a
   * failed write (a full disk, a lock held too long) must not stop the queue from seating or
   * releasing anyone, nor reach Colyseus as an error it does not catch. The first failure of a
   * streak is logged, and the count when writes work again.
   */
  private record(sessionId: string, kind: string, detail: Record<string, unknown> | null = null): void {
    try {
      this.deps.db.connections.add({ sessionId, gameId: null, place: 'queue', kind, at: this.deps.now(), detail });
    } catch (error) {
      if (this.recordFailures === 0) this.deps.log.error(`Could not write a connections row of the waiting room (${kind}); the queue goes on without it`, error);
      this.recordFailures += 1;
      return;
    }
    if (this.recordFailures > 0) {
      this.deps.log.warn(`Connections rows of the waiting room are written again; ${this.recordFailures} could not be written`);
      this.recordFailures = 0;
    }
  }

  private guard(what: string, run: () => void): void {
    try {
      run();
    } catch (error) {
      this.deps.log.error(`${what} failed`, error);
    }
  }
}

function keyOf(studyId: string, conditionId: string): string {
  return `${studyId}\u0000${conditionId}`;
}

/** Tells a browser in the queue where its session went: to a game, or to the end. */
function tellMovedOn(session: SessionRecord | undefined, link: QueueLink): void {
  if (session?.step === 'game' && session.gameId && session.gameRoomId && session.seat !== null) {
    const ticket: GameTicket = { roomId: session.gameRoomId, gameId: session.gameId, seat: session.seat };
    link.send('seated', ticket);
  } else if (session?.step === 'done' && session.outcome) {
    link.send('released', { outcome: session.outcome });
  } else {
    link.close();
  }
}
