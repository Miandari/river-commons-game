// A config folder for tests: the repository's conditions, maps and bots, plus test studies for
// every platform, written to a temporary folder. Tests never change the repository's config/.
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StudyInput } from '@river/shared';
import { stringify } from 'yaml';
import { workspaceRoot } from '../../src/config/env.js';

export const REPO_CONFIG = join(workspaceRoot(process.cwd()), 'config');

/** A consent text without the placeholder marker, so test studies start without warnings. */
export const TEST_CONSENT = 'content/consent-test.md';

const COMPLETION = {
  completed: { code: 'TDONE' },
  no_group: { code: 'TNOGRP' },
  dropped: { code: 'TDROP' },
  failed_quiz: { code: 'TQUIZ' },
  declined: { code: 'TDECL' },
};

const QUESTIONS: StudyInput['questions'] = {
  pre: [
    { id: 'age', type: 'number', text: 'How old are you?', min: 18, max: 100 },
    { id: 'colour', type: 'single', text: 'Pick a colour.', choices: ['Red', 'Blue'] },
  ],
  post: [
    { id: 'easy', type: 'likert', text: 'The game was easy to play.', scale: 5, labels: ['Not at all', 'Very'] },
    { id: 'attention', type: 'single', text: 'Please choose Rarely.', choices: ['Never', 'Rarely', 'Often'], expected: 'rarely' },
    { id: 'notes', type: 'text', text: 'Any notes?', required: false },
  ],
};

const COMMON = {
  title: 'River commons (test)',
  consent: TEST_CONSENT,
  pay: { base: '£1.00', bonusPerPoint: 0.01, currency: 'GBP', waitingNote: 'You are paid for the time you wait.' },
  questions: QUESTIONS,
  quiz: { auto: true, attempts: 2 },
  practice: { durationSeconds: 10 },
  waiting: { maxWaitSeconds: 30, readySeconds: 5, onShortfall: 'release' },
} satisfies Partial<StudyInput>;

/** The studies every test config holds, by id. */
export const TEST_STUDIES = {
  /** Prolific, every step on, two conditions assigned in turn. */
  't-prolific': { ...COMMON, platform: { kind: 'prolific', completion: COMPLETION }, conditions: { assign: 'balanced', list: ['test-short', 'points-2023'] } },
  /** SONA: credit for every outcome. */
  't-sona': {
    ...COMMON,
    platform: { kind: 'sona', idParam: 'id', creditUrl: 'https://uni.sona-systems.com/webstudy_credit.aspx?experiment_id=1&credit_token=abc&survey_code={id}' },
    conditions: { assign: 'fixed', list: ['test-short'] },
  },
  /** Another recruitment site with its own redirect. */
  't-generic': {
    ...COMMON,
    platform: { kind: 'generic', idParam: 'pid', redirect: 'https://panel.test/done?pid={id}&outcome={outcome}', name: 'Example panel' },
    conditions: { assign: 'fixed', list: ['test-short'] },
  },
  /** A lab: the researcher types the id. */
  't-lab': { ...COMMON, platform: { kind: 'lab' }, conditions: { assign: 'fixed', list: ['test-short'] } },
  /** Prolific with every optional step off: a new session starts at the waiting step. For room tests. */
  't-quick': {
    ...COMMON,
    platform: { kind: 'prolific', completion: COMPLETION },
    conditions: { assign: 'fixed', list: ['test-short'] },
    steps: { consent: false, pre: false, instructions: false, quiz: false, practice: false, post: false },
    questions: { pre: [], post: [] },
  },
} satisfies Record<string, Omit<StudyInput, 'id'>>;

export type TestStudyId = keyof typeof TEST_STUDIES;

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `river-${prefix}-`));
}

/**
 * Makes a config folder: the repository's conditions, maps, bots and content, the test studies,
 * and any `studies` given (by id; they replace a test study of the same id).
 */
export function makeConfigDir(studies: Record<string, Omit<StudyInput, 'id'>> = {}): string {
  const dir = tempDir('config');
  for (const folder of ['conditions', 'maps', 'bots', 'content']) cpSync(join(REPO_CONFIG, folder), join(dir, folder), { recursive: true });
  writeFileSync(join(dir, TEST_CONSENT), '# Consent\n\nThis is the consent text for tests.\n');
  mkdirSync(join(dir, 'studies'));
  for (const [id, study] of Object.entries({ ...TEST_STUDIES, ...studies })) {
    writeFileSync(join(dir, 'studies', `${id}.yaml`), stringify({ id, ...study }));
  }
  return dir;
}
