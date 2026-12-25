// A scripted participant that does what the browser does, over the same HTTP API and Colyseus
// rooms, with @colyseus/sdk: opens the study link, finishes every step, waits in the queue
// (confirming every ready check it is asked to), plays with random key presses, answers the
// questions after the game and reads the done screen. It keeps going through a bad network the
// way the browser does: HTTP calls are tried again and the session is asked where it is; the
// SDK's own reconnection comes first, and when it gives up the room is joined again with the
// session token. Everything that happens is kept in `trace` for the test to check.
import { Client, type Room } from '@colyseus/sdk';
import {
  API_PATHS,
  bearer,
  PROLIFIC_PARAMS,
  ROOMS,
  studyQuiz,
  TAB_HEADER,
  type Answers,
  type ConditionRules,
  type Finish,
  type GameEnd,
  type GameTicket,
  type GameWelcome,
  type GameSnapshot,
  type Question,
  type QueueStatus,
  type ReadyCheck,
  type SessionView,
  type StepRequest,
  type Study,
} from '@river/shared';

export interface StudyRules {
  study: Study;
  rules: ConditionRules;
}

export interface Range {
  min: number;
  max: number;
}

export interface ParticipantPlan {
  name: string;
  /** A random direction key every so often during play, ms. */
  pressEvery: Range;
  /** Confirm ready checks (default true). With false the participant never confirms. */
  confirm?: boolean;
  /**
   * When the game's own clock reaches `atPlayMs` of play (or at the first state after that, for a
   * participant whose join was held up), the participant's connection is cut and it does not
   * reconnect for `forMs` (null: it never comes back to the game, and only asks the session where
   * it is once the game is surely over). Timed by the game and not from the join, so a join the
   * network delayed does not move the absence towards the end, where it would be too short to count.
   */
  vanish?: { atPlayMs: number; forMs: number | null };
  /** Stop once the session reaches this step (for queue tests). */
  stopAt?: 'waiting' | 'game' | null;
}

export interface WelcomeRecord {
  at: number;
  seat: number;
  letter: string;
  how: 'join' | 'reconnect';
}

export interface Trace {
  name: string;
  pid: string;
  tab: string;
  sessionId: string | null;
  steps: Array<{ step: string; at: number }>;
  http: { calls: number; networkErrors: number; retried: number; wrongStep: number; statuses: Record<string, number> };
  queue: {
    joins: number;
    joinErrors: string[];
    drops: number;
    reconnects: number;
    leaves: Array<{ at: number; code: number }>;
    readyChecks: Array<{ at: number; check: ReadyCheck }>;
    readySent: number;
    missed: number;
    statuses: Array<{ at: number; status: QueueStatus }>;
    seated: GameTicket | null;
    released: string | null;
    notices: string[];
    refused: number;
  };
  game: {
    ticket: GameTicket | null;
    joins: number;
    joinErrors: string[];
    welcomes: WelcomeRecord[];
    drops: Array<{ at: number; code: number }>;
    reconnects: number[];
    leaves: Array<{ at: number; code: number }>;
    rejoins: number;
    refused: number;
    gone: number;
    states: number;
    /** Arrival time and tick of each state, for gaps and progress. */
    stateLog: Array<{ at: number; tick: number; round: number; phase: string }>;
    pressesSent: number;
    end: GameEnd | null;
    out: boolean;
    notices: string[];
    vanished: { at: number; back: number | null } | null;
  };
  finish: Finish | null;
  errors: string[];
}

const DESKTOP = { width: 1280, height: 800, mobile: false, pointer: 'fine' as const };
const DIRS = ['up', 'down', 'left', 'right'] as const;
const HTTP_GIVE_UP_MS = 120_000;
const REJOIN_GIVE_UP_MS = 120_000;
const JOIN_REFUSED = 525;
const ROOM_GONE = [522, 524];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alnum = (n: number) => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
const draw = (r: Range) => r.min + Math.random() * (r.max - r.min);

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`HTTP ${status}: ${JSON.stringify(body)}`);
  }
}

export class Participant {
  readonly trace: Trace;
  private token: string | null = null;
  private readonly client: Client;
  private gameRoom: Room | null = null;
  private queueRoom: Room | null = null;
  /** Lets the test cut this participant's game connection (set by the test). */
  cutMe: ((colyseusSessionId: string) => void) | null = null;
  /** Called right after each ready check is handled (and 'ready' sent, if it was), with the queue connection's id. */
  onReadyCheck: ((check: ReadyCheck, connection: string) => void) | null = null;

  constructor(
    readonly base: string,
    readonly studyId: string,
    private readonly rules: StudyRules,
    readonly plan: ParticipantPlan,
  ) {
    this.client = new Client(base);
    this.trace = {
      name: plan.name,
      pid: alnum(24),
      tab: `tab-${alnum(12)}`,
      sessionId: null,
      steps: [],
      http: { calls: 0, networkErrors: 0, retried: 0, wrongStep: 0, statuses: {} },
      queue: { joins: 0, joinErrors: [], drops: 0, reconnects: 0, leaves: [], readyChecks: [], readySent: 0, missed: 0, statuses: [], seated: null, released: null, notices: [], refused: 0 },
      game: {
        ticket: null,
        joins: 0,
        joinErrors: [],
        welcomes: [],
        drops: [],
        reconnects: [],
        leaves: [],
        rejoins: 0,
        refused: 0,
        gone: 0,
        states: 0,
        stateLog: [],
        pressesSent: 0,
        end: null,
        out: false,
        notices: [],
        vanished: null,
      },
      finish: null,
      errors: [],
    };
  }

  private queuePausedUntil = 0;

  /**
   * As if the browser lost the waiting room for `ms` (the SDK gives up at once): its reconnection
   * is switched off and, once the test cuts the connection, it joins again only after `ms`, with a
   * new connection. Returns the queue connection's id for the test to cut, or null.
   */
  loseQueueFor(ms: number): string | null {
    const room = this.queueRoom;
    if (!room) return null;
    room.reconnection.enabled = false;
    this.queuePausedUntil = Date.now() + ms;
    return room.sessionId;
  }

  /** The participant's Colyseus session id in the game room now, if connected. */
  get gameConnection(): string | null {
    return this.gameRoom?.sessionId ?? null;
  }

  get queueConnection(): string | null {
    return this.queueRoom?.sessionId ?? null;
  }

  /** Goes through the whole study; resolves with the last view (done, or the stop step). */
  async run(): Promise<SessionView> {
    let view = await this.open();
    for (;;) {
      this.trace.steps.push({ step: view.step, at: Date.now() });
      if (this.plan.stopAt && view.step === this.plan.stopAt) return view;
      switch (view.step) {
        case 'done':
          this.trace.finish = view.finish;
          return view;
        case 'waiting':
          view = await this.waitInQueue();
          break;
        case 'game':
          view = await this.play(view.game);
          break;
        default:
          view = await this.submit(this.submissionFor(view.step));
      }
    }
  }

  // ---------------------------------------------------------------- HTTP

  private async open(): Promise<SessionView> {
    const query = `?${PROLIFIC_PARAMS.map((p, i) => `${p}=${i === 0 ? this.trace.pid : alnum(24)}`).join('&')}`;
    const body = { study: this.studyId, query, device: DESKTOP, tab: this.trace.tab };
    const reply = await this.http<{ token: string; session: SessionView }>('POST', API_PATHS.session, body, false);
    this.token = reply.token;
    this.trace.sessionId = reply.session.sessionId;
    return reply.session;
  }

  /** GET /api/session, tried until it answers. */
  view(): Promise<SessionView> {
    return this.http<SessionView>('GET', API_PATHS.session, undefined, true);
  }

  /**
   * Finishes a step. When the answer is lost on the way (a cut), the step may have been taken:
   * the session then says where it is, as the browser's wrong_step handling does.
   */
  private async submit(request: StepRequest): Promise<SessionView> {
    try {
      return await this.http<SessionView>('POST', API_PATHS.step, request, true, false);
    } catch (error) {
      if (error instanceof HttpError && error.status === 409) {
        this.trace.http.wrongStep += 1;
        return this.view();
      }
      if (error instanceof HttpError) throw error;
      // Lost on the way: where is the session now? If it did not move on, try again.
      const view = await this.view();
      if (view.step !== request.step) return view;
      return this.submit(request);
    }
  }

  /**
   * One HTTP call through the proxy. Network failures are tried again with growing pauses (as the
   * browser does) unless `retry` is false, in which case they throw (after counting).
   */
  private async http<T>(method: 'GET' | 'POST', path: string, body: unknown, auth: boolean, retry = true): Promise<T> {
    const started = Date.now();
    for (let attempt = 1; ; attempt++) {
      this.trace.http.calls += 1;
      const headers: Record<string, string> = { accept: 'application/json', [TAB_HEADER]: this.trace.tab };
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (auth && this.token) headers.authorization = bearer(this.token);
      let status: number;
      let payload: unknown;
      try {
        const reply = await fetch(`${this.base}${path}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(15_000),
        });
        status = reply.status;
        const text = await reply.text();
        payload = text ? JSON.parse(text) : null;
      } catch (error) {
        this.trace.http.networkErrors += 1;
        if (!retry || Date.now() - started > HTTP_GIVE_UP_MS) throw error;
        this.trace.http.retried += 1;
        await sleep(Math.min(8000, 250 * 2 ** attempt));
        continue;
      }
      this.trace.http.statuses[String(status)] = (this.trace.http.statuses[String(status)] ?? 0) + 1;
      if (status >= 200 && status < 300) return payload as T;
      if (status === 429 || status >= 502) {
        await sleep(Math.min(8000, 500 * 2 ** attempt));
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
        return { step, summary: { secondsPlayed: 10, score: 1, eaten: 1, cleaned: 0, out: false, presses: 9, endedEarly: false }, timing };
      default:
        throw new Error(`${this.plan.name}: the browser cannot finish the ${step} step`);
    }
  }

  // ---------------------------------------------------------------- the queue

  /** In the waiting room until seated or released; then the session's next view. */
  private async waitInQueue(): Promise<SessionView> {
    const q = this.trace.queue;
    let finished = false;
    let rejoinWait = 500;
    while (!finished) {
      let room: Room;
      try {
        q.joins += 1;
        room = await this.client.joinOrCreate(ROOMS.queue, { token: this.token!, tab: this.trace.tab });
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        q.joinErrors.push(`${String(code ?? '')} ${String((error as Error).message ?? error)}`.trim());
        if (code === JOIN_REFUSED) {
          // Not at the waiting step any more (seated or released while away), or another tab.
          q.refused += 1;
          const view = await this.view();
          if (view.step !== 'waiting') return view;
        }
        await sleep(rejoinWait);
        rejoinWait = Math.min(8000, rejoinWait * 2);
        continue;
      }
      rejoinWait = 500;
      this.queueRoom = room;
      const outcome = await new Promise<'seated' | 'released' | 'notice' | 'left'>((resolve) => {
        room.onMessage('status', (status: QueueStatus) => q.statuses.push({ at: Date.now(), status }));
        room.onMessage('ready_check', (check: ReadyCheck) => {
          q.readyChecks.push({ at: Date.now(), check });
          if (!check.youConfirmed && this.plan.confirm !== false) {
            room.send('ready', {});
            q.readySent += 1;
          }
          this.onReadyCheck?.(check, room.sessionId);
        });
        room.onMessage('missed', () => {
          q.missed += 1;
          room.send('back', {});
        });
        room.onMessage('seated', (ticket: GameTicket) => {
          q.seated = ticket;
          resolve('seated');
        });
        room.onMessage('released', ({ outcome }: { outcome: string }) => {
          q.released = outcome;
          resolve('released');
        });
        room.onMessage('notice', (notice: { kind: string }) => {
          q.notices.push(notice.kind);
          resolve('notice');
        });
        room.onDrop(() => (q.drops += 1));
        room.onReconnect(() => (q.reconnects += 1));
        room.onLeave((code: number) => {
          q.leaves.push({ at: Date.now(), code });
          resolve('left');
        });
      });
      this.queueRoom = null;
      if (outcome === 'left') {
        await sleep(Math.max(0, this.queuePausedUntil - Date.now()));
        continue;
      }
      finished = true;
      room.removeAllListeners();
      room.onMessage('*', () => {});
      await room.leave(true).catch(() => undefined);
      if (outcome === 'notice') this.trace.errors.push(`queue notice ${q.notices.join(',')}`);
    }
    return this.view();
  }

  // ---------------------------------------------------------------- the game

  /** Plays the game on the ticket until it ends for this participant; then the session's next view. */
  private async play(ticket: GameTicket): Promise<SessionView> {
    const g = this.trace.game;
    g.ticket = ticket;
    let seq = 0;
    let done = false;
    let away = false;
    let pressTimer: NodeJS.Timeout | undefined;
    let resolveDone!: (why: string) => void;
    const over = new Promise<string>((r) => (resolveDone = r));
    let rejoinSince: number | null = null;
    let rejoinWait = 500;

    const press = () => {
      pressTimer = setTimeout(press, draw(this.plan.pressEvery));
      const room = this.gameRoom;
      if (!room || away || done || room.reconnection.isReconnecting || g.welcomes.length === 0) return;
      seq += 1;
      room.send('dir', { seq, dir: DIRS[Math.floor(Math.random() * DIRS.length)]! });
      g.pressesSent += 1;
    };

    const vanish = () => {
      const plan = this.plan.vanish!;
      const room = this.gameRoom;
      away = true;
      g.vanished = { at: Date.now(), back: null };
      if (room) {
        room.reconnection.enabled = false;
        this.cutMe?.(room.sessionId);
      }
      if (plan.forMs === null) {
        // Gone for good: it comes back only to ask the session where it is.
        done = true;
        resolveDone('vanished');
      } else {
        setTimeout(() => {
          away = false;
          g.vanished!.back = Date.now();
          if (!this.gameRoom && !done) void connect();
        }, plan.forMs);
      }
    };

    const attach = (room: Room) => {
      this.gameRoom = room;
      room.reconnection.minUptime = 0;
      room.onMessage('welcome', (welcome: GameWelcome) => {
        g.welcomes.push({ at: Date.now(), seat: welcome.seat, letter: welcome.letter, how: g.welcomes.length === 0 ? 'join' : 'reconnect' });
      });
      room.onMessage('state', (s: GameSnapshot) => {
        g.states += 1;
        g.stateLog.push({ at: Date.now(), tick: s.tick, round: s.round, phase: s.phase });
        const plan = this.plan.vanish;
        if (plan && g.vanished === null && s.phase === 'playing' && s.t * 1000 >= plan.atPlayMs) vanish();
      });
      room.onMessage('self', () => {});
      room.onMessage('fx', () => {});
      room.onMessage('pong', () => {});
      room.onMessage('end', (end: GameEnd) => {
        g.end = end;
        done = true;
        resolveDone('end');
      });
      room.onMessage('out', () => {
        g.out = true;
      });
      room.onMessage('notice', (notice: { kind: string }) => {
        g.notices.push(notice.kind);
        if (notice.kind !== 'server_restarting') {
          done = true;
          resolveDone(`notice ${notice.kind}`);
        }
      });
      room.onDrop((code: number) => g.drops.push({ at: Date.now(), code }));
      room.onReconnect(() => g.reconnects.push(Date.now()));
      room.onLeave((code: number) => {
        g.leaves.push({ at: Date.now(), code });
        if (this.gameRoom === room) this.gameRoom = null;
        room.removeAllListeners();
        if (done || code === 4000) {
          done = true;
          resolveDone(`left ${code}`);
          return;
        }
        // The SDK gave up (or was told not to try): join again with the token, unless away on purpose.
        if (!away) void connect();
      });
      room.send('ping', { t: performance.now() });
    };

    const connect = async (): Promise<void> => {
      rejoinSince ??= Date.now();
      while (!done && !away) {
        try {
          g.joins += 1;
          if (g.joins > 1) g.rejoins += 1;
          const room = await this.client.joinById(ticket.roomId, { token: this.token!, tab: this.trace.tab });
          rejoinSince = null;
          rejoinWait = 500;
          if (done) {
            void room.leave(true);
            return;
          }
          attach(room);
          return;
        } catch (error) {
          const code = (error as { code?: unknown }).code;
          g.joinErrors.push(`${String(code ?? '')} ${String((error as Error).message ?? error)}`.trim());
          if (code === JOIN_REFUSED) {
            g.refused += 1;
            done = true;
            resolveDone('refused');
            return;
          }
          if (typeof code === 'number' && ROOM_GONE.includes(code)) {
            g.gone += 1;
            done = true;
            resolveDone('gone');
            return;
          }
          if (Date.now() - rejoinSince! > REJOIN_GIVE_UP_MS) {
            this.trace.errors.push('gave up joining the game');
            done = true;
            resolveDone('lost');
            return;
          }
          await sleep(rejoinWait);
          rejoinWait = Math.min(8000, rejoinWait * 2);
        }
      }
    };

    pressTimer = setTimeout(press, draw(this.plan.pressEvery));
    void connect();
    const why = await over;
    clearTimeout(pressTimer);
    const room = this.gameRoom;
    this.gameRoom = null;
    if (room) {
      room.removeAllListeners();
      room.onMessage('*', () => {});
      await room.leave(true).catch(() => undefined);
    }
    if (why === 'lost') this.trace.errors.push('the game connection was lost');
    if (why === 'vanished') {
      for (;;) {
        await sleep(3000);
        const view = await this.view();
        if (view.step !== 'game') return view;
      }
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
          return [q.id, q.min ?? 1];
        case 'text':
          return [q.id, q.required ? 'An answer.' : null];
      }
    }),
  );
}
