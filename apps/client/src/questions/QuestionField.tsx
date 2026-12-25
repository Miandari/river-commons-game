// One question: its words, an optional note, the input for its type, and what needs a change.
// Groups of options are fieldsets with the question as legend; single inputs have a label.
import type { PublicQuestion } from '@river/shared';
import { MultiChoice, picksHint, SingleChoice } from './Choices.js';
import { Likert } from './Likert.js';
import { Slider } from './Slider.js';
import { NumberInput, TextInput } from './Typed.js';
import type { DraftValue } from './values.js';

export interface QuestionFieldProps {
  question: PublicQuestion;
  value: DraftValue | undefined;
  problem: string | null;
  onChange(value: DraftValue): void;
}

/** The element id of a question's block, for moving focus to it. */
export const questionDomId = (id: string) => `q-${id}`;

export function QuestionField({ question, value, problem, onChange }: QuestionFieldProps) {
  const base = questionDomId(question.id);
  const textId = `${base}-text`;
  const helpId = `${base}-help`;
  const problemId = `${base}-problem`;
  const inputId = `${base}-input`;
  const help = question.type === 'multi' ? [question.help, picksHint(question.minPicks, question.maxPicks)].filter(Boolean).join(' ') : question.help;
  const describedBy = [help ? helpId : null, problem ? problemId : null].filter(Boolean).join(' ') || undefined;
  const invalid = problem !== null;

  const words = (
    <>
      {question.text}
      {!question.required && (
        <>
          {' '}
          <span className="question-optional">Optional</span>
        </>
      )}
    </>
  );
  const notes = (
    <>
      {help && (
        <p id={helpId} className="question-help">
          {help}
        </p>
      )}
      <p id={problemId} className={problem ? 'question-problem problem' : 'visually-hidden'}>
        {problem ?? ''}
      </p>
    </>
  );

  if (question.type === 'single' || question.type === 'multi' || question.type === 'likert') {
    return (
      <fieldset id={base} className="question" aria-describedby={describedBy}>
        <legend id={textId} className="question-text">
          {words}
        </legend>
        {notes}
        <div className="question-answer">
          {question.type === 'single' && (
            <SingleChoice name={base} choices={question.choices} value={typeof value === 'string' ? value : null} invalid={invalid} onChange={onChange} />
          )}
          {question.type === 'multi' && (
            <MultiChoice name={base} choices={question.choices} value={Array.isArray(value) ? value : []} invalid={invalid} onChange={onChange} />
          )}
          {question.type === 'likert' && (
            <Likert name={base} question={question} value={typeof value === 'number' ? value : null} invalid={invalid} onChange={onChange} />
          )}
        </div>
      </fieldset>
    );
  }

  if (question.type === 'slider') {
    return (
      <div id={base} className="question" role="group" aria-labelledby={textId}>
        <p id={textId} className="question-text">
          {words}
        </p>
        {notes}
        <div className="question-answer">
          <Slider question={question} value={typeof value === 'number' ? value : null} invalid={invalid} labelledBy={textId} describedBy={describedBy} onChange={onChange} />
        </div>
      </div>
    );
  }

  const typed = typeof value === 'string' ? value : '';
  return (
    <div id={base} className="question">
      <label id={textId} htmlFor={inputId} className="question-text">
        {words}
      </label>
      {notes}
      <div className="question-answer">
        {question.type === 'number' ? (
          <NumberInput id={inputId} question={question} value={typed} invalid={invalid} describedBy={describedBy} onChange={onChange} />
        ) : (
          <TextInput id={inputId} question={question} value={typed} invalid={invalid} describedBy={describedBy} onChange={onChange} />
        )}
      </div>
    </div>
  );
}

/** Moves focus to a question's first control (after a check found something to change). */
export function focusQuestion(id: string): void {
  const block = document.getElementById(questionDomId(id));
  const control = block?.querySelector<HTMLElement>('input, textarea, [role="slider"]');
  control?.focus();
  block?.scrollIntoView?.({ block: 'center' });
}
