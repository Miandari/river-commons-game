// What the browser's debug log (apps/client/src/game/debug.ts, window.__rcDebug.log) says about
// how the game looked, in numbers for SPEC 11's field rendering: own movement crisp (a press turns
// the character at once, it moves at a steady speed, corrections are rare, small and blended),
// others smooth (drawn from snapshots that have arrived, without stalls or jumps), and every drop
// recovered quickly. Pure: no browser, so it can be checked on saved logs.
//
// Disturbances (the page's own drops, the planned stalls and cuts, and stretches when the server
// itself sent late) are left out of the numbers that judge the page: they say what the page did
// when nothing was in its way.

type Direction = 'up' | 'down' | 'left' | 'right';
type Placed = [number, number, number];

/** The shape of window.__rcDebug.log (see apps/client/src/game/debug.ts). */
export interface DebugLog {
  seat: number | null;
  timeOrigin: number;
  frames: Array<{
    t: number;
    x: number | null;
    y: number | null;
    dir: Direction | null;
    correction: number;
    predictedTick: number;
    serverTick: number;
    delayMs: number;
    jitterMs: number;
    renderTime: number | null;
    newest: number | null;
    others: Placed[];
  }>;
  presses: Array<{ t: number; seq: number; dir: Direction }>;
  selfs: Array<{ t: number; tick: number; x: number; y: number; dir: Direction | null; lastSeq: number }>;
  states: Array<{ t: number; serverTime: number; tick: number; round: number; phase: string; players: Placed[] }>;
  corrections: Array<{ t: number; size: number; snapped: boolean; jump?: number; tick: number; round: number }>;
  drops: number[];
  pongs: Array<{ t: number; rtt: number }>;
  stage: Array<{ t: number; fps: number; updateMs: number; worstMs: number; renderer: string }>;
  longTasks: Array<{ t: number; ms: number }>;
  truncated: boolean;
}

/** A stretch of page time (performance.now() ms) when the network was known to be bad. */
export interface Window {
  from: number;
  to: number;
  why: string;
}

export interface Dist {
  n: number;
  p10: number;
  p50: number;
  p90: number;
  p98: number;
  max: number;
}

export interface BrowserMetrics {
  seat: number | null;
  playSeconds: number;
  frames: { count: number; intervalMs: Dist; over50ms: number; renderer: string | null; fps: Dist | null; worstUpdateMs: number; longTasks: number; longTaskMs: number };
  network: { rttMs: Dist | null; delayMs: Dist; jitterMs: Dist };
  own: {
    /** Units a second while moving, away from disturbances (the engine's speed is 8). */
    speed: Dist;
    /** Frames where the drawn position moved more than a frame's walk could (away from disturbances). */
    jumps: number;
    /** Distance from the server's position at the same tick, away from disturbances. */
    offServer: Dist;
  };
  corrections: {
    all: number;
    perMinute: number;
    awayFromDisturbance: number;
    perMinuteAway: number;
    size: Dist;
    sizeAway: Dist;
    over0_25: number;
    over0_5: number;
    snapped: number;
    /**
     * Jumps away from disturbances and from other players; of those, the ones in the first 1.5 s of
     * play; jumps away from disturbances while near another player (NEAR_OTHER_UNITS); and the
     * longest jump anywhere.
     */
    snappedAway: number;
    snappedAtStart: number;
    snappedNearOthers: number;
    longestJump: number;
  };
  turn: {
    /** Key press to the first frame drawn moving the new way, ms. */
    visibleMs: Dist;
    /** Key press to the server's word that it applied it (self.lastSeq), ms. */
    ackMs: Dist;
    turned: number;
    notTurned: number;
  };
  others: {
    /** Newest snapshot's server time less the time others are drawn at, ms (below 0: past the newest). */
    headroomMs: Dist;
    /** Frames drawn past the newest snapshot (extrapolating), and past 1.5 snapshot gaps (frozen). */
    underrunFrames: number;
    frozenFrames: number;
    underrunAway: number;
    frozenAway: number;
    /** Stalls: runs of frames drawn past the newest snapshot, with their length, away from own disturbances. */
    stallsAway: Dist;
    stallsNear: Dist;
    /** Units a second while moving, and frames that jumped or stood still in mid-walk, away from disturbances. */
    speed: Dist;
    hitchesAway: number;
  };
  /**
   * Stretches when the server itself sent its states late (serverStalls): its process did not run
   * for a while, on a busy machine. They count as disturbances, like the planned ones.
   */
  server: { stalls: number; longestBehindMs: number; stalledMs: number };
  recovery: Array<{
    dropAt: number;
    /** The cut it followed (page time), if the test knows it, and how long until the page noticed. */
    cutAt: number | null;
    noticedMs: number | null;
    firstStateMs: number | null;
    firstSelfMs: number | null;
    /** Until others were drawn from snapshots again (headroom back to 0 or more). */
    othersBackMs: number | null;
    /** The first correction after the drop: how far the own player was put right, and whether it jumped. */
    correction: number | null;
    snapped: boolean | null;
    jump: number | null;
  }>;
}

const TICK_MS = 1000 / 30;
const SPEED = 8;
/** After a disturbance, this long counts as near it. */
const SETTLE_MS = 2000;
/**
 * Centre to centre, how close another player is for a correction to count as near them. Players
 * block each other, and others are drawn about 100 ms in the past while the own player is
 * predicted in the present, so whether one stops the other is only known when the server says:
 * near another player a press can be put right with a jump. Touching is 1.4 units (two radii of
 * 0.7); in the 200 ms or so the page cannot see, either may move 1.6 more.
 */
export const NEAR_OTHER_UNITS = 3;

/**
 * A state the server sent more than this far behind its tick's due time shows that the server
 * itself fell behind (three ticks; on a quiet machine its states go out within a few ms).
 */
export const SERVER_BEHIND_MS = 100;

/**
 * When the server itself sent late, from the send time it stamps on every state (serverTime). Its
 * loop runs tick n of a round n ticks after the round's first, so how far each state is behind is
 * its stamp less that schedule, measured from the earliest (on time) state of the round. A run of
 * states more than SERVER_BEHIND_MS behind is a stall of the server's process, which reaches every
 * page at once and says nothing about this page's network or drawing. Each window runs, in page
 * time, from the last state that came on time before the run to the first one after it.
 */
export function serverStalls(states: DebugLog['states']): Array<Window & { behindMs: number }> {
  const stalls: Array<Window & { behindMs: number }> = [];
  for (const round of new Set(states.map((s) => s.round))) {
    const inRound = states.filter((s) => s.round === round).sort((a, b) => a.t - b.t);
    const start = Math.min(...inRound.map((s) => s.serverTime - s.tick * TICK_MS));
    let open: (Window & { behindMs: number }) | null = null;
    let lastOnTime: number | null = null;
    for (const s of inRound) {
      const behind = s.serverTime - s.tick * TICK_MS - start;
      if (behind > SERVER_BEHIND_MS) {
        open ??= { from: lastOnTime ?? s.t, to: s.t, why: 'server', behindMs: 0 };
        open.behindMs = Math.max(open.behindMs, round2(behind));
      } else {
        if (open) stalls.push({ ...open, to: s.t });
        open = null;
        lastOnTime = s.t;
      }
    }
    if (open) stalls.push({ ...open, to: inRound.at(-1)!.t });
  }
  return stalls;
}

export function analyse(log: DebugLog, known: { cuts?: number[]; stalls?: Window[] } = {}): BrowserMetrics {
  const playing = log.states.filter((s) => s.phase === 'playing');
  const playFrom = playing[0]?.t ?? 0;
  const playTo = playing.at(-1)?.t ?? 0;
  const inPlay = (t: number) => t >= playFrom && t <= playTo;

  // Disturbances: each drop until the first self after it, and each known stall; plus a settling time.
  const windows: Window[] = [];
  for (const d of log.drops) {
    const back = log.selfs.find((s) => s.t > d)?.t ?? playTo;
    windows.push({ from: d - 500, to: back + SETTLE_MS, why: 'drop' });
  }
  for (const s of known.stalls ?? []) windows.push({ from: s.from - 100, to: s.to + SETTLE_MS, why: s.why });
  for (const c of known.cuts ?? []) windows.push({ from: c - 100, to: c + SETTLE_MS, why: 'cut' });
  const server = serverStalls(log.states);
  for (const s of server) windows.push({ from: s.from - 100, to: s.to + SETTLE_MS, why: s.why });
  const near = (t: number) => windows.some((w) => t >= w.from && t <= w.to);

  const frames = log.frames.filter((f) => inPlay(f.t));
  const intervals: number[] = [];
  for (let i = 1; i < frames.length; i++) intervals.push(frames[i]!.t - frames[i - 1]!.t);

  // ---- own movement
  const ownSpeed: number[] = [];
  let jumps = 0;
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1]!;
    const b = frames[i]!;
    if (a.x === null || b.x === null || a.y === null || b.y === null || near(b.t)) continue;
    const dt = (b.t - a.t) / 1000;
    if (dt <= 0) continue;
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d > SPEED * dt * 1.5 + 0.05) jumps += 1;
    const v = d / dt;
    if (v > 0.5) ownSpeed.push(v);
  }
  // The drawn position against the server's at the same tick: the last frame drawn at that predicted tick.
  const byTick = new Map<number, { x: number; y: number }>();
  for (const f of frames) if (f.x !== null && f.y !== null && !near(f.t)) byTick.set(Math.floor(f.predictedTick), { x: f.x, y: f.y });
  const offServer: number[] = [];
  for (const s of log.selfs) {
    if (!inPlay(s.t) || near(s.t)) continue;
    const drawn = byTick.get(s.tick);
    if (drawn) offServer.push(Math.hypot(drawn.x - s.x, drawn.y - s.y));
  }

  // ---- corrections
  const corrections = log.corrections.filter((c) => inPlay(c.t));
  const away = corrections.filter((c) => !near(c.t));
  // How close the nearest other player was drawn in the first frame at or after `t`.
  const nearOthers = (t: number) => {
    const f = frames.find((x) => x.t >= t) ?? frames.at(-1);
    if (!f || f.x === null || f.y === null) return false;
    return f.others.some((o) => Math.hypot(o[1] - f.x!, o[2] - f.y!) < NEAR_OTHER_UNITS);
  };
  const awayFromOthers = away.filter((c) => !nearOthers(c.t));
  const minutes = Math.max(1e-9, (playTo - playFrom) / 60_000);
  const minutesAway = Math.max(1e-9, minutes - overlap(windows, playFrom, playTo) / 60_000);

  // ---- turns
  const visible: number[] = [];
  const acks: number[] = [];
  let turned = 0;
  let notTurned = 0;
  const presses = log.presses.filter((p) => inPlay(p.t));
  for (let k = 0; k < presses.length; k++) {
    const p = presses[k]!;
    const ack = log.selfs.find((s) => s.t >= p.t && s.lastSeq >= p.seq);
    if (ack && !near(p.t)) acks.push(ack.t - p.t);
    const nextPress = presses[k + 1]?.t ?? Infinity;
    const i0 = frames.findIndex((f) => f.t >= p.t);
    if (i0 <= 0 || near(p.t)) continue;
    if (frames[i0 - 1]!.dir === p.dir) continue; // already going that way
    let found: number | null = null;
    for (let j = i0; j < frames.length && frames[j]!.t < Math.min(nextPress, p.t + 1000); j++) {
      const a = frames[j - 1]!;
      const b = frames[j]!;
      if (b.dir !== p.dir || a.x === null || b.x === null || a.y === null || b.y === null) continue;
      const along = p.dir === 'up' ? b.y - a.y : p.dir === 'down' ? a.y - b.y : p.dir === 'right' ? b.x - a.x : a.x - b.x;
      if (along > 0.01) {
        found = b.t - p.t;
        break;
      }
    }
    if (found === null) notTurned += 1;
    else {
      turned += 1;
      visible.push(found);
    }
  }

  // ---- others
  const headroom: number[] = [];
  let underrun = 0;
  let frozen = 0;
  let underrunAway = 0;
  let frozenAway = 0;
  const stallsAway: number[] = [];
  const stallsNear: number[] = [];
  let runStart: number | null = null;
  let runNear = false;
  for (const f of frames) {
    if (f.renderTime === null || f.newest === null) continue;
    const h = f.newest - f.renderTime;
    headroom.push(h);
    const isNear = near(f.t);
    if (h < 0) {
      underrun += 1;
      if (!isNear) underrunAway += 1;
      if (runStart === null) {
        runStart = f.t;
        runNear = isNear;
      } else runNear ||= isNear;
    } else if (runStart !== null) {
      (runNear ? stallsNear : stallsAway).push(f.t - runStart);
      runStart = null;
    }
    if (h < -1.5 * TICK_MS) {
      frozen += 1;
      if (!isNear) frozenAway += 1;
    }
  }
  const othersSpeed: number[] = [];
  let hitches = 0;
  const seats = new Set(frames.flatMap((f) => f.others.map((o) => o[0])));
  for (const seat of seats) {
    const at = (f: (typeof frames)[number]) => f.others.find((o) => o[0] === seat);
    for (let i = 2; i < frames.length; i++) {
      const [a, b, c] = [frames[i - 2]!, frames[i - 1]!, frames[i]!];
      const [pa, pb, pc] = [at(a), at(b), at(c)];
      if (!pa || !pb || !pc || near(c.t)) continue;
      const d1 = Math.hypot(pb[1] - pa[1], pb[2] - pa[2]);
      const d2 = Math.hypot(pc[1] - pb[1], pc[2] - pb[2]);
      const dt = (c.t - b.t) / 1000;
      if (dt > 0 && d2 / dt > 0.5) othersSpeed.push(d2 / dt);
      // Walking, then a frame standing still, then walking on; or a step far longer than a frame's walk.
      const step = SPEED * dt;
      if (d2 > step * 2 + 0.05) hitches += 1;
      else if (d1 > step * 0.5 && d2 < 1e-6 && i + 1 < frames.length) {
        const pd = at(frames[i + 1]!);
        if (pd && Math.hypot(pd[1] - pc[1], pd[2] - pc[2]) > step * 0.5) hitches += 1;
      }
    }
  }

  // ---- recovery after each drop
  const recovery = log.drops
    .filter((d) => inPlay(d) || (d >= playFrom - 1000 && d <= playTo))
    .map((d) => {
      const cutAt = (known.cuts ?? []).filter((c) => c <= d + 50 && c >= d - 10_000).at(-1) ?? null;
      const state = log.states.find((s) => s.t > d);
      const self = log.selfs.find((s) => s.t > d);
      const back = log.frames.find((f) => f.t > (state?.t ?? Infinity) && f.renderTime !== null && f.newest !== null && f.newest - f.renderTime >= 0);
      const correction = self ? log.corrections.find((c) => c.t >= self.t - 1 && c.t <= self.t + 100) : undefined;
      return {
        dropAt: d,
        cutAt,
        noticedMs: cutAt === null ? null : d - cutAt,
        firstStateMs: state ? state.t - d : null,
        firstSelfMs: self ? self.t - d : null,
        othersBackMs: back ? back.t - d : null,
        correction: correction ? correction.size : self ? 0 : null,
        snapped: correction ? correction.snapped : self ? false : null,
        jump: correction ? (correction.jump ?? null) : self ? 0 : null,
      };
    });

  const stage = log.stage.filter((s) => inPlay(s.t));
  const tasks = log.longTasks.filter((l) => inPlay(l.t));
  return {
    seat: log.seat,
    playSeconds: (playTo - playFrom) / 1000,
    frames: {
      count: frames.length,
      intervalMs: dist(intervals),
      over50ms: intervals.filter((i) => i > 50).length,
      renderer: stage[0]?.renderer ?? null,
      fps: stage.length ? dist(stage.map((s) => s.fps)) : null,
      worstUpdateMs: Math.max(0, ...stage.map((s) => s.worstMs)),
      longTasks: tasks.length,
      longTaskMs: tasks.reduce((n, t) => n + t.ms, 0),
    },
    network: {
      rttMs: log.pongs.length ? dist(log.pongs.map((p) => p.rtt)) : null,
      delayMs: dist(frames.map((f) => f.delayMs)),
      jitterMs: dist(frames.map((f) => f.jitterMs)),
    },
    own: { speed: dist(ownSpeed), jumps, offServer: dist(offServer) },
    corrections: {
      all: corrections.length,
      perMinute: corrections.length / minutes,
      awayFromDisturbance: away.length,
      perMinuteAway: away.length / minutesAway,
      size: dist(corrections.map((c) => c.size)),
      sizeAway: dist(away.map((c) => c.size)),
      over0_25: corrections.filter((c) => c.size > 0.25).length,
      over0_5: corrections.filter((c) => c.size > 0.5).length,
      snapped: corrections.filter((c) => c.snapped).length,
      snappedAway: awayFromOthers.filter((c) => c.snapped).length,
      snappedAtStart: awayFromOthers.filter((c) => c.snapped && c.t < playFrom + 1500).length,
      snappedNearOthers: away.filter((c) => c.snapped && nearOthers(c.t)).length,
      longestJump: round(Math.max(0, ...corrections.map((c) => c.jump ?? 0))),
    },
    turn: { visibleMs: dist(visible), ackMs: dist(acks), turned, notTurned },
    others: {
      headroomMs: dist(headroom),
      underrunFrames: underrun,
      frozenFrames: frozen,
      underrunAway,
      frozenAway,
      stallsAway: dist(stallsAway),
      stallsNear: dist(stallsNear),
      speed: dist(othersSpeed),
      hitchesAway: hitches,
    },
    server: {
      stalls: server.length,
      longestBehindMs: Math.max(0, ...server.map((s) => s.behindMs)),
      stalledMs: round(server.reduce((n, s) => n + s.to - s.from, 0)),
    },
    recovery,
  };
}

export function dist(values: number[]): Dist {
  if (!values.length) return { n: 0, p10: 0, p50: 0, p90: 0, p98: 0, max: 0 };
  const s = [...values].sort((a, b) => a - b);
  const at = (q: number) => round(s[Math.min(s.length - 1, Math.floor(q * s.length))]!);
  return { n: s.length, p10: at(0.1), p50: at(0.5), p90: at(0.9), p98: at(0.98), max: round(s.at(-1)!) };
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/** How much of [from, to] the windows cover, ms (overlaps counted once). */
function overlap(windows: Window[], from: number, to: number): number {
  const parts = windows.map((w) => [Math.max(from, w.from), Math.min(to, w.to)] as const).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of parts) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
}
