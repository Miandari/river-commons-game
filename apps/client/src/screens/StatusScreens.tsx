// Calm screens for when the flow cannot go on as usual: the study is paused, the study is open in
// another tab, something failed, or someone opened the bare site.
import { useEffect } from 'react';
import type { PausedWhy, PublicPlatform } from '@river/shared';
import { Button } from '../ui/Button.js';
import { Page, Title } from '../ui/Page.js';

/** How often a paused study is checked again while the screen is open. */
const PAUSED_CHECK_MS = 30_000;

export interface PausedScreenProps {
  message: string;
  /** Paused by the researcher (it can last), or the server is restarting (minutes); null when the server did not say. */
  why?: PausedWhy | null;
  platform?: PublicPlatform | null;
  onRetry(): void;
}

export function PausedScreen({ message, why = null, platform = null, onRetry }: PausedScreenProps) {
  useEffect(() => {
    const id = setInterval(onRetry, PAUSED_CHECK_MS);
    return () => clearInterval(id);
  }, [onRetry]);
  const way = why === 'paused' ? wayOut(platform) : null;
  return (
    <Page>
      {/* The server's message says that the study is paused, so the title does not say it again. */}
      <Title>Not open right now</Title>
      <div className="screen-body">
        <p className="lead">{message}</p>
        <p>{pausedWords(why)}</p>
        {way && <p>{way}</p>}
      </div>
      <div className="actions">
        <Button onClick={onRetry}>Check now</Button>
      </div>
    </Page>
  );
}

function pausedWords(why: PausedWhy | null): string {
  if (why === 'restarting') return 'You can leave this page open. It goes on by itself in a few minutes.';
  if (why === 'paused') return 'You can leave this page open. It goes on by itself when the study opens again, which may not be soon.';
  return 'You can leave this page open. It goes on by itself when the study starts again.';
}

/** A study paused for a while: how to stop waiting on this platform (nothing was recorded, as no session began). */
function wayOut(platform: PublicPlatform | null): string | null {
  if (platform?.kind === 'prolific') return `If you cannot wait, please return the study on ${platform.name ?? 'Prolific'}. Nothing has been recorded.`;
  if (platform?.kind === 'sona') return `If you cannot wait, you can close this page and open the study again later from ${platform.name ?? 'SONA'}. Nothing has been recorded.`;
  return null;
}

export function TakenOverScreen({ onTakeBack }: { onTakeBack(): void }) {
  return (
    <Page>
      <Title>This study is open in another tab</Title>
      <div className="screen-body">
        <p className="lead">The study was opened again in another tab or window. Please go on there.</p>
        <p>If you closed that tab, you can go on here instead. Nothing you have done is lost.</p>
      </div>
      <div className="actions">
        <Button onClick={onTakeBack}>Go on in this tab</Button>
      </div>
    </Page>
  );
}

export function ErrorScreen({ title, lines, onRetry }: { title: string; lines: string[]; onRetry?: () => void }) {
  return (
    <Page>
      <Title>{title}</Title>
      <div className="screen-body">
        {lines.map((line) => (
          <p key={line} className="lead">
            {line}
          </p>
        ))}
      </div>
      {onRetry && (
        <div className="actions">
          <Button kind="primary" onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}
    </Page>
  );
}

/** For anyone who opens the site without a study link. */
export function Landing() {
  return (
    <Page>
      <Title>Online studies</Title>
      <div className="screen-body">
        <p className="lead">This site runs online research studies.</p>
        <p>To take part, please open the study link you were given. It takes you straight to your study.</p>
      </div>
    </Page>
  );
}
