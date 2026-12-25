// Single choice (radio buttons) and several choices (checkboxes), one full-width row per choice.
import type { Choice } from '@river/shared';

interface ChoicesProps {
  name: string;
  choices: readonly Choice[];
  invalid: boolean;
}

export function SingleChoice({ name, choices, value, invalid, onChange }: ChoicesProps & { value: string | null; onChange(value: string): void }) {
  return (
    <div className="choices">
      {choices.map((choice) => (
        <label key={choice.value} className="choice">
          <input
            type="radio"
            name={name}
            value={choice.value}
            checked={value === choice.value}
            aria-invalid={invalid || undefined}
            onChange={() => onChange(choice.value)}
          />
          <span>{choice.label}</span>
        </label>
      ))}
    </div>
  );
}

export function MultiChoice({ name, choices, value, invalid, onChange }: ChoicesProps & { value: string[]; onChange(value: string[]): void }) {
  const toggle = (picked: string, on: boolean) => {
    const next = new Set(value);
    if (on) next.add(picked);
    else next.delete(picked);
    // Kept in the order the choices are listed.
    onChange(choices.map((c) => c.value).filter((v) => next.has(v)));
  };
  return (
    <div className="choices">
      {choices.map((choice) => (
        <label key={choice.value} className="choice">
          <input
            type="checkbox"
            name={name}
            value={choice.value}
            checked={value.includes(choice.value)}
            aria-invalid={invalid || undefined}
            onChange={(event) => toggle(choice.value, event.target.checked)}
          />
          <span>{choice.label}</span>
        </label>
      ))}
    </div>
  );
}

/** "Choose 1 to 2." and the like, from minPicks and maxPicks. */
export function picksHint(minPicks: number | undefined, maxPicks: number | undefined): string | null {
  if (minPicks !== undefined && maxPicks !== undefined) {
    if (minPicks === maxPicks) return `Choose ${minPicks}.`;
    return maxPicks === minPicks + 1 ? `Choose ${minPicks} or ${maxPicks}.` : `Choose ${minPicks} to ${maxPicks}.`;
  }
  if (maxPicks !== undefined) return `Choose up to ${maxPicks}.`;
  if (minPicks !== undefined && minPicks > 1) return `Choose at least ${minPicks}.`;
  return 'Choose all that apply.';
}
