import { expandSettings, getBotPolicy, parseMap, registerBotPolicy, type SettingsInput } from '@river/engine';
import { loadCondition } from '@river/engine/node';
import { parseStudy, type ConditionRules, type Study, type StudyInput } from '../src/index.js';

/** The condition files shipped in config/conditions. */
export const SHIPPED_CONDITIONS = [
  'gradual-growth',
  'points-2023',
  'punishment-freeze',
  'punishment-points',
  'starvation-2024',
  'test-short',
  'two-rounds',
  'with-bots',
] as const;

// with-bots names the cleaner policy, which another part of the build adds. Until it is
// registered, a stand-in lets these tests load the condition file itself.
for (const name of ['greedy', 'cleaner', 'wait_for_failure', 'step_in_early', 'human_like']) {
  if (!getBotPolicy(name)) registerBotPolicy({ name, init: () => null, decide: () => ({ kind: 'none' }) });
}

export function shipped(id: string): ConditionRules {
  const { settings, map } = loadCondition(id);
  return { settings, map };
}

const OPEN_FIELD = shipped('starvation-2024').map;

/** A condition made from settings changes on the open field. */
export function condition(changes: SettingsInput = {}): ConditionRules {
  return { settings: expandSettings(changes), map: OPEN_FIELD };
}

export function withMap(changes: SettingsInput, map: unknown): ConditionRules {
  const parsed = parseMap(map);
  return { settings: expandSettings({ ...changes, map: parsed.id }), map: parsed };
}

/** A small valid study; fields given replace the defaults whole. */
export function study(changes: Partial<StudyInput> = {}): Study {
  return parseStudy({
    id: 'test-study',
    title: 'Test',
    platform: {
      kind: 'prolific',
      completion: {
        completed: { code: 'DONE1' },
        no_group: { code: 'NOGRP1' },
        dropped: { code: 'DROP1' },
        failed_quiz: { code: 'QUIZ1' },
        declined: { code: 'DECL1' },
      },
    },
    conditions: { list: ['starvation-2024'] },
    consent: 'content/consent-example.md',
    questions: {
      pre: [{ id: 'age', type: 'number', text: 'How old are you?', min: 18, max: 100 }],
      post: [{ id: 'notes', type: 'text', text: 'Any notes?', required: false }],
    },
    ...changes,
  });
}

/** 24 letters and digits, as Prolific ids are. */
export const PID = '5f0a1b2c3d4e5f6a7b8c9d0e';
export const STUDY = '60aa11bb22cc33dd44ee55ff';
export const SESSION = '6123456789abcdef01234567';
export const PROLIFIC_QUERY = `?PROLIFIC_PID=${PID}&STUDY_ID=${STUDY}&SESSION_ID=${SESSION}`;
