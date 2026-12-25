// Made-up but plausible admin data for the dev harness (dev/admin.html) and the admin tests: three
// studies (one paused, one whose file is gone), two queues (one in a ready check), two live games
// (one with a player away), and the sessions and games behind the counts. Everything is worked
// out from `start` (when the data was made) and `now`, so waits grow and clocks run down.
import { expandSettings, type MapDef, type Settings } from '@river/engine';
import type {
  AdminGame,
  AdminGameDetail,
  AdminLiveGame,
  AdminOverview,
  AdminPlayer,
  AdminQueue,
  AdminSession,
  AdminSessionDetail,
  AdminStudy,
  Outcome,
  StepName,
} from '@river/shared';
import { fixtureConfig } from './screens-fixtures.js';

export const ADMIN_FIXTURE_TOKEN = 'dev-admin-token';

export const FIXTURE_MAP: MapDef = fixtureConfig('pilot-prolific').condition.map;

export const FIXTURE_SETTINGS: Record<string, Settings> = {
  'starvation-2024': expandSettings({ id: 'starvation-2024', label: '2023 game with the 2024 starvation rule' }),
  'points-2023': expandSettings({ id: 'points-2023', label: 'The 2023 game: no health, five minutes', starvation: { enabled: false } }),
};

const MIN = 60_000;

interface StudyPlan {
  id: string;
  title: string;
  platform: string;
  paused: boolean;
  inConfig: boolean;
  conditions: string[];
  /** Sessions still under way, by step. */
  byStep: Partial<Record<StepName, number>>;
  byOutcome: Partial<Record<Outcome, number>>;
  /** How many of its first games the server stopped before their end. */
  interrupted: number;
}

const STUDIES: StudyPlan[] = [
  {
    id: 'pilot-prolific',
    title: 'River commons',
    platform: 'prolific',
    paused: false,
    inConfig: true,
    conditions: ['starvation-2024', 'points-2023'],
    byStep: { consent: 1, pre: 1, instructions: 2, quiz: 1, practice: 2, waiting: 7, game: 7, post: 2 },
    byOutcome: { completed: 36, no_group: 3, dropped: 2, failed_quiz: 2, declined: 1, device: 1 },
    interrupted: 1,
  },
  {
    id: 'pilot-sona',
    title: 'River commons',
    platform: 'sona',
    paused: true,
    inConfig: true,
    conditions: ['starvation-2024'],
    byStep: {},
    byOutcome: { completed: 10, no_group: 2 },
    interrupted: 0,
  },
  {
    id: 'lab-autumn',
    title: 'Autumn lab sessions',
    platform: 'lab',
    paused: false,
    inConfig: false,
    conditions: [],
    byStep: {},
    byOutcome: { completed: 8 },
    interrupted: 0,
  },
];

export interface AdminFixtures {
  overview: AdminOverview;
  sessions: AdminSession[];
  games: AdminGame[];
  sessionDetail(id: string): AdminSessionDetail | undefined;
  gameDetail(id: string): AdminGameDetail | undefined;
}

/** The fixtures as they look at `now`. `paused` overrides a study's paused flag (the mock server's pauses). */
export function adminFixtures(start: number, now: number, paused: Record<string, boolean> = {}): AdminFixtures {
  const random = seeded(7);
  const sessions: AdminSession[] = [];
  const games: AdminGame[] = [];
  const players = new Map<string, AdminPlayer[]>();

  for (const plan of STUDIES) {
    const conditions = plan.conditions.length ? plan.conditions : ['starvation-2024'];
    let gameNumber = 0;
    const newGame = (conditionId: string, createdAt: number): AdminGame => {
      gameNumber += 1;
      const status = gameNumber <= plan.interrupted ? 'interrupted' : 'ended';
      const id = `${plan.id}-${String(gameNumber).padStart(4, '0')}`;
      // A game with health ends at 5:05 by time, or earlier when everyone is out.
      const length = status === 'interrupted' ? 140 : conditionId === 'points-2023' || random() < 0.3 ? 305 : 60 + Math.floor(random() * 240);
      const game: AdminGame = {
        id,
        studyId: plan.id,
        conditionId,
        roomId: null,
        status,
        createdAt,
        endedAt: createdAt + length * 1000,
        endReason: status === 'interrupted' ? 'interrupted' : length === 305 ? 'time' : 'all_out',
        humans: 4,
        bots: 0,
        seed: Math.floor(random() * 2 ** 31),
        settingsHash: hex(random, 64),
        codeVersion: '0.1.0+3f9c2a1e',
        roundsPlayed: status === 'ended' ? 1 : null,
        live: false,
        archived: true,
      };
      games.push(game);
      players.set(id, []);
      return game;
    };

    // Ended games first (oldest), each filled with four completed sessions; then the rest.
    const outcomes: Outcome[] = Object.entries(plan.byOutcome).flatMap(([outcome, n]) => Array<Outcome>(n).fill(outcome as Outcome));
    const steps: StepName[] = Object.entries(plan.byStep).flatMap(([step, n]) => Array<StepName>(n).fill(step as StepName));
    let clock = start - 3 * 60 * MIN;
    const seatFor = (game: AdminGame, session: AdminSession) => {
      const seated = players.get(game.id)!;
      const seat = seated.length + 1;
      session.conditionId = game.conditionId;
      session.gameId = game.id;
      session.seat = seat;
      session.playerId = `${game.id}-p${seat}`;
      session.queueArrivedAt = game.createdAt - (30 + Math.floor(random() * 200)) * 1000;
      seated.push(playerOf(game, seat, session, random));
    };

    let current: AdminGame | null = null;
    for (const outcome of outcomes) {
      const session = sessionOf(plan, conditions, 'done', outcome, (clock += 2 * MIN), random);
      sessions.push(session);
      if (outcome === 'completed' || outcome === 'dropped') {
        if (!current || players.get(current.id)!.length === 4) current = newGame(session.conditionId, session.createdAt + 12 * MIN);
        seatFor(current, session);
        session.endedAt = current.endedAt! + 90_000;
        session.stepAt = session.endedAt;
      }
    }
    for (const step of steps) {
      const session = sessionOf(plan, conditions, step, null, now - (5 + Math.floor(random() * 40)) * MIN, random);
      sessions.push(session);
      // People answering the questions after the game fill the last ended game's empty seats, so
      // its page has players whose outcome is still to come.
      if (step === 'post' && current && players.get(current.id)!.length < 4) {
        seatFor(current, session);
        session.stepAt = current.endedAt!;
      }
    }
  }

  // The two live games of pilot-prolific, numbered after its other games and seated from its sessions on the game step.
  const live: AdminLiveGame[] = [];
  const firstLive = games.filter((g) => g.studyId === 'pilot-prolific').length + 1;
  const inGame = sessions.filter((s) => s.studyId === 'pilot-prolific' && s.step === 'game');
  const plans = [
    { conditionId: 'starvation-2024', people: 3, bot: true, phase: 'playing' as const, left: 192, away: [2] },
    { conditionId: 'points-2023', people: 4, bot: false, phase: 'countdown' as const, left: 4, away: [] as number[] },
  ];
  let taken = 0;
  for (const [i, plan] of plans.entries()) {
    const startedAt = start - (i === 0 ? 108 : 0) * 1000;
    const game: AdminGame = {
      id: `pilot-prolific-${String(firstLive + i).padStart(4, '0')}`,
      studyId: 'pilot-prolific',
      conditionId: plan.conditionId,
      roomId: i === 0 ? 'r8Kd2aQx' : 'b3Tq9LmZ',
      status: 'running',
      createdAt: startedAt,
      endedAt: null,
      endReason: null,
      humans: plan.people,
      bots: plan.bot ? 1 : 0,
      seed: 1_204_871 + i,
      settingsHash: hex(random, 64),
      codeVersion: '0.1.0+3f9c2a1e',
      roundsPlayed: null,
      live: true,
      archived: false,
    };
    games.push(game);
    const seated: AdminPlayer[] = [];
    for (let seat = 1; seat <= plan.people + (plan.bot ? 1 : 0); seat++) {
      const isBot = seat > plan.people;
      const session = isBot ? null : inGame[taken++]!;
      if (session) {
        session.conditionId = plan.conditionId;
        session.gameId = game.id;
        session.seat = seat;
        session.playerId = `${game.id}-p${seat}`;
        session.stepAt = startedAt;
        session.queueArrivedAt = startedAt - (60 + seat * 35) * 1000;
      }
      seated.push({ ...emptyPlayer(game, seat), sessionId: session?.id ?? null, isBot, policy: isBot ? 'human_like' : null });
    }
    players.set(game.id, seated);
    const elapsed = (now - start) / 1000;
    const phase = plan.phase === 'countdown' && elapsed >= plan.left ? 'playing' : plan.phase;
    const secondsLeft = phase === plan.phase ? Math.max(0, plan.left - elapsed) : 300 - (elapsed - plan.left);
    live.push({
      gameId: game.id,
      roomId: game.roomId!,
      studyId: game.studyId,
      conditionId: game.conditionId,
      startedAt,
      phase,
      round: 1,
      rounds: 1,
      // The tick counts from the start of the round, countdown (5 s) included.
      tick: Math.round((phase === 'countdown' ? 5 - secondsLeft : 5 + 300 - secondsLeft) * 30),
      secondsLeft: Math.max(0, Math.round(secondsLeft)),
      seats: seated.map((p) => ({ seat: p.seat, letter: p.letter, playerId: p.playerId, sessionId: p.sessionId, isBot: p.isBot, policy: p.policy, connected: !plan.away.includes(p.seat) })),
      watch: { room: 'game', roomId: game.roomId! },
      updatedAt: now - 400,
    });
  }

  const queues = queuesOf(sessions, now);
  games.sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  sessions.sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));

  const overview: AdminOverview = {
    serverTime: now,
    codeVersion: '0.1.0+3f9c2a1e',
    accepting: true,
    studies: STUDIES.map((plan) => studyOf(plan, sessions, games, paused[plan.id] ?? plan.paused)),
    queues,
    games: live,
    storage: {
      bucket: 'river-commons-archive',
      archivedGames: games.filter((g) => g.archived).length,
      uploads: { pending: 1, failing: 0, done: 92, missing: 2, lastError: null },
      backups: { everyMinutes: 15, count: 48, latest: { file: 'river-20261223T140002Z.sqlite.gz', at: now - 7 * MIN, bytes: 2_412_000 } },
    },
  };

  return {
    overview,
    sessions,
    games,
    sessionDetail(id) {
      const session = sessions.find((s) => s.id === id);
      return session && sessionDetailOf(session);
    },
    gameDetail(id) {
      const game = games.find((g) => g.id === id);
      if (!game) return undefined;
      const liveGame = live.find((l) => l.gameId === id) ?? null;
      const settings = FIXTURE_SETTINGS[game.conditionId] ?? FIXTURE_SETTINGS['starvation-2024']!;
      return {
        game: { ...game, settings, map: FIXTURE_MAP, summary: null },
        players: players.get(id) ?? [],
        rows: game.live ? { events: 1_812, positions: 4_310 } : { events: 9_406, positions: 12_200 },
        live: liveGame,
        archive: game.archived ? { dir: `/data/archive/${id}`, bytes: 318_400, writtenAt: game.endedAt! + 800 } : null,
        uploads: game.archived
          ? ['events.csv.gz', 'positions.csv.gz', 'game.json'].map((file) => ({
              object: `river/archive/${id}/${file}`,
              status: 'done' as const,
              attempts: 1,
              nextAt: game.endedAt! + 1000,
              lastError: null,
              doneAt: game.endedAt! + 2400,
            }))
          : [],
      };
    },
  };
}

function studyOf(plan: StudyPlan, sessions: AdminSession[], games: AdminGame[], paused: boolean): AdminStudy {
  const mine = sessions.filter((s) => s.studyId === plan.id);
  const byStep: AdminStudy['sessions']['byStep'] = {};
  const byOutcome: AdminStudy['sessions']['byOutcome'] = {};
  for (const s of mine) {
    if (s.step === 'done') byOutcome[s.outcome!] = (byOutcome[s.outcome!] ?? 0) + 1;
    else byStep[s.step] = (byStep[s.step] ?? 0) + 1;
  }
  const count = (status: AdminGame['status']) => games.filter((g) => g.studyId === plan.id && g.status === status).length;
  return {
    id: plan.id,
    title: plan.title,
    platform: plan.platform,
    paused,
    inConfig: plan.inConfig,
    conditions: plan.conditions,
    sessions: { total: mine.length, byStep, byOutcome },
    games: { running: count('running'), ended: count('ended'), interrupted: count('interrupted') },
  };
}

function queuesOf(sessions: AdminSession[], now: number): AdminQueue[] {
  const waiting = sessions.filter((s) => s.step === 'waiting');
  const first = waiting.slice(0, 3);
  const second = waiting.slice(3, 7);
  first.forEach((s, i) => {
    s.conditionId = 'starvation-2024';
    s.queueArrivedAt = now - [192, 64, 301][i]! * 1000;
  });
  second.forEach((s, i) => {
    s.conditionId = 'points-2023';
    s.queueArrivedAt = now - [240, 200, 75, 31][i]! * 1000;
  });
  // A ready check that starts again every 15 s, so the harness always shows one.
  const checkStart = now - (now % 15_000);
  return [
    {
      studyId: 'pilot-prolific',
      conditionId: 'starvation-2024',
      needed: 4,
      maxWaitSeconds: 480,
      onShortfall: 'start_smaller',
      readyCheck: null,
      updatedAt: now,
      members: first.map((s, i) => ({ sessionId: s.id, arrivedAt: s.queueArrivedAt!, waitedSeconds: Math.round((now - s.queueArrivedAt!) / 1000), state: i === 2 ? 'away' : 'waiting', connected: i !== 2, confirmed: false })),
    },
    {
      studyId: 'pilot-prolific',
      conditionId: 'points-2023',
      needed: 4,
      maxWaitSeconds: 480,
      onShortfall: 'start_smaller',
      readyCheck: { startedAt: checkStart, endsAt: checkStart + 15_000 },
      updatedAt: now,
      members: second.map((s, i) => ({ sessionId: s.id, arrivedAt: s.queueArrivedAt!, waitedSeconds: Math.round((now - s.queueArrivedAt!) / 1000), state: 'checking', connected: true, confirmed: i < 3 })),
    },
  ];
}

function sessionOf(plan: StudyPlan, conditions: string[], step: StepName, outcome: Outcome | null, createdAt: number, random: () => number): AdminSession {
  const conditionId = conditions[Math.floor(random() * conditions.length)]!;
  const failedDevice = outcome === 'device';
  const id = `s-${hex(random, 16)}`;
  return {
    id,
    studyId: plan.id,
    conditionId,
    step,
    stepAt: createdAt + 4 * MIN,
    outcome,
    // Some who got no group chose to leave; the rest waited out the limit.
    outcomeReason: outcome === 'no_group' ? (Number.parseInt(id.slice(-1), 16) % 2 ? 'left' : 'timed_out') : null,
    shownAs: outcome === null ? null : outcome === 'device' ? 'declined' : outcome === 'interrupted' ? 'completed' : outcome,
    createdAt,
    updatedAt: createdAt + 4 * MIN,
    endedAt: outcome === null ? null : createdAt + (outcome === 'declined' || failedDevice ? 1 : 18) * MIN,
    queueArrivedAt: null,
    gameId: null,
    seat: null,
    playerId: null,
    quizAttempts: step === 'consent' || step === 'pre' || step === 'instructions' || failedDevice || outcome === 'declined' ? 0 : outcome === 'failed_quiz' ? 2 : random() < 0.2 ? 2 : 1,
    opens: random() < 0.15 ? 2 : 1,
    device: failedDevice ? { width: 390, height: 844, mobile: true, pointer: 'coarse' } : { width: [1280, 1440, 1536, 1920][Math.floor(random() * 4)]!, height: 800, mobile: false, pointer: 'fine' },
    deviceProblems: failedDevice ? [{ kind: 'mobile', canFix: false, message: 'Please open this link on a computer with a keyboard and a mouse or trackpad.' }] : [],
  };
}

function playerOf(game: AdminGame, seat: number, session: AdminSession, random: () => number): AdminPlayer {
  const ended = game.status === 'ended';
  const eaten = Math.floor(random() * 30);
  const alive = game.endReason === 'time' || random() < 0.4;
  return {
    ...emptyPlayer(game, seat),
    sessionId: session.id,
    outcome: session.outcome,
    score: ended ? eaten : null,
    total: ended ? eaten : null,
    eaten: ended ? eaten : null,
    cleaned: ended ? Math.floor(random() * 25) : null,
    aliveAtEnd: ended ? alive : null,
    outRound: ended && !alive ? 1 : null,
    outT: ended && !alive ? Math.round(random() * 2400) / 10 : null,
  };
}

function emptyPlayer(game: AdminGame, seat: number): AdminPlayer {
  return {
    seat,
    letter: String.fromCharCode(64 + seat),
    playerId: `${game.id}-p${seat}`,
    sessionId: null,
    isBot: false,
    policy: null,
    outcome: null,
    score: null,
    total: null,
    eaten: null,
    cleaned: null,
    aliveAtEnd: null,
    outRound: null,
    outT: null,
  };
}

function sessionDetailOf(session: AdminSession): AdminSessionDetail {
  const t = session.createdAt;
  const steps: AdminSessionDetail['steps'] = [];
  const order: StepName[] = ['consent', 'pre', 'instructions', 'quiz', 'practice'];
  const stoppedAt: Partial<Record<Outcome, number>> = { device: 0, declined: 1, failed_quiz: 4 };
  const reached = session.step === 'done' ? (stoppedAt[session.outcome!] ?? order.length) : Math.max(0, order.indexOf(session.step));
  order.slice(0, reached).forEach((step, i) => {
    const shownAt = t + i * 70_000;
    const result = step === 'consent' ? (session.outcome === 'declined' ? 'declined' : 'agreed') : step === 'quiz' ? (session.outcome === 'failed_quiz' ? 'failed' : 'passed') : null;
    steps.push({ step, result, shownAt, doneAt: shownAt + 52_000, serverAt: shownAt + 52_300, data: stepData(step) });
  });
  const connections: AdminSessionDetail['connections'] = [
    { place: 'http', kind: 'open', at: t, gameId: null, detail: { resumed: false } },
    ...(session.queueArrivedAt ? [{ place: 'queue' as const, kind: 'join', at: session.queueArrivedAt, gameId: null, detail: null }] : []),
    ...(session.gameId ? [{ place: 'game' as const, kind: 'join', at: session.stepAt, gameId: session.gameId, detail: { seat: session.seat } }] : []),
  ];
  return { session, steps, connections };
}

function stepData(step: StepName): unknown {
  switch (step) {
    case 'pre':
      return { answers: { age: 29, gender: 'woman' } };
    case 'quiz':
      return { answers: { growth: 'b', health: 'a' }, right: 2, total: 2 };
    case 'practice':
      return { summary: { secondsPlayed: 60, score: 4, eaten: 4, cleaned: 2, out: false, presses: 31, endedEarly: false } };
    default:
      return null;
  }
}

/** A small seeded random source, so the fixtures are the same every time. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function hex(random: () => number, length: number): string {
  let out = '';
  while (out.length < length) out += Math.floor(random() * 16).toString(16);
  return out;
}
