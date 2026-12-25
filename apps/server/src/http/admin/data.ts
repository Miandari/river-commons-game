// What the admin API reads: the database for studies, sessions and games, the live registry for
// queues and games happening now, and the archive's tables and folders for storage. Records are
// turned into the shared Admin* types; platform ids never enter them.
import {
  ROOMS,
  shownOutcome,
  type AdminGame,
  type AdminGameDetail,
  type AdminLiveGame,
  type AdminOverview,
  type AdminPlayer,
  type AdminQueue,
  type AdminSession,
  type AdminSessionCounts,
  type AdminSessionDetail,
  type AdminStorage,
  type AdminStudy,
  type Outcome,
  type StepName,
  type Study,
} from '@river/shared';
import type { AdminGamesQuerySchema, AdminSessionsQuerySchema } from '@river/shared';
import type { z } from 'zod';
import { listBackups } from '../../archive/backups.js';
import { diskFacts } from '../../archive/disk.js';
import { ArchiveTables } from '../../archive/tables.js';
import type { GameRecord, PlayerRecord, SessionRecord, StudyRecord } from '../../db/index.js';
import type { ServerDeps } from '../../deps.js';
import type { LiveGame, LiveQueue } from '../../live.js';
import { codeVersion } from '../../version.js';

export type SessionsQuery = z.output<typeof AdminSessionsQuerySchema>;
export type GamesQuery = z.output<typeof AdminGamesQuerySchema>;

export class AdminData {
  private readonly tables: ArchiveTables;
  private readonly stmts;

  constructor(private readonly deps: ServerDeps) {
    const { sqlite } = deps.db;
    this.tables = new ArchiveTables(sqlite);
    const sessionFilter = `(@study IS NULL OR study_id = @study) AND (@condition IS NULL OR condition_id = @condition)
      AND (@step IS NULL OR step = @step) AND (@outcome IS NULL OR outcome = @outcome) AND (@game IS NULL OR game_id = @game)`;
    const gameFilter = `(@study IS NULL OR study_id = @study) AND (@condition IS NULL OR condition_id = @condition) AND (@status IS NULL OR status = @status)`;
    this.stmts = {
      sessionIds: sqlite.prepare<[SessionFilter], string>(`SELECT id FROM sessions WHERE ${sessionFilter} ORDER BY created_at DESC, id DESC LIMIT @limit OFFSET @offset`).pluck(),
      sessionCount: sqlite.prepare<[Omit<SessionFilter, 'limit' | 'offset'>], number>(`SELECT COUNT(*) FROM sessions WHERE ${sessionFilter}`).pluck(),
      gameIds: sqlite.prepare<[GameFilter], string>(`SELECT id FROM games WHERE ${gameFilter} ORDER BY created_at DESC, id DESC LIMIT @limit OFFSET @offset`).pluck(),
      gameCount: sqlite.prepare<[Omit<GameFilter, 'limit' | 'offset'>], number>(`SELECT COUNT(*) FROM games WHERE ${gameFilter}`).pluck(),
      sessionGroups: sqlite.prepare<[string], { step: StepName; outcome: Outcome | null; n: number }>(
        'SELECT step, outcome, COUNT(*) AS n FROM sessions WHERE study_id = ? GROUP BY step, outcome',
      ),
      gameGroups: sqlite.prepare<[string], { status: AdminGame['status']; n: number }>('SELECT status, COUNT(*) AS n FROM games WHERE study_id = ? GROUP BY status'),
      studyConfig: sqlite.prepare<[string], string>('SELECT config_json FROM studies WHERE id = ?').pluck(),
      rowCounts: sqlite.prepare<[string, string], { events: number; positions: number }>(
        'SELECT (SELECT COUNT(*) FROM events WHERE game_id = ?) AS events, (SELECT COUNT(*) FROM positions WHERE game_id = ?) AS positions',
      ),
    };
  }

  async overview(viewerAddress = ''): Promise<AdminOverview> {
    const { deps } = this;
    return {
      serverTime: deps.now(),
      codeVersion: codeVersion(),
      accepting: deps.sessions.isAccepting,
      studies: deps.db.studies.list().map((s) => this.studyOf(s)),
      queues: deps.live.queues().map((q) => this.queueOf(q)),
      games: deps.live.games().map(liveGameOf),
      storage: await this.storage(),
      viewer: { address: viewerAddress, trustProxy: String(deps.env.trustProxy) },
    };
  }

  study(studyId: string): AdminStudy | undefined {
    const record = this.deps.db.studies.get(studyId);
    return record && this.studyOf(record);
  }

  sessions(query: SessionsQuery): { sessions: AdminSession[]; total: number } {
    const counted = { study: query.study ?? null, condition: query.condition ?? null, step: query.step ?? null, outcome: query.outcome ?? null, game: query.game ?? null };
    const ids = this.stmts.sessionIds.all({ ...counted, limit: query.limit, offset: query.offset });
    const studies = new Map<string, Study | null>();
    return { sessions: ids.map((id) => this.sessionOf(this.deps.db.sessions.byId(id)!, studies)), total: this.stmts.sessionCount.get(counted)! };
  }

  session(sessionId: string): AdminSessionDetail | undefined {
    const record = this.deps.db.sessions.byId(sessionId);
    if (!record) return undefined;
    return {
      session: this.sessionOf(record, new Map()),
      steps: this.deps.db.steps.forSession(sessionId).map(({ step, result, shownAt, doneAt, serverAt, data }) => ({ step, result, shownAt, doneAt, serverAt, data })),
      connections: this.deps.db.connections.forSession(sessionId).map(({ place, kind, at, gameId, detail }) => ({ place, kind, at, gameId, detail })),
    };
  }

  games(query: GamesQuery): { games: AdminGame[]; total: number } {
    const counted = { study: query.study ?? null, condition: query.condition ?? null, status: query.status ?? null };
    const ids = this.stmts.gameIds.all({ ...counted, limit: query.limit, offset: query.offset });
    return { games: ids.map((id) => this.gameOf(this.deps.db.games.get(id)!)), total: this.stmts.gameCount.get(counted)! };
  }

  game(gameId: string): AdminGameDetail | undefined {
    const record = this.deps.db.games.get(gameId);
    if (!record) return undefined;
    const live = this.deps.live.game(gameId);
    const archive = this.tables.archive(gameId);
    return {
      game: { ...this.gameOf(record), settings: record.settings, map: record.map, summary: record.summary },
      players: this.deps.db.games.players(gameId).map((p) => this.playerOf(p, record)),
      rows: this.stmts.rowCounts.get(gameId, gameId)!,
      live: live ? liveGameOf(live) : null,
      archive: archive ? { dir: archive.dir, bytes: archive.bytes, writtenAt: archive.writtenAt } : null,
      uploads: this.tables.uploadsFor(gameId).map(({ object, status, attempts, nextAt, lastError, doneAt }) =>
        status === 'conflict' ? { object, status: 'done', conflict: true, attempts, nextAt, lastError, doneAt } : { object, status, attempts, nextAt, lastError, doneAt },
      ),
    };
  }

  private studyOf(record: StudyRecord): AdminStudy {
    const loaded = this.deps.catalog.study(record.id);
    const games = { running: 0, ended: 0, interrupted: 0 };
    for (const g of this.stmts.gameGroups.all(record.id)) games[g.status] = g.n;
    return {
      id: record.id,
      title: record.title,
      platform: record.platform,
      paused: record.paused,
      inConfig: loaded !== undefined && !this.deps.catalog.isRetired(record.id),
      conditions: loaded ? [...loaded.study.conditions.list] : [],
      sessions: this.sessionCounts(record.id),
      games,
    };
  }

  private sessionCounts(studyId: string): AdminSessionCounts {
    const counts: AdminSessionCounts = { total: 0, byStep: {}, byOutcome: {} };
    for (const { step, outcome, n } of this.stmts.sessionGroups.all(studyId)) {
      counts.total += n;
      if (step === 'done' && outcome) counts.byOutcome[outcome] = (counts.byOutcome[outcome] ?? 0) + n;
      else if (step !== 'done') counts.byStep[step] = (counts.byStep[step] ?? 0) + n;
    }
    return counts;
  }

  private sessionOf(s: SessionRecord, studies: Map<string, Study | null>): AdminSession {
    if (!studies.has(s.studyId)) {
      const config = this.stmts.studyConfig.get(s.studyId);
      studies.set(s.studyId, config ? (JSON.parse(config) as Study) : null);
    }
    const study = studies.get(s.studyId);
    return {
      id: s.id,
      studyId: s.studyId,
      conditionId: s.conditionId,
      step: s.step,
      stepAt: s.stepAt,
      outcome: s.outcome,
      outcomeReason: s.outcomeReason,
      shownAs: s.outcome && study ? shownOutcome(s.outcome, study) : null,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      endedAt: s.endedAt,
      queueArrivedAt: s.queueArrivedAt,
      gameId: s.gameId,
      seat: s.seat,
      playerId: s.playerId,
      quizAttempts: s.quizAttempts,
      opens: s.opens,
      device: s.device,
      deviceProblems: s.deviceProblems,
    };
  }

  private gameOf(g: GameRecord): AdminGame {
    return {
      id: g.id,
      studyId: g.studyId,
      conditionId: g.conditionId,
      roomId: g.roomId,
      status: g.status,
      createdAt: g.createdAt,
      endedAt: g.endedAt,
      endReason: g.endReason,
      humans: g.humans,
      bots: g.bots,
      seed: g.seed,
      settingsHash: g.settingsHash,
      codeVersion: g.codeVersion,
      roundsPlayed: g.summary?.roundsPlayed ?? null,
      live: this.deps.live.game(g.id) !== undefined,
      archived: this.tables.archive(g.id) !== undefined,
    };
  }

  /** A game stopped by the server keeps its summary on the game only, so results come from there. */
  private playerOf(p: PlayerRecord, game: GameRecord): AdminPlayer {
    const result = game.summary?.players.find((s) => s.seat === p.seat);
    const out = result ? result.rounds.findIndex((r) => r.out !== null) : -1;
    const session = p.sessionId ? this.deps.db.sessions.byId(p.sessionId) : undefined;
    return {
      seat: p.seat,
      letter: p.letter,
      playerId: p.playerId,
      sessionId: p.sessionId,
      isBot: p.isBot,
      policy: p.policy,
      outcome: session?.outcome ?? null,
      score: result?.score ?? p.score,
      total: result?.total ?? p.total,
      eaten: result?.eaten ?? p.eaten,
      cleaned: result?.cleaned ?? p.cleaned,
      aliveAtEnd: result?.alive ?? p.aliveAtEnd,
      outRound: result ? (out < 0 ? null : out + 1) : p.outRound,
      outT: result ? (out < 0 ? null : result.rounds[out]!.out!.t) : p.outT,
    };
  }

  private queueOf(q: LiveQueue): AdminQueue {
    const now = this.deps.now();
    let needed = q.members.length;
    try {
      needed = this.deps.catalog.rules(q.studyId, q.conditionId).settings.group.size;
    } catch {
      // A queue for a study or condition no longer in the config folder: show who is there.
    }
    return {
      studyId: q.studyId,
      conditionId: q.conditionId,
      needed,
      maxWaitSeconds: q.maxWaitSeconds,
      onShortfall: q.onShortfall,
      members: q.members.map((m) => ({ ...m, waitedSeconds: Math.max(0, Math.round((now - m.arrivedAt) / 1000)) })),
      readyCheck: q.readyCheck,
      updatedAt: q.updatedAt,
    };
  }

  private async storage(): Promise<AdminStorage> {
    const { env } = this.deps;
    const backups = await listBackups(env.dataDir);
    const latest = backups[0];
    return {
      bucket: env.gcsBucket,
      archivedGames: this.tables.archivedCount(),
      uploads: env.gcsBucket ? this.tables.counts(env.gcsBucket) : { pending: 0, failing: 0, done: 0, missing: 0, conflicts: 0, lastError: null },
      backups: {
        everyMinutes: env.backupMinutes,
        count: backups.length,
        totalBytes: backups.reduce((sum, b) => sum + b.bytes, 0),
        latest: latest ? { file: latest.name, at: latest.at, bytes: latest.bytes } : null,
      },
      disk: await diskFacts(env.dataDir, this.deps.db.sqlite.name),
    };
  }
}

interface SessionFilter {
  study: string | null;
  condition: string | null;
  step: string | null;
  outcome: string | null;
  game: string | null;
  limit: number;
  offset: number;
}

interface GameFilter {
  study: string | null;
  condition: string | null;
  status: string | null;
  limit: number;
  offset: number;
}

function liveGameOf(g: LiveGame): AdminLiveGame {
  return {
    gameId: g.gameId,
    roomId: g.roomId,
    studyId: g.studyId,
    conditionId: g.conditionId,
    startedAt: g.startedAt,
    phase: g.phase,
    round: g.round,
    rounds: g.rounds,
    tick: g.tick,
    secondsLeft: g.secondsLeft,
    seats: g.seats.map((s) => ({ ...s })),
    watch: g.spectate ? { room: ROOMS.game, roomId: g.roomId } : null,
    updatedAt: g.updatedAt,
  };
}
