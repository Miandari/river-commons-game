// Every question type's input and its messages, pages, drafts and problems sent back by the server.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AnswerProblem, Answers, PublicQuestion } from '@river/shared';
import { QUESTION_SHOWCASE } from '../../dev/screens-fixtures.js';
import { QuestionsForm } from '../../src/questions/QuestionsForm.js';
import { snapToStep } from '../../src/questions/Slider.js';
import type { SubmitResult } from '../../src/session/controller.js';
import { loadDraft } from '../../src/session/storage.js';

const byId = (id: string) => QUESTION_SHOWCASE.find((q) => q.id === id)!;

function form(questions: readonly PublicQuestion[], onFinish = vi.fn(async (_answers: Answers): Promise<SubmitResult> => ({ ok: true }))) {
  const utils = render(<QuestionsForm sessionId="s-1" stepKey="pre" questions={questions} saved={null} finishLabel="Continue" onFinish={onFinish} />);
  return { ...utils, onFinish };
}

const press = (name: string) => act(async () => fireEvent.click(screen.getByRole('button', { name })));
const group = (name: string) => screen.getByRole('group', { name: new RegExp(`^${name}`) });

describe('single choice', () => {
  it('asks for an answer, then sends the chosen value', async () => {
    const { onFinish } = form([byId('colour')]);
    await press('Continue');
    expect(within(group('Which colour')).getByText('Please answer this question.')).toBeTruthy();
    expect(onFinish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Teal'));
    expect(screen.queryByText('Please answer this question.')).toBeNull();
    await press('Continue');
    expect(onFinish).toHaveBeenCalledWith({ colour: 'teal' });
  });
});

describe('several choices', () => {
  it('says how many to choose, checks the most, and keeps the listed order', async () => {
    const { onFinish } = form([byId('keys')]);
    expect(screen.getByText('Think of the whole game. Choose 1 or 2.')).toBeTruthy();
    await press('Continue');
    expect(screen.getByText('Please choose at least one.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('The space bar'));
    fireEvent.click(screen.getByLabelText('Arrow keys'));
    fireEvent.click(screen.getByLabelText('W, A, S and D'));
    await press('Continue');
    expect(screen.getByText('Please choose at most 2.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('W, A, S and D'));
    await press('Continue');
    expect(onFinish).toHaveBeenCalledWith({ keys: ['arrow_keys', 'the_space_bar'] });
  });
});

describe('likert', () => {
  it('offers every point with the end and middle words in their names', async () => {
    const { onFinish } = form([byId('agree')]);
    const radios = within(group('The rules were clear')).getAllByRole('radio');
    expect(radios).toHaveLength(5);
    expect(screen.getByRole('radio', { name: '1 Strongly disagree' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '3 Neither' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '5 Strongly agree' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '2' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '4' }));
    await press('Continue');
    expect(onFinish).toHaveBeenCalledWith({ agree: 4 });
  });

  it('goes up to 11 points and leaves an optional scale empty', async () => {
    const { onFinish } = form([byId('calm'), byId('yes_no')]);
    expect(within(group('How calm')).getAllByRole('radio')).toHaveLength(11);
    expect(within(group('I would play again')).getAllByRole('radio')).toHaveLength(2);
    expect(within(group('I would play again')).getByText('Optional')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '11 Completely calm' }));
    await press('Continue');
    expect(onFinish).toHaveBeenCalledWith({ calm: 11, yes_no: null });
  });
});

describe('slider', () => {
  it('starts with no thumb and no value, so nobody is anchored', () => {
    form([byId('share')]);
    const slider = screen.getByRole('slider', { name: /how much of your time/ });
    expect(slider.getAttribute('aria-valuenow')).toBeNull();
    expect(slider.getAttribute('aria-valuetext')).toBe('No answer yet');
    expect(slider.querySelector('.slider-thumb')).toBeNull();
    expect(screen.getByText('Click or tap the line to answer, or use the arrow keys.')).toBeTruthy();
  });

  it('asks for a point on the line (there is no thumb to move yet), then takes keys: the first arrow places it in the middle', async () => {
    const { onFinish } = form([byId('share')]);
    await press('Continue');
    // The shared words, which fit a slider that shows no thumb until it is answered.
    expect(screen.getByText('Please choose a point on the line.')).toBeTruthy();
    const slider = screen.getByRole('slider');
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider.getAttribute('aria-valuenow')).toBe('50');
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    fireEvent.keyDown(slider, { key: 'PageDown' });
    expect(slider.getAttribute('aria-valuetext')).toBe('41%');
    fireEvent.keyDown(slider, { key: 'End' });
    expect(slider.getAttribute('aria-valuenow')).toBe('100');
    fireEvent.keyDown(slider, { key: 'Home' });
    expect(screen.getByText('0%')).toBeTruthy();
    await press('Continue');
    expect(onFinish).toHaveBeenCalledWith({ share: 0 });
  });

  it('snaps to the step and stays within the ends', () => {
    expect(snapToStep(42.4, 0, 100, 1)).toBe(42);
    expect(snapToStep(0.37, 0, 1, 0.1)).toBe(0.4);
    expect(snapToStep(130, 0, 100, 5)).toBe(100);
    expect(snapToStep(-3, -2, 2, 0.5)).toBe(-2);
  });
});

describe('number', () => {
  it('shows the unit and checks what was typed', async () => {
    const { onFinish } = form([byId('age')]);
    const input = screen.getByLabelText('How old are you?');
    expect(screen.getByText('years')).toBeTruthy();
    expect(input.getAttribute('inputmode')).toBe('numeric');
    await press('Continue');
    expect(screen.getByText('Please answer this question.')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'twenty' } });
    await press('Continue');
    expect(screen.getByText('Please enter a number.')).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(input, { target: { value: '20.5' } });
    await press('Continue');
    expect(screen.getByText('Please enter a whole number.')).toBeTruthy();
    fireEvent.change(input, { target: { value: '12' } });
    await press('Continue');
    expect(screen.getByText('Please enter a number from 18 to 100.')).toBeTruthy();
    fireEvent.change(input, { target: { value: ' 34 ' } });
    expect(screen.queryByText('Please enter a number from 18 to 100.')).toBeNull();
    await press('Continue');
    expect(onFinish).toHaveBeenCalledWith({ age: 34 });
  });
});

describe('text', () => {
  it('takes a short optional answer or nothing', async () => {
    const { onFinish } = form([byId('nickname')]);
    await press('Continue');
    expect(onFinish).toHaveBeenCalledWith({ nickname: null });
  });

  it('counts near the limit and asks to shorten a long answer', async () => {
    const long: PublicQuestion = { ...byId('decided'), page: 1, maxLength: 20 } as PublicQuestion;
    const { onFinish } = form([long]);
    const box = screen.getByLabelText('How did you decide what to do in the game?');
    expect(box.tagName).toBe('TEXTAREA');
    fireEvent.change(box, { target: { value: 'a'.repeat(17) } });
    expect(screen.getByText('17 of 20 characters')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'a'.repeat(25) } });
    await press('Continue');
    expect(screen.getByText('Please keep your answer to 20 characters or fewer.')).toBeTruthy();
    fireEvent.change(box, { target: { value: '  I ate when I could. ' } });
    await press('Continue');
    expect(onFinish).toHaveBeenCalledWith({ decided: 'I ate when I could.' });
  });
});

describe('pages', () => {
  it('checks each page, goes back and forth, and sends every answer at the end', async () => {
    const questions = [byId('colour'), byId('decided')];
    const { onFinish } = form(questions);
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
    expect(screen.queryByLabelText(/How did you decide/)).toBeNull();
    fireEvent.click(screen.getByLabelText('Blue'));
    await press('Next');
    // The new page starts at its heading, for screen readers; Back comes before Next.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: 'Page 2 of 2' }));
    const buttons = screen.getAllByRole('button').map((b) => b.textContent);
    expect(buttons.indexOf('Back')).toBeLessThan(buttons.indexOf('Continue'));
    await press('Back');
    expect((screen.getByLabelText('Blue') as HTMLInputElement).checked).toBe(true);
    await press('Next');
    fireEvent.change(screen.getByLabelText(/How did you decide/), { target: { value: 'Ate oranges.' } });
    await press('Continue');
    expect(onFinish).toHaveBeenCalledWith({ colour: 'blue', decided: 'Ate oranges.' });
  });

  it('keeps answers and the page as a draft, so a refresh finds them', async () => {
    const questions = [byId('colour'), byId('decided')];
    const first = form(questions);
    fireEvent.click(screen.getByLabelText('Purple'));
    await press('Next');
    expect(loadDraft('s-1', 'pre')).toMatchObject({ page: 1, values: { colour: 'purple' } });
    first.unmount();

    form(questions);
    expect(screen.getByText('Page 2 of 2')).toBeTruthy();
    await press('Back');
    expect((screen.getByLabelText('Purple') as HTMLInputElement).checked).toBe(true);
  });

  it('shows the server’s problems next to their questions and goes to their page', async () => {
    const problems: AnswerProblem[] = [
      { id: 'colour', message: 'Please choose one of the options.' },
      { id: '', message: 'Some answers need a change.' },
    ];
    const onFinish = vi.fn(async (): Promise<SubmitResult> => ({ ok: false, problems }));
    form([byId('colour'), byId('decided')], onFinish);
    fireEvent.click(screen.getByLabelText('Blue'));
    await press('Next');
    fireEvent.change(screen.getByLabelText(/How did you decide/), { target: { value: 'Something.' } });
    await press('Continue');
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
    expect(within(group('Which colour')).getByText('Please choose one of the options.')).toBeTruthy();
    expect(screen.getByText('Some answers need a change.')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('One answer needs a change.');
  });

  it('sends each page before the last as it is done, and shows the next once it has gone', async () => {
    let answer: (result: SubmitResult) => void = () => {};
    const onPage = vi.fn((_answers: Answers, _page: number) => new Promise<SubmitResult>((resolve) => (answer = resolve)));
    const onFinish = vi.fn(async (_answers: Answers): Promise<SubmitResult> => ({ ok: true }));
    render(<QuestionsForm sessionId="s-1" stepKey="pre" questions={[byId('colour'), byId('decided')]} saved={null} finishLabel="Continue" onFinish={onFinish} onPage={onPage} />);
    fireEvent.click(screen.getByLabelText('Blue'));
    await press('Next');
    expect(onPage).toHaveBeenCalledWith({ colour: 'blue' }, byId('colour').page);
    // Still on the page, waiting, while it is on its way.
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => answer({ ok: true }));
    expect(screen.getByText('Page 2 of 2')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/How did you decide/), { target: { value: 'Ate oranges.' } });
    await press('Continue');
    expect(onPage).toHaveBeenCalledTimes(1);
    expect(onFinish).toHaveBeenCalledWith({ colour: 'blue', decided: 'Ate oranges.' });
  });

  it('stays on a page the server did not take, with its problems', async () => {
    const onPage = vi.fn(async (): Promise<SubmitResult> => ({ ok: false, problems: [{ id: 'colour', message: 'Please choose one of the options.' }] }));
    render(<QuestionsForm sessionId="s-1" stepKey="pre" questions={[byId('colour'), byId('decided')]} saved={null} finishLabel="Continue" onFinish={vi.fn()} onPage={onPage} />);
    fireEvent.click(screen.getByLabelText('Blue'));
    await press('Next');
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
    expect(within(group('Which colour')).getByText('Please choose one of the options.')).toBeTruthy();
  });

  it('moves focus to the first answer that needs a change', async () => {
    form([byId('colour'), byId('age')].map((q) => ({ ...q, page: 1 }) as PublicQuestion));
    fireEvent.click(screen.getByLabelText('Blue'));
    await press('Continue');
    expect(document.activeElement).toBe(screen.getByLabelText('How old are you?'));
  });
});
