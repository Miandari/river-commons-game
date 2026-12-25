// What the browser says about itself, for the device check (SPEC 11: the game needs a desktop).
import type { DeviceInfo } from '@river/shared';

interface UserAgentData {
  mobile?: boolean;
}

export function readDevice(): DeviceInfo {
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    mobile: isMobile(),
    pointer: mainPointer(),
  };
}

function isMobile(): boolean {
  const hint = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData?.mobile;
  if (typeof hint === 'boolean') return hint;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

function mainPointer(): DeviceInfo['pointer'] {
  if (typeof window.matchMedia !== 'function') return 'fine';
  if (window.matchMedia('(pointer: fine)').matches) return 'fine';
  if (window.matchMedia('(pointer: coarse)').matches) return 'coarse';
  return 'none';
}
