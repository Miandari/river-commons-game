// Where a study's sessions are now: one hollow dot per step on a thin line, filled where someone is,
// with the count under it. Each count opens those sessions.
import { STEP_NAMES, type AdminSessionCounts } from '@river/shared';
import { AdminLink } from '../common/AdminLink.js';
import { count, STEP_WORDS } from '../format.js';

const UNDER_WAY = STEP_NAMES.filter((step) => step !== 'done');

export function StepPath({ studyId, counts }: { studyId: string; counts: AdminSessionCounts }) {
  return (
    <ol className="admin-steps">
      {UNDER_WAY.map((step) => {
        const n = counts.byStep[step as keyof AdminSessionCounts['byStep']] ?? 0;
        const words = (
          <>
            <span className="admin-step-count">{count(n)}</span>{' '}
            <span className="admin-step-name">{STEP_WORDS[step]}</span>
          </>
        );
        return (
          <li key={step} className={n > 0 ? 'admin-step admin-step--here' : 'admin-step'}>
            <span className="admin-step-dot" aria-hidden="true" />
            {n > 0 ? (
              <AdminLink className="admin-step-words" to={{ page: 'sessions', query: { study: studyId, step } }}>
                {words}
              </AdminLink>
            ) : (
              <span className="admin-step-words">{words}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
