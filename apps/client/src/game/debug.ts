// An opt-in measuring hook for the live game, used by the network tests (tests/e2e/net). It is on
// only when the page's address has ?debug=1; otherwise gameDebug() gives nothing and no code here
// runs. When on, it records into window.__rcDebug, per drawn frame, where the own player and the
// others are drawn and how far behind the server the others are drawn; every correction of the own
// prediction (its size, and whether it was blended or jumped); key presses; the server's state and
// self messages; dropped connections; pongs; the stage's frame timings; and long tasks.
//
// It wraps methods of the one NetGame instance (and of its clock and predictor, which are private:
// this file reads them by name on purpose, so the game itself carries no measuring code).
import type { Direction, PrivateView } from '@river/engine';
import type { GameSnapshot } from '@river/shared';
import type { FieldFrame } from '../field/frame.js';
import type { FieldStage } from '../field/pixi/stage.js';
import type { NetGame } from './net-game.js';

type Seat = number;
/** [seat, x, y] of a player. */
type Placed = [Seat, number, number];

export interface DebugFrame {
  /** performance.now() of the frame. */
  t: number;
  /** Where the own player is drawn, or null before it is known. */
  x: number | null;
  y: number | null;
  dir: Direction | null;
  /** What is left to blend out of the own position, world units. */
  correction: number;
  predictedTick: number;
  serverTick: number;
  delayMs: number;
  jitterMs: number;
  /** The server time others are drawn at, and the newest snapshot's server time. */
  renderTime: number | null;
  newest: number | null;
  others: Placed[];
}

export interface DebugLog {
  seat: number | null;
  timeOrigin: number;
  frames: DebugFrame[];
  presses: Array<{ t: number; seq: number; dir: Direction }>;
  selfs: Array<{ t: number; tick: number; x: number; y: number; dir: Direction | null; lastSeq: number }>;
  states: Array<{ t: number; serverTime: number; tick: number; round: number; phase: string; players: Placed[] }>;
  /** size: how far the predicted path moved; snapped and jump: drawn at the new place at once, and how far that was. */
  corrections: Array<{ t: number; size: number; snapped: boolean; jump: number; tick: number; round: number }>;
  drops: number[];
  pongs: Array<{ t: number; rtt: number }>;
  stage: Array<{ t: number; fps: number; updateMs: number; worstMs: number; renderer: string }>;
  longTasks: Array<{ t: number; ms: number }>;
  /** True once an array reached its cap and stopped recording. */
  truncated: boolean;
}

interface Hooks {
  onGame?(game: NetGame | null): void;
  onStage?(stage: FieldStage | null): void;
}

/** The private parts of NetGame this file reads. */
interface Internals {
  clock: { renderTime(localNow: number, delayMs: number): number };
  predictor: Predictor | null;
}

interface Predictor {
  readonly drawable: boolean;
  readonly correction: { x: number; y: number };
  round: number;
  drawnX(alpha: number): number;
  drawnY(alpha: number): number;
  reconcile(word: { round: number; me: { tick: number } }, others: unknown, alpha?: number): void;
}

const CAP = 100_000;
/** Corrections smaller than this (world units) are rounding, not worth a row. */
const NOISE = 1e-3;

let hooks: Hooks | null = null;

/** The GameView props that switch the hook on, or nothing without ?debug=1. The same object every call. */
export function gameDebug(): Hooks {
  if (hooks) return hooks;
  hooks = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debug') === '1' ? install() : {};
  return hooks;
}

function install(): Hooks {
  const log: DebugLog = {
    seat: null,
    timeOrigin: performance.timeOrigin,
    frames: [],
    presses: [],
    selfs: [],
    states: [],
    corrections: [],
    drops: [],
    pongs: [],
    stage: [],
    longTasks: [],
    truncated: false,
  };
  const push = <T>(list: T[], row: T) => {
    if (list.length < CAP) list.push(row);
    else log.truncated = true;
  };
  let current: NetGame | null = null;
  let stageTimer: ReturnType<typeof setInterval> | undefined;

  try {
    new PerformanceObserver((entries) => {
      for (const e of entries.getEntries()) push(log.longTasks, { t: e.startTime, ms: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    // Long tasks are not reported in every browser.
  }

  (window as unknown as { __rcDebug: unknown }).__rcDebug = {
    log,
    stats: () => current?.stats(performance.now()) ?? null,
  };

  function wrap(game: NetGame): void {
    log.seat = game.seat;
    const inner = game as unknown as Internals;
    let renderTime: number | null = null;
    const renderOf = inner.clock.renderTime.bind(inner.clock);
    inner.clock.renderTime = (localNow, delayMs) => (renderTime = renderOf(localNow, delayMs));

    const fill = game.fill.bind(game);
    game.fill = (now: number, frame: FieldFrame) => {
      renderTime = null;
      fill(now, frame);
      const stats = game.stats(now);
      let x: number | null = null;
      let y: number | null = null;
      let dir: Direction | null = null;
      const others: Placed[] = [];
      for (let i = 0; i < frame.playerCount; i++) {
        const p = frame.players[i]!;
        if (p.seat === game.seat) {
          x = p.x;
          y = p.y;
          dir = p.dir;
        } else others.push([p.seat, p.x, p.y]);
      }
      push(log.frames, {
        t: now,
        x,
        y,
        dir,
        correction: stats.correction,
        predictedTick: stats.predictedTick,
        serverTick: stats.serverTick,
        delayMs: stats.delayMs,
        jitterMs: stats.jitterMs,
        renderTime,
        newest: game.latest?.serverTime ?? null,
        others,
      });
    };

    const onState = game.onState.bind(game);
    game.onState = (snapshot: GameSnapshot, arrival: number) => {
      push(log.states, {
        t: arrival,
        serverTime: snapshot.serverTime,
        tick: snapshot.tick,
        round: snapshot.round,
        phase: snapshot.phase,
        players: snapshot.players.map((p): Placed => [p.seat, p.x, p.y]),
      });
      onState(snapshot, arrival);
    };

    const onSelf = game.onSelf.bind(game);
    game.onSelf = (view: PrivateView) => {
      push(log.selfs, { t: performance.now(), tick: view.me.tick, x: view.me.x, y: view.me.y, dir: view.me.dir, lastSeq: view.lastSeq });
      onSelf(view);
    };

    const onPress = game.onPress.bind(game);
    game.onPress = (dir: Direction, seq: number, now: number) => {
      push(log.presses, { t: now, seq, dir });
      onPress(dir, seq, now);
    };

    const onPong = game.onPong.bind(game);
    game.onPong = (sentAt: number, serverTime: number, arrival: number) => {
      push(log.pongs, { t: arrival, rtt: arrival - sentAt });
      onPong(sentAt, serverTime, arrival);
    };

    const onLost = game.onConnectionLost.bind(game);
    game.onConnectionLost = (now: number) => {
      push(log.drops, performance.now());
      onLost(now);
    };

    const predictor = inner.predictor;
    if (predictor) {
      const reconcile = predictor.reconcile.bind(predictor);
      predictor.reconcile = (word, others, alpha = 1) => {
        const known = predictor.drawable;
        const sameRound = known && word.round === predictor.round;
        const drawnX = predictor.drawnX(alpha);
        const drawnY = predictor.drawnY(alpha);
        // The predicted path before and after, without what is still being blended out.
        const oldX = drawnX - predictor.correction.x;
        const oldY = drawnY - predictor.correction.y;
        reconcile(word, others, alpha);
        if (!sameRound) return;
        const newX = predictor.drawnX(alpha) - predictor.correction.x;
        const newY = predictor.drawnY(alpha) - predictor.correction.y;
        const size = Math.hypot(oldX - newX, oldY - newY);
        if (size < NOISE) return;
        // A blended correction leaves the drawn position where it was; a jump moves it at once.
        const jump = Math.hypot(predictor.drawnX(alpha) - drawnX, predictor.drawnY(alpha) - drawnY);
        push(log.corrections, { t: performance.now(), size, snapped: jump > NOISE, jump, tick: word.me.tick, round: word.round });
      };
    }
  }

  return {
    onGame(game) {
      current = game;
      if (game) wrap(game);
    },
    onStage(stage) {
      clearInterval(stageTimer);
      if (!stage) return;
      stageTimer = setInterval(() => {
        try {
          const s = stage.stats();
          push(log.stage, { t: performance.now(), fps: s.fps, updateMs: s.updateMs, worstMs: s.worstMs, renderer: s.renderer });
        } catch {
          // The stage was destroyed (FieldCanvas does not say so when it unmounts).
          clearInterval(stageTimer);
        }
      }, 1000);
    },
  };
}
