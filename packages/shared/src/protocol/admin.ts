// The admin API (SPEC 9): what the researcher pages at /admin read and send. Every route is under
// /api/admin and needs `Authorization: Bearer <ADMIN_TOKEN>`. Times are milliseconds since 1970
// on the server clock. No platform id leaves the server through this API, except in the private
// files of an export download that asks for them.
import type { GameSummary, MapDef, Phase, Settings } from '@river/engine';
import { z } from 'zod';
import type { DeviceInfo, DeviceProblem } from '../device.js';
import { OUTCOMES, STEP_NAMES, type CodeOutcome, type NoGroupReason, type Outcome, type StepName } from '../steps.js';
import type { Study } from '../study/schema.js';
import type { ROOMS, QueueStatus } from './rooms.js';

const part = (id: string) => encodeURIComponent(id);

export const ADMIN_PATHS = {
  /** GET: studies with their counts, the live queues and games, and the state of storage. */
  overview: '/api/admin/overview',
  /** GET: the play site's card (AdminPlaySite); not_found on the research server. */
  play: '/api/admin/play',
  /** GET: sessions, newest first, filtered by AdminSessionsQuery. */
  sessions: '/api/admin/sessions',
  /** GET: one session with its steps and connections. */
  session: (sessionId: string) => `/api/admin/sessions/${part(sessionId)}`,
  /** GET: games, newest first, filtered by AdminGamesQuery. */
  games: '/api/admin/games',
  /** GET: one game with its settings, map, summary, players, archive and live state. */
  game: (gameId: string) => `/api/admin/games/${part(gameId)}`,
  /** POST: new participants are turned away; those already in go on. */
  pause: (studyId: string) => `/api/admin/studies/${part(studyId)}/pause`,
  /** POST: new participants are taken again. */
  resume: (studyId: string) => `/api/admin/studies/${part(studyId)}/resume`,
  /** GET: the study's export as one .tar.gz file (AdminExportQuery). */
  export: (studyId: string) => `/api/admin/studies/${part(studyId)}/export`,
} as const;

// ---------------------------------------------------------------- overview

export interface AdminOverview {
  serverTime: number;
  codeVersion: string;
  /** False while the server is shutting down and turns new participants away. */
  accepting: boolean;
  studies: AdminStudy[];
  queues: AdminQueue[];
  games: AdminLiveGame[];
  storage: AdminStorage;
  /**
   * The address the server sees for the browser that asked (after the proxies TRUST_PROXY
   * trusts), and that setting: behind Caddy it should be the researcher's own public address.
   * The rate limits and the admin lockout count by it.
   */
  viewer?: { address: string; trustProxy: string };
  /** The play site's card (GET /api/admin/play); null on the research server (left out by older servers). */
  play?: AdminPlaySite | null;
}

/** Play games counted over some days (play_daily for the totals, play_games for rules and groups). */
export interface AdminPlayCounts {
  games: number;
  solo: number;
  friends: number;
  abandoned: number;
  left: number;
  /** By the rules' id in the play file. */
  byRules: Record<string, number>;
  /** By group: a solo game's preset, a friends' game's fill (`none` for empty places). */
  byGroup: Record<string, number>;
}

/** Why the play site refuses new games now. */
export type AdminPlayRefusal = 'paused' | 'restarting' | 'games' | 'allGames' | 'loopDelay' | 'disk';

/** The play site's card on its admin overview (docs/PLAY.md section 6). Never a name, an address or an open lobby's code. */
export interface AdminPlaySite {
  accepting: boolean;
  paused: boolean;
  running: { withPeople: number; all: number; limitWithPeople: number; limitAll: number };
  lobbies: { open: number; limit: number };
  /** The guard that refuses new games now, or null. */
  refusing: AdminPlayRefusal | null;
  loopDelay: { p99Ms: number | null; limitMs: number };
  disk: { freeMegabytes: number | null; minFreeMegabytes: number };
  /** Games and lobbies refused as busy since midnight (UTC), by reason. Counted since the last start. */
  busyToday: { site: number; address: number; lobbies: number };
  games: { today: AdminPlayCounts; last7Days: AdminPlayCounts; last30Days: AdminPlayCounts };
  /** Visitors who played a game today (UTC). */
  visitorsToday: number;
  data: {
    keepDays: number;
    keepGames: number;
    /** Games that still have their full record (events, positions, bundle). */
    fullRecord: number;
    /** Games kept as rows only (pruned). */
    rowsOnly: number;
    databaseBytes: number;
    bundleBytes: number;
    /** When the oldest game with its full record started. */
    oldestGameAt: number | null;
  };
}

export interface AdminStudy {
  id: string;
  title: string;
  /** The platform kind: prolific, sona, generic or lab (play on the play site). */
  platform: string;
  /** A paused study takes no new participants. */
  paused: boolean;
  /** False when the study's file is no longer in the config folder (its data is kept). */
  inConfig: boolean;
  /** The conditions the study file lists (empty when it is not in the config folder). */
  conditions: string[];
  sessions: AdminSessionCounts;
  games: { running: number; ended: number; interrupted: number };
}

export interface AdminSessionCounts {
  total: number;
  /** Sessions still under way, by the step they are on. */
  byStep: Partial<Record<Exclude<StepName, 'done'>, number>>;
  /** Sessions that ended, by outcome. */
  byOutcome: Partial<Record<Outcome, number>>;
}

export interface AdminQueue {
  studyId: string;
  conditionId: string;
  /** Players a game needs (group.size). */
  needed: number;
  /** The study's wait limit (waiting.maxWaitSeconds): a member's wait runs out at arrivedAt plus this. */
  maxWaitSeconds: number;
  /** What happens when the longest-waiting member reaches the limit (waiting.onShortfall). */
  onShortfall: Study['waiting']['onShortfall'];
  members: AdminQueueMember[];
  /** The ready check that is on, if any. */
  readyCheck: { startedAt: number; endsAt: number } | null;
  updatedAt: number;
}

export interface AdminQueueMember {
  sessionId: string;
  arrivedAt: number;
  waitedSeconds: number;
  state: QueueStatus['state'];
  connected: boolean;
  /** Confirmed the ready check that is on now. */
  confirmed: boolean;
}

export interface AdminLiveGame {
  gameId: string;
  roomId: string;
  studyId: string;
  conditionId: string;
  startedAt: number;
  phase: Phase;
  round: number;
  rounds: number;
  /** The engine's tick in the current round, as in the game's snapshots (updated once a second). */
  tick: number;
  /** Seconds left in the current phase. */
  secondsLeft: number | null;
  seats: AdminSeat[];
  /** How to watch the game live, or null when its room offers no spectator view. */
  watch: AdminWatch | null;
  updatedAt: number;
}

/** The Colyseus room to join as a spectator (the game room decides how a spectator joins). */
export interface AdminWatch {
  room: typeof ROOMS.game;
  roomId: string;
}

export interface AdminSeat {
  seat: number;
  letter: string;
  playerId: string;
  /** null for a computer player. */
  sessionId: string | null;
  isBot: boolean;
  policy: string | null;
  connected: boolean;
}

export interface AdminStorage {
  /** The bucket archives and backups are uploaded to, or null when there is none. */
  bucket: string | null;
  /** Games whose bundle is written in DATA_DIR/archive. */
  archivedGames: number;
  uploads: AdminUploadCounts;
  backups: AdminBackups;
  /**
   * The data folder's disk: free bytes (null where they cannot be read) and the database's size.
   * `low` when the free space is under twice the database: a backup needs about 2.5 times its
   * size and is then skipped, and a full disk stops the games' writes.
   */
  disk?: { freeBytes: number | null; databaseBytes: number; low: boolean };
}

export interface AdminUploadCounts {
  /** Waiting for their first try or for a retry. */
  pending: number;
  /** Pending uploads that have failed at least once. */
  failing: number;
  done: number;
  /** Local files that were gone before they could be uploaded (old backups removed by rotation). */
  missing: number;
  /**
   * Files the bucket already held another object of the same name for (a game id used again
   * after a restore, or another data folder on the same prefix): they have no off-site copy.
   */
  conflicts?: number;
  /** The error of the most recent failed try that is still pending. */
  lastError: string | null;
}

export interface AdminBackups {
  /** Minutes between backups; 0 when backups are off. */
  everyMinutes: number;
  /** Backups kept in DATA_DIR/backups. */
  count: number;
  /** The bytes all of them take. */
  totalBytes?: number;
  latest: { file: string; at: number; bytes: number } | null;
}

// ---------------------------------------------------------------- sessions

/** A session as the admin pages see it: our ids only, never the platform's. */
export interface AdminSession {
  id: string;
  studyId: string;
  conditionId: string;
  step: StepName;
  stepAt: number;
  /** Set when step is done. */
  outcome: Outcome | null;
  /** Why a no_group session ended (left, timed_out, released); null otherwise and for sessions saved before it was recorded. */
  outcomeReason: NoGroupReason | null;
  /** The outcome whose code the participant was shown (device and interrupted follow the study). */
  shownAs: CodeOutcome | null;
  createdAt: number;
  updatedAt: number;
  endedAt: number | null;
  queueArrivedAt: number | null;
  gameId: string | null;
  seat: number | null;
  playerId: string | null;
  quizAttempts: number;
  /** How many times the link was opened. */
  opens: number;
  device: DeviceInfo;
  deviceProblems: DeviceProblem[];
}

export interface AdminSessionsQuery {
  study?: string;
  condition?: string;
  step?: StepName;
  outcome?: Outcome;
  game?: string;
  /** Default 100, at most 1000. */
  limit?: number;
  offset?: number;
}

export interface AdminSessionList {
  sessions: AdminSession[];
  /** Sessions that match the filters, over all pages. */
  total: number;
  limit: number;
  offset: number;
}

export interface AdminSessionDetail {
  session: AdminSession;
  steps: AdminStep[];
  connections: AdminConnection[];
}

/** One row of the steps table: the end of a step, or one quiz attempt. */
export interface AdminStep {
  step: StepName;
  result: string | null;
  /** Browser clock. */
  shownAt: number | null;
  doneAt: number | null;
  serverAt: number;
  data: unknown;
}

export interface AdminConnection {
  place: 'http' | 'queue' | 'game';
  kind: string;
  at: number;
  gameId: string | null;
  detail: Record<string, unknown> | null;
}

// ---------------------------------------------------------------- games

export type AdminGameStatus = 'running' | 'ended' | 'interrupted';

export interface AdminGame {
  id: string;
  studyId: string;
  conditionId: string;
  roomId: string | null;
  status: AdminGameStatus;
  createdAt: number;
  endedAt: number | null;
  /** time, all_out or interrupted; null while running. */
  endReason: string | null;
  humans: number;
  bots: number;
  seed: number;
  settingsHash: string;
  codeVersion: string;
  /** From the summary; null while running and for games stopped by a crash. */
  roundsPlayed: number | null;
  /** The game's room is running on this server now. */
  live: boolean;
  /** The bundle is written in DATA_DIR/archive. */
  archived: boolean;
}

export interface AdminGamesQuery {
  study?: string;
  condition?: string;
  status?: AdminGameStatus;
  limit?: number;
  offset?: number;
}

export interface AdminGameList {
  games: AdminGame[];
  total: number;
  limit: number;
  offset: number;
}

export interface AdminPlayer {
  seat: number;
  letter: string;
  playerId: string;
  /** null for a computer player. */
  sessionId: string | null;
  isBot: boolean;
  policy: string | null;
  /** How the player's session ended, if it has. */
  outcome: Outcome | null;
  /** The rest is filled in when the game ends. `total` is what a bonus is paid on. */
  score: number | null;
  total: number | null;
  eaten: number | null;
  cleaned: number | null;
  aliveAtEnd: boolean | null;
  outRound: number | null;
  outT: number | null;
}

export interface AdminUpload {
  object: string;
  /** A conflict is sent as done (no more tries) with `conflict: true`. */
  status: 'pending' | 'done' | 'missing';
  /** The bucket already held another object of this name; this file has no copy there. */
  conflict?: boolean;
  attempts: number;
  nextAt: number;
  lastError: string | null;
  doneAt: number | null;
}

export interface AdminGameDetail {
  game: AdminGame & { settings: Settings; map: MapDef; summary: GameSummary | null };
  players: AdminPlayer[];
  /** Rows saved for the game so far. */
  rows: { events: number; positions: number };
  live: AdminLiveGame | null;
  archive: { dir: string; bytes: number; writtenAt: number } | null;
  uploads: AdminUpload[];
}

// ---------------------------------------------------------------- studies

export interface AdminStudyResponse {
  study: AdminStudy;
}

export interface AdminExportQuery {
  /** Also put the private files (platform ids, Prolific bonuses) in the download. Default false. */
  private?: boolean;
}

// ---------------------------------------------------------------- query checks (server)

const id = z.string().min(1).max(200);
const limit = z.coerce.number().int().min(1).max(1000).default(100);
const offset = z.coerce.number().int().min(0).default(0);
const flag = z.enum(['true', 'false']).transform((value) => value === 'true');

export const AdminSessionsQuerySchema = z.strictObject({
  study: id.optional(),
  condition: id.optional(),
  step: z.enum(STEP_NAMES).optional(),
  outcome: z.enum(OUTCOMES).optional(),
  game: id.optional(),
  limit,
  offset,
});

export const AdminGamesQuerySchema = z.strictObject({
  study: id.optional(),
  condition: id.optional(),
  status: z.enum(['running', 'ended', 'interrupted']).optional(),
  limit,
  offset,
});

export const AdminExportQuerySchema = z.strictObject({ private: flag.default(false) });
