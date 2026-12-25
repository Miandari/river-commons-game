// The field harness: every part of the field to look at and judge, without the server.
//   npx vite --port 5174 --strictPort --bypass-lock   (from apps/client), then open /dev/field.html
// Modes (?mode=): local (you and computer players), practice, demos (every demo scene of a
// condition), picture (the waiting-screen picture), net (the live game screen through a simulated
// network with delay and cuts), spectator. Other parameters: condition, seed, players (4), initial
// (items at the start), you (your seat in local mode, 1), disclose (label computer players), net
// (good | poor), chrome (0 hides the bar), countdown (seconds). window.fieldHarness has the stage, the log, and in net mode the
// simulated server (sim) and the game's NetGame (net, for net.stats(performance.now())).
import '@fontsource/newsreader/600.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '../src/styles/tokens.css';
import '../src/styles/base.css';
import { expandSettings, withSetting, type SeatSpec, type Settings, type SettingsInput } from '@river/engine';
import type { Room } from '@colyseus/sdk';
import { StrictMode, useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Demo, OrchardPicture, PracticeScreen, SpectatorField } from '../src/field/index.js';
import type { FieldStage } from '../src/field/pixi/stage.js';
import { GameView } from '../src/game/GameView.js';
import type { NetGame } from '../src/game/net-game.js';
import { LocalPlayView } from '../src/game/LocalPlayView.js';
import type { FieldFixture } from './field-fixtures.js';
import fixturesJson from './field-fixtures.json';
import { seeded } from '../src/field/pixi/bake.js';
import { GOOD_NETWORK, POOR_NETWORK, SimServer } from './field-sim-server.js';

const FIXTURES = fixturesJson as unknown as FieldFixture[];
const MODES = ['local', 'practice', 'demos', 'picture', 'net', 'spectator'] as const;
type Mode = (typeof MODES)[number];

const params = new URLSearchParams(location.search);
const number = (name: string, fallback: number) => {
  const value = Number(params.get(name));
  return params.has(name) && Number.isFinite(value) ? value : fallback;
};

declare global {
  interface Window {
    /** For the screenshot and timing scripts. */
    fieldHarness?: { stage: FieldStage | null; log: string[]; sim?: SimServer; net?: NetGame | null };
  }
}
window.fieldHarness = { stage: null, log: [] };

function App() {
  const [mode, setMode] = useState<Mode>((MODES as readonly string[]).includes(params.get('mode') ?? '') ? (params.get('mode') as Mode) : 'local');
  const [conditionId, setConditionId] = useState(params.get('condition') ?? 'starvation-2024');
  const fixture = FIXTURES.find((f) => f.id === conditionId) ?? FIXTURES[0]!;
  const chrome = params.get('chrome') !== '0';
  const [stats, setStats] = useState('');
  const [stage, setStage] = useState<FieldStage | null>(null);
  const onStage = useCallback((s: FieldStage | null) => {
    setStage(s);
    window.fieldHarness!.stage = s;
  }, []);

  useEffect(() => {
    const url = new URL(location.href);
    url.searchParams.set('mode', mode);
    url.searchParams.set('condition', conditionId);
    history.replaceState(null, '', url);
  }, [mode, conditionId]);

  useEffect(() => {
    if (!stage || !chrome) return;
    const timer = setInterval(() => {
      const s = stage.stats();
      setStats(`${s.fps.toFixed(0)} fps, frame work ${s.updateMs.toFixed(2)} ms (worst ${s.worstMs.toFixed(2)} ms), ${s.renderer}`);
    }, 500);
    return () => clearInterval(timer);
  }, [stage, chrome]);

  return (
    <>
      {chrome && (
        <nav style={{ position: 'fixed', zIndex: 10, right: 12, bottom: 12, display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: 999, padding: '4px 12px' }}>
          {MODES.map((m) => (
            <button key={m} type="button" onClick={() => setMode(m)} style={{ border: 0, background: 'none', cursor: 'pointer', textDecoration: m === mode ? 'underline' : 'none' }}>
              {m}
            </button>
          ))}
          <select value={conditionId} onChange={(e) => setConditionId(e.target.value)} aria-label="Condition">
            {FIXTURES.map((f) => (
              <option key={f.id} value={f.id}>
                {f.id}
              </option>
            ))}
          </select>
          <span style={{ color: 'var(--quiet)' }}>{stats}</span>
        </nav>
      )}
      <Body key={`${mode}:${fixture.id}`} mode={mode} fixture={fixture} onStage={onStage} />
    </>
  );
}

function Body({ mode, fixture, onStage }: { mode: Mode; fixture: FieldFixture; onStage(stage: FieldStage | null): void }) {
  const config = fixture.config;
  switch (mode) {
    case 'local':
      return <LocalGameHarness fixture={fixture} onStage={onStage} />;
    case 'practice':
      return <PracticeScreen config={config} onDone={(summary) => log(`practice done: ${JSON.stringify(summary)}`)} />;
    case 'demos':
      return <DemosHarness fixture={fixture} />;
    case 'picture':
      return (
        <main style={{ maxWidth: 760, margin: '48px auto', padding: '0 24px', display: 'grid', gap: 24 }}>
          <h1 style={{ fontSize: 32 }}>Waiting for other players</h1>
          <p style={{ color: 'var(--quiet)' }}>2 of 4 players are here. You have waited 1 minute.</p>
          <OrchardPicture map={config.condition.map} settings={config.condition.settings} />
        </main>
      );
    case 'net':
      return <NetHarness fixture={fixture} onStage={onStage} />;
    case 'spectator':
      return <SpectatorHarness fixture={fixture} />;
  }
}

/**
 * The condition's settings with the harness's changes: items at the start, countdown, bot labels,
 * and any setting at all with set=path:value,path:value (numbers and true/false are read as such).
 */
function harnessSettings(settings: Settings): Settings {
  const initial = number('initial', 0);
  let change: SettingsInput = {
    ...(settings as SettingsInput),
    rounds: { ...settings.rounds, countdownSeconds: number('countdown', settings.rounds.countdownSeconds) },
    oranges: { ...settings.oranges, initial: Math.round(initial * 0.6) },
    trash: { ...settings.trash, initial: Math.round(initial * 0.4) },
    bots: { ...settings.bots, disclose: params.get('disclose') === '1' },
  };
  for (const pair of (params.get('set') ?? '').split(',').filter(Boolean)) {
    const [path, raw = ''] = pair.split(':');
    const value = raw === 'true' ? true : raw === 'false' ? false : Number.isFinite(Number(raw)) && raw !== '' ? Number(raw) : raw;
    change = withSetting(change as Record<string, unknown>, path!, value) as SettingsInput;
  }
  return expandSettings(change);
}

/** You on seat 1 (or ?you=) and computer players on the rest (?players=, default 4). */
function harnessSeats(settings: Settings): SeatSpec[] {
  const hunger = settings.starvation.enabled ? { hungerBelow: 12 } : {};
  const policies = ['human_like', 'greedy', 'cleaner', 'human_like', 'random', 'greedy', 'cleaner'];
  const count = Math.max(1, Math.min(8, number('players', 4)));
  const you = Math.max(1, Math.min(count, number('you', 1)));
  let bots = 0;
  return Array.from({ length: count }, (_, i): SeatSpec => {
    const seat = i + 1;
    if (seat === you) return { seat, connected: true };
    const policy = policies[bots++]!;
    return { seat, bot: { policy, ...(policy === 'greedy' ? {} : hunger) } };
  });
}

function LocalGameHarness({ fixture, onStage }: { fixture: FieldFixture; onStage(stage: FieldStage | null): void }) {
  const settings = useMemo(() => harnessSettings(fixture.config.condition.settings), [fixture]);
  const seats = useMemo(() => harnessSeats(settings), [settings]);
  const [round, setRound] = useState(0);
  return (
    <LocalPlayView
      key={round}
      settings={settings}
      map={fixture.config.condition.map}
      seats={seats}
      audio
      title="The game"
      resultTitle="The game is over"
      endLabel="End game"
      seed={number('seed', 1)}
      onDone={() => setRound((r) => r + 1)}
      onStage={onStage}
    />
  );
}

function DemosHarness({ fixture }: { fixture: FieldFixture }) {
  const pages = fixture.config.instructions.filter((p) => p.demo);
  return (
    <main style={{ padding: '32px 32px 96px', display: 'grid', gap: 32, gridTemplateColumns: 'repeat(auto-fill, minmax(420px, 1fr))' }}>
      {pages.map((page) => (
        <section key={page.id} style={{ display: 'grid', gap: 12, alignContent: 'start' }} data-demo={page.demo!.id}>
          <h2 style={{ fontSize: 24 }}>{page.title}</h2>
          {page.body.map((line, i) => (
            <p key={i} style={{ color: 'var(--quiet)', fontSize: 16 }}>
              {line}
            </p>
          ))}
          <Demo scene={page.demo!} settings={fixture.config.condition.settings} />
        </section>
      ))}
    </main>
  );
}

function NetHarness({ fixture, onStage }: { fixture: FieldFixture; onStage(stage: FieldStage | null): void }) {
  const settings = useMemo(() => harnessSettings(fixture.config.condition.settings), [fixture]);
  const map = fixture.config.condition.map;
  const [lines, setLines] = useState<string[]>([]);
  const sim = useMemo(
    () =>
      new SimServer({
        settings,
        map,
        seats: harnessSeats(settings).map((s) => (s.seat === 1 ? { seat: 1 } : s)),
        seed: number('seed', 1),
        seat: 1,
        network: params.get('net') === 'good' ? GOOD_NETWORK : POOR_NETWORK,
        random: seeded(number('seed', 1) + 1000),
        onLog: (line) => {
          log(line);
          setLines((before) => [...before.slice(-5), line]);
        },
      }),
    [settings, map],
  );
  useEffect(() => {
    sim.start();
    window.fieldHarness!.sim = sim;
    return () => sim.stop();
  }, [sim]);
  return (
    <>
      <GameView
        settings={settings}
        map={map}
        audio
        seat={1}
        join={sim.join}
        onEnd={(end) => log(`end: ${JSON.stringify(end)}`)}
        onNotice={(n) => log(`notice: ${n.kind}`)}
        onRefused={() => log('refused')}
        onStage={onStage}
        onGame={(game) => (window.fieldHarness!.net = game)}
      />
      {params.get('chrome') !== '0' && (
        <div style={{ position: 'fixed', left: 12, bottom: 12, fontSize: 13, color: 'var(--quiet)', maxWidth: 460 }}>
          {lines.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      )}
    </>
  );
}

function SpectatorHarness({ fixture }: { fixture: FieldFixture }) {
  const settings = useMemo(() => harnessSettings(fixture.config.condition.settings), [fixture]);
  const map = fixture.config.condition.map;
  const sim = useMemo(
    () =>
      new SimServer({
        settings,
        map,
        seats: harnessSeats(settings).map((s) => (s.seat === 1 ? { seat: 1, bot: { policy: 'human_like' } } : s)),
        seed: number('seed', 1),
        seat: 1,
        network: GOOD_NETWORK,
      }),
    [settings, map],
  );
  const room = useMemo(() => sim.spectate() as unknown as Room, [sim]);
  useEffect(() => {
    sim.start();
    return () => sim.stop();
  }, [sim]);
  return (
    <main style={{ maxWidth: 1100, margin: '32px auto', padding: '0 24px', display: 'grid', gap: 16 }}>
      <h1 style={{ fontSize: 28 }}>Watching game sim</h1>
      <SpectatorField map={map} settings={settings} room={room} />
    </main>
  );
}

/** A line for the harness's log, stamped with performance.now() in seconds. */
function log(line: string): void {
  window.fieldHarness!.log.push(`[${(performance.now() / 1000).toFixed(2)} s] ${line}`);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
