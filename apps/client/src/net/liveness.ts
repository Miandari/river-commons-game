// Whether a connection that has not closed is still alive. A laptop that sleeps, or Wi-Fi that
// passes nothing, can leave a WebSocket open for a long time with nothing coming through: the
// server has dropped this browser after a few seconds, but the page heard nothing of it (Chrome
// finds out after about 45 s, Firefox after up to about 10 minutes). The rooms send regularly (the
// waiting room every second, the game every tick), so a long silence while they should be talking
// means the link is gone, and the screen can say so and reconnect at once.

export interface LivenessTimers {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/** Where the page says it may have been asleep: shown again, or back online. */
export interface Wakeups {
  listen(wake: () => void): () => void;
}

export interface LivenessOptions {
  /** Nothing heard for longer than this, while the room should be talking, means the link is gone. */
  limitMs: number;
  /** Whether the room is sending regularly now (the connection is open and the room talks in this phase). */
  expecting(): boolean;
  /** The link has been silent past the limit. Called once per silence. */
  onSilent(): void;
  timers: LivenessTimers;
  wakeups?: Wakeups;
}

/** How often the silence is checked. */
export const CHECK_MS = 500;
/**
 * After the page wakes (shown again, back online, or checks that ran late because the computer
 * slept or the tab was frozen), messages that waited in the browser are handled first: the
 * silence is judged only after this long, so a wake is caught quickly without false alarms.
 */
export const WAKE_GRACE_MS = 1000;
/** A check this much later than planned means the page did not run meanwhile. */
const LATE_MS = 1000;

/** Visible again, and online again. */
export const PAGE_WAKEUPS: Wakeups = {
  listen(wake) {
    if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
    const visible = () => {
      if (document.visibilityState === 'visible') wake();
    };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', wake);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', wake);
    };
  },
};

export class Liveness {
  private lastHeard = 0;
  private lastCheck = 0;
  /** Silence is not judged before this (a wake's grace). */
  private judgeFrom = 0;
  private said = false;
  private interval: unknown = null;
  private grace: unknown = null;
  private stopWakeups: (() => void) | null = null;

  constructor(private readonly options: LivenessOptions) {}

  /** Starts watching; the silence counts from now. */
  start(): void {
    if (this.interval !== null) return;
    const { timers } = this.options;
    this.heard();
    this.lastCheck = timers.now();
    this.interval = timers.setInterval(() => this.check(), CHECK_MS);
    this.stopWakeups = (this.options.wakeups ?? PAGE_WAKEUPS).listen(() => this.wake());
  }

  stop(): void {
    const { timers } = this.options;
    if (this.interval !== null) timers.clearInterval(this.interval);
    if (this.grace !== null) timers.clearTimeout(this.grace);
    this.interval = null;
    this.grace = null;
    this.stopWakeups?.();
    this.stopWakeups = null;
  }

  /** A message came: the link is alive. Also when counting starts afresh (a new connection). */
  heard(): void {
    this.lastHeard = this.options.timers.now();
    this.said = false;
  }

  private check(): void {
    const now = this.options.timers.now();
    const late = now - this.lastCheck > CHECK_MS + LATE_MS;
    this.lastCheck = now;
    if (late) this.wake();
    else this.judge();
  }

  /** The page may have been asleep: judge once its waiting messages have had a moment. */
  private wake(): void {
    const { timers } = this.options;
    this.judgeFrom = timers.now() + WAKE_GRACE_MS;
    if (this.grace !== null) timers.clearTimeout(this.grace);
    this.grace = timers.setTimeout(() => {
      this.grace = null;
      this.judge();
    }, WAKE_GRACE_MS);
  }

  private judge(): void {
    const now = this.options.timers.now();
    // Silence counts only while the room should be talking.
    if (!this.options.expecting()) {
      this.lastHeard = now;
      return;
    }
    if (now < this.judgeFrom || this.said) return;
    if (now - this.lastHeard > this.options.limitMs) {
      this.said = true;
      this.options.onSilent();
    }
  }
}

/**
 * While the SDK reconnects, an attempt that cannot connect fails within moments and it tries again
 * within a second. One attempt that has gone on this long is stuck: its socket opened and then
 * heard nothing (a link that went silent again), and the SDK would wait on it for good.
 */
export const STUCK_ATTEMPT_MS = 6000;

/**
 * Watches the SDK's reconnection (its live `retryCount`) and calls `onStuck` once when one attempt
 * has gone on for STUCK_ATTEMPT_MS. Returns a function that stops watching.
 */
export function watchReconnection(reconnection: { retryCount?: number } | undefined, timers: LivenessTimers, onStuck: () => void): () => void {
  if (!reconnection) return () => {};
  let count = reconnection.retryCount ?? 0;
  let since = timers.now();
  const handle = timers.setInterval(() => {
    const now = timers.now();
    const current = reconnection.retryCount ?? 0;
    if (current !== count) {
      count = current;
      since = now;
      return;
    }
    if (now - since >= STUCK_ATTEMPT_MS) {
      timers.clearInterval(handle);
      onStuck();
    }
  }, 1000);
  return () => timers.clearInterval(handle);
}

/** A join that has not answered for this long is given up (and left if it answers later). */
export const JOIN_TIMEOUT_MS = 10_000;

/** The join's room, or a rejection after `ms`; a room that comes later is left. */
export function joinWithin<R extends { leave(consented?: boolean): Promise<unknown> }>(join: Promise<R>, ms: number, timers: LivenessTimers): Promise<R> {
  return new Promise<R>((resolve, reject) => {
    let late = false;
    const timer = timers.setTimeout(() => {
      late = true;
      reject(new Error(`The join had no answer in ${ms / 1000} s.`));
    }, ms);
    join.then(
      (room) => {
        if (late) {
          void room.leave(true).catch(() => undefined);
          return;
        }
        timers.clearTimeout(timer);
        resolve(room);
      },
      (error: unknown) => {
        if (late) return;
        timers.clearTimeout(timer);
        reject(error);
      },
    );
  });
}
