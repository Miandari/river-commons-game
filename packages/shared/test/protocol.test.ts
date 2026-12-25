import type { GameEvent } from '@river/engine';
import { describe, expect, it } from 'vitest';
import {
  API_ERRORS,
  apiError,
  bearer,
  CreateSessionRequestSchema,
  ERROR_MESSAGES,
  ERROR_STATUS,
  fxEvents,
  GAME_CLIENT_MESSAGES,
  isQueueMessage,
  JoinOptionsSchema,
  parseGameMessage,
  QUEUE_SERVER_MESSAGES,
  StepRequestSchema,
  SUBMITTED_STEPS,
  tokenFrom,
} from '../src/index.js';

describe('game room messages from the browser', () => {
  it('are accepted when well formed', () => {
    expect(GAME_CLIENT_MESSAGES).toEqual(['dir', 'punish', 'ping', 'visibility']);
    expect(parseGameMessage('dir', { seq: 3, dir: 'up' })).toEqual({ seq: 3, dir: 'up' });
    expect(parseGameMessage('punish', { seq: 4 })).toEqual({ seq: 4 });
    expect(parseGameMessage('ping', { t: 1234.5 })).toEqual({ t: 1234.5 });
    expect(parseGameMessage('visibility', { hidden: true })).toEqual({ hidden: true });
  });

  it('are refused when they are anything else', () => {
    expect(parseGameMessage('dir', { seq: 3, dir: 'north' })).toBeNull();
    expect(parseGameMessage('dir', { seq: 0, dir: 'up' })).toBeNull();
    expect(parseGameMessage('dir', { seq: 1.5, dir: 'up' })).toBeNull();
    expect(parseGameMessage('dir', { seq: 1, dir: 'up', seat: 3 })).toBeNull();
    expect(parseGameMessage('dir', 'up')).toBeNull();
    expect(parseGameMessage('ping', { t: Number.POSITIVE_INFINITY })).toBeNull();
    expect(parseGameMessage('visibility', { hidden: 'yes' })).toBeNull();
    expect(parseGameMessage('teleport' as 'dir', { seq: 1, dir: 'up' })).toBeNull();
  });

  it('carry a token and a tab id when joining', () => {
    expect(JoinOptionsSchema.safeParse({ token: 't', tab: 'a' }).success).toBe(true);
    expect(JoinOptionsSchema.safeParse({ token: '', tab: 'a' }).success).toBe(false);
    expect(JoinOptionsSchema.safeParse({ token: 't' }).success).toBe(false);
  });
});

describe('queue room messages', () => {
  it('are ready, leave and back', () => {
    expect(['ready', 'leave', 'back'].every(isQueueMessage)).toBe(true);
    expect(isQueueMessage('start')).toBe(false);
  });
});

describe('fx messages', () => {
  const event = (name: string, extra: Partial<GameEvent> = {}): GameEvent => ({
    game_id: 'g',
    round: 1,
    tick: 10,
    t: 1,
    player_id: 'g-p1',
    seat: 1,
    event: name as GameEvent['event'],
    x: 1,
    y: 2,
    value: null,
    extra: null,
    ...extra,
  });

  it('carry only the effects, without the game and player ids', () => {
    const fx = fxEvents([event('move'), event('eat', { extra: { item: 3 } }), event('health'), event('death'), event('trash_appears')]);
    expect(fx).toEqual([
      { event: 'eat', round: 1, tick: 10, seat: 1, x: 1, y: 2, value: null, extra: { item: 3 } },
      { event: 'death', round: 1, tick: 10, seat: 1, x: 1, y: 2, value: null, extra: null },
    ]);
  });
});

describe('the session API', () => {
  it('checks a new session request', () => {
    const good = { study: 'pilot-prolific', query: '?PROLIFIC_PID=x', device: { width: 1280, height: 800, mobile: false, pointer: 'fine' }, tab: 'tab-1' };
    expect(CreateSessionRequestSchema.safeParse(good).success).toBe(true);
    expect(CreateSessionRequestSchema.safeParse({ ...good, device: { ...good.device, pointer: 'pen' } }).success).toBe(false);
    expect(CreateSessionRequestSchema.safeParse({ ...good, extra: 1 }).success).toBe(false);
  });

  it('checks each step submission by its step', () => {
    const timing = { shownAt: 1, doneAt: 2 };
    const good = [
      { step: 'consent', agreed: true, timing },
      { step: 'pre', answers: { age: 30, gender: 'woman', fruits: ['a'], why: null }, timing },
      { step: 'instructions', pages: [{ id: 'moving', seconds: 4.2 }], timing },
      { step: 'quiz', answers: { rule_moving: 'keeps_moving' }, timing },
      { step: 'practice', summary: { secondsPlayed: 60, score: 3, eaten: 3, cleaned: 2, out: false, presses: 40, endedEarly: false }, timing },
      { step: 'post', answers: {}, timing },
    ];
    expect(good.map((g) => g.step)).toEqual([...SUBMITTED_STEPS]);
    for (const request of good) expect(StepRequestSchema.safeParse(request).success, request.step).toBe(true);
    expect(StepRequestSchema.safeParse({ step: 'game', timing }).success).toBe(false);
    expect(StepRequestSchema.safeParse({ step: 'consent', agreed: 'yes', timing }).success).toBe(false);
    expect(StepRequestSchema.safeParse({ step: 'instructions', pages: [{ id: 'nope', seconds: 1 }], timing }).success).toBe(false);
    expect(StepRequestSchema.safeParse({ step: 'quiz', answers: { a: 1 }, timing }).success).toBe(false);
    expect(StepRequestSchema.safeParse({ step: 'pre', answers: {} }).success).toBe(false);
  });

  it('reads the session token from the Authorization header', () => {
    expect(tokenFrom(bearer('abc.DEF-123'))).toBe('abc.DEF-123');
    expect(tokenFrom('Basic abc')).toBeNull();
    expect(tokenFrom(undefined)).toBeNull();
    expect(tokenFrom('Bearer two words')).toBeNull();
  });

  it('has a status and plain words for every error', () => {
    for (const code of API_ERRORS) {
      expect(ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
      expect(ERROR_MESSAGES[code]).toMatch(/^[A-Z].*\.$/);
      expect(ERROR_MESSAGES[code]).not.toMatch(/[—!]/);
    }
    expect(apiError('wrong_step', { step: 'quiz' })).toEqual({ error: 'wrong_step', message: ERROR_MESSAGES.wrong_step, step: 'quiz' });
    expect(apiError('bad_link', { message: 'The Prolific ID is missing.' }).message).toBe('The Prolific ID is missing.');
    // Codes of their own for an address with nothing at it and a wrong admin token.
    expect(apiError('not_found')).toEqual({ error: 'not_found', message: 'There is nothing at this address.' });
    expect(apiError('not_admin')).toEqual({ error: 'not_admin', message: 'The admin token is missing or not right.' });
    expect([ERROR_STATUS.not_found, ERROR_STATUS.not_admin]).toEqual([404, 401]);
    // The paused screen checks again by itself, so the words do not ask to try later.
    expect(ERROR_MESSAGES.study_paused).toBe('The study is paused for now.');
  });

  it('tells a waiting browser that another tab took over', () => {
    expect(QUEUE_SERVER_MESSAGES).toContain('notice');
  });
});
