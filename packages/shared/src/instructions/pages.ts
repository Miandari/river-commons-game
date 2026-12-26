// The instruction pages' text. Each page describes rules and nothing else: no advice, no hint of
// what is a good or bad thing to do. Short plain sentences; every number comes from the settings.
import type { MapDef, Settings } from '@river/engine';
import { count, duration, listAnd, num, secondsAdjective } from '../text.js';
import type { DemoId, InstructionOptions, InstructionPage, PageId } from './types.js';
import {
  backNextRound,
  every,
  growthRule,
  howMany,
  keyName,
  orangeHealth,
  orchardsBelowRivers,
  outFor,
  pointsFor,
  punishCost,
  punishEffects,
  punisher,
  reach,
  reachWidths,
  riversCounted,
  stopsAt,
  trashCount,
} from './words.js';

export interface PageContext {
  s: Settings;
  map: MapDef;
  options: InstructionOptions;
}

type Text = Omit<InstructionPage, 'demo'>;

interface PageRule {
  id: PageId;
  /** The demo scene shown with the page in this condition, if any. */
  demo?: (s: Settings) => DemoId | null;
  /** The page's text, or null when its rule is off in this condition. */
  write(ctx: PageContext): Text | null;
}

export const PAGES: readonly PageRule[] = [
  { id: 'field', write: field },
  { id: 'moving', demo: () => 'moving', write: moving },
  { id: 'oranges', demo: () => 'eating', write: oranges },
  { id: 'trash', demo: () => 'cleaning', write: trash },
  // With oranges growing whatever the trash, there is nothing to show.
  { id: 'growth', demo: (s) => (s.oranges.growth.mode === 'always' ? null : 'growth'), write: growth },
  { id: 'others', demo: () => 'blocking', write: others },
  { id: 'health', demo: () => 'health', write: health },
  { id: 'out', demo: () => 'out', write: out },
  { id: 'punishment', demo: () => 'punishment', write: punishment },
  { id: 'game', write: game },
  { id: 'screen', write: screen },
  { id: 'pay', write: pay },
];

function field({ s, map, options }: PageContext): Text {
  const orchards = howMany(map.orchards.length, 'orchard', 'orchards');
  const rivers = howMany(map.rivers.length, 'river', 'rivers');
  const layout = orchardsBelowRivers(map)
    ? `The field has ${orchards} at the bottom and ${rivers} at the top, with a strip of bank in between.`
    : `The field has ${orchards} and ${rivers}.`;
  const where = `Oranges grow in the ${map.orchards.length === 1 ? 'orchard' : 'orchards'}. Trash appears in the ${map.rivers.length === 1 ? 'river' : 'rivers'}.`;
  const body = [layout, where, players(s, options)];
  const computers = computerPlayers(s, options);
  if (computers) body.push(computers);
  return { id: 'field', title: 'The field', body };
}

function players(s: Settings, options: InstructionOptions): string {
  const { min, max } = options.players ?? { min: s.group.size, max: s.group.size };
  if (min !== max) return `Each game has ${num(min)} to ${count(max, 'player')}, including you.`;
  if (max === 1) return 'You play on your own.';
  return `Each game has ${count(max, 'player')}: you and ${count(max - 1, 'other player', 'others')}.`;
}

/** Only with bots.disclose, which is also when a computer player's label says "(computer)". */
function computerPlayers(s: Settings, options: InstructionOptions): string | null {
  if (!s.bots.disclose) return null;
  if (options.computers !== undefined && options.computers > 0) return chosenComputers(s, options, options.computers);
  const bots = s.bots.seats.length;
  const fill = options.botsMayFill ? 'If not enough people join, computer players take the empty places.' : null;
  if (bots === 0) return fill ? `${fill} Their labels say (computer).` : null;
  const { min, max } = options.players ?? { min: s.group.size, max: s.group.size };
  const of = min === max ? `of the ${num(max)} players` : 'of the players';
  const which = bots === 1 ? `One ${of} is a computer player. Its label says (computer).` : `${num(bots)} ${of} are computer players. Their labels say (computer).`;
  return fill ? `${which} ${fill.replace('computer players take', 'computer players also take')}` : which;
}

/** The play site's computer players, counted among the others: "The others are computer players." */
function chosenComputers(s: Settings, options: InstructionOptions, computers: number): string {
  const { max } = options.players ?? { min: s.group.size, max: s.group.size };
  const others = max - 1;
  const one = computers === 1;
  const which =
    computers >= others
      ? others === 1
        ? 'The other player is a computer player.'
        : 'The others are computer players.'
      : `${num(computers)} of the others ${one ? 'is a computer player' : 'are computer players'}.`;
  return `${which} ${one ? 'Its label says' : 'Their labels say'} (computer).`;
}

function moving({ map }: PageContext): Text {
  const stop = stopsAt(map);
  return {
    id: 'moving',
    title: 'Moving',
    body: [
      'Use the arrow keys or the W, A, S and D keys to choose a direction.',
      `Your character keeps moving that way until it reaches ${stop} or you press another key.`,
      'If you choose a direction that is blocked, your character turns as soon as the way is free.',
    ],
  };
}

function oranges({ s }: PageContext): Text {
  return {
    id: 'oranges',
    title: 'Oranges',
    body: ['Walk into an orange to eat it.', pointsFor(s.points.orange, 'Each orange you eat'), 'An orange stays where it is until someone eats it.'],
  };
}

function trash({ s, map }: PageContext): Text {
  const where = map.rivers.length === 1 ? 'in the river' : 'in one of the rivers';
  const n = s.trash.perSpawn;
  const appears = n === 1 ? `A new piece of trash appears ${where}` : `${trashCount(n)} appear ${where}`;
  return {
    id: 'trash',
    title: 'Trash',
    body: [
      `${appears} ${every(s.trash.interval)}.`,
      'Walk into a piece of trash to remove it.',
      pointsFor(s.points.trash, 'Removing a piece of trash'),
      'Trash stays where it is until someone removes it.',
    ],
  };
}

function growth({ s, map }: PageContext): Text {
  const n = s.oranges.perSpawn;
  const where = map.orchards.length === 1 ? 'in the orchard' : 'in one of the orchards';
  const grows = n === 1 ? `A new orange grows ${where}` : `${count(n, 'new orange')} grow ${where}`;
  const body = [`${grows} ${every(s.oranges.interval)}.`, ...growthRule(s, riversCounted(map))];
  const ownRivers = map.orchards.length > 1 && map.orchards.every((o) => o.rivers?.length === 1);
  if (ownRivers && s.oranges.growth.mode !== 'always') body.push('Each orchard counts only the trash in its own river.');
  return { id: 'growth', title: 'How oranges grow', body };
}

function others({ s }: PageContext): Text {
  const body = [
    s.hud.scores === 'all' ? 'Every player has a colour and a letter. The letters match the list of scores.' : 'Every player has a colour and a letter.',
    'Your own character has a ring around it and the word You.',
    s.movement.playersBlock
      ? 'Players cannot walk through each other. A player who walks into another stops until the way is clear.'
      : 'Players can walk through each other.',
  ];
  const away = s.disconnect;
  if (away.avatarWhileAway === 'hide') body.push('If a player loses their connection, their character leaves the field until they are back.');
  else if (away.showToOthers) body.push('If a player loses their connection, their character is marked and stays on the field.');
  return { id: 'others', title: 'Other players', body };
}

function health({ s }: PageContext): Text | null {
  const st = s.starvation;
  if (!st.enabled) return null;
  const body = [
    `Your health starts at ${num(st.startHealth)}.`,
    `You lose ${num(st.lossPerSecond)} health every second.`,
    orangeHealth(s),
    s.hud.ownHealth ? 'Your health is shown on the screen.' : 'Your health is not shown on the screen.',
  ];
  if (s.hud.othersHealth) body.push('You also see the health of the other players.');
  if (s.rounds.count > 1) body.push(`Health starts again at ${num(st.startHealth)} in each round.`);
  return { id: 'health', title: 'Health', body };
}

function out({ s }: PageContext): Text | null {
  const st = s.starvation;
  if (!st.enabled) return null;
  const rounds = s.rounds.count > 1;
  return {
    id: 'out',
    title: 'Running out of health',
    body: [
      `When your health reaches 0, you are out ${outFor(s)}.`,
      'A player who is out leaves the field.',
      st.whenOut === 'leave'
        ? 'Your part in the game then ends, and you go on to the next part of the study.'
        : backNextRound(s)
          ? 'You can then watch the others until the round ends. In the next round you play again.'
          : 'You can then watch the others until the game ends.',
      `The others play on. ${rounds ? 'A round' : 'The game'} ends early if every player is out.`,
    ],
  };
}

function punishment({ s }: PageContext): Text | null {
  const p = s.punishment;
  if (!p.enabled) return null;
  const key = keyName(p.key);
  const who = punisher(s);
  const effects = punishEffects(s);
  const body = [
    `${who} can press ${key} when another player is close: ${reach(reachWidths(s))} away or less.${p.who === 'leader' ? ' Nobody else can.' : ''}`,
    effects.length ? `The nearest such player then ${listAnd(effects)}.` : 'Nothing happens to the nearest such player.',
  ];
  body.push(punishCost(s));
  if (p.cooldownSeconds > 0) body.push(`After that, ${key} does nothing for ${count(p.cooldownSeconds, 'second')}.`);
  body.push('If no other player is that close, nothing happens.');
  body.push(
    p.reveal === 'none'
      ? 'The player it affects is not told who pressed.'
      : p.reveal === 'target'
        ? 'The player it affects is told who pressed.'
        : 'Every player is told who pressed and who was affected.',
  );
  return { id: 'punishment', title: capitalise(key), body };
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function game({ s }: PageContext): Text {
  const r = s.rounds;
  const body: string[] = [];
  if (r.count === 1) body.push(`The game lasts ${duration(r.durationSeconds)}.`);
  else {
    const gap = r.breakSeconds > 0 ? `, with a ${secondsAdjective(r.breakSeconds)} break between them` : ', one after the other';
    body.push(`The game has ${count(r.count, 'round')} of ${duration(r.durationSeconds)} each${gap}.`);
  }
  if (r.countdownSeconds > 0) body.push(`${r.count === 1 ? 'It starts' : 'Each round starts'} with a ${secondsAdjective(r.countdownSeconds)} countdown.`);
  body.push(startItems(s));
  if (r.count > 1) {
    body.push('At the start of each round the field is cleared and everyone starts in a new place.');
    body.push(r.carryScores ? 'Your points carry over from round to round.' : 'Points start again from 0 in each round.');
  }
  return { id: 'game', title: 'How the game runs', body };
}

function startItems(s: Settings): string {
  const oranges = s.oranges.initial;
  const trash = s.trash.initial;
  if (oranges === 0 && trash === 0) return 'The field starts with no oranges and no trash.';
  const parts = [oranges ? count(oranges, 'orange') : 'no oranges', trash ? trashCount(trash) : 'no trash'];
  return `The field starts with ${parts.join(' and ')}.`;
}

function screen({ s }: PageContext): Text {
  const hud = s.hud;
  const body = [hud.timer ? 'The time left is shown on the screen.' : 'The time left is not shown.'];
  if (hud.scores === 'all') body.push("Every player's score is shown next to their letter.");
  else if (hud.scores === 'own') body.push('You see your own score, but not the scores of the others.');
  else body.push('Scores are not shown during the game. Your points are still counted.');
  if (hud.cleaned === 'own') body.push('You also see how many pieces of trash you have removed.');
  else if (hud.cleaned === 'all') body.push('You also see how many pieces of trash each player has removed.');
  return { id: 'screen', title: 'On the screen', body };
}

function pay({ s, options }: PageContext): Text | null {
  const pay = options.pay;
  if (!pay || (!pay.base && pay.bonusPerPoint <= 0)) return null;
  const body: string[] = [];
  if (pay.base) body.push(`You receive ${pay.base} for taking part.`);
  if (pay.bonusPerPoint > 0) {
    body.push(`You ${pay.base ? 'also ' : ''}receive ${money(pay.bonusPerPoint, pay.currency)} for each point you score.`);
    if (s.hud.scores === 'none') body.push('This counts your points, even though they are not shown during the game.');
  }
  return { id: 'pay', title: 'Payment', body };
}

/** An amount of money as participants expect to read it: "£0.02", "$0.05". */
export function money(amount: number, currency: string | null): string {
  if (!currency) return num(amount);
  return new Intl.NumberFormat('en', {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(amount);
}
