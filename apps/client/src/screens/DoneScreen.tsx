// The end of the study: what happened, the completion code (large, with a copy button) and the
// button back to the platform. Nothing redirects by itself, so nothing is hidden or rushed.
import { useRef, useState } from 'react';
import type { Finish } from '@river/shared';
import { Button, ButtonLink } from '../ui/Button.js';
import { Page, Title } from '../ui/Page.js';
import type { StepSession } from './types.js';

/** The server's words for how the session ended (also why a no_group session ended), as they are. */
export function DoneScreen({ session }: { session: StepSession<'done'> }) {
  const { config, finish } = session;
  return (
    <Page steps={config.steps} step="done">
      <FinishView finish={finish} />
    </Page>
  );
}

export function FinishView({ finish }: { finish: Finish }) {
  // The code has its own box, so the sentence that spells it out would only repeat it.
  const lines = finish.code ? finish.lines.filter((line) => !line.includes(finish.code!)) : finish.lines;
  return (
    <>
      <Title>{finish.title}</Title>
      <div className="screen-body">
        {lines.map((line) => (
          <p key={line} className="lead">
            {line}
          </p>
        ))}
      </div>
      {finish.code && <CodeBox code={finish.code} />}
      {finish.redirect && finish.button && (
        <div className="actions">
          <ButtonLink kind="primary" href={finish.redirect}>
            {finish.button}
          </ButtonLink>
        </div>
      )}
    </>
  );
}

type CopyState = 'idle' | 'copied' | 'failed';

function CodeBox({ code }: { code: string }) {
  const [state, setState] = useState<CopyState>('idle');
  const codeRef = useRef<HTMLElement>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setState('copied');
    } catch {
      // Without clipboard access, select the code so the participant can copy it themselves.
      const node = codeRef.current;
      const selection = window.getSelection();
      if (node && selection) {
        const range = document.createRange();
        range.selectNodeContents(node);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      setState('failed');
    }
  };

  return (
    <div className="code-box">
      <div>
        <span className="code-label">Your completion code</span>
        <strong ref={codeRef} className="code">
          {code}
        </strong>
      </div>
      <div>
        <Button onClick={() => void copy()}>{state === 'copied' ? 'Copied' : 'Copy code'}</Button>
        <p role="status" className={state === 'failed' ? 'small quiet' : 'visually-hidden'}>
          {state === 'copied' ? 'The code is copied.' : state === 'failed' ? 'The code could not be copied. It is selected, so you can copy it yourself.' : ''}
        </p>
      </div>
    </div>
  );
}
