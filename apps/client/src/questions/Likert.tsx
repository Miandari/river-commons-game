// A rating scale of 2 to 11 points with words at the ends (and the middle). In one row when there
// is room, the words under the ends; otherwise one point per line with its word beside it.
import type { CSSProperties } from 'react';
import type { PublicQuestion } from '@river/shared';

type LikertQuestion = Extract<PublicQuestion, { type: 'likert' }>;

export interface LikertProps {
  name: string;
  question: LikertQuestion;
  value: number | null;
  invalid: boolean;
  onChange(value: number): void;
}

export function Likert({ name, question, value, invalid, onChange }: LikertProps) {
  const { scale, labels } = question;
  const middle = question.middle !== undefined && scale % 2 === 1 ? (scale + 1) / 2 : null;
  const wordFor = (point: number): string | null => {
    if (point === 1) return labels[0];
    if (point === scale) return labels[1];
    if (point === middle) return question.middle ?? null;
    return null;
  };
  const size = scale <= 5 ? 'small' : scale <= 7 ? 'medium' : 'large';
  const points = Array.from({ length: scale }, (_, i) => i + 1);

  return (
    <div className={`likert likert--${size}`}>
      <div className="likert-scale" style={{ '--points': scale } as CSSProperties}>
        <div className="likert-points">
          {points.map((point) => {
            const word = wordFor(point);
            return (
              <label key={point} className="likert-point">
                <input
                  type="radio"
                  name={name}
                  value={point}
                  checked={value === point}
                  aria-invalid={invalid || undefined}
                  onChange={() => onChange(point)}
                />
                <span className="likert-mark">{point}</span>
                {word && (
                  <>
                    {' '}
                    <span className="likert-word">{word}</span>
                  </>
                )}
              </label>
            );
          })}
        </div>
        <div className="likert-ends" aria-hidden="true">
          <span>{labels[0]}</span>
          <span>{middle !== null ? question.middle : ''}</span>
          <span>{labels[1]}</span>
        </div>
      </div>
    </div>
  );
}
