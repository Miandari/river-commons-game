// The export of one study (SPEC 12), for `npm run export` and the admin download. Every file and
// column is described in docs/DATA.md. Only games that are over (ended or stopped by the server)
// are exported; a game still running is left out until it ends.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hasTable, type Sqlite } from '../db/index.js';
import { codeVersion } from '../version.js';
import { CsvWriter, writeCsv, type Cell } from './csv.js';
import { GAME_COLUMNS, gameCells, PLAYER_COLUMNS, PLAYER_ROUND_COLUMNS, playerCells, playerRoundCells, ROUND_COLUMNS, roundCells, type TalliedGame } from './games.js';
import { BONUS_DETAIL_COLUMNS, bonusDetailCells, bonusRows, idMapCells, idMapColumns, prolificBonusLines } from './private.js';
import { EVENT_2023_COLUMNS, EVENT_COLUMNS, event2023Cells, eventCells, in2023File, POSITION_COLUMNS, positionCells } from './rows.js';
import {
  CONNECTION_COLUMNS,
  connectionCells,
  INSTRUCTION_PAGE_COLUMNS,
  instructionPageCells,
  PRACTICE_COLUMNS,
  practiceCells,
  QUIZ_ATTEMPT_COLUMNS,
  quizAttemptCells,
} from './details.js';
import { ANSWER_COLUMNS, ANSWER_TEXT_COLUMNS, answerCells, answerTextCells, isFreeText, SESSION_COLUMNS, sessionCells, stepsBySession } from './sessions.js';
import { settingsFiles, studyVersionFiles } from './settings.js';
import { DataSource, type GameRow, type SessionRow } from './source.js';
import { GameTally } from './stats.js';

/** The export's own description, written as export.json. */
export interface ExportManifest {
  format: 1;
  studyId: string;
  title: string;
  exportedAt: string;
  /** The server code that wrote the export. Each game's own code version is in games.csv. */
  codeVersion: string;
  games: number;
  sessions: number;
  /** Every CSV file written, with its number of rows (header not counted). */
  files: Record<string, number>;
  /** The files in settings/. */
  settings: string[];
  /** What a researcher paying from the export must know, in plain words (games with no results). */
  warnings: string[];
}

export interface ExportOptions {
  /** Write private/ with the platform ids and the Prolific bonus file. */
  includePrivate: boolean;
  /** Only games that ended after this time (ms since 1970) in the bonus files, for paying in batches. */
  gamesEndedAfter?: number;
  now?: () => number;
}

/** An export that cannot be made, in plain words. */
export class ExportError extends Error {
  override name = 'ExportError';
}

/** Writes the export of one study into `dir` (made if missing). */
export async function exportStudy(sqlite: Sqlite, studyId: string, dir: string, options: ExportOptions): Promise<ExportManifest> {
  const source = new DataSource(sqlite);
  const study = source.study(studyId);
  if (!study) {
    const known = source.studyIds();
    throw new ExportError(`There is no study "${studyId}" in this database. ${known.length ? `It has: ${known.join(', ')}.` : 'It has no studies yet.'}`);
  }
  const files: Record<string, number> = {};
  const note = (name: string, rows: number) => (files[name] = rows);
  await mkdir(join(dir, 'settings'), { recursive: true });

  const games = source.finishedGames(studyId);
  const tallied = await writeGameRows(source, games, dir, studyId, note);

  const sessions = source.sessions(studyId);
  const allSteps = source.steps(studyId);
  const steps = stepsBySession(allSteps);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const outcomes = new Map(sessions.map((s) => [s.id, s.outcome]));
  // Each session is read with the study version it started on: its pay, codes and questions.
  const versions = source.studyVersions(studyId);
  const versionOf = new Map(versions.map((v) => [v.hash, v.study]));
  const seenBy = (sessionId: string | null | undefined) => {
    const hash = sessionId ? byId.get(sessionId)?.studyHash : null;
    return (hash && versionOf.get(hash)) || study.study;
  };
  const rate = (sessionId: string) => seenBy(sessionId).pay.bonusPerPoint;

  const csv = async (name: string, columns: readonly string[], rows: Iterable<readonly Cell[]>) => note(name, await writeCsv(join(dir, name), columns, rows));
  await csv('games.csv', GAME_COLUMNS, tallied.map((g) => gameCells(g, studyId)));
  await csv('rounds.csv', ROUND_COLUMNS, tallied.flatMap((g) => roundCells(g, studyId)));
  await csv('players.csv', PLAYER_COLUMNS, tallied.flatMap((g) => playerCells(g, { studyId, rate, outcomes })));
  await csv('player_rounds.csv', PLAYER_ROUND_COLUMNS, tallied.flatMap((g) => playerRoundCells(g, studyId)));
  await csv('sessions.csv', SESSION_COLUMNS, sessions.map((s) => sessionCells(s, steps.get(s.id) ?? [], seenBy(s.id))));
  const answers = source.answers(studyId).map((a) => ({ a, playerId: byId.get(a.sessionId)?.playerId ?? null, text: isFreeText(seenBy(a.sessionId), a) }));
  await csv('answers.csv', ANSWER_COLUMNS, answers.map(({ a, playerId, text }) => answerCells(a, playerId, text)));
  await csv('quiz_attempts.csv', QUIZ_ATTEMPT_COLUMNS, quizAttemptCells(allSteps));
  await csv('practice.csv', PRACTICE_COLUMNS, practiceCells(allSteps));
  await csv('instruction_pages.csv', INSTRUCTION_PAGE_COLUMNS, instructionPageCells(allSteps));
  await csv('connections.csv', CONNECTION_COLUMNS, source.connections(studyId).map(connectionCells));
  // The play site's own tables, only in its database, so a research export is unchanged.
  if (hasTable(sqlite, 'play_games')) {
    const ids = new Set(games.map((g) => g.id));
    const { games: playGames, seats } = playRows(sqlite, studyId);
    await csv('play_games.csv', PLAY_GAME_COLUMNS, playGames.filter((r) => ids.has(String(r[0]))));
    await csv('play_seats.csv', PLAY_SEAT_COLUMNS, seats.filter((r) => ids.has(String(r[0]))));
  }

  const conditions = new Set([...study.study.conditions.list, ...sessions.map((s) => s.conditionId), ...games.map((g) => g.conditionId)]);
  const used = new Map<string, number>();
  for (const s of sessions) if (s.studyHash) used.set(s.studyHash, (used.get(s.studyHash) ?? 0) + 1);
  const settings = [...settingsFiles([...conditions], games, source), ...studyVersionFiles(studyId, versions, used)];
  for (const file of settings) await writeFile(join(dir, 'settings', file.name), `${JSON.stringify(file.content, null, 2)}\n`);

  if (options.includePrivate) {
    await mkdir(join(dir, 'private'), { recursive: true });
    const columns = idMapColumns(sessions);
    await csv('private/id_map.csv', columns, sessions.map((s) => idMapCells(s, columns)));
    await csv('private/answers_text.csv', ANSWER_TEXT_COLUMNS, answers.filter((x) => x.text && x.a.value !== null).map(({ a, playerId }) => answerTextCells(a, playerId)));
    const bonuses = bonusRows(tallied, byId, { rate, endedAfter: options.gamesEndedAfter });
    await csv('private/bonus_detail.csv', BONUS_DETAIL_COLUMNS, bonuses.map(bonusDetailCells));
    if (study.platform === 'prolific') {
      const lines = prolificBonusLines(bonuses);
      await writeFile(join(dir, 'private', 'prolific_bonus.csv'), lines.join(''));
      note('private/prolific_bonus.csv', lines.length);
    }
  }

  const manifest: ExportManifest = {
    format: 1,
    studyId,
    title: study.title,
    exportedAt: new Date((options.now ?? Date.now)()).toISOString(),
    codeVersion: codeVersion(),
    games: games.length,
    sessions: sessions.length,
    files,
    settings: settings.map((file) => `settings/${file.name}`),
    warnings: missingResults(games, sessions),
  };
  await writeFile(join(dir, 'export.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** play_games.csv: what each play game was (docs/DATA.md, "Play data"). */
export const PLAY_GAME_COLUMNS = ['game_id', 'mode', 'rules', 'preset', 'fill', 'lobby_id', 'people', 'computers', 'ended_early', 'pruned_at'] as const;
/** play_seats.csv: who sat where (a visitor id is random; it only ties the games of one browser together). */
export const PLAY_SEAT_COLUMNS = ['game_id', 'seat', 'visitor_id', 'kind'] as const;

function playRows(sqlite: Sqlite, studyId: string): { games: Cell[][]; seats: Cell[][] } {
  const games = sqlite
    .prepare<[string], Record<string, Cell>>(
      `SELECT p.* FROM play_games p JOIN games g ON g.id = p.game_id WHERE g.study_id = ? ORDER BY g.created_at, p.game_id`,
    )
    .all(studyId)
    .map((row) => PLAY_GAME_COLUMNS.map((c) => (c === 'pruned_at' && row[c] !== null ? new Date(Number(row[c])).toISOString() : row[c] ?? null)));
  const seats = sqlite
    .prepare<[string], Record<string, Cell>>(
      `SELECT s.* FROM play_seats s JOIN games g ON g.id = s.game_id WHERE g.study_id = ? ORDER BY g.created_at, s.game_id, s.seat`,
    )
    .all(studyId)
    .map((row) => PLAY_SEAT_COLUMNS.map((c) => row[c] ?? null));
  return { games, seats };
}

/**
 * Games the server stopped without results (the replay after a crash could not rebuild them):
 * their players have no totals, so no bonus line. Named so that nobody is left unpaid unseen.
 */
function missingResults(games: readonly GameRow[], sessions: readonly SessionRow[]): string[] {
  const without = games.filter((g) => g.status === 'interrupted' && g.summary === null);
  if (without.length === 0) return [];
  const ids = new Set(without.map((g) => g.id));
  const people = sessions.filter((s) => s.gameId !== null && ids.has(s.gameId)).map((s) => s.id);
  return [
    `${without.length} interrupted game(s) have no results, so their players have no totals and no bonus line: ${without.map((g) => g.id).join(', ')}. ` +
      `Sessions in them: ${people.join(', ') || 'none'}. Check them with npm run replay before paying.`,
  ];
}

/** The three files of rows, written game by game, and each game's counts for the other tables. */
async function writeGameRows(
  source: DataSource,
  games: readonly GameRow[],
  dir: string,
  studyId: string,
  note: (name: string, rows: number) => void,
): Promise<TalliedGame[]> {
  const names = { events: `events_${studyId}.csv.gz`, full: `events_full_${studyId}.csv.gz`, positions: `positions_${studyId}.csv.gz` };
  const events2023 = CsvWriter.open(join(dir, names.events), EVENT_2023_COLUMNS);
  const eventsFull = CsvWriter.open(join(dir, names.full), EVENT_COLUMNS);
  const positions = CsvWriter.open(join(dir, names.positions), POSITION_COLUMNS);
  const writers = [events2023, eventsFull, positions];
  const tallied: TalliedGame[] = [];
  try {
    for (const game of games) {
      const players = source.players(game.id);
      const tally = new GameTally(
        players.map((p) => p.playerId),
        new Set(players.filter((p) => !p.isBot).map((p) => p.playerId)),
      );
      const rounds = game.settings.rounds.count;
      for await (const page of source.eventPages(game.id)) {
        for (const e of page) {
          tally.addEvent(e);
          await eventsFull.row(eventCells(e));
          if (in2023File(e)) await events2023.row(event2023Cells(e, rounds));
        }
      }
      for await (const page of source.positionPages(game.id)) {
        for (const p of page) {
          tally.addPosition(p);
          await positions.row(positionCells(p));
        }
      }
      tallied.push({ game, players, tally });
    }
  } catch (error) {
    await Promise.allSettled(writers.map((w) => w.close()));
    throw error;
  }
  await Promise.all(writers.map((w) => w.close()));
  note(names.events, events2023.rows);
  note(names.full, eventsFull.rows);
  note(names.positions, positions.rows);
  return tallied;
}
