// One instruction page: its title, its paragraphs, a small live demo where the page has one (the
// page about the field shows the field itself), and the screen's buttons under it. The study's
// instructions step and the play site's How to play both show their pages with it.
import type { MapDef, Settings } from '@river/engine';
import type { InstructionPage } from '@river/shared';
import type { ReactNode } from 'react';
import { Demo, OrchardPicture } from '../field/index.js';
import { usePageVisible } from '../ui/hooks.js';
import { Title } from '../ui/Page.js';

export interface InstructionPagesProps {
  pages: readonly InstructionPage[];
  /** The page shown, from 0. */
  at: number;
  /** The rules and map the demos and the field picture are drawn with. */
  condition: { settings: Settings; map: MapDef };
  /** Between the page and its buttons (what the server said about the last press). */
  between?: ReactNode;
  /** The buttons. */
  children: ReactNode;
  /** The play site's labels in the demos (GameScreenProps.playLabels), as in its games. Studies leave it out. */
  playLabels?: boolean;
}

export function InstructionPages({ pages, at, condition, between, children, playLabels = false }: InstructionPagesProps) {
  const page = pages[at];
  const visible = usePageVisible();
  // The page about the field has no demo; the field itself answers its words.
  const showsField = page?.id === 'field' && !page.demo;
  return (
    <>
      <Title>{page?.title ?? 'Instructions'}</Title>
      <div className="screen-body">
        {page?.body.map((paragraph) => (
          <p key={paragraph} className="lead">
            {paragraph}
          </p>
        ))}
      </div>
      {page?.demo && (
        <div className="demo">
          <Demo key={page.id} scene={page.demo} settings={condition.settings} playing={visible} {...(playLabels ? { playLabels } : {})} />
        </div>
      )}
      {showsField && (
        <div className="field-picture">
          <OrchardPicture map={condition.map} settings={condition.settings} />
        </div>
      )}
      {between}
      <div className={page?.demo || showsField ? 'actions actions--after-picture' : 'actions'}>{children}</div>
    </>
  );
}
