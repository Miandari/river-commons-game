// The health bar: the game's HUD and the instruction demos show the same one, so the low state a
// participant learns in the instructions is the one they see in the game.
import type { HealthShown } from './model.js';
import './health.css';

export interface HealthBarProps {
  health: HealthShown;
  out: boolean;
  /** The meter's name for screen readers. */
  label?: string;
}

export function HealthBar({ health, out, label = 'Health' }: HealthBarProps) {
  const share = Math.max(0, Math.min(1, health.value / health.max));
  return (
    <div className={`rc-health${health.low && !out ? ' rc-health-low' : ''}`}>
      <span className="rc-health-label">{out ? 'Health: out' : health.low ? 'Health: low' : 'Health'}</span>
      <div className="rc-health-row">
        <div className="rc-health-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={health.max} aria-valuenow={health.value}>
          <div className="rc-health-fill" style={{ width: `${share * 100}%` }} />
        </div>
        <span className="rc-health-number">{health.value}</span>
      </div>
    </div>
  );
}
