// One study on the overview: whether it takes participants (with the switch), where its sessions
// are, how they ended, its games, and its export.
import { useState } from 'react';
import { OUTCOMES, type AdminGameStatus, type AdminStudy } from '@river/shared';
import { Button } from '../../ui/Button.js';
import { AdminLink } from '../common/AdminLink.js';
import { useAdmin } from '../context.js';
import { count, OUTCOME_WORDS, STATUS_WORDS } from '../format.js';
import type { AdminRoute } from '../router.js';
import { ExportDownload } from './ExportDownload.js';
import { StepPath } from './StepPath.js';

export interface StudyCardProps {
  study: AdminStudy;
  /** The server's answer to a pause or resume: the study as it is now. */
  onChanged(study: AdminStudy): void;
}

export function StudyCard({ study, onChanged }: StudyCardProps) {
  const { sessions, games } = study;
  const underWay = Object.values(sessions.byStep).reduce((sum, n) => sum + (n ?? 0), 0);
  const ended = sessions.total - underWay;
  return (
    <li className="admin-study">
      <div className="admin-study-head">
        <div>
          <h3>{study.id}</h3>
          <p className="admin-study-about">{studyAbout(study)}</p>
        </div>
        <PauseSwitch study={study} onChanged={onChanged} />
      </div>

      <div className="admin-study-part">
        <h4>{`${count(sessions.total)} ${sessions.total === 1 ? 'session' : 'sessions'}. ${underWay === 0 ? 'Nobody is under way now.' : `${count(underWay)} under way:`}`}</h4>
        {underWay > 0 && <StepPath studyId={study.id} counts={sessions} />}
      </div>

      <div className="admin-study-columns">
        <div className="admin-study-part">
          <h4>{`${count(ended)} ended:`}</h4>
          <Tally
            items={OUTCOMES.map((outcome) => ({ key: outcome, words: OUTCOME_WORDS[outcome], n: sessions.byOutcome[outcome] ?? 0, to: { page: 'sessions', query: { study: study.id, outcome } } }))}
            none="None yet."
          />
        </div>
        <div className="admin-study-part">
          <h4>Games:</h4>
          <Tally
            items={(Object.keys(STATUS_WORDS) as AdminGameStatus[]).map((status) => ({ key: status, words: STATUS_WORDS[status], n: games[status], to: { page: 'games', query: { study: study.id, status } } }))}
            none="None yet."
          />
        </div>
        <div className="admin-study-part">
          <h4>Export:</h4>
          <ExportDownload studyId={study.id} hasPrivate={study.platform !== 'play'} />
        </div>
      </div>
    </li>
  );
}

function studyAbout(study: AdminStudy): string {
  const conditions = study.conditions.length === 0 ? '' : ` ${study.conditions.length === 1 ? 'Condition' : 'Conditions'}: ${study.conditions.join(', ')}.`;
  const file = study.inConfig ? '' : ' Its file is no longer in the config folder; the data is kept.';
  const platform = platformName(study.platform);
  return `${study.title}.${platform ? ` ${platform}.` : ''}${conditions}${file}`;
}

/** How people come to the study; the play site's built-in study has no platform line. */
function platformName(kind: string): string | null {
  if (kind === 'play') return null;
  return ({ prolific: 'On Prolific', sona: 'On SONA', generic: 'Through a link with an id', lab: 'In the lab, ids typed in' } as Record<string, string>)[kind] ?? kind;
}

interface TallyItem {
  key: string;
  words: string;
  n: number;
  to: AdminRoute;
}

/** "Completed 40, No group 3": the counts that are not zero, each opening its list. */
function Tally({ items, none }: { items: TallyItem[]; none: string }) {
  const shown = items.filter((item) => item.n > 0);
  if (shown.length === 0) return <p className="admin-tally-none">{none}</p>;
  return (
    <ul className="admin-tally">
      {shown.map((item) => (
        <li key={item.key}>
          <AdminLink to={item.to}>
            {item.words} <b>{count(item.n)}</b>
          </AdminLink>
        </li>
      ))}
    </ul>
  );
}

/** Taking participants or paused, and the one switch between them. No question first: pressing again undoes it. */
function PauseSwitch({ study, onChanged }: StudyCardProps) {
  const { api, signOut } = useAdmin();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const toggle = async () => {
    setBusy(true);
    setProblem(null);
    const result = await api.setPaused(study.id, !study.paused);
    setBusy(false);
    if (result.ok) onChanged(result.value.study);
    else if (result.kind === 'auth') signOut(result.message);
    else setProblem(`${study.paused ? 'Resuming' : 'Pausing'} did not work. ${result.message}`);
  };

  return (
    <div className="admin-pause">
      <p className={study.paused ? 'admin-pause-state admin-pause-state--paused' : 'admin-pause-state'} role="status">
        {study.paused ? 'Paused: new participants are turned away.' : 'Taking participants.'}
      </p>
      <Button small busy={busy} onClick={() => void toggle()}>
        {study.paused ? 'Resume' : 'Pause'}
      </Button>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
