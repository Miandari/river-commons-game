// Where the data goes besides this server's database: game bundles, uploads to the bucket and
// backups, and the server itself.
import type { AdminOverview } from '@river/shared';
import { Facts, type Fact } from '../common/Facts.js';
import { ago, bytes, count, timeOf } from '../format.js';

export function StorageFacts({ overview }: { overview: AdminOverview }) {
  const { storage, serverTime } = overview;
  const { uploads, backups } = storage;
  const facts: Fact[] = [
    ['Server', `${overview.accepting ? 'Taking participants' : 'Shutting down'}. Code version ${overview.codeVersion}.`],
    ['Game bundles', `${count(storage.archivedGames)} written on this server.`],
    ['Bucket', storage.bucket ?? 'None. Bundles and backups stay on this server only.'],
  ];
  if (storage.bucket) {
    const parts = [`${count(uploads.done)} done`, `${count(uploads.pending)} waiting`];
    if (uploads.failing) parts.push(`${count(uploads.failing)} failing`);
    if (uploads.missing) parts.push(`${count(uploads.missing)} files gone before upload`);
    facts.push(['Uploads', `${parts.join(', ')}.${uploads.lastError ? ` Last error: ${uploads.lastError}` : ''}`]);
  }
  facts.push([
    'Backups',
    backups.everyMinutes === 0
      ? 'Off.'
      : `Every ${backups.everyMinutes} minutes, ${count(backups.count)} kept. ${
          backups.latest ? `The latest at ${timeOf(backups.latest.at, serverTime)} (${ago(backups.latest.at, serverTime)}, ${bytes(backups.latest.bytes)}).` : 'None taken yet.'
        }`,
  ]);
  return (
    <section className="admin-section" aria-labelledby="admin-storage-title">
      <h2 id="admin-storage-title">Server and storage</h2>
      <Facts facts={facts} />
    </section>
  );
}
