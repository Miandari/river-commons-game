// Fixtures and fakes the client tests share.
import type { PublicStudyConfig } from '@river/shared';
import { MockServer } from '../dev/screens-mock-server.js';
import { FIXTURES, fixtureConfig, type FixtureStudy } from '../dev/screens-fixtures.js';
import { SessionController, type ControllerDeps } from '../src/session/controller.js';

export const PROLIFIC_QUERY = '?PROLIFIC_PID=5f8a1c2e9b3d4a6f7e8c9d0a&STUDY_ID=6a1b2c3d4e5f6a7b8c9d0e1f&SESSION_ID=7b2c3d4e5f6a7b8c9d0e1f2a';

export const DESKTOP = { width: 1280, height: 800, mobile: false, pointer: 'fine' } as const;

export function mockServer(study: FixtureStudy = 'pilot-prolific', options: { failingQuizTries?: number; config?: PublicStudyConfig } = {}): MockServer {
  const fixture = FIXTURES[study];
  const conditionId = Object.keys(fixture.conditions)[0]!;
  return new MockServer({
    config: options.config ?? fixtureConfig(study),
    finishes: fixture.finishes,
    noGroup: fixture.noGroup,
    quizFeedback: fixture.quizFeedback[conditionId]!,
    failingQuizTries: options.failingQuizTries ?? 0,
  });
}

export function controllerFor(api: MockServer, change: Partial<ControllerDeps> = {}): SessionController {
  return new SessionController({
    studyId: 'pilot-prolific',
    query: PROLIFIC_QUERY,
    tab: 'tab-1',
    api,
    device: () => ({ ...DESKTOP }),
    replaceQuery: () => {},
    now: () => Date.now(),
    lastShownAt: null,
    ...change,
  });
}

/** The current step, or the screen's name when it is not a step. */
export function where(controller: SessionController): string {
  const { screen } = controller.getState();
  return screen.name === 'step' ? screen.session.step : screen.name;
}
