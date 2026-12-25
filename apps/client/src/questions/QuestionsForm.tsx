// A set of questions in pages (by `page`), checked page by page with the server's own rules. Each
// finished page is sent before the next is shown (with onPage), so its answers are kept even if the
// participant goes no further, and the last page sends every answer. Answers are kept as a draft,
// so a refresh keeps them and the page.
import { useEffect, useMemo, useRef, useState } from 'react';
import { questionPages, type AnswerProblem, type Answers, type PublicQuestion } from '@river/shared';
import type { SubmitResult } from '../session/controller.js';
import { useDraft } from '../session/memory.js';
import { Button } from '../ui/Button.js';
import { focusQuestion, QuestionField } from './QuestionField.js';
import { checkValues, initialValues, problemFor, type DraftValue, type DraftValues } from './values.js';

export interface QuestionsFormProps {
  sessionId: string;
  /** The step the answers belong to, for the draft. */
  stepKey: string;
  questions: readonly PublicQuestion[];
  /** Answers the server kept from before, if any. */
  saved: Answers | null;
  /** The words on the last page's button. */
  finishLabel: string;
  onFinish(answers: Answers): Promise<SubmitResult>;
  /**
   * A page before the last is done: sends its answers (`page` is the questions' page number).
   * The next page shows once it has gone. Without it, pages before the last are not sent.
   */
  onPage?(answers: Answers, page: number): Promise<SubmitResult>;
}

interface Draft {
  page: number;
  values: DraftValues;
}

export function QuestionsForm({ sessionId, stepKey, questions, saved, finishLabel, onFinish, onPage }: QuestionsFormProps) {
  const pages = useMemo(() => questionPages(questions), [questions]);
  const [draft, setDraft] = useDraft<Draft>(sessionId, stepKey, () => ({ page: 0, values: initialValues(questions, saved) }));
  const at = Math.min(Math.max(draft.page, 0), Math.max(pages.length - 1, 0));
  const page = pages[at] ?? [];
  const last = at >= pages.length - 1;

  const [problems, setProblems] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState<string[]>([]);
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const focusNext = useRef<string | 'top' | null>(null);
  const pageHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const target = focusNext.current;
    focusNext.current = null;
    if (target === 'top') {
      pageHeading.current?.focus({ preventScroll: true });
      window.scrollTo({ top: 0 });
    } else if (target) {
      focusQuestion(target);
    }
  });

  const change = (question: PublicQuestion, value: DraftValue) => {
    setDraft((d) => ({ ...d, values: { ...d.values, [question.id]: value } }));
    // Once a message is showing, it follows the answer, so it goes away as soon as the answer is fine.
    if (problems[question.id]) {
      const now = problemFor(question, value);
      setProblems((p) => {
        const next = { ...p };
        if (now) next[question.id] = now;
        else delete next[question.id];
        return next;
      });
    }
  };

  const clearProblems = () => {
    setProblems({});
    setGeneral([]);
    setSummary('');
  };

  const show = (list: AnswerProblem[]) => {
    const byId: Record<string, string> = {};
    const rest: string[] = [];
    for (const p of list) {
      if (p.id && questions.some((q) => q.id === p.id)) byId[p.id] ??= p.message;
      else rest.push(p.message);
    }
    setProblems(byId);
    setGeneral([...new Set(rest)]);
    const count = Object.keys(byId).length;
    setSummary(count ? (count === 1 ? 'One answer needs a change.' : `${count} answers need a change.`) : rest.join(' '));
    const firstPage = pages.findIndex((p) => p.some((q) => byId[q.id]));
    if (firstPage >= 0 && firstPage !== at) setDraft((d) => ({ ...d, page: firstPage }));
    const first = pages[firstPage]?.find((q) => byId[q.id]);
    focusNext.current = first ? first.id : null;
  };

  const next = async () => {
    if (busy) return;
    const pageNumber = page[0]?.page;
    const thisPage = checkValues(questions, draft.values, pageNumber);
    if (!thisPage.ok) return show(thisPage.problems);
    clearProblems();
    if (!last) {
      if (onPage && pageNumber !== undefined) {
        setBusy(true);
        const result = await onPage(thisPage.answers, pageNumber);
        setBusy(false);
        if (!result.ok) return show(result.problems);
      }
      setDraft((d) => ({ ...d, page: at + 1 }));
      focusNext.current = 'top';
      return;
    }
    const all = checkValues(questions, draft.values);
    if (!all.ok) return show(all.problems);
    setBusy(true);
    const result = await onFinish(all.answers);
    setBusy(false);
    if (!result.ok) show(result.problems);
  };

  const back = () => {
    clearProblems();
    setDraft((d) => ({ ...d, page: at - 1 }));
    focusNext.current = 'top';
  };

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void next();
      }}
    >
      <div className="questions">
        {/* Moving to another page puts the focus here, so screen readers start at the page's first question. */}
        {pages.length > 1 && (
          <h2 ref={pageHeading} tabIndex={-1} className="page-heading page-count">
            {`Page ${at + 1} of ${pages.length}`}
          </h2>
        )}
        {page.map((question) => (
          <QuestionField key={question.id} question={question} value={draft.values[question.id]} problem={problems[question.id] ?? null} onChange={(value) => change(question, value)} />
        ))}
      </div>
      <div className="form-problems">
        {general.map((message) => (
          <p key={message} className="problem">
            {message}
          </p>
        ))}
      </div>
      <p role="status" className="visually-hidden">
        {summary}
      </p>
      <div className="actions">
        {at > 0 && <Button onClick={back}>Back</Button>}
        <Button kind="primary" type="submit" busy={busy}>
          {last ? finishLabel : 'Next'}
        </Button>
      </div>
    </form>
  );
}
