// The admin API as a researcher's script would call it, and the export unpacked for checking.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { test } from '@playwright/test';
import { ADMIN_TOKEN } from './paths.js';
import type { E2EServer } from './server.js';

export async function adminFetch(server: E2EServer, path: string, init: RequestInit = {}, token = ADMIN_TOKEN): Promise<Response> {
  return fetch(`${server.url}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...init.headers } });
}

export async function adminJson<T>(server: E2EServer, path: string, init: RequestInit = {}): Promise<T> {
  const response = await adminFetch(server, path, init);
  if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

export async function pauseStudy(server: E2EServer, studyId: string): Promise<void> {
  await adminJson(server, `/api/admin/studies/${studyId}/pause`, { method: 'POST' });
}

export async function resumeStudy(server: E2EServer, studyId: string): Promise<void> {
  await adminJson(server, `/api/admin/studies/${studyId}/resume`, { method: 'POST' });
}

/**
 * Unpacks a .tar.gz export into a new folder in the test's output folder (kept with the test's
 * other results) and returns the folder.
 */
export function unpackExport(archive: Buffer | string): string {
  const parent = test.info().outputPath('exports');
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'export-'));
  const file = typeof archive === 'string' ? archive : join(dir, 'export.tar.gz');
  if (typeof archive !== 'string') writeFileSync(file, archive);
  const into = join(dir, 'files');
  mkdirSync(into, { recursive: true });
  execFileSync('tar', ['-xzf', file, '-C', into]);
  return into;
}

/** Downloads the study's export from the admin API and unpacks it. */
export async function downloadExport(server: E2EServer, studyId: string, withPrivate: boolean): Promise<string> {
  const response = await adminFetch(server, `/api/admin/studies/${studyId}/export${withPrivate ? '?private=true' : ''}`);
  if (!response.ok) throw new Error(`export of ${studyId}: ${response.status} ${await response.text()}`);
  return unpackExport(Buffer.from(await response.arrayBuffer()));
}

/** Every file under `dir`, as paths relative to it, sorted. An export may sit in one folder of its own. */
export function filesIn(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else out.push(relative(dir, path));
    }
  };
  walk(dir);
  return out.sort();
}

/** The folder that holds export.json (the archive may wrap the export in a folder). */
export function exportRoot(dir: string): string {
  const json = filesIn(dir).find((f) => f === 'export.json' || f.endsWith('/export.json'));
  if (!json) throw new Error(`No export.json in ${dir}: ${filesIn(dir).join(', ')}`);
  return join(dir, json.slice(0, -'export.json'.length));
}

/** A CSV file as rows of strings (plain or .gz; simple quoting is enough for these files). */
export function readCsv(file: string, header = true): Array<Record<string, string>> | string[][] {
  const raw = readFileSync(file);
  const text = (file.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8');
  const rows = parseCsv(text);
  if (!header) return rows;
  const [names, ...rest] = rows;
  return rest.map((row) => Object.fromEntries(names!.map((name, i) => [name, row[i] ?? ''])));
}

export function csvRecords(file: string): Array<Record<string, string>> {
  return readCsv(file, true) as Array<Record<string, string>>;
}

export function csvRows(file: string): string[][] {
  return readCsv(file, false) as string[][];
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
