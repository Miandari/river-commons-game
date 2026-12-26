// The first page: what needs a look, the games running and the people waiting, then every study
// with its switch and its export, then storage. Refreshed every two seconds while in view.
import { useCallback } from 'react';
import type { AdminOverview, AdminStudy } from '@river/shared';
import { Freshness } from '../common/Freshness.js';
import { PageHead } from '../common/PageHead.js';
import { usePoll } from '../usePoll.js';
import { LiveGames } from './LiveGames.js';
import { NeedsLook } from './NeedsLook.js';
import { PlaySiteCard } from './PlaySiteCard.js';
import { Queues } from './Queues.js';
import { StorageFacts } from './StorageFacts.js';
import { StudyCard } from './StudyCard.js';

const EVERY_MS = 2000;

export function OverviewPage() {
  const polled = usePoll((api, signal) => api.overview(signal), 'overview', EVERY_MS);
  const { value: overview, update } = polled;
  const changed = useCallback(
    (study: AdminStudy) => update((o: AdminOverview) => ({ ...o, studies: o.studies.map((s) => (s.id === study.id ? study : s)) })),
    [update],
  );

  return (
    <>
      <PageHead title="Overview" aside={<Freshness at={polled.at} problem={polled.problem} onRefresh={polled.refresh} />} />
      {overview && (
        <>
          <NeedsLook overview={overview} />
          <div className="admin-now">
            <LiveGames games={overview.games} serverTime={overview.serverTime} />
            <Queues queues={overview.queues} serverTime={overview.serverTime} />
          </div>
          <section className="admin-section" aria-labelledby="admin-studies-title">
            <h2 id="admin-studies-title">Studies</h2>
            {overview.studies.length === 0 ? (
              <p className="admin-empty">No study has been loaded yet. Studies come from the config folder when the server starts.</p>
            ) : (
              <ul className="admin-studies">
                {overview.studies.map((study) => (
                  <StudyCard key={study.id} study={study} onChanged={changed} />
                ))}
              </ul>
            )}
          </section>
          {overview.play && <PlaySiteCard play={overview.play} serverTime={overview.serverTime} />}
          <StorageFacts overview={overview} />
        </>
      )}
    </>
  );
}
