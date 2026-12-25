import { createGame, playToEnd, settingsHash, step } from '@river/engine';
import { describe, expect, it } from 'vitest';
import { browserSettings, checkDemo, playDemo, practiceSettings, publicStudyConfig, studyQuiz } from '../src/index.js';
import { loadStudy } from '../src/node.js';
import { condition, shipped, study } from './helpers.js';

const pilot = loadStudy('pilot-prolific');
const config = publicStudyConfig({ study: pilot.study, condition: pilot.conditions.get('starvation-2024')!, consent: pilot.consent });
const json = JSON.stringify(config);

describe('the browser’s copy of a study', () => {
  it('has what every screen needs', () => {
    expect(config).toMatchObject({
      studyId: 'pilot-prolific',
      platform: { kind: 'prolific', name: 'Prolific', idSource: 'link' },
      steps: ['consent', 'pre', 'instructions', 'quiz', 'practice', 'waiting', 'game', 'post', 'done'],
      quiz: { attempts: 2 },
      pay: { base: '£3.00', bonusPerPoint: 0.02, currency: 'GBP', bonusText: '£0.02 for each point', waitingNote: 'You are paid for the time you wait.' },
      waiting: { maxWaitSeconds: 480, readySeconds: 15, onShortfall: 'start_smaller', groupSize: 4, groupMin: 3 },
      audio: { enabled: true },
      device: { desktopOnly: true, minWidth: 900 },
    });
    expect(config.consent).toContain('# Consent to take part');
    expect(config.questions.pre.map((q) => q.id)).toEqual(['age', 'gender', 'gender_self']);
    expect(config.instructions.map((p) => p.id)).toContain('health');
    expect(config.instructions.every((p) => p.id === 'field' || p.id === 'game' || p.id === 'screen' || p.id === 'pay' || p.demo)).toBe(true);
    expect(config.quiz.questions.length).toBe(studyQuiz(pilot.study, pilot.conditions.get('starvation-2024')!).length);
    expect(config.condition.map.id).toBe('open-field');
  });

  it('holds no completion codes, quiz answers or attention-check answers', () => {
    for (const code of ['C1RIVER', 'C2NOGRP', 'C3DROP', 'C4QUIZ', 'C5DECL']) expect(json).not.toContain(code);
    expect(json).not.toContain('"answer"');
    expect(json).not.toContain('"explanation"');
    expect(json).not.toContain('"expected"');
    expect(json).not.toContain('prolific.com');
  });

  it('does not hold the study’s title, which is for researchers', () => {
    expect(config).not.toHaveProperty('title');
    expect(json).not.toContain('River commons');
  });

  it('counts people only in the group numbers of the waiting screen', () => {
    // with-bots: four seats, one of them a computer player, and group.min 3 counting it.
    const withBots = shipped('with-bots');
    expect(withBots.settings.group).toMatchObject({ size: 4, min: 3 });
    const shown = publicStudyConfig({ study: study({ waiting: { onShortfall: 'start_smaller' } }), condition: withBots, consent: 'text' });
    expect(shown.waiting).toMatchObject({ groupSize: 3, groupMin: 2 });
  });

  it('hides the condition’s name, seed and computer seats', () => {
    const rules = condition({ id: 'secret-manipulation', label: 'High punishment', seed: 1234, bots: { disclose: false, seats: [{ seat: 4, policy: 'idle' }] } });
    const shown = publicStudyConfig({ study: study(), condition: rules, consent: 'text' });
    const text = JSON.stringify(shown);
    for (const secret of ['secret-manipulation', 'High punishment', '1234']) expect(text).not.toContain(secret);
    expect(shown.condition.settings.bots.seats).toEqual([]);
    expect(shown.condition.settings.seed).toBeNull();
    expect(browserSettings(rules.settings).id).toBe('condition');
  });

  it('keeps the rules themselves exactly as the server plays them', () => {
    const server = pilot.conditions.get('starvation-2024')!.settings;
    const browser = config.condition.settings;
    const comparable = (s: typeof server) => ({ ...s, id: '', label: '', seed: null, bots: { ...s.bots, seats: [] } });
    expect(comparable(browser)).toEqual(comparable(server));
    expect(settingsHash(browser)).not.toBe(settingsHash(server));
  });

  it('plays every demo in the browser exactly as it was checked on the server', () => {
    const server = pilot.conditions.get('starvation-2024')!.settings;
    for (const page of config.instructions) {
      if (!page.demo) continue;
      expect(checkDemo(page.demo, config.condition.settings).ok, page.id).toBe(true);
      expect(playDemo(page.demo, config.condition.settings), page.id).toEqual(playDemo(page.demo, server));
    }
  });

  it('leaves out the steps a study switches off', () => {
    const s = study({ steps: { consent: false, pre: false, instructions: false, quiz: false, practice: false, post: false }, questions: {} });
    const shown = publicStudyConfig({ study: s, condition: shipped('starvation-2024'), consent: 'ignored' });
    expect(shown.steps).toEqual(['waiting', 'game', 'done']);
    expect(shown.consent).toBeNull();
    expect(shown.instructions).toEqual([]);
    expect(shown.quiz.questions).toEqual([]);
    expect(shown.practice).toBeNull();
  });
});

describe('the practice round', () => {
  it('plays the condition’s rules for the practice time, alone', () => {
    const p = config.practice!;
    expect(p.durationSeconds).toBe(60);
    expect(p.settings).toMatchObject({ id: 'practice', group: { size: 1, min: 1 }, rounds: { count: 1, durationSeconds: 60, countdownSeconds: 3 } });
    expect(p.settings.starvation).toEqual(config.condition.settings.starvation);
    expect(p.seats).toEqual([{ seat: 1, connected: true }]);
    const game = createGame(p.settings, config.condition.map, p.seats, 7);
    expect(playToEnd(game).ended).toBe(true);
  });

  it('can have computer players on seats 2 and up', () => {
    const s = study({ practice: { durationSeconds: 20, bots: [{ policy: 'random' }, { policy: 'idle' }] } });
    const settings = practiceSettings(s, shipped('points-2023').settings);
    expect(settings.bots.seats).toEqual([{ seat: 2, policy: 'random' }, { seat: 3, policy: 'idle' }]);
    const shown = publicStudyConfig({ study: s, condition: shipped('points-2023'), consent: 'x' });
    expect(shown.practice!.seats).toEqual([{ seat: 1, connected: true }, { seat: 2, bot: { policy: 'random' } }, { seat: 3, bot: { policy: 'idle' } }]);
    const game = createGame(shown.practice!.settings, shown.condition.map, shown.practice!.seats, 3);
    for (let i = 0; i < 4 * 30; i++) step(game);
    expect(game.phase).toBe('playing');
  });

  it('lets the participant try the key even where only a leader may use it', () => {
    const rules = condition({ group: { size: 4, min: 3 }, punishment: { enabled: true, who: 'leader', leaderSeat: 3 } });
    expect(practiceSettings(study(), rules.settings).punishment).toMatchObject({ who: 'leader', leaderSeat: 1 });
  });
});
