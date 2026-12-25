// Whether the participant can see and use the game: the tab is shown and the window has focus.
import { useEffect, useState } from 'react';

export interface Attention {
  /** The tab is hidden (another tab, a minimised window). */
  hidden: boolean;
  /** The window does not have the keyboard focus. */
  blurred: boolean;
}

function read(): Attention {
  if (typeof document === 'undefined') return { hidden: false, blurred: false };
  return { hidden: document.hidden, blurred: !document.hasFocus() };
}

export function useAttention(): Attention {
  const [attention, setAttention] = useState(read);
  useEffect(() => {
    const update = () =>
      setAttention((before) => {
        const now = read();
        return now.hidden === before.hidden && now.blurred === before.blurred ? before : now;
      });
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return attention;
}
