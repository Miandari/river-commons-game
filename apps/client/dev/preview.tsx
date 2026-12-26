// The play site's link preview card, 1200 by 630: the site's name and one short line on the
// quiet background, beside a close view of the field (a few oranges, some trash, characters drawn
// large, no labels). scripts/preview-image.mjs serves this page with Vite, gives it the play
// site's browser copy as window.previewConfig, and saves it as apps/client/public/play-preview.png.
// Opened by hand (npx vite --port 5174 --strictPort from apps/client, with a play site on the
// port VITE_SERVER_URL names), it asks the play site through Vite's proxy instead.
//
// The bottom left of the card is kept empty: some feeds lay the site's address over it.
import '@fontsource/newsreader/600.css';
import '@fontsource/ibm-plex-sans/400.css';
import '../src/styles/tokens.css';
import '../src/styles/base.css';
import type { PublicPlayConfig, VisitResponse } from '@river/shared';
import { StrictMode, useEffect, useState, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import { OrchardPicture } from '../src/field/index.js';
import { height, NO_MARGINS, width } from '../src/field/geometry.js';
import { FieldStage } from '../src/field/pixi/stage.js';
import { duration } from '../src/ui/words.js';

declare global {
  interface Window {
    previewConfig?: PublicPlayConfig;
    /** Set once the card is drawn: the script waits for it. */
    previewReady?: boolean;
  }
}

const CARD = { width: 1200, height: 630 };
/** The close view of the field: its box on the card, and how wide the whole field is drawn in it. */
const VIEW = { left: 600, top: 44, width: 556, height: 542, fieldWidth: 1016 };
/** The point of the field (as shares of its width and height) at the middle of the view: the field's whole height, and three of the four characters (orchard-scene.ts). */
const FOCUS = { x: 0.485, y: 0.5 };
/** Pieces of trash on the river in the card (the first page's picture has 2, as a game's first seconds). */
const TRASH = 5;

async function playConfig(): Promise<PublicPlayConfig> {
  if (window.previewConfig) return window.previewConfig;
  const response = await fetch('/api/play/visit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tab: 'preview', device: { width: 1200, height: 630, mobile: false, pointer: 'fine' } }),
  });
  if (!response.ok) throw new Error(`the play site answered ${response.status}`);
  return ((await response.json()) as VisitResponse).config;
}

/** "A 3-minute game in your browser", from the default rules' length. */
function cardLine(config: PublicPlayConfig): string {
  const minutes = config.rules[0]!.minutes;
  return Number.isInteger(minutes) ? `A ${minutes}-minute game in your browser` : `A game of ${duration(minutes * 60)} in your browser`;
}

function Card({ config }: { config: PublicPlayConfig }) {
  const rule = config.rules[0]!;
  const { map, settings } = rule.condition;
  const view = FieldStage.viewOf(map, settings.sizes.playerRadius, NO_MARGINS);
  const fieldHeight = (VIEW.fieldWidth * height(view)) / width(view);
  // The field placed so FOCUS is at the middle of the view, and the view always covered.
  const left = Math.min(0, Math.max(VIEW.width - VIEW.fieldWidth, VIEW.width / 2 - FOCUS.x * VIEW.fieldWidth));
  const top = Math.min(0, Math.max(VIEW.height - fieldHeight, VIEW.height / 2 - FOCUS.y * fieldHeight));
  const start = settings.oranges.initial;

  useEffect(() => {
    // The field draws its still picture once its canvas has a size and the fonts are in.
    const timer = setTimeout(() => (window.previewReady = true), 1200);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div style={card}>
      <div style={words}>
        <h1 style={name}>{config.name}</h1>
        <p style={line}>{cardLine(config)}</p>
      </div>
      <div style={{ ...frame, left: VIEW.left, top: VIEW.top, width: VIEW.width, height: VIEW.height }}>
        <div style={{ position: 'absolute', left, top, width: VIEW.fieldWidth }}>
          <OrchardPicture map={map} settings={settings} players={rule.seats} {...(start > 0 ? { oranges: start } : {})} trash={TRASH} labels={false} />
        </div>
      </div>
    </div>
  );
}

const card: CSSProperties = { position: 'relative', width: CARD.width, height: CARD.height, overflow: 'hidden', background: 'var(--bg)', color: 'var(--text)' };
const words: CSSProperties = { position: 'absolute', left: 80, top: 148, width: 500 };
const name: CSSProperties = { margin: 0, font: '600 108px/1 var(--font-head)', letterSpacing: 0 };
const line: CSSProperties = { margin: '28px 0 0', font: '400 32px/1.3 var(--font-body)', color: 'var(--quiet)' };
const frame: CSSProperties = { position: 'absolute', overflow: 'hidden', borderRadius: 28, boxShadow: '0 0 0 1px var(--line)' };

function App() {
  const [config, setConfig] = useState<PublicPlayConfig | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    playConfig().then(setConfig, (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)));
  }, []);
  if (problem) return <p id="preview-problem">{problem}</p>;
  return config ? <Card config={config} /> : null;
}

document.body.style.margin = '0';
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
