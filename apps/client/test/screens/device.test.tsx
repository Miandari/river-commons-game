// The device screens: a phone or tablet is asked, calmly, to open the same link on a computer
// (and on Prolific, to return the study if that cannot be done); a narrow window goes on by itself
// once it is wide enough.
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fixtureConfig } from '../../dev/screens-fixtures.js';
import { Flow } from '../../src/app/Flow.js';
import { ZOOM_HINT, type DeviceInfo } from '@river/shared';
import { MockQueue } from '../../dev/screens-mock-server.js';
import { controllerFor, mockServer } from '../helpers.js';
import type { FixtureStudy } from '../../dev/screens-fixtures.js';

const PHONE: DeviceInfo = { width: 390, height: 800, mobile: true, pointer: 'coarse' };

async function open(study: FixtureStudy, device: () => DeviceInfo, query?: string) {
  const server = mockServer(study);
  const controller = controllerFor(server, { studyId: study, device, ...(query === undefined ? {} : { query }) });
  render(<Flow controller={controller} connectQueue={new MockQueue().connect} />);
  await act(() => controller.start());
  return { server, controller };
}

describe('on a phone', () => {
  it('asks for the same link on a computer, and on Prolific to return the study if that cannot be done', async () => {
    const { server } = await open('pilot-prolific', () => PHONE);
    expect(screen.getByRole('heading', { level: 1, name: 'Please use a computer' })).toBeTruthy();
    expect(screen.getByText('This study needs a computer with a keyboard.')).toBeTruthy();
    expect(screen.getByText('Please open the same link on a computer.')).toBeTruthy();
    expect(screen.getByText('If you cannot, please return the study on Prolific.')).toBeTruthy();
    // Nothing about the window: making it wider is no help on a phone.
    expect(screen.queryByText(/pixels wide/)).toBeNull();
    expect(server.session('token-1')).toMatchObject({ step: 'consent', outcome: null });
  });

  it('says that the computer goes on from where the session is, and has no Prolific line elsewhere', async () => {
    const { server } = await open('pilot-sona', () => PHONE, '?id=48213');
    expect(screen.getByRole('heading', { level: 1, name: 'Please use a computer' })).toBeTruthy();
    expect(screen.queryByText(/return the study/)).toBeNull();
    server.session('token-1')!.step = 'pre';
    const again = controllerFor(server, { studyId: 'pilot-sona', query: '?id=48213', device: () => PHONE, tab: 'tab-2' });
    render(<Flow controller={again} connectQueue={new MockQueue().connect} />);
    await act(() => again.start());
    expect(screen.getByText('Please open the same link on a computer. You will go on from where you are now.')).toBeTruthy();
  });
});

describe('in a narrow window', () => {
  it('asks for a wider window and goes on by itself once it is wide enough', async () => {
    let width = 700;
    await open('pilot-prolific', () => ({ width, height: 800, mobile: false, pointer: 'fine' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Please make the window wider' })).toBeTruthy();
    const needed = fixtureConfig('pilot-prolific').device.minWidth;
    expect(screen.getByText(`Your browser window is 700 pixels wide. The game needs at least ${needed}. ${ZOOM_HINT}`)).toBeTruthy();
    width = needed + 100;
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(screen.getByRole('heading', { level: 1, name: 'Consent to take part' })).toBeTruthy();
  });
});
