// The play site's page (play.html): one controller for this tab, talking to the real server.
import { useEffect, useState } from 'react';
import { joinLobby } from '../net/lobby.js';
import { readDevice } from '../session/device.js';
import { markOpened, onOpenedElsewhere, tabId } from '../session/storage.js';
import { sound } from '../sound/index.js';
import { httpPlayApi } from './api.js';
import { PlayController } from './controller.js';
import { PlayFlow } from './PlayFlow.js';
import { Opening } from './screens/Status.js';
import { playStorage } from './storage.js';

/** Tabs of one browser tell each other that one of them opened the play site (session/storage.ts). */
const OPENED_KEY = 'play';

export function PlayApp() {
  const [controller, setController] = useState<PlayController | null>(null);

  useEffect(() => {
    const created = new PlayController({
      api: httpPlayApi(),
      connectLobby: joinLobby,
      tab: tabId(),
      device: readDevice,
      storage: playStorage,
      path: window.location.pathname,
      reloaded: wasReloaded(),
      replaceUrl: (path) => window.history.replaceState(window.history.state, '', path),
      now: () => Date.now(),
    });
    setController(created);
    void created.start().then(() => markOpened(OPENED_KEY, tabId(), Date.now()));
    const online = () => created.retryNow();
    // Browsers play sound only after a gesture on the page, so the chime of a game starting needs one early.
    const unlock = () => sound.unlock();
    // Opened again in another tab? This one checks when it is looked at again, and takes the
    // visitor back by itself unless the other tab has a game or a lobby open. Never while another
    // tab or window is the one in use: that would take the visitor from under it.
    const lookedAt = () => {
      if (document.visibilityState === 'visible' && document.hasFocus()) void created.checkTakeover();
    };
    const stopOpened = onOpenedElsewhere(OPENED_KEY, lookedAt);
    window.addEventListener('focus', lookedAt);
    window.addEventListener('online', online);
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
    document.addEventListener('visibilitychange', lookedAt);
    return () => {
      created.dispose();
      stopOpened();
      window.removeEventListener('focus', lookedAt);
      document.removeEventListener('visibilitychange', lookedAt);
      window.removeEventListener('online', online);
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
  }, []);

  if (!controller) return <Opening />;
  return <PlayFlow controller={controller} />;
}

/** This page load is a reload of the same page (not the address opened again, a link or Back). */
function wasReloaded(): boolean {
  const entry = typeof performance.getEntriesByType === 'function' ? performance.getEntriesByType('navigation')[0] : undefined;
  return (entry as PerformanceNavigationTiming | undefined)?.type === 'reload';
}
