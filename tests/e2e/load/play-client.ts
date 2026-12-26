// One play-site load client (`npm run load -- --play <n>`): does what a visitor's browser does for
// a game with computer players, over the same HTTP API and game room, with @colyseus/sdk. It visits,
// starts a solo game, joins it with the game token, plays the whole game with the plan in policy.ts
// at a person's pace (as the study clients do), and asks for the result when the game is over.
// Everything it sees is counted for the load report. Never throws: failures go in `result.errors`.
import type { Client, Room } from '@colyseus/sdk';
import { bearer, GAME_TOKEN_HEADER, PLAY_PATHS, TAB_HEADER, type GameEnd, type GameSnapshot, type PlayAnswer, type PlayPlace } from '@river/shared';
import { pressFor, type Direction, type Role } from './policy.js';
import { Histogram } from './stats.js';

export interface PlayClientResult {
  index: number;
  role: Role;
  gameId: string | null;
  /** The play site said no to the game (play_busy's reason, play_closed...), or null. */
  refused: string | null;
  /** The game room's end reason, and the result page's (time, all_out, interrupted, abandoned, left). */
  endReason: string | null;
  resultEndReason: string | null;
  secondsPlayed: number | null;
  states: number;
  missingTicks: number;
  gapMaxMs: number;
  presses: number;
  http: { calls: number; statuses: Record<string, number> };
  errors: string[];
  times: { open: number; game: number | null; firstState: number | null; end: number | null; result: number | null };
}

const DESKTOP = { width: 1280, height: 800, mobile: false, pointer: 'fine' as const };
const LOOK_EVERY = { min: 200, max: 450 };
const PING_MS = 2000;
const STUCK_UNITS = 0.2;
/** A whole visit may take this long (the ramp, a 185-second game, the result). */
const GIVE_UP_MS = 10 * 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alnum = (n: number) => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: { error?: string; busy?: string; why?: string } | null,
  ) {
    super(`HTTP ${status}: ${JSON.stringify(body).slice(0, 200)}`);
  }
}

export class PlayLoadClient {
  readonly result: PlayClientResult;
  private readonly tab = `tab-${alnum(12)}`;
  private visitor: string | null = null;
  private gameToken: string | null = null;

  constructor(
    private readonly base: string,
    private readonly choice: { preset: string; rules: string },
    private readonly client: Client,
    /** Gaps between two `state` messages, µs, shared by the driver's clients. */
    private readonly gaps: Histogram,
    index: number,
    role: Role,
  ) {
    this.result = {
      index,
      role,
      gameId: null,
      refused: null,
      endReason: null,
      resultEndReason: null,
      secondsPlayed: null,
      states: 0,
      missingTicks: 0,
      gapMaxMs: 0,
      presses: 0,
      http: { calls: 0, statuses: {} },
      errors: [],
      times: { open: Date.now(), game: null, firstState: null, end: null, result: null },
    };
  }

  async run(): Promise<PlayClientResult> {
    const r = this.result;
    r.times.open = Date.now();
    try {
      await this.http('POST', PLAY_PATHS.visit, { tab: this.tab, device: DESKTOP });
      let answer: PlayAnswer;
      try {
        answer = await this.http<PlayAnswer>('POST', PLAY_PATHS.solo, this.choice);
      } catch (error) {
        if (error instanceof HttpError && error.status === 503) {
          r.refused = error.body?.busy ?? error.body?.why ?? error.body?.error ?? 'refused';
          return r;
        }
        throw error;
      }
      this.visitor = answer.token;
      const place = answer.place;
      if (place.at !== 'game') throw new Error(`a solo game answered the place ${place.at}`);
      this.gameToken = place.token;
      r.gameId = place.game.gameId;
      r.times.game = Date.now();
      await this.play(place.game.roomId, place.game.seat);
      await this.readResult();
    } catch (error) {
      r.errors.push(String((error as Error)?.message ?? error));
    }
    return r;
  }

  private async http<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const h = this.result.http;
    h.calls += 1;
    const headers: Record<string, string> = { accept: 'application/json', [TAB_HEADER]: this.tab };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.visitor) headers.authorization = bearer(this.visitor);
    if (this.gameToken) headers[GAME_TOKEN_HEADER] = this.gameToken;
    const reply = await fetch(`${this.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    h.statuses[String(reply.status)] = (h.statuses[String(reply.status)] ?? 0) + 1;
    const text = await reply.text();
    const payload = text ? JSON.parse(text) : null;
    if (reply.status >= 200 && reply.status < 300) return payload as T;
    throw new HttpError(reply.status, payload);
  }

  /** Joins the game room and plays until its end (or the room closes on us). */
  private async play(roomId: string, seat: number): Promise<void> {
    const r = this.result;
    let room: Room;
    try {
      room = await this.client.joinById(roomId, { token: this.gameToken!, tab: this.tab });
    } catch (error) {
      throw new Error(`game join ${String((error as { code?: unknown }).code ?? '')} ${String((error as Error).message ?? error)}`.trim());
    }
    let last: GameSnapshot | null = null;
    let health: number | null = null;
    let lastArrival: number | null = null;
    let lastTick: { round: number; tick: number } | null = null;
    let seq = 0;
    let done = false;
    let seenAt: { x: number; y: number } | null = null;
    const timers: NodeJS.Timeout[] = [];
    const over = new Promise<void>((resolve) => {
      room.onMessage('state', (s: GameSnapshot) => {
        const now = performance.now();
        r.states += 1;
        r.times.firstState ??= Date.now();
        if (lastArrival !== null) {
          const gap = (now - lastArrival) * 1000;
          this.gaps.add(gap);
          if (gap / 1000 > r.gapMaxMs) r.gapMaxMs = Math.round(gap) / 1000;
        }
        lastArrival = now;
        if (lastTick && lastTick.round === s.round && s.tick > lastTick.tick + 1) r.missingTicks += s.tick - lastTick.tick - 1;
        lastTick = { round: s.round, tick: s.tick };
        last = s;
      });
      room.onMessage('self', (self: { health?: number }) => {
        health = self.health ?? null;
      });
      for (const type of ['welcome', 'fx', 'pong', 'out']) room.onMessage(type, () => {});
      room.onMessage('end', (end: GameEnd) => {
        r.endReason = end.reason;
        r.times.end = Date.now();
        done = true;
        resolve();
      });
      room.onMessage('notice', (notice: { kind: string }) => {
        r.errors.push(`game notice ${notice.kind}`);
        done = true;
        resolve();
      });
      room.onLeave((code: number) => {
        if (!done) r.errors.push(`game room left with code ${code}`);
        done = true;
        resolve();
      });
    });
    const look = () => {
      if (done) return;
      timers.push(setTimeout(look, LOOK_EVERY.min + Math.random() * (LOOK_EVERY.max - LOOK_EVERY.min)));
      const seen = last as GameSnapshot | null;
      if (!seen || seen.phase !== 'playing') return;
      const mine = seen.players.find((p) => p.seat === seat);
      const stuck = Boolean(mine && seenAt && mine.dir !== null && Math.abs(mine.x - seenAt.x) + Math.abs(mine.y - seenAt.y) < STUCK_UNITS);
      seenAt = mine ? { x: mine.x, y: mine.y } : null;
      const dir: Direction | null = pressFor(seen, seat, health, r.role, Math.random, stuck);
      if (!dir) return;
      seq += 1;
      room.send('dir', { seq, dir });
      r.presses += 1;
    };
    const pinger = setInterval(() => {
      if (!done) room.send('ping', { t: performance.now() });
    }, PING_MS);
    timers.push(setTimeout(look, LOOK_EVERY.min));
    const limit = setTimeout(() => {
      if (!done) r.errors.push(`the game did not end within ${GIVE_UP_MS / 60_000} minutes`);
      done = true;
      void room.leave(true);
    }, GIVE_UP_MS);
    await over;
    clearTimeout(limit);
    clearInterval(pinger);
    for (const t of timers) clearTimeout(t);
    room.removeAllListeners();
    room.onMessage('*', () => {});
    await room.leave(true).catch(() => undefined);
  }

  /** The result page's place, asked for until the site has made the result (a moment after the end). */
  private async readResult(): Promise<void> {
    const r = this.result;
    for (let i = 0; i < 30; i++) {
      const answer = await this.http<{ place: PlayPlace }>('GET', PLAY_PATHS.place);
      if (answer.place.at === 'result') {
        r.resultEndReason = answer.place.result.endReason;
        r.secondsPlayed = answer.place.result.secondsPlayed;
        r.times.result = Date.now();
        return;
      }
      await sleep(1000);
    }
    r.errors.push('no result within 30 s of the end');
  }
}
