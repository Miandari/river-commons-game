// A link to another admin page: a real link (it can open in a new tab), moved to in place on a
// plain click.
import type { AnchorHTMLAttributes, MouseEvent } from 'react';
import { useAdmin } from '../context.js';
import type { AdminRoute } from '../router.js';

export interface AdminLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  to: AdminRoute;
}

export function AdminLink({ to, onClick, ...rest }: AdminLinkProps) {
  const { navigate, href } = useAdmin();
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(to);
  };
  return <a {...rest} href={href(to)} onClick={follow} />;
}
