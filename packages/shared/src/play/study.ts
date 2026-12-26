// What the play site makes of its file: the built-in study `play` the server runs its games
// under, the browser's copy of the file (PublicPlayConfig), and the instruction pages for each way
// of playing (solo, or with friends with or without computer players in the empty places).
import { buildInstructions } from '../instructions/index.js';
import { deepFreeze } from '../merge.js';
import type { ConditionRules, InstructionOptions, Instructions, PageId, PageOverride } from '../instructions/types.js';
import type { PlayMode, PublicPlayConfig } from '../protocol/play.js';
import { practiceRules, practiceSeats } from '../study/conditions.js';
import { browserSettings } from '../study/public.js';
import { checkStudy, type Study } from '../study/schema.js';
import type { PlayFile } from './schema.js';

/** The built-in study every play game belongs to; no study file may take this id. */
export const PLAY_STUDY_ID = 'play';

/** The only placeholder the notice may use. */
export const NOTICE_PLACEHOLDERS = ['keepDays'] as const;

/**
 * The play site's study: every optional step off, no consent and no pay, the rules' conditions
 * (the first is the default), and the play file's device and sound. Built in, never a file.
 */
export function playStudy(play: PlayFile): Study {
  // Made as a lab study (the schema takes only a study file's platforms), then given its own.
  const checked = checkStudy({
    id: PLAY_STUDY_ID,
    title: 'Play site',
    platform: { kind: 'lab' },
    conditions: { assign: 'fixed', list: unique(play.rules.map((r) => r.condition)) },
    consent: null,
    steps: { consent: false, pre: false, instructions: false, quiz: false, practice: false, post: false },
    quiz: { auto: false },
    device: { desktopOnly: true, minWidth: play.device.minWidth },
    audio: { enabled: play.audio.enabled },
    practice: { durationSeconds: play.practice.durationSeconds, bots: structuredClone(play.practice.bots) },
  });
  if (!checked.ok) throw new Error(`The play study could not be made: ${checked.problems.join('; ')}`);
  return deepFreeze({ ...structuredClone(checked.value), platform: { kind: 'play' } }) as Study;
}

export interface PlayPageOptions {
  /** Players in the game, people and computer players (solo: every seat). */
  size: number;
  /** Friends only: computer players take the empty places. */
  fill?: boolean;
  overrides?: Partial<Record<PageId, PageOverride>>;
}

/**
 * The instruction text's facts for a way of playing. Solo: every other player is a computer
 * player. Friends with fill: `size` players, computer players in the empty places. Friends
 * without: 2 to `size` players.
 */
export function playInstructionOptions(mode: PlayMode, options: PlayPageOptions): InstructionOptions {
  const { size } = options;
  const common = { ...(options.overrides ? { overrides: options.overrides } : {}) };
  if (mode === 'solo') return { ...common, players: { min: size, max: size }, computers: size - 1 };
  if (options.fill) return { ...common, players: { min: size, max: size }, botsMayFill: true };
  return { ...common, players: { min: Math.min(2, size), max: size } };
}

/** The play file's instruction pages for one rule and way of playing: built with its options, only the pages the file lists. */
export function playPages(
  condition: ConditionRules,
  instructions: { readonly pages: readonly PageId[]; readonly overrides: Partial<Record<PageId, PageOverride>> },
  mode: PlayMode,
  options: Omit<PlayPageOptions, 'overrides'>,
  demos = true,
): Instructions {
  const built = buildInstructions(condition, { ...playInstructionOptions(mode, { ...options, overrides: instructions.overrides }), demos });
  return { ...built, pages: built.pages.filter((page) => instructions.pages.includes(page.id)) };
}

/** The notice's lines with {keepDays} filled in. */
export function noticeLines(play: PlayFile): string[] {
  return play.notice.body.map((line) => line.replaceAll('{keepDays}', String(play.data.keepDays)));
}

/**
 * The browser's copy of the play file, sent with every visit answer: the site's name and its
 * words, the rules with what the browser's engine needs (browserSettings), the groups by name
 * only, and the limits a page shows. Which kinds make up a
 * group, the kinds' policies and the conditions' names are not in it: the result tells the kinds
 * after the game.
 */
export function publicPlayConfig(play: PlayFile, conditions: ReadonlyMap<string, ConditionRules>): PublicPlayConfig {
  const named = (p: { id: string; label: string; description: string }) => ({ id: p.id, label: p.label, description: p.description });
  return {
    name: play.name,
    credit: play.credit ? { text: play.credit.text, link: play.credit.link ? { ...play.credit.link } : null } : null,
    notice: { title: play.notice.title, body: noticeLines(play), link: play.notice.link ? { ...play.notice.link } : null },
    rules: play.rules.map((rule) => {
      const condition = conditions.get(rule.condition);
      if (!condition) throw new Error(`The play rules "${rule.id}" name the condition "${rule.condition}", which is not loaded.`);
      const { settings, map } = condition;
      const practice = practiceRules(play.practice, settings);
      return {
        id: rule.id,
        label: rule.label,
        description: rule.description,
        seats: settings.group.size,
        minutes: settings.rounds.durationSeconds / 60,
        condition: { settings: browserSettings(settings), map },
        practice: { durationSeconds: play.practice.durationSeconds, settings: practice, seats: practiceSeats(practice) },
      };
    }),
    instructions: { pages: [...play.instructions.pages], overrides: structuredClone(play.instructions.overrides) as PublicPlayConfig['instructions']['overrides'] },
    presets: play.solo.presets.map(named),
    friends: {
      sizes: [...play.friends.sizes],
      fill: play.friends.fill.map((id) => play.solo.presets.find((p) => p.id === id)).filter((p) => p !== undefined).map(named),
    },
    device: { desktopOnly: true, minWidth: play.device.minWidth },
    audio: { enabled: play.audio.enabled },
  };
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}
