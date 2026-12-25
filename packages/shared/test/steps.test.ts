import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  activeSteps,
  CODE_OUTCOMES,
  firstStep,
  isOutcome,
  isStepName,
  nextStep,
  OUTCOMES,
  shownOutcome,
  STEP_NAMES,
  type StepName,
  type StepView,
} from '../src/index.js';

const ALL_ON = { consent: true, pre: true, instructions: true, quiz: true, practice: true, post: true };

describe('steps', () => {
  it('run in the spec order, and steps switched off are skipped', () => {
    expect(activeSteps(ALL_ON)).toEqual(['consent', 'pre', 'instructions', 'quiz', 'practice', 'waiting', 'game', 'post', 'done']);
    const some = { ...ALL_ON, consent: false, quiz: false, post: false };
    expect(activeSteps(some)).toEqual(['pre', 'instructions', 'practice', 'waiting', 'game', 'done']);
    expect(firstStep(some)).toBe('pre');
    expect(nextStep(some, 'instructions')).toBe('practice');
    expect(nextStep(some, 'game')).toBe('done');
    expect(nextStep(some, 'done')).toBeNull();
  });

  it('cannot move on from a step the study does not use', () => {
    expect(() => nextStep({ ...ALL_ON, quiz: false }, 'quiz')).toThrow('The step "quiz" is switched off in this study.');
  });

  it('waiting, game and done always happen', () => {
    const none = { consent: false, pre: false, instructions: false, quiz: false, practice: false, post: false };
    expect(activeSteps(none)).toEqual(['waiting', 'game', 'done']);
  });

  it('show device and interrupted sessions as the study says', () => {
    const rules = { onDevice: 'declined', onInterrupted: 'completed' } as const;
    expect(shownOutcome('device', rules)).toBe('declined');
    expect(shownOutcome('interrupted', rules)).toBe('completed');
    for (const outcome of CODE_OUTCOMES) expect(shownOutcome(outcome, rules)).toBe(outcome);
  });

  it('recognise their own names', () => {
    expect(STEP_NAMES.every(isStepName)).toBe(true);
    expect(OUTCOMES.every(isOutcome)).toBe(true);
    expect(isStepName('lobby')).toBe(false);
    expect(isOutcome('done')).toBe(false);
  });

  it('every step has a view in the session API', () => {
    expectTypeOf<StepView['step']>().toEqualTypeOf<StepName>();
  });
});
