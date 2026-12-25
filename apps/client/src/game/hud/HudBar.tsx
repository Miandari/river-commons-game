// The bar above the field: time, round, your letter, points, health, the others as the hud
// settings allow, and the punish key's state. Only what the model holds is shown.
import type { Settings } from '@river/engine';
import type { ReactNode } from 'react';
import { MuteToggle } from '../../sound/index.js';
import { PlayerDot } from '../../ui/PlayerDot.js';
import { HealthBar } from './HealthBar.js';
import './points.css';
import { clockText, points, type HudModel, type OtherShown } from './model.js';
import type { PointsChange } from './punish.js';

/** "Player B: 3 points, health 21, 2 pieces of trash removed", for screen readers. */
function describeOther(o: OtherShown): string {
  const parts: string[] = [];
  if (o.score !== undefined) parts.push(points(o.score));
  if (o.health) parts.push(`health ${o.health.value}`);
  if (o.cleaned !== undefined) parts.push(`${o.cleaned} ${o.cleaned === 1 ? 'piece' : 'pieces'} of trash removed`);
  return `Player ${o.letter}${o.computer ? ' (computer)' : ''}: ${parts.join(', ')}`;
}

export interface HudBarProps {
  model: HudModel | null;
  settings: Settings;
  /** The own seat, for its colour. */
  seat: number | null;
  /** A change to the own points just now (a key press that reached someone), floated beside them for a moment. */
  pointsChange?: PointsChange | null;
  /** Extra controls at the end of the bar (End practice). */
  children?: ReactNode;
}

export function HudBar({ model, settings, seat, pointsChange = null, children }: HudBarProps) {
  const timer = model ? timeLeft(model, settings) : null;
  const you = model?.you ?? null;
  return (
    <header className="rc-hud" aria-label="Game status">
      <div className="rc-hud-group">
        {timer !== null && <Stat label="Time left" value={clockText(timer)} />}
        {model?.round && <Stat label="Round" value={`${model.round.number} of ${model.round.of}`} />}
      </div>
      {you && seat !== null && (
        <div className="rc-hud-group">
          <Stat
            label="You"
            value={
              <span className="rc-row">
                <Dot seat={seat} />
                <span className="rc-letter">{you.letter}</span>
              </span>
            }
          />
          {you.score !== undefined && (
            <Stat
              label="Your points"
              value={
                <span className="rc-points">
                  {you.score}
                  {/* Seen beside the number; the quiet line says it in words. */}
                  {pointsChange && (
                    <span key={pointsChange.id} className="rc-points-change" aria-hidden="true">
                      {`\u2212${Math.abs(pointsChange.amount)}`}
                    </span>
                  )}
                </span>
              }
            />
          )}
          {you.health && <HealthBar health={you.health} out={you.out} />}
          {you.cleaned !== undefined && <Stat label="Trash removed" value={String(you.cleaned)} />}
        </div>
      )}
      {model && model.others.length > 0 && <Others others={model.others} />}
      <div className="rc-hud-group rc-hud-end">
        {model?.punish && (
          <div className={`rc-key${model.punish.readyInSeconds === 0 ? ' rc-key-ready' : ''}`}>
            <kbd>{model.punish.key}</kbd>
            <span>{model.punish.readyInSeconds === 0 ? 'ready' : `in ${model.punish.readyInSeconds} s`}</span>
          </div>
        )}
        <MuteToggle />
        {children}
      </div>
    </header>
  );
}

/** Seconds to show as time left: the play time, also before play starts; none when hud.timer is off. */
function timeLeft(model: HudModel, settings: Settings): number | null {
  if (!settings.hud.timer) return null;
  if (model.phase === 'playing') return model.secondsLeft;
  if (model.phase === 'countdown') return settings.rounds.durationSeconds;
  return null;
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rc-stat">
      <span className="rc-stat-label">{label}</span>
      <span className="rc-stat-value">{value}</span>
    </div>
  );
}

export function Dot({ seat }: { seat: number }) {
  return <PlayerDot seat={seat} />;
}

/** What one other player's chip says: only the number when one kind is shown, words for each value when several are. */
function otherValues(o: OtherShown, mixed: boolean): string {
  if (!mixed) return String(o.score ?? o.health?.value ?? o.cleaned ?? '');
  const parts: string[] = [];
  if (o.score !== undefined) parts.push(points(o.score));
  if (o.health) parts.push(`health ${o.health.value}`);
  if (o.cleaned !== undefined) parts.push(`${o.cleaned} removed`);
  return parts.join(', ');
}

function Others({ others }: { others: readonly OtherShown[] }) {
  const scores = others.some((o) => o.score !== undefined);
  const health = others.some((o) => o.health);
  const cleaned = others.some((o) => o.cleaned !== undefined);
  const mixed = [scores, health, cleaned].filter(Boolean).length > 1;
  const label = mixed ? 'Others' : scores ? "Others' points" : health ? "Others' health" : "Others' trash removed";
  return (
    // With several values each, the list takes a row of its own under the rest.
    <div className={`rc-stat rc-hud-others${mixed ? ' rc-hud-others-row' : ''}`}>
      <span className="rc-stat-label">{label}</span>
      <div className="rc-others">
        {others.map((o) => (
          <span className="rc-chip" key={o.seat} aria-label={describeOther(o)}>
            <Dot seat={o.seat} />
            <span className="rc-letter">{o.letter}</span>
            {o.computer && <span className="rc-chip-note">(computer)</span>}
            <span>{otherValues(o, mixed)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
