// The look suites (a11y and browsers) start a play site beside each research server. With
// E2E_RESEARCH_ONLY=1 they start none and leave their play tests out, so the studies' screens can
// be checked when a play site does not start. Reads each Playwright config as Playwright would,
// in a folder of its own (the configs copy config/ there), and starts nothing.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PlaywrightTestConfig } from '@playwright/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type WebServer = { url?: string; env?: Record<string, string> };

let scratch: string;
let saved: NodeJS.ProcessEnv;

beforeEach(() => {
  saved = { ...process.env };
  scratch = mkdtempSync(join(tmpdir(), 'river-look-config-'));
  // Each config keeps its folders in these, and fills in the rest itself.
  for (const name of Object.keys(process.env)) if (/^(XB_|A11Y_)/.test(name) || name === 'E2E_RESEARCH_ONLY') delete process.env[name];
  process.env.XB_RUN_DIR = join(scratch, 'xb');
  process.env.A11Y_OUT = join(scratch, 'a11y');
  vi.resetModules();
});

afterEach(() => {
  // The a11y config writes its folders and ports into the environment for its workers.
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  rmSync(scratch, { recursive: true, force: true });
});

async function load(suite: 'a11y' | 'browsers', researchOnly: boolean): Promise<PlaywrightTestConfig> {
  if (researchOnly) process.env.E2E_RESEARCH_ONLY = '1';
  const loaded = suite === 'a11y' ? await import('../a11y/playwright.config.js') : await import('../browsers/playwright.config.js');
  return loaded.default;
}

const servers = (config: PlaywrightTestConfig) => [config.webServer ?? []].flat() as WebServer[];
const playSites = (config: PlaywrightTestConfig) => servers(config).filter((s) => s.env?.SITE === 'play');
const matches = (pattern: unknown, file: string) => [pattern].flat().some((p) => (p instanceof RegExp ? p.test(file) : p === file));

describe('the browsers suite', () => {
  it('starts a server and a play site for each browser, and runs play.spec.ts in each', async () => {
    const config = await load('browsers', false);
    expect(servers(config)).toHaveLength(6);
    expect(playSites(config)).toHaveLength(3);
    const browsers = (config.projects ?? []).filter((p) => ['chromium', 'firefox', 'webkit'].includes(p.name ?? ''));
    expect(browsers).toHaveLength(3);
    for (const project of browsers) {
      expect(matches(project.testMatch, 'tests/e2e/browsers/play.spec.ts'), project.name).toBe(true);
      expect(matches(project.testMatch, 'tests/e2e/browsers/flow.spec.ts'), project.name).toBe(true);
    }
  });

  it('with E2E_RESEARCH_ONLY=1, starts only the research servers and leaves play.spec.ts out', async () => {
    const config = await load('browsers', true);
    expect(servers(config)).toHaveLength(3);
    expect(playSites(config)).toEqual([]);
    for (const project of (config.projects ?? []).filter((p) => ['chromium', 'firefox', 'webkit'].includes(p.name ?? ''))) {
      expect(matches(project.testMatch, 'tests/e2e/browsers/play.spec.ts'), project.name).toBe(false);
      for (const spec of ['flow', 'network', 'platform']) expect(matches(project.testMatch, `tests/e2e/browsers/${spec}.spec.ts`), `${project.name} ${spec}`).toBe(true);
    }
  });
});

describe('the a11y suite', () => {
  it('starts the research server and a play site, and runs play.spec.ts', async () => {
    const config = await load('a11y', false);
    expect(servers(config)).toHaveLength(2);
    expect(playSites(config)).toHaveLength(1);
    expect(config.testIgnore).toEqual([]);
  });

  it('with E2E_RESEARCH_ONLY=1, starts only the research server and leaves play.spec.ts out', async () => {
    const config = await load('a11y', true);
    expect(servers(config)).toHaveLength(1);
    expect(servers(config)[0]!.env?.SITE).toBeUndefined();
    expect(config.testIgnore).toEqual(['play.spec.ts']);
    expect(process.env.A11Y_PLAY_CONFIG_DIR, 'no play config is made').toBeUndefined();
  });
});
