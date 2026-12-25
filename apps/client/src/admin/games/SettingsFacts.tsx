// The rules a game was played with, in short sentences, and every setting as saved.
import type { MapDef, Settings } from '@river/engine';
import { Facts, type Fact } from '../common/Facts.js';

export function SettingsFacts({ settings, map }: { settings: Settings; map: MapDef }) {
  const s = settings;
  const facts: Fact[] = [
    ['Condition', s.label ? `${s.id}: ${s.label}` : s.id],
    ['Map', `${map.name} (${map.id})`],
    ['Group', `${s.group.size} seats; the smallest group that may start is ${s.group.min}.`],
    ['Rounds', `${s.rounds.count} ${s.rounds.count === 1 ? 'round' : 'rounds'} of ${seconds(s.rounds.durationSeconds)}, after a countdown of ${seconds(s.rounds.countdownSeconds)}.${s.rounds.count > 1 ? ` Breaks of ${seconds(s.rounds.breakSeconds)}; scores ${s.rounds.carryScores ? 'carry over' : 'start again'}.` : ''}`],
    ['Trash', `${s.trash.perSpawn} every ${range(s.trash.interval)} seconds; ${s.trash.initial} at the start.`],
    ['Oranges', `${s.oranges.perSpawn} every ${range(s.oranges.interval)} seconds, ${growth(s)}; ${s.oranges.initial} at the start.`],
    ['Points', `Orange ${signed(s.points.orange)}, trash ${signed(s.points.trash)}.`],
    ['Health', s.starvation.enabled ? `Starts at ${s.starvation.startHealth}, drops ${s.starvation.lossPerSecond} a second, an orange ${s.starvation.onOrange.mode === 'reset' ? `resets it to ${s.starvation.onOrange.amount}` : `adds ${s.starvation.onOrange.amount}`}. Out players ${s.starvation.whenOut === 'watch' ? 'watch' : 'leave'}.` : 'Off.'],
    ['Punishment', s.punishment.enabled ? punishment(s) : 'Off.'],
    ['On screen', screen(s)],
    ['Away players', `${s.disconnect.avatarWhileAway === 'stay' ? 'Stay on the field' : 'Leave the field'}${s.disconnect.showToOthers ? ', marked for the others' : ''}.`],
    ['Computer players', `${s.bots.disclose ? 'Labelled' : 'Not labelled'}.${s.bots.seats.length ? ` Seats: ${s.bots.seats.map((b) => `${b.seat} ${b.policy}`).join(', ')}.` : ''}`],
    ['Movement', `Speed ${s.movement.speed}, players ${s.movement.playersBlock ? 'block' : 'pass through'} each other. ${s.tickRate} ticks a second.`],
  ];
  return (
    <>
      <Facts facts={facts} />
      <details className="admin-json">
        <summary>Every setting as saved</summary>
        <pre>{JSON.stringify(settings, null, 2)}</pre>
      </details>
    </>
  );
}

function seconds(n: number): string {
  return `${n} ${n === 1 ? 'second' : 'seconds'}`;
}

function range({ min, max }: { min: number; max: number }): string {
  return min === max ? `${min}` : `${min} to ${max}`;
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : `${n}`;
}

function growth(s: Settings): string {
  const g = s.oranges.growth;
  if (g.mode === 'always') return 'always';
  if (g.mode === 'limit') return `only while the river holds ${g.maxTrash} pieces of trash or fewer`;
  return `less often as trash grows, from every time at ${g.fullAtTrash} pieces to never at ${g.zeroAtTrash}`;
}

function punishment(s: Settings): string {
  const p = s.punishment;
  const effect = [p.effect.freezeSeconds ? `cannot move for ${seconds(p.effect.freezeSeconds)}` : null, p.effect.points ? `loses ${p.effect.points} points` : null, p.effect.health ? `loses ${p.effect.health} health` : null]
    .filter(Boolean)
    .join(', ');
  const who = p.who === 'everyone' ? 'Everyone' : `Seat ${p.leaderSeat} only`;
  return `${who}, key ${p.key}, range ${p.range}. The other player ${effect || 'is not affected'}. Wait ${seconds(p.cooldownSeconds)} between uses. Who did it is shown to ${p.reveal === 'none' ? 'nobody' : p.reveal === 'target' ? 'the player affected' : 'everyone'}.`;
}

function screen(s: Settings): string {
  const h = s.hud;
  const scores = { all: 'every score', own: 'own score only', none: 'no scores' }[h.scores];
  const cleaned = { none: null, own: 'own trash count', all: 'everyone’s trash count' }[h.cleaned];
  const shown = [h.timer ? 'time left' : null, h.ownHealth ? 'own health' : null, h.othersHealth ? 'others’ health' : null, scores, cleaned].filter(Boolean).join(', ');
  return `${shown.charAt(0).toUpperCase()}${shown.slice(1)}.`;
}
