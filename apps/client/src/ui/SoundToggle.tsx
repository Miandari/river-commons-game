// The sound switch at the top of the waiting screen: a small outlined pill whose words say what a
// press does. Hidden when the study has sound turned off.
import { useSyncExternalStore } from 'react';
import { sound } from '../sound/index.js';
import { Button } from './Button.js';

const subscribe = (listener: () => void) => sound.subscribe(listener);

export function SoundToggle() {
  const enabled = useSyncExternalStore(subscribe, () => sound.enabled);
  const muted = useSyncExternalStore(subscribe, () => sound.muted);
  if (!enabled) return null;
  return (
    <Button small onClick={() => sound.setMuted(!muted)}>
      {muted ? 'Turn sound on' : 'Turn sound off'}
    </Button>
  );
}
