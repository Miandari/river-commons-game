// Checks on what the server saved for a game, read from its database after it stopped: the game
// ran to its end tick by tick, positions came 10 a second for every player for the whole game,
// trash kept appearing at the condition's pace whoever was connected, and who was away when.
import type { Database } from 'better-sqlite3';

export interface GameCheck {
  gameId: string;
  status: string;
  endReason: string | null;
  seats: Array<{ seat: number; sessionId: string | null }>;
  /** The last tick of the round in the events (countdown + play). */
  lastTick: number;
  /** Position samples per seat, and the ticks missing from every third tick. */
  positions: Record<number, { samples: number; missing: number; firstTick: number; lastTick: number }>;
  /** Trash spawns (and skipped ones), and the longest gap between two in play, in ticks. */
  trash: { spawns: number; skipped: number; longestGapTicks: number };
  oranges: { spawns: number; skipped: number };
  /** disconnect, reconnect, join, leave events by seat. */
  connectionEvents: Record<number, Record<string, number>>;
  /** Ticks (in play) at which each seat went away and came back, from the events. */
  awayWindows: Record<number, Array<{ from: number; to: number | null }>>;
  /** Position samples marked not connected, by seat. */
  disconnectedSamples: Record<number, number>;
}

export function checkGame(db: Database, gameId: string): GameCheck {
  const game = db.prepare('SELECT status, end_reason FROM games WHERE id = ?').get(gameId) as { status: string; end_reason: string | null };
  const seats = db.prepare('SELECT seat, session_id AS sessionId FROM players WHERE game_id = ? ORDER BY seat').all(gameId) as GameCheck['seats'];
  const events = (
    db.prepare('SELECT round, tick, seat, event, value, extra FROM events WHERE game_id = ? ORDER BY id').all(gameId) as Array<{
      round: number;
      tick: number;
      seat: number | null;
      event: string;
      value: unknown;
      extra: string | null;
    }>
  ).map((e) => ({ ...e, kind: e.extra ? (JSON.parse(e.extra) as { kind?: string }).kind : undefined }));
  const lastTick = Math.max(...events.map((e) => e.tick));

  const positions: GameCheck['positions'] = {};
  const disconnectedSamples: Record<number, number> = {};
  for (const { seat } of seats) {
    const ticks = (db.prepare('SELECT tick, connected FROM positions WHERE game_id = ? AND seat = ? ORDER BY tick').all(gameId, seat) as Array<{ tick: number; connected: number }>);
    const have = new Set(ticks.map((t) => t.tick));
    const first = ticks[0]?.tick ?? 0;
    const last = ticks.at(-1)?.tick ?? 0;
    let missing = 0;
    for (let t = first; t <= last; t += 3) if (!have.has(t)) missing += 1;
    positions[seat] = { samples: ticks.length, missing, firstTick: first, lastTick: last };
    disconnectedSamples[seat] = ticks.filter((t) => t.connected === 0).length;
  }

  const trashTicks = events.filter((e) => e.event === 'trash_appears' || (e.event === 'spawn_skipped' && e.kind === 'trash')).map((e) => e.tick);
  let longestGapTicks = 0;
  for (let i = 1; i < trashTicks.length; i++) longestGapTicks = Math.max(longestGapTicks, trashTicks[i]! - trashTicks[i - 1]!);

  const connectionEvents: GameCheck['connectionEvents'] = {};
  const awayWindows: GameCheck['awayWindows'] = {};
  for (const e of events) {
    if (e.seat === null || !['join', 'leave', 'disconnect', 'reconnect'].includes(e.event)) continue;
    const counts = (connectionEvents[e.seat] ??= {});
    counts[e.event] = (counts[e.event] ?? 0) + 1;
    const windows = (awayWindows[e.seat] ??= []);
    if (e.event === 'disconnect' || e.event === 'leave') windows.push({ from: e.tick, to: null });
    if ((e.event === 'reconnect' || e.event === 'join') && windows.length && windows.at(-1)!.to === null) windows.at(-1)!.to = e.tick;
  }

  return {
    gameId,
    status: game.status,
    endReason: game.end_reason,
    seats,
    lastTick,
    positions,
    trash: {
      spawns: events.filter((e) => e.event === 'trash_appears').length,
      skipped: events.filter((e) => e.event === 'spawn_skipped' && e.kind === 'trash').length,
      longestGapTicks,
    },
    oranges: {
      spawns: events.filter((e) => e.event === 'orange_appears').length,
      skipped: events.filter((e) => e.event === 'spawn_skipped' && e.kind === 'orange').length,
    },
    connectionEvents,
    awayWindows,
    disconnectedSamples,
  };
}

/** Trash spawns in the ticks [from, to]: proof that the game went on in that window. */
export function trashBetween(db: Database, gameId: string, from: number, to: number): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM events WHERE game_id = ? AND event = 'trash_appears' AND tick BETWEEN ? AND ?").get(gameId, from, to) as { n: number }).n;
}
