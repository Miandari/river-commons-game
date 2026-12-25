import { describe, expect, it } from 'vitest';
import { chooseCondition, deviceNeeds, deviceProblems, fillTemplate, NEEDS_A_COMPUTER, needsAComputer, placeholders, STEP_NAMES, templateProblems } from '../src/index.js';

/** A fixed sequence of "random" numbers. */
const draws = (...values: number[]) => {
  let i = 0;
  return () => values[i++ % values.length]!;
};

describe('condition assignment', () => {
  const list = ['a', 'b', 'c'];

  it('balanced picks the condition with the fewest counted sessions', () => {
    expect(chooseCondition('balanced', list, { a: 3, b: 1, c: 2 }, draws(0.99))).toBe('b');
    expect(chooseCondition('balanced', list, { a: 3, b: 2 }, draws(0.99))).toBe('c');
  });

  it('balanced draws at random between ties', () => {
    expect(chooseCondition('balanced', list, { a: 1, b: 1, c: 1 }, draws(0))).toBe('a');
    expect(chooseCondition('balanced', list, { a: 1, b: 1, c: 1 }, draws(0.5))).toBe('b');
    expect(chooseCondition('balanced', list, { a: 2, b: 1, c: 1 }, draws(0.7))).toBe('c');
  });

  it('random gives each condition the same chance', () => {
    const counts: Record<string, number> = { a: 0, b: 0, c: 0 };
    for (let i = 0; i < 300; i++) counts[chooseCondition('random', list, {}, draws(i / 300))]! += 1;
    expect(counts).toEqual({ a: 100, b: 100, c: 100 });
  });

  it('fixed always takes the first', () => {
    expect(chooseCondition('fixed', list, { a: 100 }, draws(0.9))).toBe('a');
  });

  it('copes with a random source that returns exactly 1', () => {
    expect(chooseCondition('random', list, {}, () => 1)).toBe('c');
  });
});

describe('the device check', () => {
  const ZOOM = 'If the page is zoomed in, zooming out also makes room. Press Ctrl and the minus key, or Cmd and the minus key on a Mac.';
  const rules = { desktopOnly: true, minWidth: 900 };
  const laptop = { width: 1280, height: 800, mobile: false, pointer: 'fine' as const };

  it('passes a computer with a wide window', () => {
    expect(deviceProblems(rules, laptop)).toEqual([]);
  });

  it('turns away phones and tablets, which cannot be fixed by the participant', () => {
    expect(deviceProblems(rules, { width: 390, height: 844, mobile: true, pointer: 'coarse' })).toEqual([
      { kind: 'mobile', canFix: false, message: 'Please open this link on a computer with a keyboard and a mouse or trackpad.' },
      { kind: 'narrow', canFix: true, message: `Your browser window is 390 pixels wide. The game needs at least 900. ${ZOOM}` },
    ]);
  });

  it('asks for a wider window on a computer', () => {
    expect(deviceProblems(rules, { ...laptop, width: 700.4 })).toEqual([
      { kind: 'narrow', canFix: true, message: `Your browser window is 700 pixels wide. The game needs at least 900. ${ZOOM}` },
    ]);
  });

  it('says that zooming out makes room, for a zoomed-in page on a full-width window, without repeating the screen title', () => {
    // 200% zoom on a 1280 x 800 laptop: 640 CSS pixels.
    const [narrow] = deviceProblems(rules, { ...laptop, width: 640 });
    expect(narrow!.message).toBe(
      'Your browser window is 640 pixels wide. The game needs at least 900. If the page is zoomed in, zooming out also makes room. Press Ctrl and the minus key, or Cmd and the minus key on a Mac.',
    );
    expect(narrow!.message).not.toContain('Please make the window wider');
    expect(narrow!.message).not.toMatch(/[!\u2014]/);
  });

  it('needs a computer up to the end of the game, and any device for the questions after and the done screen', () => {
    expect(NEEDS_A_COMPUTER).toEqual(['consent', 'pre', 'instructions', 'quiz', 'practice', 'waiting', 'game']);
    expect(STEP_NAMES.filter((step) => !needsAComputer(step))).toEqual(['post', 'done']);
  });

  it('allows any device when the study does', () => {
    expect(deviceProblems({ desktopOnly: false, minWidth: 0 }, { width: 360, height: 640, mobile: true, pointer: 'coarse' })).toEqual([]);
    expect(deviceNeeds({ desktopOnly: false, minWidth: 0 })).toBe('This study cannot be done on this device.');
    expect(deviceNeeds({ desktopOnly: true, minWidth: 0 })).toBe('This study needs a computer with a keyboard.');
  });
});

describe('link templates', () => {
  it('fill placeholders with encoded values', () => {
    expect(fillTemplate('https://x.org/?a={a}&b={b}&a2={a}', { a: 'x y', b: 'p&q' })).toBe('https://x.org/?a=x%20y&b=p%26q&a2=x%20y');
    expect(placeholders('https://x.org/{a}/{b}/{a}')).toEqual(['a', 'b']);
    expect(() => fillTemplate('https://x.org/{missing}', {})).toThrow('The link template needs {missing}, but no value was given for it.');
  });

  it('say what is wrong with a template', () => {
    expect(templateProblems('https://x.org/?id={id}', ['id'], ['id'])).toEqual([]);
    expect(templateProblems('http://localhost:5173/done?id={id}', ['id'])).toEqual([]);
    expect(templateProblems('http://example.org/?id={id}', ['id'])).toEqual(['must be a full web address that starts with https://']);
    expect(templateProblems('https://x.org/?id={id}&x={ x }', ['id'])).toEqual(['has a { or } that is not part of a {name} placeholder']);
  });
});
