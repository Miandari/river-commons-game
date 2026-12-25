// The device check on the start screen (SPEC 11: the game needs a desktop).
import type { StepName } from './steps.js';

/**
 * The steps up to the end of the game need a computer; the questions after the game and the
 * done screen work on any device. A phone or tablet stops at these steps, and opening the link on
 * one never takes the session from the computer it is open on (SPEC 9, Devices).
 */
export const NEEDS_A_COMPUTER: readonly StepName[] = ['consent', 'pre', 'instructions', 'quiz', 'practice', 'waiting', 'game'];

export function needsAComputer(step: StepName): boolean {
  return NEEDS_A_COMPUTER.includes(step);
}

/** What the browser reports about itself when a session starts. */
export interface DeviceInfo {
  /** Window size in CSS pixels. */
  width: number;
  height: number;
  /** The browser says it is a phone or tablet (user-agent data or the user-agent string). */
  mobile: boolean;
  /** The main pointer, from CSS media queries: fine (mouse, trackpad), coarse (finger) or none. */
  pointer: 'fine' | 'coarse' | 'none';
}

export interface DeviceRules {
  readonly desktopOnly: boolean;
  readonly minWidth: number;
}

export interface DeviceProblem {
  kind: 'mobile' | 'narrow';
  /** Whether the participant can fix it where they are (a wider window), or must switch device. */
  canFix: boolean;
  /** For the participant, in plain words. */
  message: string;
}

/** For a narrow window: zooming out widens the page as well as a wider window does. */
export const ZOOM_HINT = 'If the page is zoomed in, zooming out also makes room. Press Ctrl and the minus key, or Cmd and the minus key on a Mac.';

/** What stands in the way of playing on this device. Empty when it is fine. */
export function deviceProblems(rules: DeviceRules, info: DeviceInfo): DeviceProblem[] {
  const problems: DeviceProblem[] = [];
  if (rules.desktopOnly && (info.mobile || info.pointer !== 'fine')) {
    problems.push({ kind: 'mobile', canFix: false, message: 'Please open this link on a computer with a keyboard and a mouse or trackpad.' });
  }
  if (info.width < rules.minWidth) {
    problems.push({
      kind: 'narrow',
      canFix: true,
      // The screen's title already asks for a wider window. A zoomed-in page is narrow in CSS
      // pixels even when the window fills the screen, so say how to zoom out too.
      message: `Your browser window is ${Math.round(info.width)} pixels wide. The game needs at least ${rules.minWidth}. ${ZOOM_HINT}`,
    });
  }
  return problems;
}

/** One sentence that says what the study needs. */
export function deviceNeeds(rules: DeviceRules): string {
  const needs = [rules.desktopOnly ? 'a computer with a keyboard' : null, rules.minWidth > 0 ? `a window at least ${rules.minWidth} pixels wide` : null].filter(Boolean);
  return needs.length ? `This study needs ${needs.join(' and ')}.` : 'This study cannot be done on this device.';
}
