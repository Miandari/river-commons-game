// A field drawn with Pixi inside a React tree. It fills its parent, keeps the field's proportions,
// is sharp on high-density screens, pauses when asked or when off screen, and cleans up on unmount.
import type { MapDef, Settings } from '@river/engine';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { FieldSource } from './frame.js';
import { fittedSize, FIELD_MARGINS, type ViewMargins } from './geometry.js';
import { DEFAULT_ORANGE, DEFAULT_TRASH, drawScale } from './item-art.js';
import { RETRY_MS, withRetries } from './load.js';
import { useReducedMotion } from './motion.js';
import { NotLoadedMessage } from './NotLoaded.js';
import { FieldStage } from './pixi/stage.js';
import './field.css';

export interface FieldCanvasProps {
  map: MapDef;
  settings: Pick<Settings, 'sizes'>;
  source: FieldSource | null;
  margins?: ViewMargins;
  /** Letter tags under characters. Default true. */
  labels?: boolean;
  /** The play site's labels (StageOptions.playLabels). Default false: the studies' labels. */
  playLabels?: boolean;
  /** At most this many frames a second; leave out for the display's rate. */
  maxFps?: number;
  /** False pauses drawing. Default true. Drawing also pauses while the canvas is off screen. */
  playing?: boolean;
  /** Draw one frame and stop (a still picture). */
  still?: boolean;
  /** Called with the stage once it exists, and with null when it goes. */
  onStage?(stage: FieldStage | null): void;
  /** Where the field sits in a box with room to spare. Default centre. */
  align?: 'center' | 'top';
  /** Laid over the field itself (a box exactly the canvas's size), for cards and messages. */
  children?: ReactNode;
  style?: CSSProperties;
  className?: string;
}

const LABEL_FONT_CHECK = '600 14px "IBM Plex Sans"';

export function FieldCanvas(props: FieldCanvasProps) {
  const { map, settings, source, margins = FIELD_MARGINS, labels = true, playLabels = false, maxFps, playing = true, still = false, onStage, align = 'center', children } = props;
  const outer = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<FieldStage | null>(null);
  /** The stage could not be made, even after trying again (Pixi's renderer did not load). */
  const [failed, setFailed] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [onScreen, setOnScreen] = useState(true);
  const reducedMotion = useReducedMotion();
  const radius = settings.sizes.playerRadius;
  // Items are drawn at least as large as what can be touched, by the larger side of each.
  const orange = drawScale(settings.sizes.orange, DEFAULT_ORANGE);
  const trash = drawScale(settings.sizes.trash, DEFAULT_TRASH);
  const view = useMemo(() => FieldStage.viewOf(map, radius, margins), [map, radius, margins]);
  const sizeRef = useRef(size);
  sizeRef.current = size;

  // Fit the canvas to the box it is given.
  useEffect(() => {
    const el = outer.current;
    if (!el) return;
    const measure = () => setSize(fittedSize(view, el.clientWidth, el.clientHeight));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [view]);

  // Pause while off screen.
  useEffect(() => {
    const el = outer.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => setOnScreen(entries.some((e) => e.isIntersecting)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const ready = size.width > 0 && size.height > 0;

  // Make the stage once there is a size; remake it when the map or the sizes change. Pixi fetches
  // small modules of its own the first time (see stage.ts), so a moment offline can make that fail:
  // it is tried again as the field's chunk is, and then the place says so with a way to reload.
  useEffect(() => {
    const el = host.current;
    if (!el || !ready) return;
    let cancelled = false;
    let made: FieldStage | null = null;
    const options = {
      map,
      playerRadius: radius,
      itemSizes: { orange, trash },
      margins,
      reducedMotion,
      labels,
      ...(playLabels ? { playLabels } : {}),
      ...(maxFps ? { maxFps } : {}),
    };
    setFailed(false);
    withRetries(() => (cancelled ? Promise.resolve(null) : FieldStage.create(el, options, sizeRef.current, () => cancelled)), RETRY_MS).then(
      (s) => {
        if (!s) return;
        made = s;
        setStage(s);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
      made?.destroy();
      setStage(null);
    };
    // The stage is made once per map and sizes; motion, size and source changes go to it directly.
  }, [ready, map, radius, orange, trash, margins, labels, playLabels, maxFps]);

  // The stage to whoever asked, and null once it is destroyed (this cleanup runs first).
  useEffect(() => {
    if (!stage || !onStage) return;
    onStage(stage);
    return () => onStage(null);
  }, [stage, onStage]);

  useEffect(() => {
    if (stage && ready) stage.resize(size.width, size.height);
  }, [stage, ready, size.width, size.height]);

  useEffect(() => {
    stage?.setSource(source);
    if (stage && still) stage.renderOnce();
  }, [stage, source, still]);

  useEffect(() => {
    stage?.setReducedMotion(reducedMotion);
  }, [stage, reducedMotion]);

  useEffect(() => {
    if (!stage) return;
    if (still) {
      stage.stop();
      stage.renderOnce();
    } else if (playing && onScreen) stage.start();
    else stage.stop();
  }, [stage, playing, onScreen, still]);

  // Labels are drawn with IBM Plex Sans; draw them again once it has loaded. If it cannot be
  // fetched (offline for a moment), they keep the fallback font.
  useEffect(() => {
    if (!stage || typeof document === 'undefined' || !document.fonts) return;
    if (document.fonts.check(LABEL_FONT_CHECK)) return;
    let live = true;
    document.fonts.load(LABEL_FONT_CHECK).then(
      () => {
        if (live) {
          stage.refreshLabels();
          if (still) stage.renderOnce();
        }
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [stage, still]);

  return (
    <div
      ref={outer}
      className={`rc-field${props.className ? ` ${props.className}` : ''}`}
      style={{ width: '100%', height: '100%', display: 'grid', placeItems: align === 'top' ? 'start center' : 'center', minHeight: 0, ...props.style }}
    >
      <div style={{ position: 'relative', width: size.width, height: size.height }}>
        <div ref={host} style={{ width: size.width, height: size.height }} />
        {failed && (
          <div className="rc-field-failed">
            <NotLoadedMessage primary={false} />
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
