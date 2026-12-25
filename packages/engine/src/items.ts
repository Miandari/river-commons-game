// Items on the field: the per-cell grid, free-cell tracking, placing and taking.
import { cellX, cellY, type ItemKind, type Layout } from './map/index.js';
import { emit, type TickContext } from './rules.js';
import type { CellTracker, GameState, Item } from './types.js';

export function emptyCells(layout: Layout): CellTracker {
  const size = layout.cols * layout.rows;
  const slot = new Array<number>(size).fill(-1);
  const free = layout.regions.map((region) => {
    region.cells.forEach((cell, i) => (slot[cell] = i));
    return [...region.cells];
  });
  return {
    counts: { orange: new Array<number>(size).fill(0), trash: new Array<number>(size).fill(0) },
    free,
    slot,
    held: layout.regions.map(() => 0),
  };
}

/** Removes every item (a new round). */
export function clearItems(state: GameState): void {
  state.items = [];
  state.cells = emptyCells(state.layout);
}

/** Puts an item on a cell, updates the grid and logs `<kind>_appears`. */
export function placeItem(ctx: TickContext, kind: ItemKind, cell: number): Item {
  const { state } = ctx;
  const item: Item = { id: state.nextItemId++, kind, x: cellX(state.layout, cell), y: cellY(state.layout, cell), cell };
  state.items.push(item);
  const cells = state.cells;
  cells.counts[kind][cell]! += 1;
  const region = state.layout.regionOfCell[cell]!;
  if (region >= 0 && state.layout.regions[region]!.item === kind) {
    cells.held[region]! += 1;
    takeFreeSlot(cells, region, cell);
  }
  emit(ctx, kind === 'orange' ? 'orange_appears' : 'trash_appears', null, { at: item, extra: { item: item.id } });
  return item;
}

/** Takes an item off the field (it was eaten or cleaned). */
export function removeItem(state: GameState, item: Item): void {
  const index = state.items.indexOf(item);
  if (index < 0) return;
  state.items.splice(index, 1);
  const cells = state.cells;
  const left = (cells.counts[item.kind][item.cell]! -= 1);
  const region = state.layout.regionOfCell[item.cell]!;
  if (region >= 0 && state.layout.regions[region]!.item === item.kind) {
    cells.held[region]! -= 1;
    if (left === 0) cells.slot[item.cell] = cells.free[region]!.push(item.cell) - 1;
  }
}

function takeFreeSlot(cells: CellTracker, region: number, cell: number): void {
  const at = cells.slot[cell]!;
  if (at < 0) return;
  const list = cells.free[region]!;
  const last = list.pop()!;
  if (last !== cell) {
    list[at] = last;
    cells.slot[last] = at;
  }
  cells.slot[cell] = -1;
}

/** The items of one kind on one cell, oldest first. */
export function itemsOnCell(state: GameState, kind: ItemKind, cell: number): Item[] {
  return state.items.filter((item) => item.cell === cell && item.kind === kind);
}
