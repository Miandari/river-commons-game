// sessions.csv and answers.csv: every participant's way through the study and every answer, with
// our ids only. Platform ids stay in the private files.
import { OPTIONAL_STEPS, shownOutcome, type OptionalStep, type Study } from '@river/shared';
import { decimal, isoTime, type Cell } from './csv.js';
import type { AnswerRow, SessionRow, StepEntry } from './source.js';

const STEP_SECONDS = OPTIONAL_STEPS.map((step) => `${step}_s` as const);

export const SESSION_COLUMNS = [
  'session_id', 'study_id', 'condition_id', 'step', 'outcome', 'outcome_reason', 'shown_as', 'created_at', 'ended_at', 'queue_arrived_at', 'waited_s',
  'game_id', 'seat', 'player_id', 'consent', 'quiz_attempts', 'quiz_passed', 'opens', 'device_width', 'device_height',
  'device_mobile', 'device_pointer', 'device_problems', ...STEP_SECONDS, 'step_at', 'study_hash',
] as const;

export const ANSWER_COLUMNS = ['session_id', 'player_id', 'part', 'question_id', 'value', 'attention_passed', 'answered_at'] as const;
/** private/answers_text.csv: what participants typed, which can name them (their id, a name, an email). */
export const ANSWER_TEXT_COLUMNS = ['session_id', 'player_id', 'part', 'question_id', 'value'] as const;

/** `study` is the version the session started on (its pay, codes and outcome mapping). */
export function sessionCells(s: SessionRow, steps: readonly StepEntry[], study: Study): Cell[] {
  const last = (step: string) => steps.findLast((e) => e.step === step);
  const waiting = last('waiting');
  const quiz = last('quiz');
  return [
    s.id,
    s.studyId,
    s.conditionId,
    s.step,
    s.outcome,
    s.outcomeReason,
    s.outcome ? shownOutcome(s.outcome, study) : null,
    isoTime(s.createdAt),
    isoTime(s.endedAt),
    isoTime(s.queueArrivedAt),
    waitedSeconds(waiting),
    s.gameId,
    s.seat,
    s.playerId,
    last('consent')?.result ?? null,
    s.quizAttempts,
    quiz ? quiz.result === 'passed' : null,
    s.opens,
    s.device.width,
    s.device.height,
    s.device.mobile,
    s.device.pointer,
    s.deviceProblems.map((p) => p.kind).join(';'),
    ...OPTIONAL_STEPS.map((step) => stepSeconds(steps, step)),
    isoTime(s.stepAt),
    s.studyHash,
  ];
}

/**
 * Whether an answer is free text, which stays in the private files (the lab's rule: names, ids
 * and every free-text answer stay private). A question the study version no longer has is taken
 * as free text when its answer is text, to be safe.
 */
export function isFreeText(study: Study | undefined, a: AnswerRow): boolean {
  const question = study?.questions[a.part].find((q) => q.id === a.questionId);
  return question ? question.type === 'text' : typeof a.value === 'string';
}

/** answers.csv: every answer; a free-text answer's value is left empty there and written to private/answers_text.csv. */
export function answerCells(a: AnswerRow, playerId: string | null, freeText: boolean): Cell[] {
  const value = freeText || a.value === null ? null : Array.isArray(a.value) ? JSON.stringify(a.value) : a.value;
  return [a.sessionId, playerId, a.part, a.questionId, value, a.attentionPassed, isoTime(a.answeredAt)];
}

export function answerTextCells(a: AnswerRow, playerId: string | null): Cell[] {
  return [a.sessionId, playerId, a.part, a.questionId, typeof a.value === 'string' ? a.value : a.value === null ? null : JSON.stringify(a.value)];
}

/** Steps by session, in order. */
export function stepsBySession(steps: readonly StepEntry[]): Map<string, StepEntry[]> {
  const map = new Map<string, StepEntry[]>();
  for (const step of steps) {
    let list = map.get(step.sessionId);
    if (!list) map.set(step.sessionId, (list = []));
    list.push(step);
  }
  return map;
}

function waitedSeconds(entry: StepEntry | undefined): number | null {
  const data = entry?.data as { waitedSeconds?: unknown } | null | undefined;
  return typeof data?.waitedSeconds === 'number' ? data.waitedSeconds : null;
}

/** Seconds the browser showed a step until it was finished, over every try (quiz attempts). */
function stepSeconds(steps: readonly StepEntry[], step: OptionalStep): string {
  const timed = steps.filter((e) => e.step === step && e.shownAt !== null && e.doneAt !== null);
  if (!timed.length) return '';
  return decimal(timed.reduce((sum, e) => sum + (e.doneAt! - e.shownAt!) / 1000, 0), 3);
}
