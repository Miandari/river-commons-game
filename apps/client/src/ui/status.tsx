// What every flow page shows above its content besides the dots: whether the server can be reached
// right now, and one short line about what just happened.
import { createContext, useContext, useEffect, useState } from 'react';
import { TextButton } from './Button.js';

export interface FlowStatus {
  reconnecting: { attempt: number; nextTryAt: number } | null;
  notice: string | null;
  retryNow(): void;
}

const quiet: FlowStatus = { reconnecting: null, notice: null, retryNow: () => {} };

export const FlowStatusContext = createContext<FlowStatus>(quiet);

export function useFlowStatus(): FlowStatus {
  return useContext(FlowStatusContext);
}

/**
 * "The server cannot be reached" with the seconds to the next try and a way to try now. The live
 * region holds only the steady sentence, so screen readers are not told every second.
 */
export function ConnectionBanner() {
  const { reconnecting, retryNow } = useFlowStatus();
  const now = useTicking(reconnecting !== null);
  return (
    <div className={reconnecting ? 'banner' : undefined}>
      <p role="status" className={reconnecting ? undefined : 'visually-hidden'}>
        {reconnecting ? 'The server cannot be reached right now. Nothing you have done is lost.' : ''}
      </p>
      {reconnecting && (
        <>
          <span className="seconds">{waitWords(reconnecting.nextTryAt - now)}</span>
          <TextButton onClick={retryNow}>Try now</TextButton>
        </>
      )}
    </div>
  );
}

export function NoticeLine() {
  const { notice } = useFlowStatus();
  return (
    <p role="status" className={notice ? 'notice' : 'visually-hidden'}>
      {notice ?? ''}
    </p>
  );
}

function waitWords(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds <= 0) return 'Trying again now.';
  return `Trying again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`;
}

function useTicking(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}
