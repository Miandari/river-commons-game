// The simulation's results as a printed table and as CSV (the columns of reference/mixes.csv first).
import type { MixRow } from './simulate.js';

const BASE = ['mix', 'types', 'trash_interval', 'oranges', 'sd', 'people_in_river', 'games'] as const;
const STARVATION = ['deaths', 'died_share', 'median_death_t', 'all_died'] as const;
type Column = (typeof BASE)[number] | (typeof STARVATION)[number];

function columnsFor(rows: readonly MixRow[]): Column[] {
  return rows.some((r) => r.deaths !== undefined) ? [...BASE, ...STARVATION] : [...BASE];
}

/** Rounded to 2 decimals, as run_mixes.py rounds mixes.csv. Missing values are empty. */
function cell(row: MixRow, column: Column): string {
  const value = row[column];
  if (value === undefined || value === null) return '';
  return typeof value === 'number' ? String(Math.round(value * 100) / 100) : value;
}

export function toCsv(rows: readonly MixRow[]): string {
  const columns = columnsFor(rows);
  const quote = (text: string) => (/[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  const lines = [columns.join(','), ...rows.map((row) => columns.map((c) => quote(cell(row, c))).join(','))];
  return `${lines.join('\n')}\n`;
}

/** Aligned columns for the terminal: text on the left, numbers on the right. */
export function formatTable(rows: readonly MixRow[]): string {
  const columns = columnsFor(rows);
  const body = rows.map((row) => columns.map((c) => cell(row, c)));
  const widths = columns.map((c, i) => Math.max(c.length, ...body.map((r) => r[i]!.length)));
  const isText = (c: Column) => c === 'mix' || c === 'types';
  const line = (cells: readonly string[]) =>
    cells
      .map((text, i) => (isText(columns[i]!) ? text.padEnd(widths[i]!) : text.padStart(widths[i]!)))
      .join('  ')
      .trimEnd();
  return [line(columns), ...body.map(line)].join('\n');
}
