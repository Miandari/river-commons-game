// The instruction pages made from the condition: one page at a time with back and next, a small
// live demo where the page has one (the page about the field shows the field itself), and the time
// spent on each page recorded.
import { useEffect, useRef, useState } from 'react';
import { PAGE_IDS, type AnswerProblem, type PageTime, type StepName } from '@river/shared';
import { Demo, OrchardPicture } from '../field/index.js';
import { useDraft, useShownAt } from '../session/memory.js';
import { Button } from '../ui/Button.js';
import { usePageVisible } from '../ui/hooks.js';
import { Page, Title } from '../ui/Page.js';
import type { StepScreenProps } from './types.js';

interface Draft {
  page: number;
  times: PageTime[];
}

/** The server takes at most this many page visits; beyond it, visits to the same page are added up. */
const MAX_VISITS = PAGE_IDS.length * 4;

const NEXT_LABELS: Partial<Record<StepName, string>> = {
  quiz: 'Go to the quiz',
  practice: 'Go to the practice round',
};

export function InstructionsScreen({ session, submit }: StepScreenProps<'instructions'>) {
  const { config, sessionId } = session;
  const pages = config.instructions;
  const shownAt = useShownAt(sessionId, 'instructions');
  const [draft, setDraft] = useDraft<Draft>(sessionId, 'instructions', () => ({ page: 0, times: [] }));
  const at = Math.min(Math.max(draft.page, 0), Math.max(pages.length - 1, 0));
  const page = pages[at];
  const last = at >= pages.length - 1;
  const visible = usePageVisible();
  const pageShownAt = useRef(Date.now());
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<AnswerProblem[]>([]);

  useEffect(() => {
    pageShownAt.current = Date.now();
  }, [at]);

  const withThisVisit = (): PageTime[] => {
    if (!page) return draft.times;
    const seconds = Math.round((Date.now() - pageShownAt.current) / 100) / 10;
    return capVisits([...draft.times, { id: page.id, seconds }]);
  };

  const go = (to: number) => setDraft({ page: to, times: withThisVisit() });

  const finish = async () => {
    const times = withThisVisit();
    setBusy(true);
    const result = await submit({ step: 'instructions', pages: times, timing: { shownAt, doneAt: Date.now() } });
    setBusy(false);
    setProblems(result.ok ? [] : result.problems);
  };

  // The page about the field has no demo; the field itself answers its words.
  const showsField = page?.id === 'field' && !page.demo;
  const after = config.steps[config.steps.indexOf('instructions') + 1];
  const finishLabel = (after && NEXT_LABELS[after]) ?? 'Continue';

  return (
    <Page steps={config.steps} step="instructions">
      <Title>{page?.title ?? 'Instructions'}</Title>
      <div className="screen-body">
        {page?.body.map((paragraph) => (
          <p key={paragraph} className="lead">
            {paragraph}
          </p>
        ))}
      </div>
      {page?.demo && (
        <div className="demo">
          <Demo key={page.id} scene={page.demo} settings={config.condition.settings} playing={visible} />
        </div>
      )}
      {showsField && (
        <div className="field-picture">
          <OrchardPicture map={config.condition.map} settings={config.condition.settings} />
        </div>
      )}
      <div className="form-problems" role="status">
        {problems.map((p) => (
          <p key={p.message} className="problem">
            {p.message}
          </p>
        ))}
      </div>
      <div className={page?.demo || showsField ? 'actions actions--after-picture' : 'actions'}>
        {at > 0 && (
          <Button disabled={busy} onClick={() => go(at - 1)}>
            Back
          </Button>
        )}
        {last ? (
          <Button kind="primary" busy={busy} onClick={() => void finish()}>
            {finishLabel}
          </Button>
        ) : (
          <Button kind="primary" onClick={() => go(at + 1)}>
            Next
          </Button>
        )}
        {pages.length > 1 && <p className="actions-note page-count">{`Page ${at + 1} of ${pages.length}`}</p>}
      </div>
    </Page>
  );
}

/** Keeps the visit list within what the server accepts by adding up visits to the same page. */
export function capVisits(times: PageTime[]): PageTime[] {
  if (times.length <= MAX_VISITS) return times;
  const total = new Map<PageTime['id'], number>();
  for (const t of times) total.set(t.id, Math.round(((total.get(t.id) ?? 0) + t.seconds) * 10) / 10);
  return [...total].map(([id, seconds]) => ({ id, seconds }));
}
