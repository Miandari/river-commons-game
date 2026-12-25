// Step 4 of a tick: any item whose rectangle overlaps a player's circle is taken. When two players
// touch the same item in the same tick, the one whose centre is closer to the item's centre gets it;
// a tie goes to the earlier player in this tick's rotation.
import { cellIndex, type ItemKind } from './map/index.js';
import { afterTouchHooks } from './modules/index.js';
import { itemsOnCell, removeItem } from './items.js';
import { addPoints, currentRound, emit, type TickContext } from './rules.js';
import type { GameState, PlayerState } from './types.js';

const KINDS: readonly ItemKind[] = ['orange', 'trash'];

interface Claim {
  kind: ItemKind;
  cell: number;
  player: PlayerState;
  distance2: number;
}

/** Players in this tick's order: it rotates by one seat each tick, for fairness. */
export function rotation(state: GameState, i: number): PlayerState {
  const n = state.players.length;
  return state.players[(i + state.tick) % n]!;
}

export function takeTouchedItems(ctx: TickContext): void {
  const { state } = ctx;
  const r = state.world.radius;
  let claims: Claim[] | null = null;

  for (let i = 0; i < state.players.length; i++) {
    const player = rotation(state, i);
    if (!player.onField) continue;
    for (const kind of KINDS) {
      const counts = state.cells.counts[kind];
      const [w, h] = state.settings.sizes[kind];
      const hw = w / 2;
      const hh = h / 2;
      for (let cy = Math.ceil(player.y - r - hh); cy <= Math.floor(player.y + r + hh); cy++) {
        for (let cx = Math.ceil(player.x - r - hw); cx <= Math.floor(player.x + r + hw); cx++) {
          const cell = cellIndex(state.layout, cx, cy);
          if (cell < 0 || counts[cell] === 0) continue;
          const dx = Math.max(Math.abs(player.x - cx) - hw, 0);
          const dy = Math.max(Math.abs(player.y - cy) - hh, 0);
          if (dx * dx + dy * dy >= r * r) continue;
          const distance2 = (player.x - cx) ** 2 + (player.y - cy) ** 2;
          claims ??= [];
          const earlier = claims.find((c) => c.kind === kind && c.cell === cell);
          if (!earlier) claims.push({ kind, cell, player, distance2 });
          else if (distance2 < earlier.distance2) Object.assign(earlier, { player, distance2 });
        }
      }
    }
  }
  if (claims) for (const claim of claims) take(ctx, claim);
}

function take(ctx: TickContext, { kind, cell, player }: Claim): void {
  const { state } = ctx;
  for (const item of itemsOnCell(state, kind, cell)) {
    removeItem(state, item);
    const stats = currentRound(player);
    if (kind === 'orange') {
      stats.eaten += 1;
      addPoints(player, state.settings.points.orange);
    } else {
      stats.cleaned += 1;
      addPoints(player, state.settings.points.trash);
    }
    emit(ctx, kind === 'orange' ? 'eat' : 'clean', player, { extra: { item: item.id, x: item.x, y: item.y } });
    afterTouchHooks(ctx, player, item);
  }
}
