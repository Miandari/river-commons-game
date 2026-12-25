// A slider with no starting thumb, so nobody is anchored by where it starts: the thumb appears where
// the participant first clicks or taps. With the keyboard, the first arrow press places it in the
// middle, Home and End at the ends.
import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import type { PublicQuestion } from '@river/shared';
import { TextButton } from '../ui/Button.js';

type SliderQuestion = Extract<PublicQuestion, { type: 'slider' }>;

export interface SliderProps {
  question: SliderQuestion;
  value: number | null;
  invalid: boolean;
  labelledBy: string;
  describedBy: string | undefined;
  onChange(value: number | null): void;
}

export function Slider({ question, value, invalid, labelledBy, describedBy, onChange }: SliderProps) {
  const { min, max, step, unit, labels } = question;
  const track = useRef<HTMLDivElement>(null);
  const snap = (raw: number) => snapToStep(raw, min, max, step);
  const shown = (v: number) => `${formatNumber(v)}${unit ? (unit.length === 1 ? unit : ` ${unit}`) : ''}`;

  const fromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const rect = track.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    onChange(snap(min + ratio * (max - min)));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const middle = snap((min + max) / 2);
    const big = Math.max(step, snap(min + (max - min) / 10) - min);
    const moves: Record<string, () => number> = {
      ArrowRight: () => (value === null ? middle : snap(value + step)),
      ArrowUp: () => (value === null ? middle : snap(value + step)),
      ArrowLeft: () => (value === null ? middle : snap(value - step)),
      ArrowDown: () => (value === null ? middle : snap(value - step)),
      PageUp: () => (value === null ? middle : snap(value + big)),
      PageDown: () => (value === null ? middle : snap(value - big)),
      Home: () => min,
      End: () => max,
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    onChange(move());
  };

  const percent = value === null ? 0 : ((value - min) / (max - min)) * 100;

  return (
    <div className="slider">
      <div
        ref={track}
        className="slider-track"
        role="slider"
        tabIndex={0}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value ?? undefined}
        aria-valuetext={value === null ? 'No answer yet' : shown(value)}
        aria-invalid={invalid || undefined}
        onKeyDown={onKeyDown}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture?.(event.pointerId);
          event.currentTarget.focus();
          fromPointer(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture?.(event.pointerId)) fromPointer(event);
        }}
      >
        {value !== null && (
          <>
            <span className="slider-fill" style={{ width: `${percent}%` }} />
            <span className="slider-thumb" style={{ left: `${percent}%` }} />
          </>
        )}
      </div>
      <div className="slider-ends" aria-hidden="true">
        <span>{labels ? `${labels[0]} (${shown(min)})` : shown(min)}</span>
        <span>{labels ? `${labels[1]} (${shown(max)})` : shown(max)}</span>
      </div>
      <div className="slider-status">
        {value === null ? (
          <span className="quiet">Click or tap the line to answer, or use the arrow keys.</span>
        ) : (
          <>
            <span>
              Your answer: <span className="slider-value">{shown(value)}</span>
            </span>
            {!question.required && <TextButton onClick={() => onChange(null)}>Clear</TextButton>}
          </>
        )}
      </div>
    </div>
  );
}

export function snapToStep(raw: number, min: number, max: number, step: number): number {
  const steps = Math.round((Math.min(max, Math.max(min, raw)) - min) / step);
  const snapped = Math.min(max, min + steps * step);
  return Number(snapped.toFixed(decimals(step) + decimals(min)));
}

function decimals(n: number): number {
  const text = String(n);
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : text.length - dot - 1;
}

export function formatNumber(n: number): string {
  return String(Number(n.toFixed(6)));
}
