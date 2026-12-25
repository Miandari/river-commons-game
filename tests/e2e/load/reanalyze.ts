// Makes a load run's report again from its inputs.json (after a change to analyze.ts):
//   npx tsx tests/e2e/load/reanalyze.ts <run folder>
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyze, type Inputs } from './analyze.js';
import { summaryText } from './summary.js';

const dir = process.argv[2];
if (!dir) {
  console.error('Usage: npx tsx tests/e2e/load/reanalyze.ts <run folder>');
  process.exit(2);
}
const report = analyze(JSON.parse(readFileSync(join(dir, 'inputs.json'), 'utf8')) as Inputs);
writeFileSync(join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(summaryText(report, dir));
process.exit(report.pass ? 0 : 1);
