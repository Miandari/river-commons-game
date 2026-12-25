// A small tar writer (POSIX ustar) for the export download: a folder streamed as one .tar.gz.
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join, posix, relative, sep } from 'node:path';
import { Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

const BLOCK = 512;

export interface TarEntry {
  /** The path inside the archive, with / between folders. */
  name: string;
  /** The file on disk; absent for a folder. */
  file?: string;
  size: number;
  mtime: number;
}

/** Every folder and file under `dir`, inside a top folder `root`: each folder before what it holds, in name order. */
export async function entriesOf(dir: string, root: string): Promise<TarEntry[]> {
  const entries: TarEntry[] = [];
  const walk = async (folder: string) => {
    const info = await stat(folder);
    const inside = relative(dir, folder).split(sep).filter(Boolean);
    entries.push({ name: posix.join(root, ...inside) + '/', size: 0, mtime: info.mtimeMs });
    const children = (await readdir(folder, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const child of children) {
      const path = join(folder, child.name);
      if (child.isDirectory()) await walk(path);
      else if (child.isFile()) {
        const file = await stat(path);
        entries.push({ name: posix.join(root, ...inside, child.name), file: path, size: file.size, mtime: file.mtimeMs });
      }
    }
  };
  await walk(dir);
  return entries;
}

/** Streams the entries as a gzipped tar to `out`; resolves when all is written. */
export async function writeTarGz(entries: readonly TarEntry[], out: Writable): Promise<void> {
  await pipeline(Readable.from(tarChunks(entries)), createGzip(), out);
}

async function* tarChunks(entries: readonly TarEntry[]): AsyncGenerator<Buffer> {
  for (const entry of entries) {
    yield header(entry);
    if (!entry.file) continue;
    let written = 0;
    for await (const chunk of createReadStream(entry.file)) {
      written += (chunk as Buffer).length;
      yield chunk as Buffer;
    }
    if (written !== entry.size) throw new Error(`${entry.file} changed while it was being packed.`);
    const pad = (BLOCK - (entry.size % BLOCK)) % BLOCK;
    if (pad) yield Buffer.alloc(pad);
  }
  // Two empty blocks end the archive.
  yield Buffer.alloc(2 * BLOCK);
}

/** One ustar header block. Names longer than 100 bytes are split into prefix and name at a /. */
function header(entry: TarEntry): Buffer {
  const block = Buffer.alloc(BLOCK);
  const folder = entry.file === undefined;
  const [prefix, name] = splitName(entry.name);
  block.write(name, 0, 100, 'utf8');
  octal(block, folder ? 0o755 : 0o644, 100, 8);
  octal(block, 0, 108, 8);
  octal(block, 0, 116, 8);
  octal(block, folder ? 0 : entry.size, 124, 12);
  octal(block, Math.floor(entry.mtime / 1000), 136, 12);
  block.write(folder ? '5' : '0', 156, 1, 'ascii');
  block.write('ustar\u000000', 257, 8, 'ascii');
  block.write(prefix, 345, 155, 'utf8');
  // The checksum is the sum of every byte, counting its own field as eight spaces.
  block.fill(' ', 148, 156);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(sum.toString(8).padStart(6, '0') + '\u0000 ', 148, 8, 'ascii');
  return block;
}

function splitName(path: string): [string, string] {
  if (Buffer.byteLength(path) <= 100) return ['', path];
  // A folder's trailing / stays with the name part.
  const cut = path.lastIndexOf('/', path.endsWith('/') ? path.length - 2 : path.length - 1);
  const prefix = path.slice(0, cut);
  const name = path.slice(cut + 1);
  if (cut <= 0 || Buffer.byteLength(prefix) > 155 || Buffer.byteLength(name) > 100) throw new Error(`The path ${path} is too long for a tar file.`);
  return [prefix, name];
}

function octal(block: Buffer, value: number, offset: number, length: number): void {
  block.write(value.toString(8).padStart(length - 1, '0') + '\u0000', offset, length, 'ascii');
}
