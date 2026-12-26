// Calm screens for when play cannot go on as usual (docs/PLAY.md section 1, "Other screens"):
// another tab has the game, play is closed or being updated, a phone or tablet, a narrow window,
// and an error.
import { formatCode, inviteLink, PLAY_CLOSED_WORDS, type DeviceProblem, type PausedWhy, type PublicPlayConfig } from '@river/shared';
import { useEffect, useRef, useState } from 'react';
import { Button, TextButton } from '../../ui/Button.js';
import { LiveText } from '../../ui/LiveText.js';
import { Page, useSiteTitle } from '../../ui/Page.js';
import { PLAY_NOTICES } from '../controller.js';
import { Heading } from '../ui.js';
import { landingLines } from '../words.js';
import { Credit, Notice, PlayPicture } from './Home.js';

export function Opening() {
  return (
    <Page>
      <LiveText className="lead quiet">Opening the game.</LiveText>
    </Page>
  );
}

/** The other tab's title, from what it has open: a game, a group, or (when this tab cannot tell) the site. */
export function otherTabTitle(has: 'lobby' | 'game' | null, site: string): string {
  if (has === 'game') return 'The game is open in another tab';
  if (has === 'lobby') return 'Your group is open in another tab';
  return `${site} is open in another tab`;
}

export function OtherTab({ has, onPlayHere }: { has: 'lobby' | 'game' | null; onPlayHere(): void }) {
  const site = useSiteTitle();
  return (
    <Page>
      <Heading>{otherTabTitle(has, site)}</Heading>
      <div className="screen-body">
        <p className="lead">You opened it again in another tab or window. Please go on there.</p>
      </div>
      <div className="actions">
        <Button onClick={onPlayHere}>Play here instead</Button>
      </div>
    </Page>
  );
}

/** How often the closed screen asks the server again by itself, as the paused study screen does. */
export const CLOSED_CHECK_MS = 30_000;

/**
 * Play paused by the owner, or the site being updated. It asks the server again by itself
 * (`onCheck`), and goes on once play is open; Try again asks at once, and when play is still
 * closed (`still`) the line under it says so, where it was pressed.
 */
export function Closed({ why, still = false, onCheck, onTryAgain }: { why: PausedWhy; still?: boolean; onCheck(): void; onTryAgain(): void }) {
  const words = PLAY_CLOSED_WORDS[why];
  const latest = useRef(onCheck);
  latest.current = onCheck;
  useEffect(() => {
    const id = setInterval(() => latest.current(), CLOSED_CHECK_MS);
    return () => clearInterval(id);
  }, []);
  return (
    <Page>
      <Heading>{words.title}</Heading>
      <div className="screen-body">
        <p className="lead">{words.message}</p>
      </div>
      <div className="actions">
        <Button onClick={onTryAgain}>Try again</Button>
      </div>
      <p className="quiet play-after-button" role="status">
        {still ? PLAY_NOTICES.stillClosed[why] : ''}
      </p>
    </Page>
  );
}

/** The phone page's first line: open the address on a computer, and the invite link's code, in case it has to be typed. */
export function phoneLine(code: string | null): string {
  return code ? `Please open the address below on a computer. Your code is ${formatCode(code)}, if you need to type it.` : 'Please open this page on a computer.';
}

/** How the phone page passes the link on: the phone's own share sheet where there is one, else the clipboard. */
export type LinkSender = 'share' | 'copy';

/**
 * A phone or tablet: first a way to take the link to a computer, the address written out (so it
 * can be typed) and the share sheet ("Send yourself the link") where the phone has one, else Copy
 * the link; then the picture, what the game is in two lines, the credit and the notice, as on the
 * first page.
 */
export function Phone({ config, code }: { config: PublicPlayConfig | null; code: string | null }) {
  const [said, setSaid] = useState<string | null>(null);
  const site = useSiteTitle();
  const name = config?.name ?? site;
  const link = code ? inviteLink(window.location.origin, code) : `${window.location.origin}/`;
  const sender: LinkSender = typeof navigator.share === 'function' ? 'share' : 'copy';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setSaid('The link is copied.');
    } catch {
      setSaid('Select the address above and copy it.');
    }
  };
  const send = async () => {
    if (sender === 'copy') return copy();
    try {
      await navigator.share({ title: name, url: link });
      setSaid(null);
    } catch (error) {
      // Closing the share sheet is not a problem; anything else falls back to the clipboard.
      if (!(error instanceof DOMException && error.name === 'AbortError')) await copy();
    }
  };
  const rule = config?.rules[0];
  return (
    <Page>
      <Heading>{`${name} needs a keyboard`}</Heading>
      <div className="screen-body">
        <p>{phoneLine(code)}</p>
        <p className="play-link play-phone-link">{link}</p>
      </div>
      <div className="actions">
        <Button kind="primary" onClick={() => void send()}>
          {sender === 'share' ? 'Send yourself the link' : 'Copy the link'}
        </Button>
        <p className="quiet" role="status">
          {said ?? ''}
        </p>
      </div>
      {rule && (
        <div className="field-picture play-picture" aria-hidden="true">
          <PlayPicture rule={rule} />
        </div>
      )}
      {config && (
        <div className="screen-body play-phone-about">
          {landingLines(config)
            .slice(0, 2)
            .map((line) => (
              <p key={line}>{line}</p>
            ))}
        </div>
      )}
      {config && <Credit config={config} />}
      {config && <Notice config={config} />}
    </Page>
  );
}

/** The window is too narrow to play: goes on by itself once it is wide enough. */
export function Narrow({ problems, onResize, onBack }: { problems: DeviceProblem[]; onResize(): void; onBack(): void }) {
  const latest = useRef(onResize);
  latest.current = onResize;
  useEffect(() => {
    const resized = () => latest.current();
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, []);
  return (
    <Page>
      <Heading>Please make the window wider</Heading>
      <LiveText as="div" className="screen-body">
        {problems.map((p) => (
          <p key={p.kind} className="lead">
            {p.message}
          </p>
        ))}
      </LiveText>
      <div className="screen-body">
        <p className="quiet">The game goes on by itself once the window is wide enough.</p>
      </div>
      <div className="play-quiet-actions">
        <TextButton onClick={onBack}>Go back</TextButton>
      </div>
    </Page>
  );
}

export function PlayError({ title, lines, onRetry }: { title: string; lines: string[]; onRetry(): void }) {
  return (
    <Page>
      <Heading>{title}</Heading>
      <div className="screen-body">
        {lines.map((line) => (
          <p key={line} className="lead">
            {line}
          </p>
        ))}
      </div>
      <div className="actions">
        <Button kind="primary" onClick={onRetry}>
          Try again
        </Button>
      </div>
    </Page>
  );
}
