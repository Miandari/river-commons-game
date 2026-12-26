// Where this run's server and output folders are (set by playwright.config.ts), and study links.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const PORT = process.env.A11Y_PORT ?? '2660';
export const BASE = `http://localhost:${PORT}`;
/** The play site's server (playwright.config.ts). */
export const PLAY_BASE = `http://localhost:${process.env.A11Y_PLAY_PORT ?? '2697'}`;
export const ADMIN_TOKEN = 'a11y-admin-token-0123456789';
export const OUT = process.env.A11Y_OUT ?? join(process.cwd(), 'a11y-out');
export const CONFIG_DIR = process.env.A11Y_CONFIG_DIR ?? join(process.cwd(), 'config');

/** A folder under OUT for one test's screenshots and findings. */
export function outDir(...parts: string[]): string {
  const dir = join(OUT, ...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';
export function randomId(length = 24): string {
  return Array.from({ length }, () => ALNUM[Math.floor(Math.random() * ALNUM.length)]).join('');
}

export interface ProlificIds {
  pid: string;
  studyId: string;
  sessionId: string;
}

export function newIds(): ProlificIds {
  return { pid: randomId(), studyId: randomId(), sessionId: randomId() };
}

/** A Prolific study link with made-up ids (24 letters or digits each). */
export function prolificLink(study: string, ids: ProlificIds = newIds()): string {
  const query = new URLSearchParams({ PROLIFIC_PID: ids.pid, STUDY_ID: ids.studyId, SESSION_ID: ids.sessionId });
  return `${BASE}/s/${study}?${query}`;
}

export async function admin(method: 'GET' | 'POST', path: string, base = BASE): Promise<unknown> {
  const response = await fetch(`${base}/api/admin${path}`, { method, headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
  if (!response.ok) throw new Error(`admin ${method} ${path}: ${response.status} ${await response.text()}`);
  return response.json();
}
