// A table that scrolls sideways on a narrow screen instead of squeezing its columns. The frame can
// take focus, so the keyboard can scroll it too.
import type { ReactNode } from 'react';

export interface TableFrameProps {
  /** Names the table for screen readers and for the scrolling region. */
  label: string;
  /** Rows from an earlier filter are shown while the new ones load. */
  busy?: boolean;
  children: ReactNode;
}

export function TableFrame({ label, busy, children }: TableFrameProps) {
  return (
    <div className="admin-table-frame" role="region" aria-label={label} aria-busy={busy || undefined} tabIndex={0}>
      {children}
    </div>
  );
}
