import { describe, expect, it } from 'vitest';
import {
  attentionResults,
  choiceValue,
  publicQuestion,
  QuestionSchema,
  questionPages,
  validateAnswers,
  type Question,
  type QuestionInput,
} from '../src/index.js';
import { describeIssues } from '../src/problems.js';

const parse = (input: QuestionInput): Question => QuestionSchema.parse(input) as Question;
const problemsOf = (input: unknown) => {
  const result = QuestionSchema.safeParse(input, { reportInput: true });
  return result.success ? [] : describeIssues(result.error.issues, QuestionSchema);
};

const age = parse({ id: 'age', type: 'number', text: 'How old are you?', min: 18, max: 100 });
const gender = parse({ id: 'gender', type: 'single', text: 'Gender?', choices: ['Woman', 'Man', 'Prefer not to say'] });
const fruits = parse({ id: 'fruits', type: 'multi', text: 'Which?', choices: ['Apple', 'Pear', 'Plum'], minPicks: 1, maxPicks: 2 });
const fair = parse({ id: 'fair', type: 'likert', text: 'Fair?', scale: 5, labels: ['No', 'Yes'], middle: 'Unsure' });
const share = parse({ id: 'share', type: 'slider', text: 'How much?', min: 0, max: 100, step: 5 });
const why = parse({ id: 'why', type: 'text', text: 'Why?', long: true, required: false });

describe('questions', () => {
  it('fill in their defaults', () => {
    expect(age).toMatchObject({ required: true, page: 1, integer: true });
    expect(fair).toMatchObject({ scale: 5, middle: 'Unsure' });
    expect(parse({ id: 'q', type: 'likert', text: 'Q', labels: ['a', 'b'] })).toMatchObject({ scale: 7 });
    expect(parse({ id: 'q', type: 'slider', text: 'Q' })).toMatchObject({ min: 0, max: 100, step: 1 });
  });

  it('turn choice labels into stable values for the data', () => {
    expect(gender.type === 'single' && gender.choices).toEqual([
      { value: 'woman', label: 'Woman' },
      { value: 'man', label: 'Man' },
      { value: 'prefer_not_to_say', label: 'Prefer not to say' },
    ]);
    expect(choiceValue('Crème brûlée, please!')).toBe('creme_brulee_please');
    const own = parse({ id: 'q', type: 'single', text: 'Q', choices: [{ value: 'y', label: 'Yes' }, { value: 'n', label: 'No' }] });
    expect(own.type === 'single' && own.choices.map((c) => c.value)).toEqual(['y', 'n']);
  });

  it('have no starting value for sliders, so nobody is anchored', () => {
    expect(problemsOf({ id: 'q', type: 'slider', text: 'Q', value: 50 })).toEqual([expect.stringMatching(/^value: is not a known field\./)]);
    expect(problemsOf({ id: 'q', type: 'slider', text: 'Q', default: 50 })).toEqual([expect.stringMatching(/^default: is not a known field\./)]);
  });

  it('explain what is wrong in plain words', () => {
    expect(problemsOf({ id: 'q', type: 'radio', text: 'Q' })).toEqual([
      'type: must be one of single, multi, likert, slider, number or text, but it is "radio"',
    ]);
    expect(problemsOf({ id: 'q', type: 'likert', text: 'Q', lables: ['a', 'b'] })).toEqual([
      'labels: is missing; it must be a list',
      'lables: is not a known field. Did you mean "labels"?',
    ]);
    expect(problemsOf({ id: 'Age', type: 'number', text: 'Q' })).toEqual([
      'id: must start with a small letter and use only small letters, digits and _ (it becomes a column name), but it is "Age"',
    ]);
    expect(problemsOf({ id: 'q', type: 'single', text: 'Q', choices: ['Yes', 'yes'] })).toEqual([
      'choices[2]: the value "yes" is used twice; every choice needs its own',
    ]);
    expect(problemsOf({ id: 'q', type: 'single', text: 'Q', choices: ['Yes', 'No'], expected: 'maybe' })).toEqual([
      'expected: must be the value of one of the choices (yes, no)',
    ]);
    expect(problemsOf({ id: 'q', type: 'likert', text: 'Q', scale: 6, labels: ['a', 'b'], middle: 'c' })).toEqual([
      'middle: needs an odd scale, so that there is a middle point (scale is 6)',
    ]);
    expect(problemsOf({ id: 'q', type: 'likert', text: 'Q', scale: 12, labels: ['a', 'b'] })).toEqual(['scale: must be 11 or less, but it is 12']);
    expect(problemsOf({ id: 'q', type: 'slider', text: 'Q', min: 10, max: 10 })).toEqual(['min: must be less than max (10)']);
    expect(problemsOf({ id: 'q', type: 'multi', text: 'Q', choices: ['a', 'b'], maxPicks: 3 })).toEqual([
      'maxPicks: cannot be more than the number of choices (2)',
    ]);
    expect(problemsOf({ id: 'q', type: 'number', text: 'Q', min: 5, max: 1 })).toEqual(['min: cannot be more than max (1)']);
  });

  it('leave an attention check answer out of what the browser gets', () => {
    const check = parse({ id: 'att', type: 'single', text: 'Choose Rarely.', choices: ['Never', 'Rarely'], expected: 'rarely' });
    expect(publicQuestion(check)).not.toHaveProperty('expected');
    expect(publicQuestion(age)).toEqual(age);
  });
});

describe('answers', () => {
  const all = [age, gender, fruits, fair, share, why];
  const good = { age: 30, gender: 'woman', fruits: ['plum', 'apple'], fair: 3, share: 45, why: '  Because.  ' };

  it('are returned cleaned when they are fine', () => {
    expect(validateAnswers(all, good)).toEqual({
      ok: true,
      answers: { age: 30, gender: 'woman', fruits: ['apple', 'plum'], fair: 3, share: 45, why: 'Because.' },
    });
  });

  it('may leave optional questions out, which are stored as unanswered', () => {
    const { why: _why, ...rest } = good;
    expect(validateAnswers(all, { ...rest, why: '   ' })).toMatchObject({ ok: true, answers: { why: null } });
    expect(validateAnswers(all, rest)).toMatchObject({ ok: true, answers: { why: null } });
  });

  it('say what to change for each question, in plain words', () => {
    const result = validateAnswers(all, { age: 12.5, gender: 'robot', fruits: ['apple', 'pear', 'plum'], fair: 6, share: 47, why: 'x'.repeat(2001), extra: 1 });
    expect(result).toEqual({
      ok: false,
      problems: [
        { id: 'extra', message: 'There is no such question here.' },
        { id: 'age', message: 'Please enter a whole number.' },
        { id: 'gender', message: 'Please choose one of the options.' },
        { id: 'fruits', message: 'Please choose at most 2.' },
        { id: 'fair', message: 'Please choose a point on the scale.' },
        { id: 'share', message: 'Please choose a value from 0 to 100.' },
        { id: 'why', message: 'Please keep your answer to 2000 characters or fewer.' },
      ],
    });
  });

  it('ask for every required answer, with words that fit the question', () => {
    const result = validateAnswers(all, {});
    expect(result.ok === false && result.problems).toEqual([
      // An empty number asks like the other questions; a slider has no thumb to move until answered.
      { id: 'age', message: 'Please answer this question.' },
      { id: 'gender', message: 'Please answer this question.' },
      { id: 'fruits', message: 'Please choose at least one.' },
      { id: 'fair', message: 'Please answer this question.' },
      { id: 'share', message: 'Please choose a point on the line.' },
    ]);
  });

  it('check number ranges and types', () => {
    const check = (value: unknown) => validateAnswers([age], { age: value });
    expect(check(17)).toMatchObject({ problems: [{ message: 'Please enter a number from 18 to 100.' }] });
    expect(check('30')).toMatchObject({ problems: [{ message: 'Please enter a number.' }] });
    expect(check(Number.NaN)).toMatchObject({ problems: [{ message: 'Please enter a number.' }] });
    const atLeast = parse({ id: 'n', type: 'number', text: 'Q', min: 0, integer: false });
    expect(validateAnswers([atLeast], { n: -1 })).toMatchObject({ problems: [{ message: 'Please enter a number of at least 0.' }] });
    expect(validateAnswers([atLeast], { n: 2.5 })).toEqual({ ok: true, answers: { n: 2.5 } });
  });

  it('reject repeated or unknown picks and answers of the wrong form', () => {
    expect(validateAnswers([fruits], { fruits: ['apple', 'apple'] })).toMatchObject({ ok: false });
    expect(validateAnswers([fruits], { fruits: 'apple' })).toMatchObject({ ok: false });
    expect(validateAnswers([why], { why: 42 })).toMatchObject({ problems: [{ message: 'Please type your answer.' }] });
    expect(validateAnswers(all, [1, 2])).toEqual({ ok: false, problems: [{ id: '', message: 'The answers did not arrive in the expected form. Please try again.' }] });
    expect(validateAnswers(all, null)).toMatchObject({ ok: false });
  });

  it('can be checked one page at a time', () => {
    const paged = [age, parse({ id: 'later', type: 'text', text: 'Later?', page: 2 })];
    expect(validateAnswers(paged, { age: 40 }, { page: 1 })).toEqual({ ok: true, answers: { age: 40 } });
    expect(validateAnswers(paged, { age: 40 }, { page: 2 })).toMatchObject({ ok: false, problems: [{ id: 'age' }, { id: 'later' }] });
    expect(questionPages(paged).map((page) => page.map((q) => q.id))).toEqual([['age'], ['later']]);
  });

  it('group pages in increasing order and keep the file order inside a page', () => {
    const qs = [3, 1, 3, 2].map((page, i) => ({ id: `q${i}`, page }));
    expect(questionPages(qs).map((p) => p.map((q) => q.id))).toEqual([['q1'], ['q3'], ['q0', 'q2']]);
  });

  it('record whether attention checks were passed', () => {
    const check = parse({ id: 'att', type: 'single', text: 'Choose Rarely.', choices: ['Never', 'Rarely'], expected: 'rarely' });
    expect(attentionResults([check, age], { att: 'rarely', age: 30 })).toEqual([{ id: 'att', passed: true }]);
    expect(attentionResults([check], { att: 'never' })).toEqual([{ id: 'att', passed: false }]);
    expect(attentionResults([check], { att: null })).toEqual([{ id: 'att', passed: false }]);
  });

  it('accept answers on the slider step only', () => {
    expect(validateAnswers([share], { share: 45 })).toMatchObject({ ok: true });
    expect(validateAnswers([share], { share: 46 })).toMatchObject({ ok: false });
    const fine = parse({ id: 'f', type: 'slider', text: 'Q', min: 0, max: 1, step: 0.1 });
    expect(validateAnswers([fine], { f: 0.3 })).toMatchObject({ ok: true });
  });
});
