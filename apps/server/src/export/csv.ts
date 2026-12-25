// CSV files for researchers: RFC 4180 quoting, one way of writing each kind of value, and a writer
// that streams rows to a plain or gzipped file with backpressure.
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import type { Writable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

export type Cell = string | number | boolean | null | undefined;

/** Digits kept after the point: positions to 0.1 mm of a 56-unit field, times to the millisecond. */
const POSITION_DIGITS = 4;
const TIME_DIGITS = 3;

/** A number with at most `digits` decimals, without trailing zeros or exponents. '' for null. */
export function decimal(value: number | null | undefined, digits: number): string {
  if (value === null || value === undefined) return '';
  const rounded = Number(value.toFixed(digits));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

export const position = (value: number | null | undefined): string => decimal(value, POSITION_DIGITS);
export const seconds = (value: number | null | undefined): string => decimal(value, TIME_DIGITS);

/** A server time as ISO 8601 in UTC, '' for null. */
export function isoTime(ms: number | null | undefined): string {
  return ms === null || ms === undefined ? '' : new Date(ms).toISOString();
}

/** True and False, as pandas writes and reads them (and R reads them). */
function cellText(value: Cell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  return String(value);
}

export function csvLine(values: readonly Cell[]): string {
  return values.map((v) => quote(cellText(v))).join(',') + '\n';
}

function quote(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const CHUNK = 64 * 1024;

/**
 * Writes one CSV file, header first. Rows are gathered into chunks and handed to the file stream
 * with backpressure, so a file of millions of rows uses little memory.
 */
export class CsvWriter {
  private buffer: string;
  private rowCount = 0;

  private constructor(
    private readonly sink: Writable,
    /** Settles when the file is complete on disk, or fails with the first write error. */
    private readonly done: Promise<void>,
    readonly columns: readonly string[],
  ) {
    // Seen by close() or by a waiting row(); this keeps an early failure from going unhandled.
    done.catch(() => {});
    this.buffer = csvLine(columns);
  }

  /** A file ending in .gz is gzipped. */
  static open(path: string, columns: readonly string[]): CsvWriter {
    const file = createWriteStream(path);
    if (!path.endsWith('.gz')) return new CsvWriter(file, finished(file), columns);
    const gzip = createGzip();
    return new CsvWriter(gzip, pipeline(gzip, file), columns);
  }

  async row(values: readonly Cell[]): Promise<void> {
    if (values.length !== this.columns.length) {
      throw new Error(`A row has ${values.length} values but the file has ${this.columns.length} columns.`);
    }
    this.buffer += csvLine(values);
    this.rowCount += 1;
    if (this.buffer.length >= CHUNK) await this.drain();
  }

  get rows(): number {
    return this.rowCount;
  }

  /** Writes what is left and waits until the file is complete on disk. */
  async close(): Promise<void> {
    await this.drain();
    this.sink.end();
    await this.done;
  }

  private async drain(): Promise<void> {
    const chunk = this.buffer;
    this.buffer = '';
    if (chunk && !this.sink.write(chunk)) await Promise.race([once(this.sink, 'drain'), this.done]);
  }
}

/** Writes a whole small CSV file at once. Returns the number of rows. */
export async function writeCsv(path: string, columns: readonly string[], rows: Iterable<readonly Cell[]>): Promise<number> {
  return writePages(path, columns, onePage(rows), (row) => row);
}

async function* onePage<T>(rows: Iterable<T>): AsyncGenerator<T[]> {
  yield [...rows];
}

/** Writes a file from pages of rows. The file is closed whether or not a page fails. */
export async function writePages<T>(
  path: string,
  columns: readonly string[],
  pages: AsyncIterable<readonly T[]>,
  cells: (row: T) => readonly Cell[],
): Promise<number> {
  const writer = CsvWriter.open(path, columns);
  try {
    for await (const page of pages) for (const row of page) await writer.row(cells(row));
  } catch (error) {
    await writer.close().catch(() => {});
    throw error;
  }
  await writer.close();
  return writer.rows;
}
