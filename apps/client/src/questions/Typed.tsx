// Answers the participant types: a number (with its unit), a short line or a few sentences.
import { maxLength, type PublicQuestion } from '@river/shared';

type NumberQuestion = Extract<PublicQuestion, { type: 'number' }>;
type TextQuestion = Extract<PublicQuestion, { type: 'text' }>;

interface TypedProps {
  id: string;
  value: string;
  invalid: boolean;
  describedBy: string | undefined;
  onChange(value: string): void;
}

export function NumberInput({ id, question, value, invalid, describedBy, onChange }: TypedProps & { question: NumberQuestion }) {
  return (
    <div className="number-field">
      <input
        id={id}
        className="input"
        type="text"
        inputMode={question.integer ? 'numeric' : 'decimal'}
        autoComplete="off"
        value={value}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        aria-required={question.required || undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {question.unit && <span>{question.unit}</span>}
    </div>
  );
}

export function TextInput({ id, question, value, invalid, describedBy, onChange }: TypedProps & { question: TextQuestion }) {
  const limit = maxLength(question);
  const countId = `${id}-count`;
  // The count appears once the answer is close to the limit, so it does not distract before.
  const showCount = value.length > limit * 0.8;
  const described = [describedBy, showCount ? countId : null].filter(Boolean).join(' ') || undefined;
  const common = {
    id,
    className: 'input',
    value,
    'aria-invalid': invalid || undefined,
    'aria-describedby': described,
    'aria-required': question.required || undefined,
  };
  return (
    <>
      {question.long ? (
        <textarea {...common} rows={6} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input {...common} type="text" autoComplete="off" onChange={(event) => onChange(event.target.value)} />
      )}
      {showCount && (
        <p id={countId} className="text-count">
          {/* Plain digits, as in the check's own message ("Please keep your answer to 2000 characters or fewer."). */}
          {`${value.length} of ${limit} characters`}
        </p>
      )}
    </>
  );
}
