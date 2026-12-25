// The quiz on the rules: every question on one page. After a try that was not all right, each
// wrong answer shows why, the right ones stay chosen (also after a refresh: each try's answers are
// kept until the session leaves the quiz), and the tries left are named. When the last try fails,
// the server moves the session on and this screen is replaced.
import { useEffect, useRef, useState } from 'react';
import type { AnswerProblem, PublicQuizQuestion } from '@river/shared';
import { SingleChoice } from '../questions/Choices.js';
import { focusQuestion, questionDomId } from '../questions/QuestionField.js';
import { useDraft, useShownAt } from '../session/memory.js';
import { loadDraft, saveDraft } from '../session/storage.js';
import { Button } from '../ui/Button.js';
import { Page, Title } from '../ui/Page.js';
import type { StepScreenProps } from './types.js';

type QuizAnswers = Record<string, string>;

/** The draft of one try: the answers being chosen, and then exactly the answers that were sent. */
const tryKey = (attempt: number) => `quiz:${attempt}`;

export function QuizScreen({ session, submit }: StepScreenProps<'quiz'>) {
  const { config, sessionId, quiz } = session;
  const questions = config.quiz.questions;
  const thisTry = tryKey(quiz.attemptsUsed);
  const shownAt = useShownAt(sessionId, thisTry);
  const explanations = new Map((quiz.last && !quiz.last.passed ? quiz.last.wrong : []).map((w) => [w.id, w.explanation]));
  const [answers, setAnswers] = useDraft<QuizAnswers>(sessionId, thisTry, () => {
    const previous = quiz.attemptsUsed > 0 ? loadDraft<QuizAnswers>(sessionId, tryKey(quiz.attemptsUsed - 1)) : null;
    return rightOnly(previous ?? {}, explanations);
  });
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [problems, setProblems] = useState<AnswerProblem[]>([]);
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const focusId = useRef<string | null>(null);
  const retry = Boolean(quiz.last && !quiz.last.passed);
  const result = useRef<HTMLParagraphElement>(null);

  // After a try that was not all right the screen is new; focus goes to what happened (how many
  // were right, the tries left), which a status region put on the page with its words may not read.
  useEffect(() => {
    if (retry) result.current?.focus({ preventScroll: true });
  }, [retry]);

  useEffect(() => {
    if (focusId.current) focusQuestion(focusId.current);
    focusId.current = null;
  });

  const choose = (id: string, value: string) => {
    setAnswers((a) => ({ ...a, [id]: value }));
    setMissing((m) => {
      if (!m.has(id)) return m;
      const next = new Set(m);
      next.delete(id);
      return next;
    });
  };

  const check = async () => {
    const unanswered = questions.filter((q) => !answers[q.id]).map((q) => q.id);
    if (unanswered.length) {
      setMissing(new Set(unanswered));
      setSummary(unanswered.length === 1 ? 'One question has no answer yet.' : `${unanswered.length} questions have no answer yet.`);
      focusId.current = unanswered[0]!;
      return;
    }
    setSummary('');
    setBusy(true);
    saveDraft(sessionId, thisTry, answers);
    // The try these answers are for: if the answer to this request is lost and it is sent again,
    // the server sees it is for a try already graded and answers with that try's feedback.
    const result = await submit({ step: 'quiz', answers, attempt: quiz.attemptsUsed + 1, timing: { shownAt, doneAt: Date.now() } });
    setBusy(false);
    setProblems(result.ok ? [] : result.problems);
  };

  const total = questions.length;
  const wrongCount = explanations.size;
  const tries = (n: number) => (n === 1 ? 'one more try' : `${n} more tries`);

  return (
    <Page steps={config.steps} step="quiz">
      <Title takeFocus={!retry}>Questions about the rules</Title>
      <div className="screen-body">
        {retry ? (
          <p className="lead quiz-result" ref={result} tabIndex={-1}>
            {`${total - wrongCount} of ${total} answers were right. The notes below explain the others. You have ${tries(quiz.attemptsLeft)}.`}
          </p>
        ) : (
          <p className="lead">
            {`Please answer each question about the rules you have just read. If an answer is not right, you can read why and try again. You have ${
              quiz.attemptsLeft === 1 ? 'one try' : `${quiz.attemptsLeft} tries`
            }.`}
          </p>
        )}
      </div>
      <form
        className="questions"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void check();
        }}
      >
        {questions.map((question, i) => (
          <QuizQuestion
            key={question.id}
            number={i + 1}
            question={question}
            value={answers[question.id] ?? null}
            explanation={explanations.get(question.id) ?? null}
            missing={missing.has(question.id)}
            onChange={(value) => choose(question.id, value)}
          />
        ))}
        <div className="form-problems">
          {problems.map((p) => (
            <p key={p.message} className="problem">
              {p.message}
            </p>
          ))}
        </div>
        <p role="status" className="visually-hidden">
          {summary}
        </p>
        <div className="actions">
          <Button kind="primary" type="submit" busy={busy}>
            Check my answers
          </Button>
        </div>
      </form>
    </Page>
  );
}

interface QuizQuestionProps {
  number: number;
  question: PublicQuizQuestion;
  value: string | null;
  explanation: string | null;
  missing: boolean;
  onChange(value: string): void;
}

function QuizQuestion({ number, question, value, explanation, missing, onChange }: QuizQuestionProps) {
  const base = questionDomId(question.id);
  const noteId = `${base}-note`;
  const problemId = `${base}-problem`;
  const describedBy = [explanation ? noteId : null, missing ? problemId : null].filter(Boolean).join(' ') || undefined;
  return (
    <fieldset id={base} className="question" aria-describedby={describedBy}>
      <legend className="question-text">
        <span className="quiet">{`${number}. `}</span>
        {question.text}
      </legend>
      {explanation && (
        <p id={noteId} className="question-note">
          <strong>Not right on the last try.</strong> {explanation}
        </p>
      )}
      {missing && (
        <p id={problemId} className="question-problem problem">
          Please choose an answer.
        </p>
      )}
      <div className="question-answer">
        <SingleChoice name={base} choices={question.choices} value={value} invalid={missing} onChange={onChange} />
      </div>
    </fieldset>
  );
}

function rightOnly(previous: QuizAnswers, wrong: Map<string, string>): QuizAnswers {
  return Object.fromEntries(Object.entries(previous).filter(([id]) => !wrong.has(id)));
}
