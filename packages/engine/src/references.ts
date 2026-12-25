// Checks that a condition and its map fit together. Each file can be valid on its own and
// still not work as a pair.
import { listBotPolicies, getBotPolicy } from './bots/index.js';
import { buildLayout, startAreas, type MapDef } from './map/index.js';
import { circleHitsWall, movementWorld } from './movement.js';
import type { Settings } from './settings/index.js';
import { packedStarts } from './starts.js';
import { listOr } from './util/words.js';

export function checkReferences(settings: Settings, map: MapDef): string[] {
  const problems: string[] = [];
  if (settings.map !== map.id) problems.push(`map: the condition names "${settings.map}" but was paired with map "${map.id}"`);
  problems.push(...startProblems(settings, map));
  settings.bots.seats.forEach((bot, i) => {
    if (!getBotPolicy(bot.policy)) {
      problems.push(`bots.seats[${i + 1}].policy: there is no bot policy "${bot.policy}"; known policies are ${listOr(listBotPolicies())}`);
    }
  });
  return problems;
}

/** Whether a full group can start: enough fixed points clear of walls and of each other, or room in the start regions. */
function startProblems(settings: Settings, map: MapDef): string[] {
  const size = settings.group.size;
  const radius = settings.sizes.playerRadius;
  const world = movementWorld(settings, map);
  if (map.starts.mode === 'random') {
    const room = packedStarts(world, startAreas(map, buildLayout(map, settings)), size).length;
    if (room >= size) return [];
    const players = room === 1 ? 'player' : 'players';
    return [`group.size: is ${size}, but the start regions of map "${map.id}" have room for only ${room} ${players} of radius ${radius}`];
  }

  const points = map.starts.points;
  if (points.length < size) return [`group.size: is ${size}, but map "${map.id}" has only ${points.length} fixed starting points`];
  const problems: string[] = [];
  const used = points.slice(0, size);
  const name = (i: number) => `starts.points[${i + 1}]`;
  used.forEach(([x, y], i) => {
    if (circleHitsWall(world, x, y)) problems.push(`sizes.playerRadius: is ${radius}, so a player on map "${map.id}" ${name(i)} would overlap a wall`);
    for (let j = 0; j < i; j++) {
      const [ox, oy] = used[j]!;
      const apart = Math.hypot(x - ox, y - oy);
      if (apart < 2 * radius) {
        problems.push(
          `sizes.playerRadius: is ${radius}, so players on map "${map.id}" ${name(j)} and ${name(i)} would overlap ` +
            `(they are ${Math.round(apart * 100) / 100} apart; they need ${2 * radius})`,
        );
      }
    }
  });
  return problems;
}
