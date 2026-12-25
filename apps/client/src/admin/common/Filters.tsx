// The filters above a long list. Each change is a new address, so Back undoes it and the filtered
// list can be shared.
import { useEffect, useState, type ReactNode } from 'react';
import { TextButton } from '../../ui/Button.js';

export interface Choice {
  value: string;
  label: string;
}

export interface FiltersProps {
  label: string;
  /** Some filter is set: offers to clear them all. */
  anySet: boolean;
  onClear(): void;
  children: ReactNode;
}

export function Filters({ label, anySet, onClear, children }: FiltersProps) {
  return (
    <div className="admin-filters" role="group" aria-label={label}>
      {children}
      {anySet && (
        <TextButton className="admin-filters-clear" onClick={onClear}>
          Clear filters
        </TextButton>
      )}
    </div>
  );
}

export interface SelectFilterProps {
  label: string;
  /** The words of the empty choice ("Every study"). */
  all: string;
  value: string | undefined;
  choices: Choice[];
  onChange(value: string | undefined): void;
}

export function SelectFilter({ label, all, value, choices, onChange }: SelectFilterProps) {
  // A value from the address that is not among the choices (an old study) stays choosable.
  const shown = value && !choices.some((c) => c.value === value) ? [...choices, { value, label: value }] : choices;
  return (
    <label className="admin-filter">
      <span>{label}</span>
      <select value={value ?? ''} onChange={(event) => onChange(event.target.value || undefined)}>
        <option value="">{all}</option>
        {shown.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface TextFilterProps {
  label: string;
  value: string | undefined;
  placeholder?: string;
  onChange(value: string | undefined): void;
}

/** Applied on Enter or when the field is left, not on every key. */
export function TextFilter({ label, value, placeholder, onChange }: TextFilterProps) {
  const [draft, setDraft] = useState(value ?? '');
  useEffect(() => setDraft(value ?? ''), [value]);
  const apply = () => {
    const next = draft.trim() || undefined;
    if (next !== value) onChange(next);
  };
  return (
    <label className="admin-filter">
      <span>{label}</span>
      <input
        type="search"
        value={draft}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={apply}
        onKeyDown={(event) => {
          if (event.key === 'Enter') apply();
        }}
      />
    </label>
  );
}
