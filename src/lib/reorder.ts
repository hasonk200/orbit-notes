/**
 * Move `dragId` so it sits at `toIndex` of the visible list `visible`, and return the new order of
 * the full list `all`. Items that are not visible (types of the other space) keep their slots.
 */
export function reorderVisible(all: readonly string[], visible: readonly string[], dragId: string, toIndex: number): string[] {
  const from = visible.indexOf(dragId);
  if (from === -1) return [...all];
  const nextVisible = visible.filter((id) => id !== dragId);
  const at = Math.max(0, Math.min(nextVisible.length, toIndex > from ? toIndex - 1 : toIndex));
  nextVisible.splice(at, 0, dragId);
  // Put the visible items back into the slots the visible items held, in their new order.
  const visibleSet = new Set(visible);
  let k = 0;
  return all.map((id) => (visibleSet.has(id) ? nextVisible[k++] : id));
}

export interface RowRange {
  top: number;
  height: number;
}

/** Use resting boxes, not animated DOM bounds: a stationary pointer must not toggle the slot. */
export function projectTypeDrag(boxes: readonly RowRange[], from: number, delta: number, lastSlot?: number) {
  const source = boxes[from];
  const last = boxes[boxes.length - 1];
  const y = Math.max(boxes[0].top - source.top, Math.min(delta, last.top + last.height - source.top - source.height));
  const middle = (i: number) => boxes[i].top + boxes[i].height / 2;
  // Three pixels of hysteresis let a hand wobble at a midpoint without making the row flicker.
  const band = (i: number) => lastSlot == null ? 0 : Math.min(3, boxes[i].height / 6);
  let slot = lastSlot ?? from;
  if (y >= 0) {
    slot = Math.max(slot, from);
    const edge = source.top + source.height + y;
    while (slot > from && edge < middle(slot) - band(slot)) slot--;
    while (slot + 1 < boxes.length && edge >= middle(slot + 1) + band(slot + 1)) slot++;
  } else {
    slot = Math.min(slot, from);
    const edge = source.top + y;
    while (slot < from && edge > middle(slot) + band(slot)) slot++;
    while (slot > 0 && edge <= middle(slot - 1) - band(slot - 1)) slot--;
  }
  // Keep real layout (including the source) anchored. Preview the insertion boundary,
  // not a second full-size slot that would displace a neighbour onto the source.
  const edge = slot === from ? null : slot < from ? 'before' : 'after';
  return { slot, shadowY: y, edge };
}
