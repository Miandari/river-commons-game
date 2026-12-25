// A study link: one session controller for this tab, talking to the real server.
import { useEffect, useState } from 'react';
import { httpSessionApi } from '../net/api.js';
import { joinQueue } from '../net/queue.js';
import { SessionController } from '../session/controller.js';
import { readDevice } from '../session/device.js';
import { lastShownBeforeLoad, markShown, onOpenedElsewhere, tabId } from '../session/storage.js';
import { sound } from '../sound/index.js';
import { OpeningScreen } from '../screens/StartScreens.js';
import { Flow } from './Flow.js';

/** How often this tab notes that it is showing the study, so a refresh can tell how long it was away. */
const SHOWN_EVERY_MS = 10_000;

export function StudyApp({ studyId }: { studyId: string }) {
  const [controller, setController] = useState<SessionController | null>(null);

  useEffect(() => {
    const created = new SessionController({
      studyId,
      query: window.location.search,
      tab: tabId(),
      api: httpSessionApi(),
      device: readDevice,
      replaceQuery: (query) => window.history.replaceState(window.history.state, '', `${window.location.pathname}${query}`),
      now: () => Date.now(),
      lastShownAt: lastShownBeforeLoad(studyId),
    });
    setController(created);
    void created.start();
    const shown = () => markShown(studyId, Date.now());
    shown();
    const shownTimer = setInterval(shown, SHOWN_EVERY_MS);
    // Back online: try at once instead of waiting out the pause.
    const online = () => created.retryNow();
    // Browsers play sound only after a gesture on the page, so the ready chime needs one early.
    const unlock = () => sound.unlock();
    // Opened again in another tab? This one says so when it is looked at again, not only on its next press.
    const visible = () => {
      if (document.visibilityState === 'visible') void created.checkTakeover();
    };
    const stopOpened = onOpenedElsewhere(studyId, () => void created.checkTakeover());
    window.addEventListener('online', online);
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
    window.addEventListener('pagehide', shown);
    document.addEventListener('visibilitychange', visible);
    return () => {
      created.dispose();
      clearInterval(shownTimer);
      stopOpened();
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pagehide', shown);
      window.removeEventListener('online', online);
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
  }, [studyId]);

  if (!controller) return <OpeningScreen />;
  return <Flow controller={controller} connectQueue={joinQueue} />;
}
