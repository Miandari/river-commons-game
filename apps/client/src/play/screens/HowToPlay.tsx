// How to play: the play file's instruction pages for the rules and the way of playing, built in
// the browser (playPages), one at a time with their live demos, as in a study. Every page has
// "Skip the rest"; finishing or skipping means this browser goes straight to Ready next time.
// With computer players, "Leave How to play" goes back where the pages were opened from.
import { playPages, type PlayMode, type PublicPlayConfig } from '@river/shared';
import { useMemo, useState } from 'react';
import { InstructionPages } from '../../screens/InstructionPages.js';
import { Button, TextButton } from '../../ui/Button.js';
import { Page } from '../../ui/Page.js';
import { ruleOf } from '../words.js';

export interface HowToPlayProps {
  config: PublicPlayConfig;
  rules: string;
  mode: PlayMode;
  /** Players in the game (solo: every seat). */
  size: number;
  /** Friends: computer players take the empty places. */
  fill?: boolean;
  /** The last page's Go on, or Skip the rest. */
  onDone(): void;
  /** "Leave How to play" on every page: back where the pages were opened from, without marking them read (with computer players). */
  onLeave?(): void;
}

export function HowToPlay({ config, rules, mode, size, fill = false, onDone, onLeave }: HowToPlayProps) {
  const rule = ruleOf(config, rules);
  const pages = useMemo(() => playPages(rule.condition, config.instructions, mode, { size, fill }).pages, [rule, config.instructions, mode, size, fill]);
  const [at, setAt] = useState(0);
  const page = Math.min(at, Math.max(pages.length - 1, 0));
  const last = page >= pages.length - 1;
  return (
    <Page>
      <InstructionPages pages={pages} at={page} condition={rule.condition} playLabels>
        {page > 0 && <Button onClick={() => setAt(page - 1)}>Back</Button>}
        {last ? (
          <Button kind="primary" onClick={onDone}>
            Go on
          </Button>
        ) : (
          <Button kind="primary" onClick={() => setAt(page + 1)}>
            Next
          </Button>
        )}
        {pages.length > 1 && <p className="actions-note page-count">{`Page ${page + 1} of ${pages.length}`}</p>}
      </InstructionPages>
      {(!last || onLeave) && (
        <div className="play-quiet-actions">
          {!last && <TextButton onClick={onDone}>Skip the rest</TextButton>}
          {onLeave && <TextButton onClick={onLeave}>Leave How to play</TextButton>}
        </div>
      )}
    </Page>
  );
}
