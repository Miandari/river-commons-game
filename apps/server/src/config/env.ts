// The server's environment (SPEC 9), checked with zod and turned into one typed object.
// Relative paths given in the environment are taken from the current folder; the defaults are
// folders of the repository (found by walking up to the package.json that lists the workspaces).
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';

export type NodeEnv = 'development' | 'production' | 'test';

/** Which site this server is: the research server (studies) or the public play site (docs/PLAY.md). */
export type SiteName = 'research' | 'play';

export interface Env {
  nodeEnv: NodeEnv;
  production: boolean;
  /** research (the default): the studies. play: the play site, from config/play/, with its own data. */
  site: SiteName;
  port: number;
  /** Absolute. Holds the database and the archive. */
  dataDir: string;
  /** The SQLite file in dataDir. */
  dbFile: string;
  adminToken: string;
  /** True when ADMIN_TOKEN was not set and a token was made for this run. */
  adminTokenGenerated: boolean;
  /** The address participants use, without a trailing slash, or null. */
  publicUrl: string | null;
  /** Absolute. Holds conditions/, maps/, studies/ and content/. */
  configDir: string;
  /** Absolute. The built client (index.html and assets/). */
  clientDir: string;
  gcsBucket: string | null;
  gcsPrefix: string;
  /** Minutes between database backups; 0 means no backups. */
  backupMinutes: number;
  /** How long a shutdown waits for running games to finish. */
  drainSeconds: number;
  /**
   * API requests each address may make in a minute (and at once, as a burst). Lab computers can
   * share one public address, so this is generous.
   */
  apiRatePerMinute: number;
  /**
   * Which proxies' X-Forwarded-For to believe, as Express's `trust proxy` setting: false (none,
   * use the socket's address), or a list of addresses, ranges and the names loopback, linklocal
   * and uniquelocal, or a number of hops.
   */
  trustProxy: false | string | number;
  /** How many backups to keep on disk (the newest). */
  backupKeep: number;
}

export type EnvResult = { ok: true; env: Env } | { ok: false; problems: string[] };

/** The name of the SQLite file in DATA_DIR. */
export const DB_FILE_NAME = 'river.sqlite';

/** API_RATE_PER_MINUTE when it is not set. */
export const DEFAULT_API_RATE_PER_MINUTE = 600;

/**
 * TRUST_PROXY when it is not set: proxies on this machine or a private network (Caddy in the
 * shipped compose file is the only thing that reaches the app).
 */
export const DEFAULT_TRUST_PROXY = 'loopback, linklocal, uniquelocal';

/** BACKUP_MINUTES on the research server when it is not set (the play site's is 0). */
export const DEFAULT_BACKUP_MINUTES = 30;

/** BACKUP_KEEP when it is not set. */
export const DEFAULT_BACKUP_KEEP = 48;

const ADMIN_TOKEN_MIN = 16;
/** What a bearer token may hold (RFC 6750); a token with other characters could never sign in. */
const ADMIN_TOKEN_CHARS = /^[A-Za-z0-9._~+/=-]+$/;
const PROXY_NAMES = ['loopback', 'linklocal', 'uniquelocal'];

const wholeNumber = (what: string, min: number, max: number) =>
  z.coerce
    .number({ error: `must be a whole number of ${what}` })
    .int(`must be a whole number of ${what}`)
    .min(min, `must be ${min} or more`)
    .max(max, `must be ${max} or less`);

/** The play site makes no backups and uploads nothing: its data is not research data. */
export const PLAY_NO_BACKUPS = 'The play site makes no backups and uploads nothing: leave GCS_BUCKET empty and BACKUP_MINUTES at 0 for it.';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test'], { error: 'must be development, production or test' }).default('development'),
  SITE: z.enum(['research', 'play'], { error: 'must be research or play' }).default('research'),
  PORT: wholeNumber('the port', 0, 65535).default(2567),
  DATA_DIR: z.string().optional(),
  ADMIN_TOKEN: z
    .string()
    .min(ADMIN_TOKEN_MIN, `must be at least ${ADMIN_TOKEN_MIN} characters long`)
    .regex(ADMIN_TOKEN_CHARS, 'use only letters, digits and . _ ~ + / = - (for example the output of openssl rand -hex 24)')
    .optional(),
  PUBLIC_URL: z
    .url({ protocol: /^https?$/, error: 'must be a full web address such as https://game.example.org' })
    .optional(),
  CONFIG_DIR: z.string().optional(),
  CLIENT_DIR: z.string().optional(),
  GCS_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/, 'must be a bucket name: small letters, digits, dots, - and _')
    .optional(),
  GCS_PREFIX: z.string().default(''),
  // Its default depends on SITE (30 for research, 0 for play), so it is filled in below.
  BACKUP_MINUTES: z.coerce.number({ error: 'must be a number of minutes' }).min(0, 'must be 0 or more').optional(),
  DRAIN_SECONDS: wholeNumber('seconds', 0, 3600).default(360),
  API_RATE_PER_MINUTE: wholeNumber('requests', 1, 1_000_000).default(DEFAULT_API_RATE_PER_MINUTE),
  TRUST_PROXY: z
    .string()
    .default(DEFAULT_TRUST_PROXY)
    .transform((value, ctx) => {
      const trust = trustProxy(value);
      if (trust === null) {
        ctx.addIssue({
          code: 'custom',
          message: 'must be false, a number of proxies, or addresses, ranges and the names loopback, linklocal and uniquelocal separated by commas',
        });
        return z.NEVER;
      }
      return trust;
    }),
  BACKUP_KEEP: wholeNumber('backups', 1, 10_000).default(DEFAULT_BACKUP_KEEP),
});

/** TRUST_PROXY as Express takes it, or null when it is not a value Express understands. */
function trustProxy(value: string): false | string | number | null {
  const text = value.trim();
  if (text === 'false') return false;
  if (/^\d+$/.test(text)) return Number(text);
  const entries = text.split(',').map((entry) => entry.trim());
  const known = (entry: string) => {
    if (PROXY_NAMES.includes(entry)) return true;
    const [address, bits, ...rest] = entry.split('/');
    if (rest.length || !address || !isIP(address)) return false;
    return bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= (isIP(address) === 4 ? 32 : 128));
  };
  return entries.length > 0 && entries.every(known) ? entries.join(', ') : null;
}

/**
 * Reads the environment. Never throws: problems come back one plain line each, naming the
 * variable. Empty values count as unset.
 */
export function parseEnv(source: Readonly<Record<string, string | undefined>>, cwd = process.cwd()): EnvResult {
  const given = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined && value.trim() !== ''));
  const parsed = EnvSchema.safeParse(given);
  if (!parsed.success) {
    return { ok: false, problems: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`) };
  }
  const e = parsed.data;
  const production = e.NODE_ENV === 'production';
  if (production && !e.ADMIN_TOKEN) {
    return { ok: false, problems: [`ADMIN_TOKEN: is required when NODE_ENV is production (at least ${ADMIN_TOKEN_MIN} characters)`] };
  }
  const play = e.SITE === 'play';
  if (play && (e.GCS_BUCKET || (e.BACKUP_MINUTES ?? 0) > 0)) {
    return { ok: false, problems: [`${e.GCS_BUCKET ? 'GCS_BUCKET' : 'BACKUP_MINUTES'}: ${PLAY_NO_BACKUPS}`] };
  }
  const root = workspaceRoot(cwd);
  const path = (value: string | undefined, fallback: string) => (value ? resolve(cwd, value) : fallback);
  const dataDir = path(e.DATA_DIR, join(root, 'data'));
  return {
    ok: true,
    env: {
      nodeEnv: e.NODE_ENV,
      production,
      site: e.SITE,
      port: e.PORT,
      dataDir,
      dbFile: join(dataDir, DB_FILE_NAME),
      adminToken: e.ADMIN_TOKEN ?? randomBytes(24).toString('base64url'),
      adminTokenGenerated: !e.ADMIN_TOKEN,
      publicUrl: e.PUBLIC_URL ? e.PUBLIC_URL.replace(/\/+$/, '') : null,
      configDir: path(e.CONFIG_DIR, join(root, 'config')),
      clientDir: path(e.CLIENT_DIR, join(root, 'apps', 'client', 'dist')),
      gcsBucket: e.GCS_BUCKET ?? null,
      gcsPrefix: e.GCS_PREFIX,
      backupMinutes: e.BACKUP_MINUTES ?? (play ? 0 : DEFAULT_BACKUP_MINUTES),
      drainSeconds: e.DRAIN_SECONDS,
      apiRatePerMinute: e.API_RATE_PER_MINUTE,
      trustProxy: e.TRUST_PROXY,
      backupKeep: e.BACKUP_KEEP,
    },
  };
}

/** The folder whose package.json lists the npm workspaces, searching up from `from`; else `from`. */
export function workspaceRoot(from: string): string {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg) && hasWorkspaces(pkg)) return dir;
    if (dirname(dir) === dir) return resolve(from);
  }
}

function hasWorkspaces(file: string): boolean {
  try {
    return Array.isArray((JSON.parse(readFileSync(file, 'utf8')) as { workspaces?: unknown }).workspaces);
  } catch {
    return false;
  }
}
