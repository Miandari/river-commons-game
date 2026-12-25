// The quiz after a try that was not all right: the notes under the wrong answers, and the right
// answers still chosen, also when the page is opened again.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FIXTURES, fixtureConfig } from '../../dev/screens-fixtures.js';
import { QuizScreen } from '../../src/screens/QuizScreen.js';
import type { StepSession } from '../../src/screens/types.js';
import { loadDraft } from '../../src/session/storage.js';

const config = fixtureConfig('pilot-prolific');
const conditionId = Object.keys(FIXTURES['pilot-prolific'].conditions)[0]!;
const sentTry = FIXTURES['pilot-prolific'].quizTry[conditionId]!;
const feedback = FIXTURES['pilot-prolific'].quizFeedback[conditionId]!;
const [first, second, third] = config.quiz.questions;

function quizScreen(attemptsUsed: number) {
  const quiz = { attemptsUsed, attemptsLeft: config.quiz.attempts - attemptsUsed, last: attemptsUsed ? feedback : null };
  const session = { sessionId: 's-1', config, step: 'quiz', quiz } as StepSession<'quiz'>;
  const submit = vi.fn(async () => ({ ok: true }) as const);
  return { submit, ...render(<QuizScreen key={attemptsUsed} session={session} submit={submit} />) };
}

const chosen = (questionId: string) => document.querySelector<HTMLInputElement>(`input[name="q-${questionId}"]:checked`)?.value ?? null;

describe('the quiz', () => {
  it('keeps the answers it sent, so the next try starts from the right ones even after a refresh', async () => {
    const { submit, unmount } = quizScreen(0);
    for (const question of config.quiz.questions) {
      const value = sentTry[question.id]!;
      fireEvent.click(document.querySelector(`input[name="q-${question.id}"][value="${value}"]`)!);
    }
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check my answers' })));
    expect(submit).toHaveBeenCalledTimes(1);
    // The try the answers are for, so a request sent again after a lost answer cannot use up a try.
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ step: 'quiz', attempt: 1 }));
    expect(loadDraft('s-1', 'quiz:0')).toEqual(sentTry);
    unmount();

    // The server's answer, or a refresh later: the next try.
    quizScreen(1);
    expect(screen.getByText(/answers were right/)).toBeTruthy();
    expect(chosen(first!.id)).toBeNull();
    expect(chosen(second!.id)).toBeNull();
    expect(chosen(third!.id)).toBe(sentTry[third!.id]);
    expect(screen.getAllByText('Not right on the last try.')).toHaveLength(feedback.wrong.length);
  });

  it('puts focus on how the last try went, and on the heading for the first try', () => {
    const { unmount } = quizScreen(0);
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Questions about the rules' }));
    unmount();
    quizScreen(1);
    expect(document.activeElement?.textContent).toMatch(/answers were right\. The notes below explain the others\. You have one more try\./);
    expect(document.title).toBe('Questions about the rules: The orchard game');
  });
});
