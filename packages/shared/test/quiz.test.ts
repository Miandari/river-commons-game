import { describe, expect, it } from 'vitest';
import { gradeQuiz, gradeStudyQuiz, publicQuizQuestion, studyQuiz, type QuizQuestion } from '../src/index.js';
import { shipped, study } from './helpers.js';

const rules = shipped('starvation-2024');
const rightAnswers = (questions: readonly QuizQuestion[]) => Object.fromEntries(questions.map((q) => [q.id, q.answer]));

describe('grading the quiz', () => {
  const s = study();
  const quiz = studyQuiz(s, rules);

  it('passes when every answer is right', () => {
    expect(gradeStudyQuiz(s, rules, rightAnswers(quiz))).toEqual({ passed: true, right: quiz.length, total: quiz.length, wrong: [] });
  });

  it('says which answers were wrong and explains each', () => {
    const answers = { ...rightAnswers(quiz), rule_trash_points: '1', rule_moving: 'one_square' };
    expect(gradeStudyQuiz(s, rules, answers)).toEqual({
      passed: false,
      right: quiz.length - 2,
      total: quiz.length,
      wrong: [
        { id: 'rule_moving', explanation: 'Your character keeps moving in the direction you chose until it reaches an edge or you press another key.' },
        { id: 'rule_trash_points', explanation: 'Removing a piece of trash gives no points.' },
      ],
    });
  });

  it('counts unanswered and malformed answers as wrong', () => {
    const { rule_growth: _skip, ...rest } = rightAnswers(quiz);
    expect(gradeQuiz(quiz, rest).wrong.map((w) => w.id)).toEqual(['rule_growth']);
    expect(gradeQuiz(quiz, { ...rightAnswers(quiz), rule_growth: ['river_trash'] }).passed).toBe(false);
    expect(gradeQuiz(quiz, null)).toMatchObject({ passed: false, right: 0 });
    expect(gradeQuiz(quiz, 'everything')).toMatchObject({ passed: false, right: 0 });
  });

  it('adds the study’s own questions after the generated ones, or uses only those', () => {
    const extra = [{ id: 'sky', text: 'The sky is?', choices: ['Blue', 'Green', 'Red'], answer: 'Blue', explanation: 'It is blue.' }];
    const both = studyQuiz(study({ quiz: { extra } }), rules);
    expect(both.map((q) => q.id).slice(-2)).toEqual(['rule_health_zero', 'sky']);
    const only = studyQuiz(study({ quiz: { auto: false, extra } }), rules);
    expect(only.map((q) => q.id)).toEqual(['sky']);
    expect(gradeQuiz(only, { sky: 'blue' }).passed).toBe(true);
    expect(gradeQuiz(only, { sky: 'Blue' }).passed).toBe(false);
  });

  it('gives the browser the questions without answers or explanations', () => {
    for (const q of quiz) {
      const shown = publicQuizQuestion(q);
      expect(Object.keys(shown).sort()).toEqual(['choices', 'id', 'text']);
    }
  });
});
