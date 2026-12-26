// The session HTTP API (SPEC 9). The browser keeps the token in localStorage and sends it as
// `Authorization: Bearer <token>`, with its tab id in TAB_HEADER on every request.
import { z } from 'zod';
import type { DeviceInfo, DeviceProblem } from '../device.js';
import type { Finish } from '../finish.js';
import { PAGE_IDS, type PageId } from '../instructions/types.js';
import type { IdError, PublicPlatform } from '../platforms/index.js';
import type { AnswerProblem, Answers } from '../questions/answers.js';
import type { QuizMistake } from '../quiz.js';
import type { StepName } from '../steps.js';
import type { PublicStudyConfig } from '../study/public.js';
import type { GameTicket } from './rooms.js';

export const API_PATHS = {
  /** POST: create or resume a session from the study link. GET: the current step and what it needs. */
  session: '/api/session',
  /** POST: finish the current step with its data; returns the next step. */
  step: '/api/session/step',
} as const;

export const TAB_HEADER = 'x-river-tab';

export function bearer(token: string): string {
  return `Bearer ${token}`;
}

/** The token from an Authorization header, or null. */
export function tokenFrom(header: string | undefined | null): string | null {
  const match = /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(header?.trim() ?? '');
  return match ? match[1]! : null;
}

// ---------------------------------------------------------------- POST /api/session

export interface CreateSessionRequest {
  study: string;
  /** The study link's query string as the browser saw it (location.search). In a lab, the typed id is added to it. */
  query: string;
  device: DeviceInfo;
  tab: string;
}

/** What a browser says about its device (DeviceInfo). */
export const DeviceInfoSchema = z.strictObject({
  width: z.number().min(0).max(100_000),
  height: z.number().min(0).max(100_000),
  mobile: z.boolean(),
  pointer: z.enum(['fine', 'coarse', 'none']),
}) satisfies z.ZodType<DeviceInfo>;

/** A browser tab's random id (TAB_HEADER, and the `tab` of a join). */
export const TabSchema = z.string().min(1).max(100);

export const CreateSessionRequestSchema = z.strictObject({
  study: z.string().min(1).max(100),
  query: z.string().max(4000),
  device: DeviceInfoSchema,
  tab: TabSchema,
}) satisfies z.ZodType<CreateSessionRequest>;

export interface CreateSessionResponse {
  token: string;
  /** True when this participant already had a session, which now goes on. */
  resumed: boolean;
  session: SessionView;
  /**
   * What stands in the way of playing on the device the link was opened on (deviceProblems with
   * the study's device rules). Empty when it is fine. A device problem never ends the session: it
   * stays where it is, so the participant can fix the window, or open the same link on a suitable
   * computer, and go on.
   */
  deviceProblems: DeviceProblem[];
}

// ---------------------------------------------------------------- GET /api/session

export interface SessionBase {
  /** Our id for the session (never the platform's id). */
  sessionId: string;
  config: PublicStudyConfig;
}

/** The current step and what it needs beyond the config. */
export type StepView =
  | { step: 'consent' }
  | { step: 'pre'; saved: Answers | null }
  | { step: 'instructions' }
  | { step: 'quiz'; quiz: QuizState }
  | { step: 'practice' }
  | { step: 'waiting' }
  | { step: 'game'; game: GameTicket }
  | { step: 'post'; saved: Answers | null }
  | { step: 'done'; finish: Finish };

export type SessionView = SessionBase & StepView;

export interface QuizState {
  attemptsUsed: number;
  attemptsLeft: number;
  /** The result of the last try, to show which answers were wrong and why. */
  last: QuizFeedback | null;
}

export interface QuizFeedback {
  passed: boolean;
  wrong: QuizMistake[];
}

// ---------------------------------------------------------------- POST /api/session/step

export type StepSubmission =
  | { step: 'consent'; agreed: boolean }
  | { step: 'pre'; answers: Answers; page?: number }
  | { step: 'instructions'; pages: PageTime[] }
  | { step: 'quiz'; answers: Record<string, string>; attempt?: number }
  | { step: 'practice'; summary: PracticeSummary }
  | { step: 'post'; answers: Answers; page?: number };

/** A step's data plus when the browser showed it and finished it (browser clock, ms since 1970). */
export type StepRequest = StepSubmission & { timing: StepTiming };

export interface StepTiming {
  shownAt: number;
  doneAt: number;
}

export interface PageTime {
  id: PageId;
  seconds: number;
}

export interface PracticeSummary {
  secondsPlayed: number;
  score: number;
  eaten: number;
  cleaned: number;
  /** Ran out of health during practice. */
  out: boolean;
  presses: number;
  /** The participant moved on before the time was up. */
  endedEarly: boolean;
}

const answerValue = z.union([z.string().max(10_000), z.number(), z.array(z.string().max(200)).max(100), z.null()]);
const answers = z.record(z.string().max(100), answerValue);
const timing = z.strictObject({ shownAt: z.number(), doneAt: z.number() });
/**
 * Questions on several pages: the page these answers are for. The server saves them and stays at
 * the step, until the last page (or a submission without a page) finishes the step.
 */
const page = z.number().int().min(1).max(1000).optional();

export const StepRequestSchema = z.discriminatedUnion('step', [
  z.strictObject({ step: z.literal('consent'), agreed: z.boolean(), timing }),
  z.strictObject({ step: z.literal('pre'), answers, page, timing }),
  z.strictObject({
    step: z.literal('instructions'),
    pages: z.array(z.strictObject({ id: z.enum(PAGE_IDS), seconds: z.number().min(0) })).max(PAGE_IDS.length * 4),
    timing,
  }),
  z.strictObject({
    step: z.literal('quiz'),
    answers: z.record(z.string().max(100), z.string().max(200)),
    /**
     * The try these answers are for (1 for the first). A resent request whose try was already
     * graded gets the session as it is, so a lost response never costs a try.
     */
    attempt: z.number().int().min(1).optional(),
    timing,
  }),
  z.strictObject({
    step: z.literal('practice'),
    summary: z.strictObject({
      secondsPlayed: z.number().min(0),
      score: z.number(),
      eaten: z.number().int().min(0),
      cleaned: z.number().int().min(0),
      out: z.boolean(),
      presses: z.number().int().min(0),
      endedEarly: z.boolean(),
    }),
    timing,
  }),
  z.strictObject({ step: z.literal('post'), answers, page, timing }),
]) satisfies z.ZodType<StepRequest>;

/** The steps a browser can finish with POST /api/session/step. The others end on the server's word. */
export const SUBMITTED_STEPS = ['consent', 'pre', 'instructions', 'quiz', 'practice', 'post'] as const satisfies readonly StepName[];

// ---------------------------------------------------------------- errors

export const API_ERRORS = [
  'bad_link',
  'unknown_study',
  'study_paused',
  'no_session',
  'taken_over',
  'wrong_step',
  'invalid',
  'too_many_requests',
  'not_found',
  'not_admin',
  'server',
  // The play site's (docs/PLAY.md section 5).
  'play_closed',
  'play_busy',
  'no_lobby',
  'lobby_full',
  'bad_code',
  'in_game',
  'removed',
  'play_device',
] as const;
export type ApiErrorCode = (typeof API_ERRORS)[number];

export interface ApiError {
  error: ApiErrorCode;
  /** For the participant, in plain words. */
  message: string;
  /** invalid: which answers need a change. */
  problems?: AnswerProblem[];
  /** bad_link: what is wrong with the ids in the link. */
  idErrors?: IdError[];
  /** bad_link and study_paused: the study's platform, so the start screen knows whether a researcher types the ids (idSource typed) or whom to tell. */
  platform?: PublicPlatform;
  /** wrong_step: the step the session is on. */
  step?: StepName;
  /** study_paused and play_closed: whether the researcher paused the study (or play) or the server is restarting (back in a few minutes). */
  why?: PausedWhy;
  /** play_busy: what is full: the whole play site, the games from this address, or the friends' games open. */
  busy?: PlayBusyWhy;
}

export type PausedWhy = 'paused' | 'restarting';

/** Why the play site cannot start another game or lobby now (play_busy). */
export type PlayBusyWhy = 'site' | 'address' | 'lobbies';

export const ERROR_STATUS: Record<ApiErrorCode, number> = {
  bad_link: 400,
  unknown_study: 404,
  study_paused: 503,
  no_session: 401,
  taken_over: 409,
  wrong_step: 409,
  invalid: 422,
  too_many_requests: 429,
  not_found: 404,
  not_admin: 401,
  server: 500,
  play_closed: 503,
  play_busy: 503,
  no_lobby: 404,
  lobby_full: 409,
  bad_code: 422,
  in_game: 409,
  removed: 403,
  play_device: 409,
};

/** The default words for each error. */
export const ERROR_MESSAGES: Record<ApiErrorCode, string> = {
  bad_link: 'This study link is not complete.',
  unknown_study: 'There is no study at this link. Please check the link.',
  study_paused: 'The study is paused for now.',
  no_session: 'Your place in the study could not be found. Please open the study link again.',
  taken_over: 'The study is now open in another tab or window. Please go on there.',
  wrong_step: 'This page was out of date, so it has been brought up to date.',
  invalid: 'Some answers need a change.',
  too_many_requests: 'Too many requests came at once. Please wait a moment and try again.',
  not_found: 'There is nothing at this address.',
  not_admin: 'The admin token is missing or not right.',
  server: 'Something went wrong on our side. Please try again in a moment.',
  play_closed: 'Play is closed for now. Please come back later.',
  play_busy: 'Lots of games are running. A new game can start as soon as one ends. This usually takes a few minutes.',
  no_lobby: 'There is no open group with this code. Check the code, or ask for a new one.',
  lobby_full: 'This group is full. Ask the person who made it to make a new one, or make your own.',
  bad_code: 'A code has 8 characters: the numbers 2 to 9 and the letters F, K, M, R, T, W and Y.',
  in_game: 'You are still in a game. You can join this group when it ends.',
  removed: 'The person who made this group took you out of it.',
  play_device: 'This game needs a keyboard. Please open this page on a computer. You move with the arrow keys.',
};

export function apiError(error: ApiErrorCode, extra: Omit<ApiError, 'error' | 'message'> & { message?: string } = {}): ApiError {
  return { error, message: ERROR_MESSAGES[error], ...extra };
}
