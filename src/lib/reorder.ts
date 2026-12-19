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
export function projectTypeDrag(boxes: readonly RowRange[], from: number, delta: number) {
  const source = boxes[from];
  const last = boxes[boxes.length - 1];
  const y = Math.max(boxes[0].top - source.top, Math.min(delta, last.top + last.height - source.top - source.height));
  let slot = from;
  if (y > 0) {
    while (slot + 1 < boxes.length) {
      const next = boxes[slot + 1];
      if (source.top + source.height + y < next.top + next.height / 2) break;
      slot++;
    }
  } else if (y < 0) {
    while (slot > 0) {
      const prev = boxes[slot - 1];
      if (source.top + y > prev.top + prev.height / 2) break;
      slot--;
    }
  }
  const offsets = boxes.map((_, i) => i === from ? y
    : from < i && i <= slot ? -source.height
    : slot <= i && i < from ? source.height : 0);
  return { slot, offsets };
}
