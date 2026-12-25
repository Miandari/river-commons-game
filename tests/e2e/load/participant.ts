// One load client: does what a participant's browser does, over the same HTTP API and Colyseus
// rooms, with @colyseus/sdk. It opens the study link (Prolific ids), finishes every step before the
// game, waits in the queue and confirms the ready check, plays the whole game with the plan in
// policy.ts at a person's pace (a look at the field every 200 to 450 ms, a key only when the way
// changes, pings as the browser sends them), answers the questions after, and reads the done
// screen. Everything it sees is counted for the load report.
import type { Client, Room } from '@colyseus/sdk';
import {
  API_PATHS,
  bearer,
  PROLIFIC_PARAMS,
  ROOMS,
  studyQuiz,
  TAB_HEADER,
  type Answers,
  type ConditionRules,
  type GameEnd,
  type GameSnapshot,
  type GameTicket,
  type GameWelcome,
  type Question,
  type ReadyCheck,
  type SessionView,
  type StepRequest,
  type Study,
} from '@river/shared';
import { pressFor, type Direction, type Role } from './policy.js';
import { Histogram } from './stats.js';

export interface StudyRules {
  study: Study;
  rules: ConditionRules;
}

/** Histograms and counters every client of one driver adds to. */
export class ClientCounters {
  /** Time between two `state` messages, µs. */
  readonly stateGapUs = new Histogram();
  /** Arrival time less the snapshot's serverTime (one machine, one clock), µs. */
  readonly deliveryUs = new Histogram();
  readonly rttUs = new Histogram();
  readonly httpUs = new Histogram();
  /** From opening the link to `seated`, and from `seated` to the first `state`, µs. */
  readonly toSeatedUs = new Histogram();
  readonly toFirstStateUs = new Histogram();
  /** For the per-second line. */
  second = { states: 0, gapMaxUs: 0, presses: 0 };
}

export interface ParticipantResult {
  index: number;
  role: Role;
  pid: string;
  outcome: string | null;
  code: string | null;
  reason: string | null;
  gameId: string | null;
  seat: number | null;
  endReason: string | null;
  states: number;
  selfs: number;
  fx: number;
  /** States per second between the first and the last state of the game. */
  stateRate: number;
  firstStateAt: number | null;
  lastStateAt: number | null;
  /** Ticks missing from the stream of states (a jump of more than one within a round). */
  missingTicks: number;
  /** States whose tick was not after the one before (same round). */
  outOfOrder: number;
  gapMaxMs: number;
  presses: number;
  pings: number;
  pongs: number;
  drops: number;
  reconnects: number;
  rejoins: number;
  readyChecks: number;
  http: { calls: number; retried: number; failed: number; statuses: Record<string, number> };
  alive: boolean | null;
  errors: string[];
  times: { open: number; waiting: number | null; seated: number | null; welcome: number | null; end: number | null; done: number | null };
}

const DESKTOP = { width: 1280, height: 800, mobile: false, pointer: 'fine' as const };
const PING_MS = 2000;
const FIRST_PINGS_MS = [350, 800];
const LOOK_EVERY = { min: 200, max: 450 };
/** Moved less than this since the last look (at speed 8, at least 1.6 units go by): blocked. */
const STUCK_UNITS = 0.2;
/** A whole participant may take this long (ramp, queue, a 305-second game, the questions). */
const GIVE_UP_MS = 20 * 60_000;
const JOIN_REFUSED = 525;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alnum = (n: number) => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`HTTP ${status}: ${JSON.stringify(body).slice(0, 300)}`);
  }
}

export class LoadParticipant {
  readonly result: ParticipantResult;
  private token: string | null = null;
  private readonly tab = `tab-${alnum(12)}`;
  private started = Date.now();

  constructor(
    private readonly base: string,
    private readonly studyId: string,
    private readonly rules: StudyRules,
    private readonly client: Client,
    private readonly counters: ClientCounters,
    index: number,
    role: Role,
  ) {
    this.result = {
      index,
      role,
      pid: alnum(24),
      outcome: null,
      code: null,
      reason: null,
      gameId: null,
      seat: null,
      endReason: null,
      states: 0,
      selfs: 0,
      fx: 0,
      stateRate: 0,
      firstStateAt: null,
      lastStateAt: null,
      missingTicks: 0,
      outOfOrder: 0,
      gapMaxMs: 0,
      presses: 0,
      pings: 0,
      pongs: 0,
      drops: 0,
      reconnects: 0,
      rejoins: 0,
      readyChecks: 0,
      http: { calls: 0, retried: 0, failed: 0, statuses: {} },
      alive: null,
      errors: [],
      times: { open: this.started, waiting: null, seated: null, welcome: null, end: null, done: null },
    };
  }

  /** Goes through the whole study; never throws (failures are in `result.errors`). */
  async run(): Promise<ParticipantResult> {
    this.started = Date.now();
    this.result.times.open = this.started;
    try {
      let view = await this.open();
      while (Date.now() - this.started < GIVE_UP_MS) {
        if (view.step === 'done') {
          this.result.outcome = view.finish.outcome;
          this.result.code = view.finish.code;
          this.result.reason = view.finish.reason;
          this.result.times.done = Date.now();
          return this.result;
        }
        if (view.step === 'waiting') view = await this.waitInQueue();
        else if (view.step === 'game') view = await this.play(view.game);
        else view = await this.http<SessionView>('POST', API_PATHS.step, this.submissionFor(view.step), true);
      }
      this.result.errors.push(`gave up after ${GIVE_UP_MS / 60_000} minutes at step ${view.step}`);
    } catch (error) {
      this.result.errors.push(String((error as Error)?.stack ?? error));
    }
    return this.result;
  }

  // ---------------------------------------------------------------- HTTP

  private async open(): Promise<SessionView> {
    const query = `?${PROLIFIC_PARAMS.map((p, i) => `${p}=${i === 0 ? this.result.pid : alnum(24)}`).join('&')}`;
    const reply = await this.http<{ token: string; session: SessionView }>('POST', API_PATHS.session, { study: this.studyId, query, device: DESKTOP, tab: this.tab }, false);
    this.token = reply.token;
    return reply.session;
  }

  private view(): Promise<SessionView> {
    return this.http<SessionView>('GET', API_PATHS.session, undefined, true);
  }

  private async http<T>(method: 'GET' | 'POST', path: string, body: unknown, auth: boolean): Promise<T> {
    const h = this.result.http;
    for (let attempt = 1; ; attempt++) {
      h.calls += 1;
      const headers: Record<string, string> = { accept: 'application/json', [TAB_HEADER]: this.tab };
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (auth && this.token) headers.authorization = bearer(this.token);
      const t = performance.now();
      let status: number;
      let payload: unknown;
      try {
        const reply = await fetch(`${this.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
        status = reply.status;
        const text = await reply.text();
        payload = text ? JSON.parse(text) : null;
      } catch (error) {
        h.failed += 1;
        if (attempt >= 5) throw error;
        h.retried += 1;
        await sleep(250 * 2 ** attempt);
        continue;
      }
      this.counters.httpUs.add((performance.now() - t) * 1000);
      h.statuses[String(status)] = (h.statuses[String(status)] ?? 0) + 1;
      if (status >= 200 && status < 300) return payload as T;
      if ((status === 429 || status >= 502) && attempt < 5) {
        h.retried += 1;
        await sleep(500 * 2 ** attempt);
        continue;
      }
      throw new HttpError(status, payload);
    }
  }

  private submissionFor(step: string): StepRequest {
    const timing = { shownAt: Date.now() - 2000, doneAt: Date.now() };
    const { study, rules } = this.rules;
    switch (step) {
      case 'consent':
        return { step, agreed: true, timing };
      case 'pre':
      case 'post':
        return { step, answers: validAnswers(study.questions[step]), timing };
      case 'instructions':
        return { step, pages: [{ id: 'field', seconds: 3 }], timing };
      case 'quiz':
        return { step, answers: Object.fromEntries(studyQuiz(study, rules).map((q) => [q.id, q.answer])), timing };
      case 'practice':
        return { step, summary: { secondsPlayed: 60, score: 3, eaten: 3, cleaned: 1, out: false, presses: 90, endedEarly: false }, timing };
      default:
        throw new Error(`a browser cannot finish the ${step} step`);
    }
  }

  // ---------------------------------------------------------------- the queue

  private async waitInQueue(): Promise<SessionView> {
    this.result.times.waiting ??= Date.now();
    for (let attempt = 1; attempt <= 10; attempt++) {
      let room: Room;
      try {
        room = await this.client.joinOrCreate(ROOMS.queue, { token: this.token!, tab: this.tab });
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        this.result.errors.push(`queue join ${String(code ?? '')} ${String((error as Error).message ?? error)}`.trim());
        if (code === JOIN_REFUSED) return this.view();
        await sleep(500 * attempt);
        continue;
      }
      const outcome = await new Promise<'seated' | 'released' | 'gone'>((resolve) => {
        room.onMessage('status', () => {});
        room.onMessage('ready_check', (check: ReadyCheck) => {
          this.result.readyChecks += 1;
          if (!check.youConfirmed) room.send('ready', {});
        });
        room.onMessage('missed', () => room.send('back', {}));
        room.onMessage('seated', (ticket: GameTicket) => {
          this.result.times.seated = Date.now();
          this.counters.toSeatedUs.add((Date.now() - this.started) * 1000);
          this.result.gameId = ticket.gameId;
          this.result.seat = ticket.seat;
          resolve('seated');
        });
        room.onMessage('released', () => resolve('released'));
        room.onMessage('notice', (notice: { kind: string }) => {
          this.result.errors.push(`queue notice ${notice.kind}`);
          resolve('gone');
        });
        room.onLeave((code: number) => {
          if (code !== 4000 && code !== 1000) this.result.errors.push(`queue room left with code ${code}`);
          resolve('gone');
        });
      });
      room.removeAllListeners();
      room.onMessage('*', () => {});
      await room.leave(true).catch(() => undefined);
      if (outcome !== 'gone') return this.view();
    }
    return this.view();
  }

  // ---------------------------------------------------------------- the game

  private async play(ticket: GameTicket): Promise<SessionView> {
    const r = this.result;
    const c = this.counters;
    r.gameId = ticket.gameId;
    r.seat = ticket.seat;
    let seq = 0;
    let done = false;
    let room: Room | null = null;
    let last: GameSnapshot | null = null;
    let health: number | null = null;
    let lastArrival: number | null = null;
    let lastTick: { round: number; tick: number } | null = null;
    let welcomed = false;
    let rtt: number | null = null;
    const pingsAt = new Map<number, number>();
    const timers: NodeJS.Timeout[] = [];
    let finish!: (end: GameEnd | null) => void;
    const over = new Promise<GameEnd | null>((resolve) => (finish = resolve));
    let connectedAt = 0;

    const ping = () => {
      if (!room || done) return;
      const t = performance.now();
      pingsAt.set(t, t);
      room.send('ping', rtt === null ? { t } : { t, rtt: Math.round(rtt) });
      r.pings += 1;
    };

    let seenAt: { x: number; y: number } | null = null;
    const look = () => {
      if (done) return;
      timers.push(setTimeout(look, LOOK_EVERY.min + Math.random() * (LOOK_EVERY.max - LOOK_EVERY.min)));
      if (!room || !welcomed || !last || last.phase !== 'playing') return;
      const mine = last.players.find((p) => p.seat === ticket.seat);
      const stuck = Boolean(mine && seenAt && mine.dir !== null && Math.abs(mine.x - seenAt.x) + Math.abs(mine.y - seenAt.y) < STUCK_UNITS);
      seenAt = mine ? { x: mine.x, y: mine.y } : null;
      const dir: Direction | null = pressFor(last, ticket.seat, health, r.role, Math.random, stuck);
      if (!dir) return;
      seq += 1;
      room.send('dir', { seq, dir });
      r.presses += 1;
      c.second.presses += 1;
    };

    const attach = (joined: Room) => {
      room = joined;
      connectedAt = performance.now();
      lastArrival = null;
      joined.reconnection.minUptime = 0;
      joined.onMessage('welcome', (_welcome: GameWelcome) => {
        welcomed = true;
        r.times.welcome ??= Date.now();
      });
      joined.onMessage('state', (s: GameSnapshot) => {
        const now = performance.now();
        r.states += 1;
        c.second.states += 1;
        if (r.firstStateAt === null) {
          r.firstStateAt = Date.now();
          c.toFirstStateUs.add((Date.now() - (r.times.seated ?? r.times.open)) * 1000);
        }
        r.lastStateAt = Date.now();
        c.deliveryUs.add(Math.max(0, Date.now() - s.serverTime) * 1000);
        if (lastArrival !== null) {
          const gap = (now - lastArrival) * 1000;
          c.stateGapUs.add(gap);
          if (gap > c.second.gapMaxUs) c.second.gapMaxUs = gap;
          if (gap / 1000 > r.gapMaxMs) r.gapMaxMs = Math.round(gap) / 1000;
        }
        lastArrival = now;
        if (lastTick && lastTick.round === s.round) {
          if (s.tick > lastTick.tick + 1) r.missingTicks += s.tick - lastTick.tick - 1;
          else if (s.tick <= lastTick.tick) r.outOfOrder += 1;
        }
        lastTick = { round: s.round, tick: s.tick };
        last = s;
      });
      joined.onMessage('self', (self: { health?: number; alive: boolean }) => {
        r.selfs += 1;
        health = self.health ?? null;
        r.alive = self.alive;
      });
      joined.onMessage('fx', () => {
        r.fx += 1;
      });
      joined.onMessage('pong', (pong: { t: number }) => {
        const sent = pingsAt.get(pong.t);
        if (sent === undefined) return;
        pingsAt.delete(pong.t);
        rtt = performance.now() - sent;
        c.rttUs.add(rtt * 1000);
        r.pongs += 1;
      });
      joined.onMessage('out', () => {});
      joined.onMessage('end', (end: GameEnd) => {
        r.endReason = end.reason;
        r.times.end = Date.now();
        done = true;
        finish(end);
      });
      joined.onMessage('notice', (notice: { kind: string }) => {
        r.errors.push(`game notice ${notice.kind}`);
        done = true;
        finish(null);
      });
      joined.onDrop((code: number) => {
        r.drops += 1;
        r.errors.push(`game connection dropped (${code}) after ${Math.round(performance.now() - connectedAt)} ms`);
        lastArrival = null;
      });
      joined.onReconnect(() => {
        r.reconnects += 1;
        lastArrival = null;
      });
      joined.onLeave((code: number) => {
        if (room === joined) room = null;
        if (done) return;
        r.errors.push(`game room left with code ${code}`);
        void connect();
      });
    };

    let joins = 0;
    const connect = async (): Promise<void> => {
      const since = Date.now();
      while (!done) {
        try {
          joins += 1;
          if (joins > 1) r.rejoins += 1;
          attach(await this.client.joinById(ticket.roomId, { token: this.token!, tab: this.tab }));
          return;
        } catch (error) {
          const code = (error as { code?: unknown }).code;
          r.errors.push(`game join ${String(code ?? '')} ${String((error as Error).message ?? error)}`.trim());
          if (code === JOIN_REFUSED || code === 522 || code === 524 || Date.now() - since > 120_000) {
            done = true;
            finish(null);
            return;
          }
          await sleep(1000);
        }
      }
    };

    for (const ms of FIRST_PINGS_MS) timers.push(setTimeout(ping, ms));
    const pinger = setInterval(ping, PING_MS);
    timers.push(setTimeout(look, LOOK_EVERY.min));
    await connect();
    await over;
    clearInterval(pinger);
    for (const t of timers) clearTimeout(t);
    if (r.firstStateAt !== null && r.lastStateAt !== null && r.lastStateAt > r.firstStateAt) {
      r.stateRate = Math.round(((r.states - 1) / ((r.lastStateAt - r.firstStateAt) / 1000)) * 100) / 100;
    }
    const left = room as Room | null;
    if (left) {
      left.removeAllListeners();
      left.onMessage('*', () => {});
      await left.leave(true).catch(() => undefined);
    }
    return this.view();
  }
}

function validAnswers(questions: readonly Question[]): Answers {
  return Object.fromEntries(
    questions.map((q) => {
      switch (q.type) {
        case 'single':
          return [q.id, q.expected ?? q.choices[0]!.value];
        case 'multi':
          return [q.id, [q.choices[0]!.value]];
        case 'likert':
          return [q.id, 1];
        case 'slider':
          return [q.id, q.min];
        case 'number':
          return [q.id, q.min ?? 18];
        case 'text':
          return [q.id, q.required ? 'An answer.' : null];
      }
    }),
  );
}
