// An address under /admin that is not one of the pages.
import { AdminLink } from './common/AdminLink.js';
import { PageHead } from './common/PageHead.js';

export function MissingPage({ path }: { path: string }) {
  return (
    <>
      <PageHead title="There is no page here" />
      <p className="admin-text">
        {`No admin page has the address ${path}. `}
        <AdminLink to={{ page: 'overview' }}>Go to the overview</AdminLink>.
      </p>
    </>
  );
}
