// The real participant flow against the in-browser mock server (dev/screens-mock-server.ts), to
// click through every step without a game server: /dev/screens-flow.html?study=pilot-prolific.
// Sessions live in this tab's sessionStorage, so a refresh resumes like the real thing. The queue
// fills up by itself; the small panel at the bottom ends the game or cuts the connection.
import '../src/app/styles.js';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Flow } from '../src/app/Flow.js';
import type { QueueConnector } from '../src/net/queue.js';
import { SessionController } from '../src/session/controller.js';
import { readDevice } from '../src/session/device.js';
import { lastShownBeforeLoad, markShown, tabId } from '../src/session/storage.js';
import { FIXTURES, fixtureConfig, type FixtureStudy } from './screens-fixtures.js';
import { MockServer, type MockSession } from './screens-mock-server.js';

const params = new URLSearchParams(location.search);
const study = (params.get('study') ?? 'pilot-prolific') as FixtureStudy;
const config = fixtureConfig(study);
const fixture = FIXTURES[study];
const SAVED = `river:mock-flow:${study}`;
const LINK = study === 'lab' ? '' : `?${config.platform.idParams.map((p) => `${p}=${'a1b2c3d4e5f6a7b8c9d0e1f2'}`).join('&')}`;

const server = new MockServer({
  config,
  finishes: fixture.finishes,
  noGroup: fixture.noGroup,
  quizFeedback: fixture.quizFeedback[Object.keys(fixture.conditions)[0]!]!,
  failingQuizTries: Number(params.get('failQuiz') ?? 1),
});
for (const session of JSON.parse(sessionStorage.getItem(SAVED) ?? '[]') as MockSession[]) server.sessions.set(session.token, session);
const save = () => sessionStorage.setItem(SAVED, JSON.stringify([...server.sessions.values()]));
for (const method of ['create', 'get', 'submit'] as const) {
  const call = server[method].bind(server) as (...args: unknown[]) => Promise<unknown>;
  (server as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const result = await call(...args);
    save();
    return result;
  };
}

/** A queue that fills by one player every few seconds, runs a ready check, and seats or misses. */
const autoQueue: QueueConnector = (options, handlers) => {
  const { needed, readySeconds } = { needed: config.waiting.groupSize, readySeconds: config.waiting.readySeconds };
  let here = 1;
  let waited = 0;
  let checkLeft = 0;
  let pressed = false;
  const status = (state: 'waiting' | 'checking' | 'away') =>
    handlers.onStatus({ here, needed, smallest: config.waiting.groupMin, waitedSeconds: waited, maxWaitSeconds: config.waiting.maxWaitSeconds, state });
  setTimeout(() => {
    handlers.onConnection('open');
    status('waiting');
  }, 400);
  const timer = setInterval(() => {
    waited += 1;
    if (checkLeft > 0) {
      checkLeft -= 1;
      if (checkLeft === 0 && !pressed) {
        handlers.onMissed();
        status('away');
      }
      return;
    }
    if (waited % 3 === 0 && here < needed) here += 1;
    status('waiting');
    if (here === needed) {
      checkLeft = readySeconds;
      pressed = false;
      status('checking');
      handlers.onReadyCheck({ secondsLeft: readySeconds, players: needed, confirmed: needed - 1, youConfirmed: false });
    }
  }, 1000);
  return {
    send(message) {
      if (message === 'ready') {
        pressed = true;
        setTimeout(() => {
          clearInterval(timer);
          handlers.onSeated(server.seat(options.token));
          save();
        }, 800);
      } else if (message === 'back') {
        here = 1;
        status('waiting');
      } else {
        clearInterval(timer);
        server.release(options.token, 'left');
        save();
        handlers.onReleased('no_group');
      }
      return true;
    },
    close() {
      clearInterval(timer);
    },
  };
};

function MockFlow() {
  const [controller] = useState(
    () =>
      new SessionController({
        studyId: study,
        query: location.search.includes('participant=') ? `?${new URLSearchParams(location.search).toString()}` : LINK,
        tab: tabId(),
        api: server,
        device: readDevice,
        replaceQuery: (query) => history.replaceState(null, '', `${location.pathname}?study=${study}&${query.slice(1)}`),
        now: () => Date.now(),
        lastShownAt: lastShownBeforeLoad(study),
      }),
  );
  useEffect(() => {
    void controller.start();
    const shown = () => markShown(study, Date.now());
    shown();
    const timer = setInterval(shown, 10_000);
    window.addEventListener('pagehide', shown);
    return () => {
      clearInterval(timer);
      window.removeEventListener('pagehide', shown);
    };
  }, [controller]);
  return (
    <>
      <Flow controller={controller} connectQueue={autoQueue} />
      <aside style={{ position: 'fixed', right: 12, bottom: 12, zIndex: 10, display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 14 }}>
        <button
          type="button"
          className="button"
          onClick={() => {
            const token = controller.auth?.token;
            if (!token) return;
            server.endGame(token);
            save();
            void controller.refresh();
          }}
        >
          Mock: end the game
        </button>
        <button type="button" className="button" onClick={() => server.failNext(MockServer.network(), MockServer.network(), MockServer.network())}>
          Mock: cut the connection
        </button>
        <button
          type="button"
          className="button"
          onClick={() => {
            sessionStorage.removeItem(SAVED);
            localStorage.clear();
            location.href = `${location.pathname}?study=${study}`;
          }}
        >
          Mock: start over
        </button>
      </aside>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MockFlow />
  </StrictMode>,
);
