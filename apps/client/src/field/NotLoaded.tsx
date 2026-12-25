// What a part of the page says when its code could not be loaded, even after trying again: plainly
// that, and a way to reload (the session is on the server, so nothing is lost).
import { Button } from '../ui/Button.js';

export const NOT_LOADED_WORDS = 'This part of the page could not be loaded. Nothing you have done is lost.';

/** `primary` when Reload is the one thing to do here; inside a page with its own main button, outlined. */
export function NotLoadedMessage({ primary = true }: { primary?: boolean }) {
  return (
    <div className="rc-not-loaded" role="alert">
      <p>{NOT_LOADED_WORDS}</p>
      <Button kind={primary ? 'primary' : 'secondary'} onClick={() => window.location.reload()}>
        Reload the page
      </Button>
    </div>
  );
}
