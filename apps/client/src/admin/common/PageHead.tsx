// The top of an admin page: its title (which takes focus when the researcher moves to the page), a
// line under it, and how fresh the data is.
import { useEffect, useRef, type ReactNode } from 'react';
import { useAdmin } from '../context.js';

export interface PageHeadProps {
  title: string;
  /** Under the title: what this is, in a few words. */
  sub?: ReactNode;
  /** At the right: freshness and page actions. */
  aside?: ReactNode;
}

export function PageHead({ title, sub, aside }: PageHeadProps) {
  const { moved } = useAdmin();
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!moved) return;
    ref.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
    // A new title is a new page; `moved` only ever turns true together with one.
  }, [title]);
  return (
    <header className="admin-page-head">
      <div>
        <h1 ref={ref} tabIndex={-1}>
          {title}
        </h1>
        {sub && <p className="admin-page-sub">{sub}</p>}
      </div>
      {aside && <div className="admin-page-aside">{aside}</div>}
    </header>
  );
}
