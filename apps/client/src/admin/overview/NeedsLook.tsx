// The short list at the top of the overview: what needs a look now, or that nothing does.
import type { AdminOverview } from '@river/shared';
import { AdminLink } from '../common/AdminLink.js';
import { needsLook } from './attention.js';

export function NeedsLook({ overview }: { overview: AdminOverview }) {
  const looks = needsLook(overview);
  return (
    <section className="admin-look" aria-labelledby="admin-look-title">
      <h2 id="admin-look-title" className="visually-hidden">
        What needs a look
      </h2>
      {looks.length === 0 ? (
        <p className="admin-look-none">Nothing needs a look right now.</p>
      ) : (
        <ul>
          {looks.map((look) => (
            <li key={look.id}>
              {look.text}
              {look.link && (
                <>
                  {' '}
                  <AdminLink to={look.link.to}>{look.link.text}</AdminLink>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
