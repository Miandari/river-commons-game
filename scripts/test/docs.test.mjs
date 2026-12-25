// The config examples in the docs must work. A YAML block whose first line is a comment naming a
// file, such as `# config/conditions/fast-trash.yaml`, is a whole file: every such block in README.md
// and docs/*.md is written into a copy of config/ and checked as the server checks files at start.
// The reference blocks of docs/CONFIG.md must also list every field, at its default.
// Run with `node --import tsx --test scripts/test/*.test.mjs` (part of `npm run check`).
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parse } from 'yaml';
import { DEFAULT_SETTINGS, checkMap, expandSettings } from '@river/engine';
import { checkStudy } from '@river/shared';
import { validateAll } from '@river/shared/node';
import { REPO } from '../check.mjs';

const FILE_LINE = /^# config\/(conditions|maps|studies)\/([A-Za-z0-9_-]+)\.yaml\b/;

/** Every whole-file YAML example in the docs: { doc, kind, id, text }. */
function examples() {
  const docs = ['README.md', ...readdirSync(join(REPO, 'docs')).filter((f) => f.endsWith('.md')).map((f) => join('docs', f))];
  const found = [];
  for (const doc of docs.filter((d) => existsSync(join(REPO, d)))) {
    const text = readFileSync(join(REPO, doc), 'utf8');
    for (const match of text.matchAll(/```yaml\n([\s\S]*?)```/g)) {
      const block = match[1];
      const file = FILE_LINE.exec(block);
      if (file) found.push({ doc, kind: file[1], id: file[2], text: block });
    }
  }
  return found;
}

const all = examples();
const dir = mkdtempSync(join(tmpdir(), 'river-docs-config-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('the docs have whole-file examples of each kind', () => {
  for (const kind of ['conditions', 'maps', 'studies']) assert.ok(all.some((e) => e.kind === kind), `no example in config/${kind}`);
});

test('an example file shown twice is the same both times', () => {
  const seen = new Map();
  for (const e of all) {
    const key = `${e.kind}/${e.id}`;
    const earlier = seen.get(key);
    if (earlier) assert.equal(e.text, earlier.text, `config/${key}.yaml differs between ${earlier.doc} and ${e.doc}`);
    else seen.set(key, e);
  }
});

test('every example file passes the server\'s check, next to the shipped files', () => {
  cpSync(join(REPO, 'config'), dir, { recursive: true });
  for (const e of all) writeFileSync(join(dir, e.kind, `${e.id}.yaml`), e.text);
  const report = validateAll(dir);
  assert.deepEqual(report.problems, []);
  for (const e of all) assert.ok(report[e.kind].includes(e.id), `config/${e.kind}/${e.id}.yaml was not checked`);
});

/** Every path to a value; arrays and empty objects are values. */
function leafPaths(value, prefix = '') {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length === 0) return [prefix];
  return Object.entries(value).flatMap(([key, inner]) => leafPaths(inner, prefix ? `${prefix}.${key}` : key));
}

const example = (kind, id) => {
  const found = all.find((e) => e.kind === kind && e.id === id && e.doc === join('docs', 'CONFIG.md'));
  assert.ok(found, `docs/CONFIG.md has no config/${kind}/${id}.yaml`);
  return parse(found.text);
};

test('the condition reference lists every setting, each at its default', () => {
  const written = example('conditions', 'defaults');
  assert.deepEqual(expandSettings(written), expandSettings({ id: written.id, label: written.label }));
  assert.deepEqual(leafPaths(written).sort(), leafPaths(DEFAULT_SETTINGS).sort());
});

test('the study reference lists every field', () => {
  const written = example('studies', 'reference');
  const checked = checkStudy(written);
  assert.ok(checked.ok);
  const missing = leafPaths(checked.value).filter((path) => !leafPaths(written).includes(path));
  assert.deepEqual(missing, []);
});

test('the map reference lists every field', () => {
  const written = example('maps', 'my-field');
  const checked = checkMap(written);
  assert.ok(checked.ok);
  const missing = leafPaths(checked.value).filter((path) => !leafPaths(written).includes(path));
  assert.deepEqual(missing, []);
});
