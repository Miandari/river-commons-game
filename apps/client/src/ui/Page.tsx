// The frame of every flow screen: the row of dots (with the sound toggle beside it on the waiting
// screen), the connection banner, then the screen in one calm column. The study's own title is not
// shown: it is written for researchers and may name what is being studied.
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import type { StepName } from '@river/shared';
import { ConnectionBanner, NoticeLine } from './status.js';
import { StepDots } from './StepDots.js';

export interface PageProps {
  /** The steps and the current one, for the dots. Left out before a session exists. */
  steps?: readonly StepName[];
  step?: StepName;
  /** Something small at the right of the top line (the sound toggle). */
  aside?: ReactNode;
  /** A banner of the screen's own, shown where the connection banner is (the waiting room's connection). */
  banner?: ReactNode;
  children: ReactNode;
}

export function Page({ steps, step, aside, banner, children }: PageProps) {
  return (
    <div className="flow">
      <header className="flow-column flow-top">
        <div className="flow-top-row">
          {steps && step && <StepDots steps={steps} current={step} />}
          {aside && <div className="flow-aside">{aside}</div>}
        </div>
        <NoticeLine />
      </header>
      <main className="flow-main flow-column">{children}</main>
      {/* After the content, and held at the bottom of the window on a long page, so it is seen next to the buttons. */}
      <div className="connection flow-column">
        <ConnectionBanner />
        {banner}
      </div>
    </div>
  );
}

/** What participants see as the tab's title (index.html says it too). Never the study's own title. */
export const SITE_TITLE = 'The orchard game';

/**
 * The site's name in tab titles: the studies' SITE_TITLE, or on the play site the play file's
 * name ("Clean Up"), which the play pages provide here so the shared screens (the game, the
 * instruction pages, practice) name it too.
 */
export const SiteTitleContext = createContext(SITE_TITLE);

export function useSiteTitle(): string {
  return useContext(SiteTitleContext);
}

/** The tab's title names the screen: "Questions about the rules: The orchard game". */
export function useScreenTitle(screen: string): void {
  const site = useSiteTitle();
  useEffect(() => {
    document.title = site ? `${screen}: ${site}` : screen;
  }, [screen, site]);
}

export interface TitleProps {
  children: string;
  /** False when the screen puts focus on its one action instead (the ready check's Start). */
  takeFocus?: boolean;
}

/**
 * The screen's heading, also the tab's title. It takes focus when it appears or its words change
 * (a new instruction page), so screen readers start the new screen at the top.
 */
export function Title({ children, takeFocus = true }: TitleProps) {
  const ref = useRef<HTMLHeadingElement>(null);
  useScreenTitle(children);
  useEffect(() => {
    if (takeFocus) ref.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [children, takeFocus]);
  return (
    <h1 ref={ref} tabIndex={-1} className="screen-title">
      {children}
    </h1>
  );
}
