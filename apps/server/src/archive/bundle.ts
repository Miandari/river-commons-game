// A finished game's bundle (SPEC 12): DATA_DIR/archive/<game_id>/ with events.csv.gz and
// positions.csv.gz (every column, as in the export's full files) and game.json (settings, map,
// seed, code version, summary, players with our ids only). Written in a temporary folder and
// renamed into place, so a bundle is either complete or absent.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BotConfig, GameSummary, MapDef, Settings } from '@river/engine';
import type { Outcome } from '@river/shared';
import type { Sqlite } from '../db/index.js';
import { writePages } from '../export/csv.js';
import { EVENT_COLUMNS, eventCells, POSITION_COLUMNS, positionCells } from '../export/rows.js';
import { BUNDLE_PAGE, DataSource, type GameResult } from '../export/source.js';
import { ARCHIVE_FOLDER, BUNDLE_FILES, bundleDir, safeGameId, SUPERSEDED_FOLDER } from './paths.js';

/** game.json. Times are ISO 8601 in UTC. */
export interface GameJson {
  format: 1;
  gameId: string;
  studyId: string;
  conditionId: string;
  status: 'ended' | 'interrupted';
  endReason: string | null;
  createdAt: string;
  endedAt: string | null;
  codeVersion: string;
  seed: number;
  settingsHash: string;
  settings: Settings;
  map: MapDef;
  summary: GameSummary | null;
  players: Array<{
    seat: number;
    playerId: string;
    letter: string;
    isBot: boolean;
    policy: string | null;
    /** A computer player's full settings; null for a person. */
    bot: BotConfig | null;
    /** Our session id (never the platform's id); null for a computer player. */
    sessionId: string | null;
    /**
     * How the session had ended when the bundle was written. The bundle is written as the game
     * ends, so this is null for everyone who went on to the questions after the game: their
     * outcome is in the database and the export (sessions.csv), not here.
     */
    outcome: Outcome | null;
    /** How the game ended for this person (completed, dropped or interrupted); null for a computer player. */
    gameResult: GameResult | null;
  }>;
  rows: { events: number; positions: number };
  archivedAt: string;
}

export interface Bundle {
  /** Relative to DATA_DIR, with /. */
  dir: string;
  /** The bundle's files, relative to DATA_DIR, with /. game.json last. */
  files: string[];
  events: number;
  positions: number;
  bytes: number;
  /** A bundle that was in the way and was set aside in archive/.superseded/, and why; null when nothing was. */
  superseded: { dir: string; why: string } | null;
}

export async function writeBundle(sqlite: Sqlite, dataDir: string, gameId: string, now: number): Promise<Bundle> {
  if (!safeGameId(gameId)) throw new Error(`The game id "${gameId}" cannot be used as a folder name.`);
  const source = new DataSource(sqlite);
  const game = source.game(gameId);
  if (!game) throw new Error(`There is no game ${gameId}.`);
  if (game.status === 'running') throw new Error(`The game ${gameId} is still running.`);

  const root = join(dataDir, ARCHIVE_FOLDER);
  const temp = join(root, `.writing-${gameId}-${randomBytes(4).toString('hex')}`);
  await mkdir(temp, { recursive: true });
  try {
    const events = await writePages(join(temp, BUNDLE_FILES.events), EVENT_COLUMNS, source.eventPages(gameId, BUNDLE_PAGE), eventCells);
    const positions = await writePages(join(temp, BUNDLE_FILES.positions), POSITION_COLUMNS, source.positionPages(gameId, BUNDLE_PAGE), positionCells);

    const sessions = new Map(source.sessionsOfGame(gameId).map((s) => [s.id, s]));
    const json: GameJson = {
      format: 1,
      gameId,
      studyId: game.studyId,
      conditionId: game.conditionId,
      status: game.status,
      endReason: game.endReason,
      createdAt: new Date(game.createdAt).toISOString(),
      endedAt: game.endedAt === null ? null : new Date(game.endedAt).toISOString(),
      codeVersion: game.codeVersion,
      seed: game.seed,
      settingsHash: game.settingsHash,
      settings: game.settings,
      map: game.map,
      summary: game.summary,
      players: source.players(gameId).map((p) => ({
        seat: p.seat,
        playerId: p.playerId,
        letter: p.letter,
        isBot: p.isBot,
        policy: p.policy,
        bot: p.bot,
        sessionId: p.sessionId,
        outcome: (p.sessionId && sessions.get(p.sessionId)?.outcome) || null,
        gameResult: (p.sessionId && sessions.get(p.sessionId)?.gameResult) || null,
      })),
      rows: { events, positions },
      archivedAt: new Date(now).toISOString(),
    };
    await writeFile(join(temp, BUNDLE_FILES.game), `${JSON.stringify(json, null, 2)}\n`);

    const names = [BUNDLE_FILES.events, BUNDLE_FILES.positions, BUNDLE_FILES.game];
    let bytes = 0;
    for (const name of names) bytes += (await stat(join(temp, name))).size;
    const target = bundleDir(dataDir, gameId);
    const dir = `${ARCHIVE_FOLDER}/${gameId}`;
    const files = names.map((name) => `${dir}/${name}`);
    const found = await bundleAt(target);
    if (!found) {
      await rm(target, { recursive: true, force: true });
      await rename(temp, target);
      return { dir, files, events, positions, bytes, superseded: null };
    }
    const sameGame = found.json?.createdAt === json.createdAt && found.json.seed === json.seed;
    if (sameGame && found.json!.rows.events + found.json!.rows.positions > events + positions) {
      // The same game with more rows: written by a run whose database was then replaced by an
      // older backup (a restore). The bundle on disk is the better record; this one is set aside.
      const aside = await setAside(temp, dataDir, gameId, now);
      const why = `the bundle already in ${dir} is of the same game and holds more rows (${found.json!.rows.events} events against ${events}), so it is kept and the new one is in ${aside}`;
      const kept = found.json!;
      return { dir, files, events: kept.rows.events, positions: kept.rows.positions, bytes: found.bytes, superseded: { dir: aside, why } };
    }
    if (sameGame) {
      // Left by a run that stopped before recording it: replaced.
      await rm(target, { recursive: true, force: true });
      await rename(temp, target);
      return { dir, files, events, positions, bytes, superseded: null };
    }
    // Another game's bundle under this id (a database restored from a backup or started afresh
    // numbers games again): never deleted, only moved aside.
    const aside = await setAside(target, dataDir, gameId, now);
    await rename(temp, target);
    const other = found.json ? `a game created at ${found.json.createdAt} with seed ${found.json.seed}` : 'a bundle whose game.json could not be read';
    const why = `${dir} held ${other}, not this game (created at ${json.createdAt} with seed ${json.seed}); that bundle was moved to ${aside}`;
    return { dir, files, events, positions, bytes, superseded: { dir: aside, why } };
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
}

/** What is in a bundle folder already: its game.json (null if it cannot be read) and its size; null when there is no folder. */
async function bundleAt(target: string): Promise<{ json: GameJson | null; bytes: number } | null> {
  try {
    await stat(target);
  } catch {
    return null;
  }
  let bytes = 0;
  for (const name of Object.values(BUNDLE_FILES)) bytes += await stat(join(target, name)).then((s) => s.size, () => 0);
  try {
    const json = JSON.parse(await readFile(join(target, BUNDLE_FILES.game), 'utf8')) as GameJson;
    return { json: typeof json.createdAt === 'string' && typeof json.seed === 'number' && json.rows ? json : null, bytes };
  } catch {
    return { json: null, bytes };
  }
}

/** Moves a bundle folder to archive/.superseded/<game_id>-<time>/; returns that folder relative to DATA_DIR. */
async function setAside(folder: string, dataDir: string, gameId: string, now: number): Promise<string> {
  const name = `${gameId}-${new Date(now).toISOString().replace(/[-:]/g, '').replace('.', '')}-${randomBytes(2).toString('hex')}`;
  await mkdir(join(dataDir, ARCHIVE_FOLDER, SUPERSEDED_FOLDER), { recursive: true });
  await rename(folder, join(dataDir, ARCHIVE_FOLDER, SUPERSEDED_FOLDER, name));
  return `${ARCHIVE_FOLDER}/${SUPERSEDED_FOLDER}/${name}`;
}
