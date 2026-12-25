// What the flow screens should say about where the participant is, and small helpers the specs share.
import type { Page } from '@playwright/test';
import type { Findings } from './audit.js';
import type { Capture } from './capture.js';
import { pixel } from './capture.js';

/** The dots' words for each step, as the participant's screen reader should hear them (StepDots). */
export const STEP_LABELS: Record<string, string> = {
  consent: 'Consent',
  pre: 'Questions',
  instructions: 'Instructions',
  quiz: 'Quiz',
  practice: 'Practice',
  waiting: 'Waiting for others',
  game: 'Game',
  post: 'Questions',
  done: 'Done',
};

export const ALL_STEPS = ['consent', 'pre', 'instructions', 'quiz', 'practice', 'waiting', 'game', 'post', 'done'];

export function stepOf(name: string, steps: readonly string[] = ALL_STEPS) {
  return { index: steps.indexOf(name), count: steps.length, label: STEP_LABELS[name]! };
}

/**
 * How much of an element's area changes over `ms` (0 to 1), from two screenshots: used to see
 * whether something keeps moving with reduced motion on.
 */
export async function motionIn(page: Page, cap: Capture, selector: string, ms = 1500): Promise<number | null> {
  const box = await page.locator(selector).first().boundingBox().catch(() => null);
  if (!box || box.width < 4 || box.height < 4) return null;
  const a = await cap.shoot(undefined, false);
  await page.waitForTimeout(ms);
  const b = await cap.shoot(undefined, false);
  let changed = 0;
  let total = 0;
  const step = Math.max(1, Math.min(box.width, box.height) / 60);
  for (let y = box.y; y < box.y + box.height; y += step) {
    for (let x = box.x; x < box.x + box.width; x += step) {
      const p = pixel(a, x + a.origin.x, y + a.origin.y);
      const q = pixel(b, x + b.origin.x, y + b.origin.y);
      if (!p || !q) continue;
      total++;
      if (Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) > 30) changed++;
    }
  }
  return total ? changed / total : null;
}

/** CSS animations and transitions still running with reduced motion on (longer than a frame). */
export async function runningAnimations(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.playState === 'running')
      .map((a) => {
        const timing = a.effect?.getComputedTiming();
        const target = (a.effect as KeyframeEffect | null)?.target;
        return { name: (a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty ?? 'animation', duration: Number(timing?.duration ?? 0), target: target ? `${target.tagName.toLowerCase()}.${[...target.classList].join('.')}` : '' };
      })
      .filter((a) => a.duration > 20)
      .map((a) => `${a.name} ${a.duration}ms on ${a.target}`),
  );
}

/** Records the page title next to the screen's heading, to see whether the title follows the screen. */
export async function noteTitle(page: Page, findings: Findings, screen: string): Promise<void> {
  const title = await page.title();
  const h1 = await page.evaluate(() => (document.querySelector('h1')?.textContent ?? '').trim());
  if (!findings.titles.some((t) => t.screen === screen)) findings.titles.push({ screen, title, h1 });
}
