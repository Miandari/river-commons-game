// The answers table: one row per question asked before or after the game.
import type { Answers, AnswerValue, AttentionResult } from '@river/shared';
import type { Sqlite } from '../sqlite.js';

export type AnswerPart = 'pre' | 'post';

export interface AnswerRecord {
  sessionId: string;
  part: AnswerPart;
  questionId: string;
  /** null: an optional question left unanswered. */
  value: AnswerValue | null;
  /** For attention checks: whether it was answered as expected. null for other questions. */
  attentionPassed: boolean | null;
  answeredAt: number;
}

interface AnswerRow {
  session_id: string;
  part: AnswerPart;
  question_id: string;
  value_json: string | null;
  attention_passed: number | null;
  answered_at: number;
}

export class AnswerRepo {
  private readonly addStmt;
  private readonly forSessionStmt;

  constructor(db: Sqlite) {
    this.addStmt = db.prepare(`
      INSERT INTO answers (session_id, part, question_id, value_json, attention_passed, answered_at)
      VALUES (@session_id, @part, @question_id, @value_json, @attention_passed, @answered_at)
      ON CONFLICT (session_id, part, question_id) DO UPDATE SET
        value_json = excluded.value_json, attention_passed = excluded.attention_passed, answered_at = excluded.answered_at`);
    this.forSessionStmt = db.prepare<[string, AnswerPart], AnswerRow>('SELECT * FROM answers WHERE session_id = ? AND part = ? ORDER BY id');
  }

  /**
   * Stores validated answers, one row per question, with the attention-check results. An answer
   * to a question already answered (a page sent again) replaces the earlier one.
   */
  addAll(sessionId: string, part: AnswerPart, answers: Answers, attention: readonly AttentionResult[], at: number): void {
    const checks = new Map(attention.map((a) => [a.id, a.passed]));
    for (const [questionId, value] of Object.entries(answers)) {
      const passed = checks.get(questionId);
      this.addStmt.run({
        session_id: sessionId,
        part,
        question_id: questionId,
        value_json: value === null ? null : JSON.stringify(value),
        attention_passed: passed === undefined ? null : passed ? 1 : 0,
        answered_at: at,
      });
    }
  }

  forSession(sessionId: string, part: AnswerPart): AnswerRecord[] {
    return this.forSessionStmt.all(sessionId, part).map((r) => ({
      sessionId: r.session_id,
      part: r.part,
      questionId: r.question_id,
      value: r.value_json === null ? null : (JSON.parse(r.value_json) as AnswerValue),
      attentionPassed: r.attention_passed === null ? null : r.attention_passed === 1,
      answeredAt: r.answered_at,
    }));
  }

  /** The stored answers as the browser sends them, or null when there are none. */
  saved(sessionId: string, part: AnswerPart): Answers | null {
    const rows = this.forSession(sessionId, part);
    return rows.length ? Object.fromEntries(rows.map((r) => [r.questionId, r.value])) : null;
  }
}
