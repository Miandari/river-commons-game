// A status region that screen readers read. A live region put on the page with its words already
// in it is often not read at all, so this one is put on the page empty and its words come right
// after (an effect, once the empty region is in the page); later changes are read as usual.
import { useEffect, useState, type ReactNode } from 'react';

export interface LiveTextProps {
  children: ReactNode;
  className?: string;
  as?: 'p' | 'div';
}

export function LiveText({ children, className, as: Tag = 'p' }: LiveTextProps) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <Tag className={className} role="status">
      {mounted ? children : null}
    </Tag>
  );
}
