// Buffered writing of a game's rows (SPEC 12: in batches, inside a transaction, at least once a
// second, so a crash loses at most about a second). A game room adds each tick's events and
// positions, and its connection rows, to its GameWriter. GameWriters flushes the writers on one
// timer, spread over the second: each writer has its own turn, so that one turn of the timer
// writes a few games and never holds the game loop for long.
import type { GameEvent, PositionRow } from '@river/engine';
import type { Logger } from '../log.js';
import type { NewConnection } from './repos/connections.js';
import type { RowRepo } from './repos/rows.js';

export interface WriterOptions {
  /** Most time a row waits in memory: each writer is flushed this often. Default 1000 ms. */
  flushMs?: number;
  /**
   * Turns of the timer in each flushMs; the writers are shared out among them, so a turn flushes
   * about 1/turns of the games. Default 10 (a turn every 100 ms).
   */
  turns?: number;
  /** A writer with this many rows waiting writes them at once. Default 5000. */
  maxPending?: number;
  log: Logger;
}

/** What one engine step returns; StepResult fits. */
export interface StepRows {
  events: readonly GameEvent[];
  positions: readonly PositionRow[];
}

export class GameWriter {
  private events: GameEvent[] = [];
  private positions: PositionRow[] = [];
  private connections: NewConnection[] = [];
  private failing = false;
  private closed = false;
  private detached = false;
  private markWritten!: () => void;
  /** Resolves once the writer is closed and every row it was given is in the database. */
  readonly written = new Promise<void>((resolve) => (this.markWritten = resolve));

  /** @internal Made by GameWriters.open. */
  constructor(
    readonly gameId: string,
    /** @internal The timer's turn this writer is flushed on. */
    readonly turn: number,
    private readonly rows: RowRepo,
    private readonly maxPending: number,
    private readonly log: Logger,
    private readonly detach: (writer: GameWriter) => void,
  ) {}

  /** Adds one tick's rows. They reach the database at the next flush. */
  add(rows: StepRows): void {
    if (this.closed) throw new Error(`The writer for game ${this.gameId} is closed.`);
    for (const e of rows.events) this.events.push(e);
    for (const p of rows.positions) this.positions.push(p);
    if (!this.failing && this.pending >= this.maxPending) this.flush();
  }

  /** Adds a row of the connections table for this game; it is written with the game's other rows. */
  addConnection(row: NewConnection): void {
    if (this.closed) throw new Error(`The writer for game ${this.gameId} is closed.`);
    this.connections.push(row);
  }

  /** Rows waiting to be written. */
  get pending(): number {
    return this.events.length + this.positions.length + this.connections.length;
  }

  /**
   * Writes every waiting row in one transaction and returns how many were written. Never throws:
   * if the write fails, the rows stay and the next flush tries again.
   */
  flush(): number {
    const count = this.pending;
    if (count === 0) return 0;
    try {
      this.rows.write(this.events, this.positions, this.connections);
    } catch (error) {
      if (!this.failing) this.log.error(`Could not write ${count} rows for game ${this.gameId}; they are kept and tried again`, error);
      this.failing = true;
      return 0;
    }
    if (this.failing) this.log.info(`Rows for game ${this.gameId} are being written again`);
    this.failing = false;
    this.events = [];
    this.positions = [];
    this.connections = [];
    if (this.closed) this.finishClosing();
    return count;
  }

  /**
   * Stops taking rows and writes what is waiting. If that write fails, the rows are kept and the
   * timer tries them again, as before the close, until they are written; only then does the
   * writer go (`written` resolves). Closing twice does nothing.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.flush();
    if (this.pending === 0) this.finishClosing();
  }

  /** At shutdown: one last try; rows that still cannot be written are lost, and that is logged. */
  abandon(): void {
    if (!this.closed) this.close();
    if (this.detached) return;
    this.flush();
    if (this.detached) return;
    this.log.error(`${this.pending} rows for game ${this.gameId} could not be written before the server stopped; they are lost`);
    this.finishClosing();
  }

  private finishClosing(): void {
    if (this.detached) return;
    this.detached = true;
    this.detach(this);
    this.markWritten();
  }

  get isClosed(): boolean {
    return this.closed;
  }
}

export class GameWriters {
  private readonly writers = new Map<string, GameWriter>();
  /** The open writers of each turn of the timer. */
  private readonly byTurn: Array<Set<GameWriter>>;
  private readonly flushMs: number;
  private readonly maxPending: number;
  private readonly log: Logger;
  private next = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly rows: RowRepo,
    options: WriterOptions,
  ) {
    this.flushMs = options.flushMs ?? 1000;
    this.maxPending = options.maxPending ?? 5000;
    this.log = options.log;
    const turns = Math.max(1, Math.round(options.turns ?? 10));
    this.byTurn = Array.from({ length: turns }, () => new Set<GameWriter>());
  }

  /** The open writer for a game, made if there is none. A new writer takes the turn with the fewest. */
  open(gameId: string): GameWriter {
    let writer = this.writers.get(gameId);
    if (!writer) {
      const turn = this.byTurn.reduce((best, writers, i) => (writers.size < this.byTurn[best]!.size ? i : best), 0);
      writer = new GameWriter(gameId, turn, this.rows, this.maxPending, this.log, (w) => this.forget(w));
      this.writers.set(gameId, writer);
      this.byTurn[turn]!.add(writer);
      this.timer ??= setInterval(() => this.flushTurn(), this.flushMs / this.byTurn.length).unref();
    }
    return writer;
  }

  /** One turn of the timer: flushes the writers whose turn it is. Returns the rows written. */
  flushTurn(): number {
    const writers = this.byTurn[this.next]!;
    this.next = (this.next + 1) % this.byTurn.length;
    let written = 0;
    for (const writer of writers) written += writer.flush();
    return written;
  }

  /** Flushes every open writer now; returns the rows written. */
  flushAll(): number {
    let written = 0;
    for (const writer of this.writers.values()) written += writer.flush();
    return written;
  }

  /** Flushes and closes every open writer (at shutdown); rows that still cannot be written are logged as lost. */
  closeAll(): void {
    for (const writer of [...this.writers.values()]) writer.abandon();
  }

  get openCount(): number {
    return this.writers.size;
  }

  private forget(writer: GameWriter): void {
    if (this.writers.get(writer.gameId) === writer) this.writers.delete(writer.gameId);
    this.byTurn[writer.turn]!.delete(writer);
    if (this.writers.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
