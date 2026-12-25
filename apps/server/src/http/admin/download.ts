// The export download: the same files as `npm run export`, read from one snapshot of the
// database, written to a temporary folder and streamed back as one .tar.gz. The private files are
// in it only when asked for.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Response } from 'express';
import type { ServerDeps } from '../../deps.js';
import { exportStudy } from '../../export/index.js';
import { onSnapshot } from '../../export/snapshot.js';
import { entriesOf, writeTarGz } from '../../export/tar.js';

export async function sendExport(deps: ServerDeps, studyId: string, includePrivate: boolean, res: Response): Promise<void> {
  const temp = await mkdtemp(join(tmpdir(), 'river-export-'));
  try {
    await onSnapshot(deps.env.dbFile, (sqlite) => exportStudy(sqlite, studyId, temp, { includePrivate, now: deps.now }));
    const stamp = new Date(deps.now()).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    const name = `river-${studyId}-${stamp}${includePrivate ? '-private' : ''}`;
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.tar.gz"`);
    await writeTarGz(await entriesOf(temp, name), res);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
