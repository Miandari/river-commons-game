// The export files with what the steps and the connections table record beyond sessions.csv
// (docs/DATA.md): each quiz try by question, the practice round, the time on each instruction
// page, and every connections row. None of them holds a platform id.
import type { Cell } from './csv.js';
import { isoTime } from './csv.js';
import type { ConnectionRow, StepEntry } from './source.js';

export const QUIZ_ATTEMPT_COLUMNS = ['session_id', 'attempt', 'question_id', 'answer', 'correct'] as const;
export const PRACTICE_COLUMNS = ['session_id', 'seconds_played', 'score', 'eaten', 'cleaned', 'out', 'presses', 'ended_early'] as const;
export const INSTRUCTION_PAGE_COLUMNS = ['session_id', 'order', 'page', 'seconds'] as const;
export const CONNECTION_COLUMNS = ['session_id', 'game_id', 'place', 'kind', 'at', 'detail'] as const;

interface QuizData {
  attempt?: number;
  answers?: Record<string, unknown>;
  wrong?: string[];
}

/** One row per question of each quiz try: the answer given (empty when none) and whether it was right. */
export function quizAttemptCells(steps: readonly StepEntry[]): Cell[][] {
  const rows: Cell[][] = [];
  for (const step of steps) {
    if (step.step !== 'quiz' || (step.result !== 'passed' && step.result !== 'failed')) continue;
    const data = (step.data ?? {}) as QuizData;
    const answers = data.answers ?? {};
    const wrong = new Set(data.wrong ?? []);
    const ids = [...new Set([...Object.keys(answers), ...wrong])];
    for (const id of ids) {
      const answer = answers[id];
      rows.push([step.sessionId, data.attempt ?? null, id, typeof answer === 'string' ? answer : null, !wrong.has(id)]);
    }
  }
  return rows;
}

interface PracticeData {
  secondsPlayed?: number;
  score?: number;
  eaten?: number;
  cleaned?: number;
  out?: boolean;
  presses?: number;
  endedEarly?: boolean;
}

export function practiceCells(steps: readonly StepEntry[]): Cell[][] {
  return steps
    .filter((s) => s.step === 'practice' && s.result === 'played')
    .map((s) => {
      const d = (s.data ?? {}) as PracticeData;
      return [s.sessionId, d.secondsPlayed ?? null, d.score ?? null, d.eaten ?? null, d.cleaned ?? null, d.out ?? null, d.presses ?? null, d.endedEarly ?? null];
    });
}

/** Each instruction page as shown, in order (a page read twice has two rows). */
export function instructionPageCells(steps: readonly StepEntry[]): Cell[][] {
  const rows: Cell[][] = [];
  for (const step of steps) {
    if (step.step !== 'instructions') continue;
    const pages = ((step.data ?? {}) as { pages?: Array<{ id: string; seconds: number }> }).pages ?? [];
    pages.forEach((page, i) => rows.push([step.sessionId, i + 1, page.id, page.seconds]));
  }
  return rows;
}

export function connectionCells(c: ConnectionRow): Cell[] {
  return [c.sessionId, c.gameId, c.place, c.kind, isoTime(c.at), c.detail === null || c.detail === undefined ? null : JSON.stringify(c.detail)];
}
