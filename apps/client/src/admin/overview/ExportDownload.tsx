// The two downloads of a study's export: the data, and the data with the private files (platform
// ids and the Prolific bonus list). Says how far a download has got, and can stop it. The play
// site's study has no platform, so nothing private: it has the data download only.
import { useEffect, useRef, useState } from 'react';
import { Button, TextButton } from '../../ui/Button.js';
import { useAdmin } from '../context.js';
import { bytes } from '../format.js';

type Download =
  | { kind: 'idle' }
  | { kind: 'running'; withPrivate: boolean; received: number }
  | { kind: 'saved'; name: string; size: number }
  | { kind: 'stopped' }
  | { kind: 'failed'; message: string };

export function ExportDownload({ studyId, hasPrivate = true }: { studyId: string; hasPrivate?: boolean }) {
  const { api, deps, signOut } = useAdmin();
  const [download, setDownload] = useState<Download>({ kind: 'idle' });
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const start = async (withPrivate: boolean) => {
    const stopper = new AbortController();
    controller.current = stopper;
    setDownload({ kind: 'running', withPrivate, received: 0 });
    try {
      const result = await api.exportStudy(studyId, {
        private: withPrivate,
        signal: stopper.signal,
        onBytes: (received) => setDownload({ kind: 'running', withPrivate, received }),
      });
      if (result.ok) {
        deps.save(result.value.blob, result.value.name);
        setDownload({ kind: 'saved', name: result.value.name, size: result.value.blob.size });
      } else if (result.kind === 'auth') {
        signOut(result.message);
      } else {
        setDownload({ kind: 'failed', message: result.message });
      }
    } catch {
      if (stopper.signal.aborted) setDownload({ kind: 'stopped' });
      else setDownload({ kind: 'failed', message: 'The browser could not finish the download.' });
    } finally {
      if (controller.current === stopper) controller.current = null;
    }
  };

  const running = download.kind === 'running';
  return (
    <div className="admin-export">
      <div className="admin-buttons">
        <Button small disabled={running} onClick={() => void start(false)}>
          Download data
        </Button>
        {hasPrivate && (
          <Button small disabled={running} onClick={() => void start(true)}>
            Download with private files
          </Button>
        )}
      </div>
      <p className="admin-export-status" role="status">
        <ExportWords download={download} hasPrivate={hasPrivate} />
        {running && (
          <>
            {' '}
            <TextButton onClick={() => controller.current?.abort()}>Stop</TextButton>
          </>
        )}
      </p>
    </div>
  );
}

function ExportWords({ download, hasPrivate }: { download: Download; hasPrivate: boolean }) {
  switch (download.kind) {
    case 'idle':
      return hasPrivate ? <>The private files hold the platform ids and the bonus list.</> : null;
    case 'running': {
      const which = download.withPrivate ? 'The export with private files' : 'The export';
      return <>{download.received === 0 ? `${which} is being prepared.` : `${which} is downloading, ${bytes(download.received)} so far.`}</>;
    }
    case 'saved':
      return <>{`Saved ${download.name} (${bytes(download.size)}) to your downloads.`}</>;
    case 'stopped':
      return <>The download was stopped. Nothing was saved.</>;
    case 'failed':
      return <>{`The export did not download. ${download.message}`}</>;
  }
}
